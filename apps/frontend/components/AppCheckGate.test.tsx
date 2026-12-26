// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal, Platform, Text, View } from 'react-native';
import type { Verdict } from '@/lib/app-check/check';

/**
 * The gate (#530): a blocking screen stands in place of the app, so nothing
 * of the app (a sheet, a cover, a notice) can be on top of it. Only the
 * request is mocked; the store, the hook and the screens are the real ones.
 */
const ask = vi.hoisted(() => vi.fn<(signal: AbortSignal) => Promise<Verdict | null>>());
vi.mock('@/lib/app-check/check', () => ({ askAppCheck: ask }));
// Vitest loads the plain file; a build picks one of the two. Here, the one for the platform a test runs as.
vi.mock('@/hooks/useAppCheck', async (original) => {
  const { Platform } = await import('react-native');
  const phone = await original<typeof import('@/hooks/useAppCheck')>();
  const web = await import('@/hooks/useAppCheck.web');
  return { ...phone, useAppCheck: () => (Platform.OS === 'web' ? web : phone).useAppCheck() };
});
const openStore = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/app-check/store-link', () => ({ openStore }));
// The drawer's own store is real; only the spring under it stands still here.
vi.mock('react-native-reanimated', () => ({
  makeMutable: (value: number) => ({ get: () => value, set: (next: number) => void (value = next) }),
  withSpring: (to: number) => to,
  ReduceMotion: { System: 'system' },
  Easing: { bezier: () => null, linear: null },
  cubicBezier: () => '',
}));
vi.mock('@/lib/haptics', () => ({ doneHaptic: () => {}, failedHaptic: () => {} }));
vi.mock('expo-router', () => ({
  router: { replace: () => {} },
  useCanDismiss: () => false,
  usePathname: () => '/',
}));
vi.mock('@/components/AnsariWordmark', () => ({ AnsariWordmark: () => null }));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import { AppCheckGate, forgetKeptPage } from './AppCheckGate';
import { UpdateNotice } from './UpdateNotice';
import { closeSidebarDrawer, dragSidebarDrawer, openSidebarDrawer, useSidebarDrawer } from '@/hooks/useSidebarDrawer';
import { onAppBlocked, resetAppCheck, runAppCheck } from '@/lib/app-check/state';
import { closeAuthSheet, openAuthSheet, useAuthSheet } from '@/lib/authSheet';
import { closeLanguageSheet, openLanguageSheet, useLanguageSheet } from '@/lib/languageSheet';
import { closeMessageActions, openMessageActions, useMessageActions } from '@/lib/messageActions';
import { handOverResetToken, peekResetToken } from '@/lib/auth/reset-token';
import { clearToasts, getToasts, pauseToastTimers, toast } from '@/lib/toast';

const unmounted = vi.fn();
/** An app with everything that could stand in the way: a cover at 500, an open modal, a notice at 1000. */
function App() {
  useEffect(() => unmounted, []);
  return (
    <View testID="app">
      <UpdateNotice />
      <View testID="cover" style={{ position: 'absolute', zIndex: 500 }} />
      <Modal visible>
        <Text testID="sheet">sheet</Text>
      </Modal>
      <View testID="toast" style={{ position: 'absolute', zIndex: 1000 }} />
    </View>
  );
}
const PARTS = ['app', 'cover', 'sheet', 'toast'];
const shown = () => PARTS.filter((id) => screen.queryByTestId(id));

const start = async (verdict: Verdict | null) => {
  ask.mockResolvedValue(verdict);
  await act(async () => void render(<AppCheckGate><App /></AppCheckGate>));
};
const answer = (verdict: Verdict | null) => {
  ask.mockResolvedValue(verdict);
  return act(() => runAppCheck());
};

const webOS = Platform.OS;
beforeEach(() => {
  Platform.OS = 'ios';
  ask.mockReset();
  unmounted.mockClear();
  openStore.mockClear();
});
afterEach(() => {
  cleanup();
  resetAppCheck();
  forgetKeptPage();
  Platform.OS = webOS;
});

describe('the app stays up', () => {
  it('while the first check has not answered', async () => {
    ask.mockReturnValue(new Promise(() => {}));
    await act(async () => void render(<AppCheckGate><App /></AppCheckGate>));
    expect(shown()).toEqual(PARTS);
  });

  it.each([null, 'ok', 'update-available'] as const)('when the check says %s', async (verdict) => {
    await start(verdict);
    expect(shown()).toEqual(PARTS);
    expect(unmounted).not.toHaveBeenCalled();
  });
});

describe('a blocking screen', () => {
  it.each(['maintenance', 'update-required'] as const)('%s takes the place of the app and all it had open', async (verdict) => {
    await start('ok');
    expect(shown()).toEqual(PARTS);
    await answer(verdict);
    expect(screen.getByTestId(`blocking-${verdict}`)).toBeTruthy();
    expect(shown()).toEqual([]);
    await answer('ok');
    expect(shown()).toEqual(PARTS);
    expect(screen.queryByTestId(`blocking-${verdict}`)).toBeNull();
  });

  it('for a required update has one way on, the store', async () => {
    await start('update-required');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByText('Update now'));
    expect(openStore).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('blocking-update-required')).toBeTruthy();
  });

  it('for maintenance asks at once on "Try again", busy meanwhile, and stays when that fails', async () => {
    await start('maintenance');
    let finish: (verdict: Verdict | null) => void = () => {};
    ask.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    fireEvent.click(screen.getByText('Try again'));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Checking…')).toBeTruthy();
    await act(async () => finish(null));
    expect(screen.getByTestId('blocking-maintenance')).toBeTruthy();
    fireEvent.click(screen.getByText('Try again'));
    await act(async () => finish('ok'));
    expect(shown()).toEqual(PARTS);
  });
});

