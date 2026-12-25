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
import { startWebAsking } from './web-schedule';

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
    await wait(300 * S - 1);
    expect(asks()).toBe(0);
    await wait(1);
    expect(asks()).toBe(1);
    await wait(300 * S);
    expect(asks()).toBe(1);
  });

  it('asks nothing while hidden, and at once when shown again', async () => {
    await start();
    asks();
    await show(false);
    await wait(3600 * S);
    expect(asks()).toBe(0);
    await show(true);
    expect(asks()).toBe(1);
  });

  it('loaded in the background, waits until it is shown', async () => {
    hidden = true;
    await start();
    await wait(3600 * S);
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
    await wait(300 * S);
    expect(asks()).toBe(1);
  });

  it('a clock set back does not hold asks up', async () => {
    await start();
    asks();
    vi.setSystemTime(Date.now() - 24 * 3600 * S);
    await show(true);
    expect(asks()).toBe(1);
  });
});

describe('under the maintenance screen', () => {
  it.each([
    [0, 60 * S],
    [0.999999, 90 * S],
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
    await wait(60 * S);
    expect(asks()).toBe(1);
    await wait(74 * S);
    expect(asks()).toBe(0);
    await wait(1 * S);
    expect(asks()).toBe(1);
  });

  it('takes the place of the 5 minutes, and gives it back once it clears', async () => {
    await start('maintenance');
    asks();
    ask.mockResolvedValue('ok');
    await wait(60 * S);
    expect(asks()).toBe(1);
    expect(getAppCheckState().blocking).toBeNull();
    await wait(299 * S);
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
    await wait(60 * S);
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
    await wait(3600 * S);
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
  await wait(300 * S);
  expect(asks()).toBe(1);
});
