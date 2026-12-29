// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MARKERS, markersIn } from '../../tests/fixtures/sentry-markers';
import BEFORE from '../../tests/fixtures/web-sent.json';
import { ENVIRONMENTS, type ReportingConfig } from './config';
import { MAX_REPORTS } from './limits';
import { reportCaught, setReporter } from './report';
import { MAX_EXCEPTIONS } from './scrub';
import { RETRY_PAUSE_MS, startWebReporting, type Capture } from './web-reporter';

/**
 * The shipped code end to end: the real listeners, the real Sentry client,
 * scrub and transport. Only `fetch` is replaced, and the assertions read the
 * bytes it was given (#468, W1 to W3 and W5).
 */
const CONFIG: ReportingConfig = {
  dsn: 'https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42',
  environment: 'staging',
  release: 'ansari-web@4.0.0+0123456789ab',
};
const BUNDLE = 'https://app.example/_expo/static/js/web/index-0123456789abcdef.js';

const fetchSpy = vi.fn((_url: string, _init: { body: string | Uint8Array }) =>
  Promise.resolve(new Response('{}', { status: 200 })),
);
const added: [string, EventListenerOrEventListenerObject][] = [];

const bodies = () =>
  fetchSpy.mock.calls.map(([, init]) =>
    typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body),
  );
const events = () => bodies().map((body) => JSON.parse(body.trim().split('\n')[2]) as Record<string, unknown>);
const arrived = (count: number) => vi.waitFor(() => expect(bodies()).toHaveLength(count));
/** Long enough for a second, wrong report to have arrived too. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

let place = 0;
/** An error thrown from a different line each time, so that the limits do not hold it back. */
function failure(message: string, name = 'TypeError', extra: object = {}): Error {
  const error = new Error(message);
  error.name = name;
  place += 1;
  error.stack = `${name}: ${message}\n    at run (${BUNDLE}:${place}:480)`;
  return Object.assign(error, extra);
}

const throwIt = (error: unknown) => window.dispatchEvent(new ErrorEvent('error', { error, message: String(error) }));
const rejectWith = (reason: unknown) =>
  window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));

/**
 * A scrub after which the SDK's own pipeline fails with this error, past
 * `beforeSend`, while it adds its `sdk` block: the first read is the gate's
 * copy or the SDK's, and a later one throws. A new error each time: the SDK
 * reports the same object only once.
 */
const failsAfterBeforeSend = (make: () => Error) => ({
  scrubEvent: () => {
    let reads = 0;
    return Object.defineProperty({ exception: { values: [{ type: 'Error' }] } }, 'sdk', {
      enumerable: true,
      get() {
        reads += 1;
        if (reads > 1) throw make();
        return undefined;
      },
    });
  },
});

/** Runs with parts of the shipped modules replaced, and puts them back. */
async function withMocks(
  mocks: Record<string, object>,
  run: (start: typeof startWebReporting) => Promise<void>,
): Promise<void> {
  vi.resetModules();
  for (const [path, replaced] of Object.entries(mocks)) {
    vi.doMock(path, async (original) => ({ ...(await original<object>()), ...replaced }));
  }
  try {
    await run((await import('./web-reporter')).startWebReporting);
  } finally {
    for (const path of Object.keys(mocks)) vi.doUnmock(path);
    vi.resetModules();
  }
}

// The first import of the SDK can take longer than a test waits for an event,
// which would then arrive in the next test.
beforeAll(async () => {
  await import('./web-client');
}, 30_000);

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy);
  fetchSpy.mockClear();
  window.history.replaceState(null, '', '/');
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      added.push([type, listener]);
      add(type, listener, options);
    },
  );
});

