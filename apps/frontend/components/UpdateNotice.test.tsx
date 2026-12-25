// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Verdict } from '@/lib/app-check/check';

/** The offer of an update that is not required (#530). */
const ask = vi.hoisted(() => vi.fn<() => Promise<Verdict | null>>());
vi.mock('@/hooks/useSidebarDrawer', () => ({ settleSidebarDrawer: () => {} }));
vi.mock('@/lib/toast', () => ({ clearToasts: () => {} }));
vi.mock('@/lib/app-check/check', () => ({ askAppCheck: ask }));
const openStore = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/app-check/store-link', () => ({ openStore }));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import { UpdateNotice } from './UpdateNotice';
import { resetAppCheck, runAppCheck } from '@/lib/app-check/state';

const answer = (verdict: Verdict | null) => {
  ask.mockResolvedValue(verdict);
  return act(() => runAppCheck());
};
const notice = () => screen.queryByTestId('update-notice');

beforeEach(() => {
  openStore.mockClear();
  render(<UpdateNotice />);
});
afterEach(() => {
  cleanup();
  resetAppCheck();
});

describe('the update notice', () => {
  it('appears when offered, survives a failed check, and goes when no longer offered', async () => {
    expect(notice()).toBeNull();
    await answer('update-available');
    await answer(null);
    expect(notice()).not.toBeNull();
    await answer('ok');
    expect(notice()).toBeNull();
  });

  it.each([
    ['Later', 0],
    ['Update now', 1],
  ])('"%s" puts it away for this start of the app', async (label, opened) => {
    await answer('update-available');
    fireEvent.click(screen.getByText(label));
    expect(notice()).toBeNull();
    expect(openStore).toHaveBeenCalledTimes(opened);
    await answer('update-available');
    expect(notice()).toBeNull();
  });

  it('stands over the page (25) and under the rail (29) and any cover', async () => {
    await answer('update-available');
    const zIndex = Number(getComputedStyle(notice()!).zIndex);
    expect(zIndex).toBeGreaterThan(25);
    expect(zIndex).toBeLessThan(29);
  });
});
