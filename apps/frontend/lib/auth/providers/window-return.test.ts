// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NEVER_LEFT_MS, RETURN_SETTLE_MS, WAIT_LIMIT_MS, watchReturn } from './window-return';

/** When waiting for a provider's window is over (#532). */
let focused: boolean;
let visibility: 'visible' | 'hidden';
const onEnd = vi.fn();
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  focused = true;
  visibility = 'visible';
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  stop = watchReturn(onEnd);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  onEnd.mockReset();
});

const show = (next: 'visible' | 'hidden') => {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('watchReturn', () => {
  it('a window opened and closed: ends once focus has been back for a second, not before', () => {
    focused = false;
    vi.advanceTimersByTime(10_000);
    expect(onEnd).not.toHaveBeenCalled();
    focused = true;
    vi.advanceTimersByTime(RETURN_SETTLE_MS - 200);
    expect(onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(onEnd.mock.calls).toEqual([['returned']]);
  });

  it('a phone tab: hidden, then visible again', () => {
    show('hidden');
    vi.advanceTimersByTime(10_000);
    expect(onEnd).not.toHaveBeenCalled();
    show('visible');
    vi.advanceTimersByTime(RETURN_SETTLE_MS + 400);
    expect(onEnd.mock.calls).toEqual([['returned']]);
  });

  it('Safari on an iPhone: visible again but without focus until touched', () => {
    focused = false;
    show('hidden');
    vi.advanceTimersByTime(10_000);
    show('visible');
    vi.advanceTimersByTime(RETURN_SETTLE_MS + 400);
    expect(onEnd.mock.calls).toEqual([['returned']]);
  });

  it('a page already hidden when the wait starts, back without focus and with no event', () => {
    stop();
    focused = false;
    visibility = 'hidden';
    stop = watchReturn(onEnd);
    vi.setSystemTime(Date.now() + 30_000);
    visibility = 'visible';
    vi.advanceTimersByTime(RETURN_SETTLE_MS + 400);
    expect(onEnd.mock.calls).toEqual([['returned']]);
  });

  it('a phone that pauses timers before the first tick still knows the page was left', () => {
    show('hidden');
    vi.setSystemTime(Date.now() + 30_000);
    show('visible');
    vi.advanceTimersByTime(RETURN_SETTLE_MS + 400);
    expect(onEnd.mock.calls).toEqual([['returned']]);
  });

  it('timers paused with no event at all count as having left', () => {
    vi.setSystemTime(Date.now() + 30_000);
    vi.advanceTimersByTime(RETURN_SETTLE_MS + 400);
    expect(onEnd.mock.calls).toEqual([['returned']]);
  });

  it('focus back for a moment and lost again: the second starts over', () => {
    focused = false;
    vi.advanceTimersByTime(3000);
    focused = true;
    vi.advanceTimersByTime(600);
    focused = false;
    vi.advanceTimersByTime(3000);
    focused = true;
    vi.advanceTimersByTime(600);
    expect(onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(800);
    expect(onEnd.mock.calls).toEqual([['returned']]);
  });

  it('a blocked window: the page was never left', () => {
    vi.advanceTimersByTime(NEVER_LEFT_MS - 200);
    expect(onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(onEnd.mock.calls).toEqual([['not-opened']]);
  });

  it('no signal at all: ends at the limit', () => {
    focused = false;
    vi.advanceTimersByTime(WAIT_LIMIT_MS - 200);
    expect(onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(onEnd.mock.calls).toEqual([['limit']]);
  });

  it('back after the limit passed with timers paused: ends at once', () => {
    show('hidden');
    vi.setSystemTime(Date.now() + WAIT_LIMIT_MS);
    show('visible');
    expect(onEnd.mock.calls).toEqual([['limit']]);
  });

  it('ends once only, and never after it is stopped', () => {
    vi.advanceTimersByTime(WAIT_LIMIT_MS * 2);
    expect(onEnd).toHaveBeenCalledTimes(1);
    onEnd.mockReset();
    const other = watchReturn(onEnd);
    other();
    show('hidden');
    vi.advanceTimersByTime(WAIT_LIMIT_MS * 2);
    expect(onEnd).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