afterEach(() => {
  for (const [type, listener] of added.splice(0)) window.removeEventListener(type, listener);
  setReporter(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('starting', () => {
  it('does not throw into the app when the setup fails', () => {
    const add = vi.spyOn(window, 'addEventListener').mockImplementation(() => {
      throw new Error('refused');
    });
    expect(() => startWebReporting(window, CONFIG)).not.toThrow();
    expect(add).toHaveBeenCalled();
  });
});

describe('the three failures', () => {
  it('each arrive once, with frames, how they were caught, and the labels', async () => {
    startWebReporting(window, CONFIG);
    window.history.replaceState(null, '', `/share/${MARKERS.shareId}`);
    throwIt(failure('one', 'TypeError', { status: 503 }));
    rejectWith(failure('two', 'RangeError'));
    reportCaught(failure('three', 'ChatStreamError', { code: 'INVALID_TOKEN' }));
    await arrived(3);
    await settle();

    const seen = events().map((event) => {
      const [exception] = (event.exception as { values: Record<string, unknown>[] }).values;
      const { frames } = exception.stacktrace as { frames: Record<string, unknown>[] };
      expect(exception).not.toHaveProperty('value');
      return [exception.type, (event.tags as Record<string, unknown>).error_code, exception.mechanism, frames.length, frames[0].filename];
    });
    const file = 'app:///_expo/static/js/web/index-0123456789abcdef.js';
    expect(seen).toEqual([
      ['TypeError', '503', { type: 'onerror', handled: false }, 1, file],
      ['RangeError', undefined, { type: 'onunhandledrejection', handled: false }, 1, file],
      ['ChatStreamError', 'INVALID_TOKEN', { type: 'react_error_boundary', handled: true }, 1, file],
    ]);
    for (const event of events()) {
      expect(event).toMatchObject({ environment: 'staging', release: CONFIG.release, tags: { route: '/share/[id]' } });
    }
  });

  it.each(ENVIRONMENTS)('carry the environment %s', async (environment) => {
    startWebReporting(window, { ...CONFIG, environment });
    throwIt(failure('labelled'));
    await arrived(1);
    expect(events()[0].environment).toBe(environment);
  });

  it('failures sent together keep the frames of their causes', async () => {
    startWebReporting(window, CONFIG);
    throwIt(failure('outer one', 'TypeError', { cause: failure('inner one', 'RangeError') }));
    throwIt(failure('outer two', 'TypeError', { cause: failure('inner two', 'RangeError') }));
    await arrived(2);
    for (const event of events()) {
      const { values } = event.exception as { values: { stacktrace?: { frames: unknown[] } }[] };
      expect(values.map((value) => value.stacktrace?.frames.length)).toEqual([1, 1]);
    }
  });

  it('an error with a cause keeps how it was caught, and the cause has none', async () => {
    startWebReporting(window, CONFIG);
    throwIt(failure('outer', 'TypeError', { cause: failure('inner', 'RangeError') }));
    await arrived(1);
    const { values } = events()[0].exception as { values: Record<string, unknown>[] };
    expect(values.map(({ type, mechanism }) => [type, mechanism])).toEqual([
      ['RangeError', undefined],
      ['TypeError', { type: 'onerror', handled: false }],
    ]);
  });

  it('those before the SDK arrives are kept, with their own time and route', async () => {
    const now = vi.spyOn(Date, 'now');
    let deliver = () => {};
    const load = () =>
      new Promise<typeof import('./web-client')>((resolve) => {
        deliver = () => void import('./web-client').then(resolve);
      });
    startWebReporting(window, CONFIG, load);
    now.mockReturnValue(1_790_000_000_000);
    window.history.replaceState(null, '', '/about');
    throwIt(failure('early'));
    now.mockReturnValue(1_790_000_900_000);
    window.history.replaceState(null, '', '/terms');
    expect(bodies()).toEqual([]);
    deliver();
    await arrived(1);
    expect(events()[0]).toMatchObject({ timestamp: 1_790_000_000, tags: { route: '/about' } });
  });

  it('an error the browser hides, and an empty rejection, are not reported', async () => {
    startWebReporting(window, CONFIG);
    window.dispatchEvent(new ErrorEvent('error', { message: 'Script error.' }));
    rejectWith(undefined);
    await settle();
    expect(bodies()).toEqual([]);
  });

  it.each([['text'], [42], [{ some: 'object' }]])('a rejection with %j is reported', async (reason) => {
    startWebReporting(window, CONFIG);
    rejectWith(reason);
    await arrived(1);
    expect((events()[0].exception as { values: unknown[] }).values).toHaveLength(1);
  });
});

describe('what is sent', () => {
  const all = Object.values(MARKERS).join(' ');

  function plantEverywhere() {
    window.history.replaceState(null, '', `/auth/apple/?code=${MARKERS.appleCode}&t=${MARKERS.resetToken}`);
    console.warn(all);
    void fetch(`https://api.example/${MARKERS.shareId}`, { headers: { Authorization: MARKERS.authorization } } as never);
    fetchSpy.mockClear();
    const cause = failure(all, all, { code: MARKERS.appleCode });
    const error = failure(all, all, { code: MARKERS.shareId, cause, response: all });
    // A message with a line that looks like a frame, then a frame at the page's address.
    error.message = `${all}\n    at ${MARKERS.nonce} (${BUNDLE}:7:7)`;
    error.stack = `Error: ${error.message}\n    at f (https://app.example/share/${MARKERS.shareId}:1:2)\n    at run (${BUNDLE}?t=${MARKERS.resetToken}:3:4)`;
    throwIt(error);
  }

  it('holds none of the markers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    startWebReporting(window, CONFIG);
    plantEverywhere();
    await arrived(1);
    expect(markersIn(bodies()[0])).toEqual([]);
    // Both errors are there, and the real frames of the thrown one.
    const { values } = events()[0].exception as { values: { stacktrace: { frames: object[] } }[] };
    expect(values).toHaveLength(2);
    expect(values[0].stacktrace.frames).toHaveLength(1);
    expect(values[1].stacktrace.frames).toMatchObject([{ function: 'run', lineno: 3 }, { function: 'f', filename: '<page>' }]);
  });

  it('the control: without the scrub, the same failure sends them', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await withMocks({ './scrub': { scrubEvent: (event: unknown) => event } }, async (start) => {
      start(window, CONFIG);
      plantEverywhere();
      await arrived(1);
      expect(markersIn(bodies()[0]).sort()).toEqual(Object.keys(MARKERS).sort());
    });
  });

  it('is one envelope with one event and only allowed fields', async () => {
    startWebReporting(window, CONFIG);
    throwIt(failure('one'));
    await arrived(1);
    const [header, item, event, ...rest] = bodies()[0].trim().split('\n').map((line) => JSON.parse(line) as object);
    expect(rest).toEqual([]);
    expect(Object.keys(header).sort()).toEqual(['event_id', 'sdk', 'sent_at']);
    expect(item).toEqual({ type: 'event' });
    expect(Object.keys(event).sort()).toEqual([
      'environment', 'event_id', 'exception', 'level', 'platform', 'release', 'sdk', 'tags', 'timestamp',
    ]);
    expect((event as { sdk: unknown }).sdk).toEqual({
      name: 'sentry.javascript.browser',
      version: '11.29.0',
      settings: { infer_ip: 'never' },
    });
  });

  it('is nothing when the scrub throws', async () => {
    const scrubEvent = () => {
      throw new Error(MARKERS.question);
    };
    await withMocks({ './scrub': { scrubEvent } }, async (start) => {
      start(window, CONFIG);
      throwIt(failure('one'));
      await settle();
      expect(bodies()).toEqual([]);
    });
  });

  describe("an error of the SDK's own pipeline, which skips beforeSend", () => {
    const scrub = failsAfterBeforeSend(() => new Error(MARKERS.question));

    it('is not sent', async () => {
      await withMocks({ './scrub': scrub }, async (start) => {
        start(window, CONFIG);
        throwIt(failure('one'));
        await settle();
        expect(bodies()).toEqual([]);
      });
    });

    it('the control: without the last gate it is, message and all', async () => {
      const open = { pass: (event: unknown) => event, guard: (transport: unknown) => transport };
      await withMocks({ './scrub': scrub, './transport': { createGate: () => open } }, async (start) => {
        start(window, CONFIG);
        throwIt(failure('one'));
        await arrived(1);
        expect(markersIn(bodies()[0])).toEqual(['question']);
      });
    });
  });
});

describe('the name of an error, in the bytes sent (#546)', () => {
  type Sent = { type: string }[];
  const exceptions = () => (events()[0].exception as { values: Sent }).values;

  /** As a browser makes one for a `play()` cut short: with no `stack` at all. */
  function domException(message: string, name: string): DOMException {
    const fields = { name, message, code: 20, [Symbol.toStringTag]: 'DOMException' };
    const error = Object.create(DOMException.prototype) as DOMException;
    for (const key of Reflect.ownKeys(fields)) {
      Object.defineProperty(error, key, { value: fields[key as keyof typeof fields] });
    }
    return error;
  }

  it.each(['AbortError', 'NotAllowedError'])('a DOMException without a stack is an %s, with no message', async (name) => {
    const error = domException(MARKERS.question, name);
    expect('stack' in error).toBe(false);
    startWebReporting(window, CONFIG);
    rejectWith(error);
    await arrived(1);
    expect(exceptions()).toEqual([{ type: name, mechanism: { type: 'onunhandledrejection', handled: false } }]);
    expect(markersIn(bodies()[0])).toEqual([]);
  });

  const LEAK = /marker|app\.example/i;
  const code = () => (events()[0].tags as Record<string, unknown>).error_code;
  const types = () => exceptions().map(({ type }) => type);

  // The SDK calls each of these thrown errors `Error`, so the name comes from
  // the pairing of the last exception with the thrown error.
  describe('goes to the thrown error, the last one', () => {
    const chain = (names: string[]): Error | undefined =>
      names.reduceRight<Error | undefined>((cause, name) => failure('x', name, { cause, code: `CODE_${name.toUpperCase()}` }), undefined);

    it('when it lists other errors, and has a cause', async () => {
      const errors = [failure('x', 'RangeError', { cause: failure('x', 'URIError') }), failure('x', 'SyntaxError')];
      startWebReporting(window, CONFIG);
      rejectWith(Object.assign(domException('x', 'AbortError'), { errors, cause: failure('x', 'TypeError') }));
      await arrived(1);
      expect(types()).toEqual(['SyntaxError', 'URIError', 'RangeError', 'TypeError', 'AbortError']);
    });

    it('when an AggregateError lists more than fit', async () => {
      const errors = Array.from({ length: 9 }, () => failure('x', 'RangeError'));
      startWebReporting(window, CONFIG);
      rejectWith(new AggregateError(errors, 'x'));
      await arrived(1);
      expect(types()).toEqual(['RangeError', 'RangeError', 'RangeError', 'RangeError', 'AggregateError']);
    });

    it('when the chain is longer than fits, each cause keeps its own name, and the nearest code is sent', async () => {
      const names = ['TypeError', 'RangeError', 'SyntaxError', 'URIError', 'EvalError', 'ReferenceError', 'DataError', 'TimeoutError'];
      expect(names.length).toBeGreaterThan(MAX_EXCEPTIONS);
      startWebReporting(window, CONFIG);
      rejectWith(Object.assign(domException('x', 'AbortError'), { cause: chain(names) }));
      await arrived(1);
      expect(types()).toEqual(['URIError', 'SyntaxError', 'RangeError', 'TypeError', 'AbortError']);
      expect(code()).toBe('CODE_TYPEERROR');
    });
  });

  it.each<[string, unknown, string, string | undefined]>([
    ['a listed name and a code', { name: 'AbortError', code: 'USER_GONE' }, 'AbortError', 'USER_GONE'],
    ['a listed name and a status', { name: 'AbortError', status: 401 }, 'AbortError', '401'],
    ['a code that is a secret', { name: 'AbortError', code: MARKERS.appleCode }, 'AbortError', undefined],
    ['a name that is a secret', { name: MARKERS.email, code: 'USER_GONE' }, 'Error', 'USER_GONE'],
    ['text', MARKERS.question, 'Error', undefined],
  ])('something thrown that is not an error, with %s, leaves nothing else', async (_label, thrown, type, expected) => {
    const reason = typeof thrown === 'object' ? { ...thrown, message: MARKERS.question, [MARKERS.nonce]: MARKERS.answer } : thrown;
    startWebReporting(window, CONFIG);
    rejectWith(reason);
    await arrived(1);
    expect(exceptions()).toEqual([{ type, mechanism: { type: 'onunhandledrejection', handled: false } }]);
    expect(code()).toBe(expected);
    expect(Object.keys(events()[0]).sort()).toEqual([
      'environment', 'event_id', 'exception', 'level', 'platform', 'release', 'sdk', 'tags', 'timestamp',
    ]);
    expect(markersIn(bodies()[0])).toEqual([]);
  });

  describe.each([
    ['an email', MARKERS.email],
    ['a URL', 'https://app.example/share/1'],
    ['a token', MARKERS.resetToken],
    ['a name with a newline', 'AbortError\nmarker'],
    ['text on the shape of a class name', 'MarkerQuestionError'],
  ])('%s as a name', (_label, name) => {
    const hostile = (extra: object = {}) => Object.assign(new Error('x'), { name }, extra);

    it.each([
      ['an error', () => hostile()],
      ['a DOMException without a stack', () => domException('x', name)],
      ['a plain object', () => ({ name })],
    ])('is `Error` for %s', async (_kind, make) => {
      startWebReporting(window, CONFIG);
      rejectWith(make());
      await arrived(1);
      expect(exceptions().map(({ type }) => type)).toEqual(['Error']);
      expect(bodies()[0]).not.toMatch(LEAK);
    });

    it('is `Error` for each cause', async () => {
      startWebReporting(window, CONFIG);
      rejectWith(new TypeError('x', { cause: hostile({ cause: hostile() }) }));
      await arrived(1);
      expect(exceptions().map(({ type }) => type)).toEqual(['Error', 'Error', 'TypeError']);
      expect(bodies()[0]).not.toMatch(LEAK);
    });

    it('the control: without the rule, each place carries it', async () => {
      await withMocks({ './fields': { safeName: (value: unknown) => value } }, async (start) => {
        start(window, CONFIG);
        rejectWith(hostile({ cause: hostile({ cause: hostile() }) }));
        await arrived(1);
        expect(exceptions().map(({ type }) => type)).toEqual([name, name, name]);
      });
    });

    const scrub = failsAfterBeforeSend(() => hostile());

    it("is not sent when the SDK's own pipeline fails with it", async () => {
      await withMocks({ './scrub': scrub }, async (start) => {
        start(window, CONFIG);
        throwIt(failure('one'));
        await settle();
        expect(bodies()).toEqual([]);
      });
    });

    it('the control: without the last gate, that one is sent', async () => {
      const open = { pass: (event: unknown) => event, guard: (transport: unknown) => transport };
      await withMocks({ './scrub': scrub, './transport': { createGate: () => open } }, async (start) => {
        start(window, CONFIG);
        throwIt(failure('one'));
        await arrived(1);
        expect(bodies()[0]).toMatch(LEAK);
      });
    });
  });
});

describe('the bytes sent, against those recorded before the phones shared the scrub (#534, P13)', () => {
  /** Always at the same place, so that the bytes are the same in every run. */
  const at = (line: number, name: string, extra: object = {}) =>
    Object.assign(new Error('x'), { name, stack: `${name}: x\n    at run (${BUNDLE}:${line}:480)` }, extra);

  const FAILURES: Record<string, () => unknown> = {
    'a listed name and a code': () => throwIt(at(1, 'TypeError', { code: 'INVALID_TOKEN' })),
    'a rejection with a status': () => rejectWith(at(2, 'ApiError', { status: 503 })),
    'an ErrorBoundary error': () => reportCaught(at(3, 'ChatStreamError')),
    'a listed cause with a code': () => throwIt(at(4, 'TypeError', { cause: at(5, 'RangeError', { code: 'INNER_CODE' }) })),
    'a minified React error': () => {
      const message = 'Minified React error #418; visit https://react.dev/errors/418';
      throwIt(at(6, 'Error', { message, stack: `Error: ${message}\n    at run (${BUNDLE}:6:480)` }));
    },
    'text thrown': () => rejectWith('text'),
    "a frame at the page's address": () =>
      throwIt(at(7, 'TypeError', { stack: 'TypeError: x\n    at f (https://app.example/share/1:1:2)' })),
    'an unlisted name': () => throwIt(at(8, 'MarkerError', { code: 'INVALID_TOKEN' })),
    'an unlisted cause with a code': () => throwIt(at(9, 'TypeError', { cause: at(10, 'MarkerError', { code: 'INNER_CODE' }) })),
    'an object thrown with an unlisted name': () => rejectWith({ name: 'MarkerError', code: 'USER_GONE' }),
    // The SDK does not follow a cause that is no Error, so the listed error
    // stands where that cause would.
    'two unlisted names at one place': () =>
      throwIt(at(11, 'TypeError', { cause: { name: 'OneMarkerError', code: 'NOT_ITS_CODE' }, errors: [at(12, 'OtherMarkerError')] })),
  };
  /**
   * All that may differ from what `develop` sent: the exception's value is
   * gone, and `tags` has the code of the error and the mark of a name that was
   * withheld. The recorded bytes themselves are never recorded again.
   */
  const CHANGED: Record<string, { value: string; tags: Record<string, string> }> = {
    'a listed name and a code': { value: 'INVALID_TOKEN', tags: { error_code: 'INVALID_TOKEN' } },
    'a rejection with a status': { value: '503', tags: { error_code: '503' } },
    'a listed cause with a code': { value: 'INNER_CODE', tags: { error_code: 'INNER_CODE' } },
    'a minified React error': { value: 'React #418', tags: { error_code: 'React #418' } },
    'an unlisted name': { value: 'INVALID_TOKEN', tags: { error_code: 'INVALID_TOKEN', name_withheld: 'true' } },
    'an unlisted cause with a code': { value: 'INNER_CODE', tags: { error_code: 'INNER_CODE', name_withheld: 'true' } },
    'an object thrown with an unlisted name': { value: 'USER_GONE', tags: { error_code: 'USER_GONE', name_withheld: 'true' } },
    // The value was the code of an error that the exception was not.
    'two unlisted names at one place': { value: 'NOT_ITS_CODE', tags: { name_withheld: 'true' } },
  };
  const once = (text: string, before: string, after: string) => {
    expect(text.split(before)).toHaveLength(2);
    return text.replace(before, after);
  };
  const fixed = (body: string) =>
    body.replace(/"event_id":"[0-9a-f]{32}"/g, '"event_id":"<id>"').replace(/"sent_at":"[^"]+"/, '"sent_at":"<time>"');

  it.each(Object.keys(FAILURES))('%s', async (label) => {
    vi.spyOn(Date, 'now').mockReturnValue(1_790_000_000_000);
    startWebReporting(window, CONFIG);
    FAILURES[label]();
    await arrived(1);
    let expected = BEFORE[label as keyof typeof BEFORE];
    const changed = CHANGED[label];
    if (changed) expected = once(expected, `,"value":${JSON.stringify(changed.value)}`, '');
    if (changed) expected = once(expected, '"tags":{"route":"/"}', `"tags":${JSON.stringify({ route: '/', ...changed.tags })}`);
    expect(fixed(bodies()[0])).toBe(expected);
  });
});

describe('without a configuration', () => {
  it('nothing listens, loads or is sent', async () => {
    const load = vi.fn();
    startWebReporting(window, null, load);
    expect(added).toEqual([]);
    // Vitest fails a run on an error event that nobody listens for.
    window.addEventListener('error', () => {});
    throwIt(failure('one'));
    rejectWith(failure('two'));
    reportCaught(failure('three'));
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(bodies()).toEqual([]);
  });
});

describe('loading the SDK', () => {
  const client = (capture: Capture) => Promise.resolve({ createCapture: () => capture });
  /** The clock of the pause between two tries, moved by hand. */
  function pauseClock() {
    let now = 5_000;
    vi.spyOn(window.performance, 'now').mockImplementation(() => now);
    return (ms: number) => void (now += ms);
  }

  it('waits for an idle moment, where the browser can tell', async () => {
    let idle = () => {};
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      idle = callback;
      return 1;
    });
    const load = vi.fn(() => client(() => {}));
    startWebReporting(window, CONFIG, load);
    await settle();
    expect(load).not.toHaveBeenCalled();
    idle();
    idle();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('uses a timer where it cannot', () => {
    vi.useFakeTimers();
    try {
      expect('requestIdleCallback' in window).toBe(false);
      const load = vi.fn(() => client(() => {}));
      startWebReporting(window, CONFIG, load);
      expect(load).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2_000);
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the page to have loaded', () => {
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
    const idle = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    startWebReporting(window, CONFIG, () => client(() => {}));
    expect(idle).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('load'));
    expect(idle).toHaveBeenCalledTimes(1);
  });

  it('tries again at a failure after the pause, and then sends what was kept', async () => {
    const pass = pauseClock();
    const captured: unknown[] = [];
    const load = vi
      .fn(() => client((one) => captured.push((one.error as Error).message)))
      .mockImplementationOnce(() => Promise.reject(new Error('offline')));
    startWebReporting(window, CONFIG, load);
    throwIt(failure('first'));
    await settle();
    expect(captured).toEqual([]);
    pass(RETRY_PAUSE_MS);
    throwIt(failure('second'));
    await vi.waitFor(() => expect(captured).toEqual(['first', 'second']));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a repeat', 1, (kept: Error[]) => kept[0]],
    ['one over the limit of the page', MAX_REPORTS, () => failure('over')],
  ])('%s, itself not reported, also tries again', async (_label, count, refused) => {
    const pass = pauseClock();
    const captured: unknown[] = [];
    let refuse = (_reason: Error) => {};
    const load = vi
      .fn(() => client((one) => captured.push((one.error as Error).message)))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (refuse = reject)));
    startWebReporting(window, CONFIG, load);
    const kept = Array.from({ length: count }, (_, index) => failure(String(index)));
    kept.forEach(throwIt);
    // While the SDK is loading, a refused failure does not ask for it again.
    const next = refused(kept);
    throwIt(next);
    expect(load).toHaveBeenCalledTimes(1);
    refuse(new Error('offline'));
    await settle();
    expect(captured).toEqual([]);

    // A burst inside the pause asks for nothing, and one after it asks once.
    pass(RETRY_PAUSE_MS - 1);
    for (let i = 0; i < 50; i += 1) throwIt(next);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    pass(1);
    for (let i = 0; i < 50; i += 1) throwIt(next);
    await vi.waitFor(() => expect(captured).toEqual(kept.map(({ message }) => message)));
    expect(load).toHaveBeenCalledTimes(2);
    throwIt(next);
    await settle();
    expect(captured).toHaveLength(count);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('asks once for each pause while the download keeps failing', async () => {
    const pass = pauseClock();
    const load = vi.fn(() => Promise.reject(new Error('offline')));
    startWebReporting(window, CONFIG, load);
    const loop = failure('loop');
    for (let tries = 1; tries <= 4; tries += 1) {
      for (let i = 0; i < 10; i += 1) {
        throwIt(loop);
        await Promise.resolve();
      }
      await settle();
      expect(load).toHaveBeenCalledTimes(tries);
      pass(RETRY_PAUSE_MS);
    }
  });

  it('does not hold back the first failure when the idle download failed', async () => {
    pauseClock();
    let idle = () => {};
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => (idle = callback));
    const captured: unknown[] = [];
    const load = vi
      .fn(() => client((one) => captured.push((one.error as Error).message)))
      .mockImplementationOnce(() => Promise.reject(new Error('offline')));
    startWebReporting(window, CONFIG, load);
    idle();
    await settle();
    throwIt(failure('first'));
    await vi.waitFor(() => expect(captured).toEqual(['first']));
  });

  it('a loop before the SDK arrives does not crowd out another failure', async () => {
    const captured: unknown[] = [];
    startWebReporting(window, CONFIG, () => client((one) => captured.push((one.error as Error).message)));
    const loop = failure('loop');
    for (let i = 0; i < 100; i += 1) throwIt(loop);
    throwIt(failure('other'));
    await vi.waitFor(() => expect(captured).toEqual(['loop', 'other']));
  });
});
