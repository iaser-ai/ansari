// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import type { Verdict } from '@/lib/app-check/check';

/** When the app asks (#530). Only the request itself is mocked; the store is the real one. */
const ask = vi.hoisted(() => vi.fn<(signal: AbortSignal) => Promise<Verdict | null>>());
vi.mock('@/hooks/useSidebarDrawer', () => ({ settleSidebarDrawer: () => {} }));
vi.mock('@/lib/toast', () => ({ clearToasts: () => {} }));
vi.mock('@/lib/app-check/check', () => ({ askAppCheck: ask }));

import { MAINTENANCE_POLL_MS, useAppCheck } from './useAppCheck';
import { getAppCheckState, resetAppCheck, runAppCheck } from '@/lib/app-check/state';

let change: (next: AppStateStatus) => void = () => {};
const go = (...states: AppStateStatus[]) => act(async () => states.forEach((next) => change(next)));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const start = async () => {
  renderHook(() => useAppCheck());
  await wait(0);
};
const blocking = () => getAppCheckState().blocking;

const webOS = Platform.OS;
beforeEach(() => {
  vi.useFakeTimers();
  Platform.OS = 'ios';
  ask.mockReset();
  ask.mockResolvedValue('ok');
  vi.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: typeof change) => {
    change = listener;
    return { remove: () => {} };
  }) as never);
});
afterEach(() => {
  cleanup();
  resetAppCheck();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Platform.OS = webOS;
});

describe('when it asks', () => {
  it('at start, and on each return from the background', async () => {
    await start();
    expect(ask).toHaveBeenCalledTimes(1);
    await go('inactive', 'background', 'inactive', 'active');
    expect(ask).toHaveBeenCalledTimes(2);
    // Android goes straight from one to the other.
    await go('background', 'active');
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('not after Control Centre or a system dialog, and not on a timer', async () => {
    await start();
    await go('inactive', 'active');
    await wait(10 * MAINTENANCE_POLL_MS);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('again on first coming to the front, when started in the background', async () => {
    vi.spyOn(AppState, 'currentState', 'get').mockReturnValue('background');
    ask.mockResolvedValue('maintenance');
    await start();
    await wait(2 * MAINTENANCE_POLL_MS);
    expect(ask).toHaveBeenCalledTimes(1);
    await go('active');
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('on the web by its own timing (web-schedule.test.ts): the 30 seconds never run beside it', async () => {
    Platform.OS = 'web';
    ask.mockResolvedValue('maintenance');
    await start();
    expect(blocking()).toBe('maintenance');
    await wait(MAINTENANCE_POLL_MS + 5_000);
    expect(ask).toHaveBeenCalledTimes(1);
    await wait(60_000);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('on the web nothing goes on asking after it unmounts', async () => {
    Platform.OS = 'web';
    await start();
    cleanup();
    await wait(60 * 60_000);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe('maintenance', () => {
  beforeEach(async () => {
    ask.mockResolvedValue('maintenance');
    await start();
    expect(blocking()).toBe('maintenance');
  });

  it('asks every 30 seconds and clears by itself, then stops asking', async () => {
    await wait(MAINTENANCE_POLL_MS);
    expect(ask).toHaveBeenCalledTimes(2);
    ask.mockResolvedValue('ok');
    await wait(MAINTENANCE_POLL_MS);
    expect(blocking()).toBeNull();
    await wait(5 * MAINTENANCE_POLL_MS);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('a failed check keeps the screen, and it goes on asking', async () => {
    ask.mockResolvedValue(null);
    await wait(2 * MAINTENANCE_POLL_MS);
    expect(blocking()).toBe('maintenance');
    ask.mockResolvedValue('ok');
    await wait(MAINTENANCE_POLL_MS);
    expect(blocking()).toBeNull();
  });

  it('does not ask from the background; asks at once on return', async () => {
    await go('inactive', 'background');
    await wait(5 * MAINTENANCE_POLL_MS);
    expect(ask).toHaveBeenCalledTimes(1);
    ask.mockResolvedValue('ok');
    await go('active');
    expect(blocking()).toBeNull();
  });
});

describe('answers out of order', () => {
  it('a newer check gives up the older, whose late answer is dropped', async () => {
    let late: (verdict: Verdict) => void = () => {};
    ask.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    await start();
    const first = ask.mock.calls[0][0];
    await act(() => runAppCheck());
    expect(first.aborted).toBe(true);
    await act(async () => late('maintenance'));
    expect(blocking()).toBeNull();
  });
});