describe('on the web', () => {
  beforeEach(() => {
    Platform.OS = 'web';
  });

  it('maintenance takes the place of the app, a failed check changes nothing, and it clears', async () => {
    await start(null);
    expect(shown()).toEqual(PARTS);
    await answer('maintenance');
    expect(screen.getByTestId('blocking-maintenance')).toBeTruthy();
    expect(shown()).toEqual([]);
    await answer(null);
    expect(screen.getByTestId('blocking-maintenance')).toBeTruthy();
    await answer('ok');
    expect(shown()).toEqual(PARTS);
    await answer(null);
    expect(shown()).toEqual(PARTS);
  });
});

describe('a sheet whose state is outside the tree', () => {
  const SHEETS = {
    auth: { open: () => openAuthSheet('login'), close: closeAuthSheet },
    language: { open: openLanguageSheet, close: closeLanguageSheet },
    message: {
      open: () => openMessageActions({ kind: 'answer', text: 'words', onSelectText: () => {} }),
      close: closeMessageActions,
    },
    drawer: { open: openSidebarDrawer, close: closeSidebarDrawer },
  };
  function Sheets() {
    const open = { auth: useAuthSheet(), language: useLanguageSheet(), message: useMessageActions(), drawer: useSidebarDrawer() };
    return <Text testID="open">{Object.entries(open).filter(([, up]) => up).map(([name]) => name).join()}</Text>;
  }
  const open = () => screen.queryByTestId('open')?.textContent;
  afterEach(() => Object.values(SHEETS).forEach(({ close }) => close()));

  it.each(
    (['maintenance', 'update-required'] as const).flatMap((verdict) =>
      (Object.keys(SHEETS) as (keyof typeof SHEETS)[]).map((name) => [name, verdict] as const),
    ),
  )('%s: open when %s takes over, stays closed once it clears', async (name, verdict) => {
    ask.mockResolvedValue('ok');
    await act(async () => void render(<AppCheckGate><Sheets /></AppCheckGate>));
    act(SHEETS[name].open);
    // Only a takeover closes it.
    for (const harmless of ['ok', 'update-available', null] as const) await answer(harmless);
    expect(open()).toBe(name);

    await answer(verdict);
    expect(open()).toBeUndefined();
    await answer('ok');
    expect(open()).toBe('');
  });
});

describe('what else is left behind', () => {
  it.each(['web', 'ios', 'android'] as const)('%s: a reset token its page had not taken yet is dropped', async (os) => {
    Platform.OS = os;
    await start('ok');
    handOverResetToken('secret');
    await answer('ok');
    await answer(null);
    expect(peekResetToken()).toBe('secret');
    await answer('maintenance');
    expect(peekResetToken()).toBeNull();
  });

  it('a notice raised under the screen is gone when it clears', async () => {
    await start('ok');
    await answer('maintenance');
    toast.error('late');
    expect(getToasts()).toHaveLength(1);
    await answer('ok');
    expect(getToasts()).toEqual([]);
  });

  it('a drawer let go halfway goes all the way back', async () => {
    await start('ok');
    dragSidebarDrawer().set(0.4);
    await answer('ok');
    expect(dragSidebarDrawer().get()).toBe(0.4);
    await answer('maintenance');
    expect(dragSidebarDrawer().get()).toBe(0);
  });

  it('notices are gone, even one that waits, and the next one still leaves by itself', async () => {
    await start('ok');
    vi.useFakeTimers();
    try {
      toast.error('Could not start that question', { duration: Infinity, action: { label: 'Try again', onPress: () => {} } });
      toast('Copied');
      pauseToastTimers();
      await answer('ok');
      expect(getToasts()).toHaveLength(2);
      await answer('maintenance');
      expect(getToasts()).toEqual([]);

      await answer('ok');
      toast('Copied');
      expect(getToasts()).toHaveLength(1);
      vi.advanceTimersByTime(20_000);
      expect(getToasts()).toEqual([]);
    } finally {
      clearToasts();
      vi.useRealTimers();
    }
  });
});

describe('onAppBlocked', () => {
  it('is called once per takeover, before the app unmounts', async () => {
    const order: string[] = [];
    unmounted.mockImplementation(() => void order.push('unmounted'));
    onAppBlocked(() => order.push('blocked'));
    await start('ok');
    await answer(null);
    expect(order).toEqual([]);

    await answer('maintenance');
    expect(order).toEqual(['blocked', 'unmounted']);
    // Still blocked: a poll, a failed poll, the other screen.
    await answer('maintenance');
    await answer(null);
    await answer('update-required');
    expect(order).toHaveLength(2);

    await answer('ok');
    await answer('update-required');
    expect(order).toEqual(['blocked', 'unmounted', 'blocked', 'unmounted']);
    unmounted.mockReset();
  });

  it('a listener that throws holds back neither the screen, nor the next listener, nor "Try again"', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const next = vi.fn();
    onAppBlocked(() => {
      throw new Error('listener');
    });
    onAppBlocked(next);
    await start('ok');
    await answer('maintenance');
    expect(shown()).toEqual([]);
    expect(next).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    fireEvent.click(screen.getByText('Try again'));
    await act(async () => {});
    expect(screen.getByText('Try again')).toBeTruthy();
  });
});
