// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The agreement step on a phone (#484): the back button, the keyboard, and the
 * app hidden from screen readers. What the web shares is in TermsStep.test.tsx.
 */

const native = vi.hoisted(() => ({
  os: 'android',
  /** Android's back handlers, oldest first; the newest is asked first. */
  back: [] as (() => boolean)[],
  dismissKeyboard: vi.fn(),
  appProps: {} as Record<string, unknown>,
}));
vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  const View = (props: Record<string, unknown>) => {
    if (props.testID === 'under-cover') native.appProps = props;
    return React.createElement(actual.View as React.ComponentType, props);
  };
  return {
    ...actual,
    View,
    Platform: {
      ...actual.Platform,
      get OS() {
        return native.os;
      },
    },
    BackHandler: {
      addEventListener: (_event: string, handler: () => boolean) => {
        native.back.push(handler);
        return { remove: () => void native.back.splice(native.back.indexOf(handler), 1) };
      },
    },
    Keyboard: { dismiss: native.dismissKeyboard },
  };
});

const route = vi.hoisted(() => ({ path: '/' }));
vi.mock('expo-router', () => ({ router: { push: vi.fn(), replace: vi.fn() }, usePathname: () => route.path }));
vi.mock('react-native-reanimated', async () => {
  const { Text, View } = await import('react-native');
  const chain = (): unknown => new Proxy({}, { get: () => () => chain() });
  return {
    default: { View, Text },
    FadeIn: chain(),
    ReduceMotion: { System: 'system' },
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => 'ease-out',
    useAnimatedStyle: (style: () => object) => style(),
  };
});
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('@/lib/haptics', () => ({ tapHaptic: () => {}, doneHaptic: () => {}, failedHaptic: () => {} }));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/lib/link', () => ({ openEmail: vi.fn() }));
const announce = vi.hoisted(() => vi.fn());
vi.mock('@/lib/announce', () => ({ announce }));
/** The account "a", as apps/auth signs it in. */
const session = { sessionToken: 's', accessToken: `h.${btoa(JSON.stringify({ sub: 'a' }))}.s` };
const who = vi.hoisted(() => ({ isGuest: false }));
vi.mock('@/lib/auth/context', () => ({
  useAuth: () => ({ session, isGuest: who.isGuest, logout: vi.fn() }),
}));
const step = vi.hoisted(() => ({ needed: true, busy: false, failed: false, agree: vi.fn(), forgetFailures: () => {} }));
vi.mock('@/hooks/useTermsStep', () => ({
  useTermsStep: () => ({ ...step, status: { ...STATUS, accepted: !step.needed } }),
}));

import { TERMS } from '@/constants/legal';
import { setAccessTokenGetter } from '@/lib/api/auth-bridge';
import { mayAsk, resetAskGateForTests } from '@/lib/askGate';
import { TermsStepHost } from '@/components/TermsStep';
import { UnderCover } from '@/components/UnderCover';
import { closeAuthSheet, openAuthSheet } from '@/lib/authSheet';

const STATUS = { current_version: TERMS.effectiveDate, accepted_at: null };

const app = () => (
  <>
    <UnderCover>{null}</UnderCover>
    <TermsStepHost />
  </>
);
const shown = () => screen.queryByTestId('terms-card') !== null;

beforeEach(() => {
  native.os = 'android';
  native.back = [];
  native.dismissKeyboard.mockReset();
  announce.mockReset();
  route.path = '/';
  who.isGuest = false;
  setAccessTokenGetter(() => session.accessToken);
  Object.assign(step, { needed: true, busy: false, failed: false });
});
afterEach(() => {
  act(() => closeAuthSheet());
  act(() => resetAskGateForTests());
  cleanup();
  setAccessTokenGetter(null);
});

describe('Android’s back button', () => {
  it('is taken and ignored while the card shows, and given back when it goes', () => {
    const view = render(app());
    expect(native.back.map((handler) => handler())).toEqual([true]);
    expect(shown()).toBe(true);
    step.needed = false;
    view.rerender(app());
    expect(shown()).toBe(false);
    expect(native.back).toEqual([]);
  });

  it('is left to the sign-in sheet while that is open', () => {
    render(app());
    act(() => openAuthSheet('login'));
    expect(shown()).toBe(true);
    expect(native.back).toEqual([]);
    act(() => closeAuthSheet());
    expect(native.back).toHaveLength(1);
  });

  it('is "Not now" on the card of a guest who asked, and not while the sheet is open', async () => {
    who.isGuest = true;
    render(app());
    expect(shown()).toBe(false);
    expect(native.back).toEqual([]);

    let verdict!: ReturnType<typeof mayAsk>;
    act(() => void (verdict = mayAsk({ text: 'q', followUp: false }, { readStoredSession: vi.fn(), resumeGuest: vi.fn() })));
    expect(shown()).toBe(true);
    act(() => openAuthSheet('login'));
    expect(native.back).toEqual([]);
    act(() => closeAuthSheet());
    expect(native.back).toHaveLength(1);

    act(() => void expect(native.back[0]!()).toBe(true));
    expect(shown()).toBe(false);
    expect(await verdict).toBe('keep');
  });

  it('is not taken on a page the step does not cover', () => {
    route.path = '/terms';
    render(app());
    expect(shown()).toBe(false);
    expect(native.back).toEqual([]);
  });

  it('is not asked for on iOS', () => {
    native.os = 'ios';
    render(app());
    expect(shown()).toBe(true);
    expect(native.back).toEqual([]);
  });
});

describe('the keyboard', () => {
  it.each(['ios', 'android'])('%s: put away when the card appears', (os) => {
    native.os = os;
    step.needed = false;
    const view = render(app());
    expect(native.dismissKeyboard).not.toHaveBeenCalled();
    step.needed = true;
    view.rerender(app());
    expect(native.dismissKeyboard).toHaveBeenCalledTimes(1);
  });

  it('is left alone while the sign-in sheet is open', () => {
    act(() => openAuthSheet('login'));
    render(app());
    expect(shown()).toBe(true);
    expect(native.dismissKeyboard).not.toHaveBeenCalled();
  });
});

describe('screen readers', () => {
  it.each(['ios', 'android'])('%s: the app is hidden while covered, and only then', (os) => {
    native.os = os;
    const view = render(app());
    expect(native.appProps).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    step.needed = false;
    view.rerender(app());
    expect(native.appProps).toMatchObject({
      accessibilityElementsHidden: false,
      importantForAccessibility: 'auto',
    });
  });

  it.each([
    ['ios', 1],
    ['android', 0],
  ])('%s: the error is announced %i time(s); Android reads its live region', (os, times) => {
    native.os = os;
    const view = render(app());
    step.failed = true;
    view.rerender(app());
    expect(screen.getByTestId('terms-error')).toBeTruthy();
    expect(announce).toHaveBeenCalledTimes(times);
  });
});
