import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_REPORTS } from './limits';
import { FATAL_FLUSH_MS, startPhoneReporting, type PhoneFailure, type PhoneGlobal } from './phone-reporter';
import { reportCaught, setReporter } from './report';

const CONFIG = { dsn: 'https://abc@sentry.example/42', environment: 'staging' } as const;

let captured: PhoneFailure[];
let flush: () => Promise<unknown>;
let previous: ReturnType<typeof vi.fn>;
let handler: ((error: unknown, isFatal?: boolean) => void) | undefined;
let rejection: ((id: number, error: unknown) => void) | undefined;

const target = (): PhoneGlobal => ({
  ErrorUtils: {
    getGlobalHandler: () => previous as never,
    setGlobalHandler: (next) => void (handler = next),
  },
  HermesInternal: { enablePromiseRejectionTracker: (options) => void (rejection = options.onUnhandled) },
});
const load = () => ({
  createPhoneClient: () => ({ capture: (failure: PhoneFailure) => void captured.push(failure), flush: () => flush() }),
});
const start = (on = target()) => startPhoneReporting(() => CONFIG, load, on);

let place = 0;
const failure = () => {
  place += 1;
  return Object.assign(new Error('x'), { stack: `Error: x\n    at run (address at main.jsbundle:1:${place})` });
};

beforeEach(() => {
  vi.useFakeTimers();
  captured = [];
  previous = vi.fn();
  flush = () => Promise.resolve(true);
  handler = undefined;
  rejection = undefined;
});
afterEach(() => {
  vi.useRealTimers();
  setReporter(null);
});

describe('starting', () => {
  it('without a configuration nothing is loaded or listened to', () => {
    const never = vi.fn();
    startPhoneReporting(() => null, never, target());
    expect(never).not.toHaveBeenCalled();
    expect([handler, rejection]).toEqual([undefined, undefined]);
  });

  it('does not throw into the app when the SDK does not load', () => {
    const broken = () => {
      throw new Error('no native module');
    };
    expect(() => startPhoneReporting(() => CONFIG, broken, target())).not.toThrow();
    expect(handler).toBeUndefined();
    expect(() => reportCaught(failure())).not.toThrow();
  });

  it('does not throw into the app when the configuration cannot be read', () => {
    const never = vi.fn();
    const broken = () => {
      throw new Error('no update module');
    };
    expect(() => startPhoneReporting(broken, never, target())).not.toThrow();
    expect(never).not.toHaveBeenCalled();
    expect([handler, rejection]).toEqual([undefined, undefined]);
  });

  it('listens to nothing when the SDK was not started, so a fatal error closes the app at once', () => {
    startPhoneReporting(() => CONFIG, () => ({ createPhoneClient: () => null }), target());
    expect([handler, rejection]).toEqual([undefined, undefined]);
    reportCaught(failure());
    expect(captured).toEqual([]);
  });

  it('runs in an engine without either hook', () => {
    start({ HermesInternal: null });
    reportCaught(failure());
    expect(captured).toHaveLength(1);
  });
});

describe('the three failures', () => {
  it('are captured once each, with how they were caught and when', async () => {
    vi.setSystemTime(1_790_000_000_000);
    start();
    const errors = [failure(), failure(), failure()];
    handler?.(errors[0], true);
    rejection?.(1, errors[1]);
    reportCaught(errors[2]);
    expect(captured).toEqual([
      { error: errors[0], mechanism: { type: 'onerror', handled: false }, at: 1_790_000_000 },
      { error: errors[1], mechanism: { type: 'onunhandledrejection', handled: false }, at: 1_790_000_000 },
      { error: errors[2], mechanism: { type: 'react_error_boundary', handled: true }, at: 1_790_000_000 },
    ]);
  });

  it.each([undefined, null])('an empty one (%s) is not', (nothing) => {
    start();
    rejection?.(1, nothing);
    expect(captured).toEqual([]);
  });

  it('a failure while reporting stays inside', () => {
    startPhoneReporting(
      () => CONFIG,
      () => ({
        createPhoneClient: () => ({
          capture: () => {
            throw new Error('broken');
          },
          flush: () => Promise.resolve(),
        }),
      }),
      target(),
    );
    expect(() => rejection?.(1, failure())).not.toThrow();
    expect(() => handler?.(failure(), false)).not.toThrow();
    expect(previous).toHaveBeenCalledOnce();
  });
});

describe('the volume', () => {
  it('the same failure 100 times in a minute is one report, and one more after it', () => {
    start();
    const same = failure();
    for (let index = 0; index < 100; index += 1) rejection?.(index, same);
    expect(captured).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    rejection?.(100, same);
    expect(captured).toHaveLength(2);
  });

  it('30 different failures are 20 reports', () => {
    start();
    for (let index = 0; index < 30; index += 1) rejection?.(index, failure());
    expect(captured).toHaveLength(MAX_REPORTS);
  });
});

describe('the handler that was there before', () => {
  it('gets an error that is not fatal at once', () => {
    start();
    const error = failure();
    handler?.(error, false);
    expect(previous.mock.calls).toEqual([[error, false]]);
    expect(captured[0].mechanism).toEqual({ type: 'onerror', handled: true });
  });

  it('gets a fatal one after the report is stored, once', async () => {
    let stored = () => {};
    flush = () => new Promise<void>((resolve) => (stored = resolve));
    start();
    const error = failure();
    handler?.(error, true);
    await vi.advanceTimersByTimeAsync(100);
    expect(captured).toHaveLength(1);
    expect(previous).not.toHaveBeenCalled();
    stored();
    await vi.advanceTimersByTimeAsync(0);
    expect(previous.mock.calls).toEqual([[error, true]]);
    await vi.advanceTimersByTimeAsync(FATAL_FLUSH_MS);
    expect(previous).toHaveBeenCalledOnce();
  });

  it.each([
    ['never ends', () => new Promise(() => {})],
    ['fails', () => Promise.reject(new Error('gone'))],
    [
      'throws',
      () => {
        throw new Error('gone');
      },
    ],
  ])('gets it as well when storing %s', async (_label, broken) => {
    flush = broken as () => Promise<unknown>;
    start();
    handler?.(failure(), true);
    await vi.advanceTimersByTimeAsync(FATAL_FLUSH_MS);
    expect(previous).toHaveBeenCalledOnce();
  });

  it('a second fatal error while the app is closing is left alone', async () => {
    flush = () => new Promise(() => {});
    start();
    handler?.(failure(), true);
    handler?.(failure(), true);
    await vi.advanceTimersByTimeAsync(FATAL_FLUSH_MS);
    expect(captured).toHaveLength(1);
    expect(previous).toHaveBeenCalledOnce();
  });
});
