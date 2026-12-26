// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Verdict } from '@/lib/app-check/check';

/**
 * When a browser tab asks (#419). Only the request is mocked: the store and
 * react-native-web's `AppState`, which reads the document, are the real ones.
 */
const ask = vi.hoisted(() => vi.fn<(signal: AbortSignal) => Promise<Verdict | null>>());
vi.mock('@/hooks/useSidebarDrawer', () => ({ settleSidebarDrawer: () => {} }));
vi.mock('@/lib/toast', () => ({ clearToasts: () => {} }));
vi.mock('@/lib/app-check/check', () => ({ askAppCheck: ask }));

import { getAppCheckState, resetAppCheck, runAppCheck } from './state';
import { startWebAsking, WEB_GAP_MS, WEB_INTERVAL_MS, WEB_MAINTENANCE_SPREAD_MS } from './web-schedule';

const S = 1_000;
let hidden = false;
let stop = () => {};
const show = (visible: boolean) => {
  hidden = !visible;
  document.dispatchEvent(new Event('visibilitychange'));
  return vi.advanceTimersByTimeAsync(0);
};
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const start = async (verdict: Verdict | null = 'ok') => {
  ask.mockResolvedValue(verdict);
  stop = startWebAsking();
  await wait(0);
};
/** How many asks since the last time this was read. */
const asks = () => ask.mock.calls.splice(0).length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
  vi.spyOn(Math, 'random').mockReturnValue(0);
  hidden = false;
  ask.mockReset();
});
afterEach(() => {
  stop();
  resetAppCheck();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('while the app is up', () => {
  it('asks at load, then every 5 minutes', async () => {
    await start();
    expect(asks()).toBe(1);
    await wait(WEB_INTERVAL_MS - 1);
    expect(asks()).toBe(0);
    await wait(1);
    expect(asks()).toBe(1);
    await wait(WEB_INTERVAL_MS);
    expect(asks()).toBe(1);
  });

  it('asks nothing while hidden, and at once when shown again', async () => {
    await start();
    asks();
    await show(false);
    await wait(60 * 60 * S);
    expect(asks()).toBe(0);
    await show(true);
    expect(asks()).toBe(1);
  });

  it('loaded in the background, waits until it is shown', async () => {
    hidden = true;
    await start();
    await wait(60 * 60 * S);
    expect(asks()).toBe(0);
    await show(true);
    expect(asks()).toBe(1);
  });

  it('load and being shown together are one ask, and the next one still comes', async () => {
    await start();
    await show(true);
    await wait(30 * S);
    await show(false);
    await show(true);
    expect(asks()).toBe(1);
    await wait(WEB_INTERVAL_MS);
    expect(asks()).toBe(1);
  });

  it('a clock set back does not hold asks up', async () => {
    await start();
    asks();
    vi.setSystemTime(Date.now() - 24 * 60 * 60 * S);
    await show(true);
    expect(asks()).toBe(1);
  });
});

describe('under the maintenance screen', () => {
  it.each([
    [0, WEB_GAP_MS],
    [0.999999, WEB_GAP_MS + WEB_MAINTENANCE_SPREAD_MS],
  ])('random %d: asks again after %d ms, not at 30 seconds', async (random, ms) => {
    vi.mocked(Math.random).mockReturnValue(random);
    await start('maintenance');
    expect(getAppCheckState().blocking).toBe('maintenance');
    asks();
    await wait(ms - 1 * S);
    expect(asks()).toBe(0);
    await wait(1 * S);
    expect(asks()).toBe(1);
  });

  it('draws the wait anew each time', async () => {
    await start('maintenance');
    asks();
    vi.mocked(Math.random).mockReturnValue(0.5);
    await wait(WEB_GAP_MS);
    expect(asks()).toBe(1);
    await wait(WEB_GAP_MS + WEB_MAINTENANCE_SPREAD_MS / 2 - 1 * S);
    expect(asks()).toBe(0);
    await wait(1 * S);
    expect(asks()).toBe(1);
  });

  it('takes the place of the 5 minutes, and gives it back once it clears', async () => {
    await start('maintenance');
    asks();
    ask.mockResolvedValue('ok');
    await wait(WEB_GAP_MS);
    expect(asks()).toBe(1);
    expect(getAppCheckState().blocking).toBeNull();
    await wait(WEB_INTERVAL_MS - 1 * S);
    expect(asks()).toBe(0);
    await wait(1 * S);
    expect(asks()).toBe(1);
  });

  it('"Try again" just before the timer: the timer\'s ask is held back, and the next one still comes', async () => {
    await start('maintenance');
    await wait(50 * S);
    asks();
    await runAppCheck();
    expect(asks()).toBe(1);
    await wait(10 * S);
    expect(asks()).toBe(0);
    await wait(WEB_GAP_MS);
    expect(asks()).toBe(1);
  });

  it('asks nothing while hidden, also when hidden during a request', async () => {
    let finish: (verdict: Verdict) => void = () => {};
    ask.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    stop = startWebAsking();
    await show(false);
    finish('maintenance');
    await wait(0);
    expect(getAppCheckState().blocking).toBe('maintenance');
    asks();
    await wait(60 * 60 * S);
    expect(asks()).toBe(0);
  });
});

it('a check that failed, as on a 429, is not repeated within a minute, and asking goes on', async () => {
  await start(null);
  asks();
  for (let i = 0; i < 5; i += 1) {
    await wait(10 * S);
    await show(false);
    await show(true);
  }
  expect(asks()).toBe(0);
  await wait(WEB_INTERVAL_MS);
  expect(asks()).toBe(1);
});

describe('a check that comes back without a verdict after 4 seconds', () => {
  const slow = (verdict: Verdict | null) =>
    ask.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(verdict), 4 * S)));
  const shownAgain = async () => {
    await show(false);
    await show(true);
  };

  it('the tab shown again: nothing until a minute after the refusal', async () => {
    slow(null);
    stop = startWebAsking();
    await wait(2 * S);
    await shownAgain();
    expect(asks()).toBe(1);
    await wait(WEB_GAP_MS + 2 * S - 1);
    // 63.999 seconds after it went out, 59.999 after it came back.
    await shownAgain();
    expect(asks()).toBe(0);
    await wait(1);
    await shownAgain();
    expect(asks()).toBe(1);
    await wait(4 * S);
  });

  it('"Try again" refused: the same', async () => {
    await start('maintenance');
    await wait(10 * S);
    asks();
    slow(null);
    void runAppCheck();
    await wait(WEB_GAP_MS + 4 * S - 1);
    expect(asks()).toBe(1);
    await shownAgain();
    expect(asks()).toBe(0);
    await wait(1);
    await shownAgain();
    expect(asks()).toBe(1);
    await wait(4 * S);
  });

  it('under the screen, the next ask is a minute after it, not two', async () => {
    await start('maintenance');
    asks();
    slow(null);
    await wait(WEB_GAP_MS);
    expect(asks()).toBe(1);
    await wait(WEB_GAP_MS + 4 * S - 1);
    expect(asks()).toBe(0);
    await wait(1);
    expect(asks()).toBe(1);
    await wait(4 * S);
  });

  it('one that answered counts from when it went out', async () => {
    slow('ok');
    stop = startWebAsking();
    await wait(WEB_GAP_MS - 1);
    asks();
    await shownAgain();
    expect(asks()).toBe(0);
    await wait(1);
    await shownAgain();
    expect(asks()).toBe(1);
    await wait(4 * S);
  });

  it('nothing is armed when it comes back after asking has stopped', async () => {
    slow(null);
    const end = startWebAsking();
    end();
    await wait(4 * S);
    expect(vi.getTimerCount()).toBe(0);
  });
});
