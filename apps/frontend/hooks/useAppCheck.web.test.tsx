// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Verdict } from '@/lib/app-check/check';

/** The web's version of the hook (#419). Its timing itself is tested in `web-schedule.test.ts`. */
const ask = vi.hoisted(() => vi.fn<(signal: AbortSignal) => Promise<Verdict | null>>());
vi.mock('@/hooks/useSidebarDrawer', () => ({ settleSidebarDrawer: () => {} }));
vi.mock('@/lib/toast', () => ({ clearToasts: () => {} }));
vi.mock('@/lib/app-check/check', () => ({ askAppCheck: ask }));

import { MAINTENANCE_POLL_MS } from './useAppCheck';
import { useAppCheck } from './useAppCheck.web';
import { getAppCheckState, resetAppCheck } from '@/lib/app-check/state';
import { WEB_GAP_MS, WEB_MAINTENANCE_SPREAD_MS } from '@/lib/app-check/web-schedule';

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const start = async () => {
  renderHook(() => useAppCheck());
  await wait(0);
};

beforeEach(() => {
  vi.useFakeTimers();
  ask.mockReset();
  ask.mockResolvedValue('ok');
});
afterEach(() => {
  cleanup();
  resetAppCheck();
  vi.useRealTimers();
});

it('asks by the web\'s own timing: the phones\' 30 seconds never run', async () => {
  ask.mockResolvedValue('maintenance');
  await start();
  expect(getAppCheckState().blocking).toBe('maintenance');
  await wait(MAINTENANCE_POLL_MS + 5_000);
  expect(ask).toHaveBeenCalledTimes(1);
  await wait(WEB_GAP_MS + WEB_MAINTENANCE_SPREAD_MS - MAINTENANCE_POLL_MS - 5_000);
  expect(ask).toHaveBeenCalledTimes(2);
});

it('nothing goes on asking after it unmounts', async () => {
  await start();
  cleanup();
  await wait(60 * 60_000);
  expect(ask).toHaveBeenCalledTimes(1);
});
