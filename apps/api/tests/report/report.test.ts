// The reporting module (#479): what a log line and an event carry, the mark,
// the floor, and what happens when sending fails. Sentry is never initialised
// in this file, so the service's own reporter runs here as it does with Sentry
// off. Markers are assembled at run time, so no source line holds one whole.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createReporter,
  diagnostic,
  errorShape,
  isBuiltHere,
  isReported,
  loggedValue,
  logLine,
  report,
  reportCondition,
  scrubbed,
} from '@/lib/report';
import { PLACES, uncaughtPlace } from '@/lib/report/places';

const MARKER = ['planted', 'marker', 'text'].join('-');
const WINDOW_MS = 60_000;

/** A driver-shaped failure: markers in its message, its cause and its own properties. */
function failure(code: unknown = 'XX000'): Error {
  const err = new Error(`Failed query: select 1\nparams: ${MARKER}`, { cause: new Error(`cause ${MARKER}`) });
  return Object.assign(err, { code, detail: `detail ${MARKER}`, where: MARKER });
}

type Sent = { where: string; error: Error; suppressed: number };

function recorder(windowMs?: number) {
  let now = 0;
  const sent: Sent[] = [];
  const reporter = createReporter({ windowMs, now: () => now, send: (event) => void sent.push(event) });
  return { ...reporter, sent, advance: (ms: number) => void (now += ms) };
}

let lines: unknown[][];
const text = () => JSON.stringify(lines);

beforeEach(() => {
  lines = [];
  for (const level of ['error', 'warn', 'info', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push([level, ...args]));
  }
});
afterEach(() => vi.restoreAllMocks());

describe('errorShape: the name and code, each only if it is a token', () => {
  it('gives the type name and the code found down the cause chain', () => {
    class DriverError extends Error {}
    const inner = Object.assign(new Error('inner'), { code: '23505' });
    expect(errorShape(new DriverError('outer', { cause: inner }))).toEqual({ name: 'DriverError', code: '23505' });
    expect(errorShape(new TypeError(MARKER))).toEqual({ name: 'TypeError' });
  });

  it.each([
    ['a space', 'has space'],
    ['a quote', `quo'te`],
    ['an address', 'someone@example.test'],
    ['more than 64 characters', 'x'.repeat(65)],
    ['nothing', ''],
  ])('a code holding %s is no code', (_what, code) => {
    expect(errorShape(failure(code))).toEqual({ name: 'Error' });
  });

  it.each([
    ['a space', 'Has Space'],
    ['a quote', `Quo'te`],
    ['an address', 'someone@example.test'],
    ['more than 64 characters', 'N'.repeat(65)],
    ['a leading digit', '1Name'],
  ])('a type name holding %s is Error', (_what, name) => {
    const Named = { [name]: class extends Error {} }[name] as new (message: string) => Error;
    expect(Named.name).toBe(name);
    expect(errorShape(new Named(MARKER))).toEqual({ name: 'Error' });
  });

  it('keeps a code of exactly 64 token characters, and a name of 64', () => {
    const code = 'A1_.:-'.repeat(11).slice(0, 64);
    const name = 'N'.repeat(64);
    const Named = { [name]: class extends Error {} }[name] as new (message: string) => Error;
    expect(errorShape(Object.assign(new Named('x'), { code }))).toEqual({ name, code });
  });

  it('never throws, whatever it is given', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error(MARKER);
        },
      }
    );
    for (const value of [undefined, null, 5, MARKER, Symbol('s'), () => MARKER, hostile, Object.create(null)]) {
      const shape = errorShape(value);
      expect(shape.name).toMatch(/^[A-Za-z]+$/);
      expect(JSON.stringify(shape)).not.toContain(MARKER);
    }
  });
});

describe('report: one log line, one scrubbed event', () => {
  it('logs `<place> failed:` and {name, code}, and sends the scrubbed error', () => {
    const { report, sent } = recorder();
    const err = failure();
    report('GET /api/probe', err);
    expect(lines).toEqual([['error', 'GET /api/probe failed:', { name: 'Error', code: 'XX000' }]]);
    expect(sent).toHaveLength(1);
    const [{ where, error, suppressed }] = sent;
    expect({ where, suppressed }).toEqual({ where: 'GET /api/probe', suppressed: 0 });
    expect(error).not.toBe(err);
    expect(error.name).toBe('Error');
    expect(error.message).toBe('GET /api/probe (code XX000)');
    expect(error.cause).toBeUndefined();
    const stack = error.stack?.split('\n') ?? [];
    expect(stack[0]).toBe('Error: GET /api/probe (code XX000)');
    expect(stack.length).toBeGreaterThan(1);
    for (const frame of stack.slice(1)) expect(frame).toMatch(/^ {4}at /);
    // Its one own property is the name: nothing of the original's is copied.
    expect(Object.keys(error)).toEqual(['name']);
  });

  it('no marker from the message, the cause or a property reaches the line or the event', () => {
    const { report, sent } = recorder();
    report('GET /api/probe', failure());
    expect(text()).not.toContain(MARKER);
    const { error } = sent[0]!;
    expect(JSON.stringify([error.name, error.message, error.stack, { ...error }, String(error.cause)])).not.toContain(MARKER);
  });

  it('a name or code that is not a token reaches neither', () => {
    const { report, sent } = recorder();
    const name = `Bad ${MARKER}`;
    const Named = { [name]: class extends Error {} }[name] as new (message: string) => Error;
    report('GET /api/probe', Object.assign(new Named('x'), { code: `code ${MARKER}` }));
    expect(lines).toEqual([['error', 'GET /api/probe failed:', { name: 'Error' }]]);
    expect(sent[0]!.error.message).toBe('GET /api/probe');
    expect(sent[0]!.error.stack?.split('\n')[0]).toBe('Error: GET /api/probe');
    expect(text() + sent[0]!.error.stack).not.toContain(MARKER);
  });

  it('logs under the text it is given, with fields after the shape, every Error in them reduced', () => {
    const { report } = recorder();
    report('GET /api/probe', failure(), {
      logAs: 'probe: database unreachable',
      fields: { threadId: 't-1', attempt: 2, last: failure('E1'), tools: [{ name: 'search', error: new RangeError(MARKER) }] },
    });
    expect(lines).toEqual([
      [
        'error',
        'probe: database unreachable',
        { name: 'Error', code: 'XX000' },
        { threadId: 't-1', attempt: 2, last: { name: 'Error', code: 'E1' }, tools: [{ name: 'search', error: { name: 'RangeError' } }] },
      ],
    ]);
    expect(text()).not.toContain(MARKER);
  });

  it('a value that is not an Error is reported by the name of its type, with no frames', () => {
    const { report, sent } = recorder();
    report('GET /api/probe', MARKER);
    expect(lines).toEqual([['error', 'GET /api/probe failed:', { name: 'string' }]]);
    expect(sent[0]!.error.stack).toBe('string: GET /api/probe');
  });
});

describe('reportCondition: a named condition with no error value', () => {
  it('has the name as its type, the status as its code, and no frames', () => {
    const { reportCondition, sent } = recorder();
    reportCondition('GET /api/probe', 'UnreportedServerError', 503);
    expect(lines).toEqual([['error', 'GET /api/probe failed:', { name: 'UnreportedServerError', code: '503' }]]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.error.name).toBe('UnreportedServerError');
    expect(sent[0]!.error.message).toBe('GET /api/probe (code 503)');
    expect(sent[0]!.error.stack).toBe('UnreportedServerError: GET /api/probe (code 503)');
  });

  it('a condition with no code, and one whose name is not a token', () => {
    const { reportCondition, sent } = recorder();
    reportCondition('a', 'IterationLimit');
    reportCondition('b', `not a token ${MARKER}`, `no code ${MARKER}`);
    expect(lines).toEqual([
      ['error', 'a failed:', { name: 'IterationLimit' }],
      ['error', 'b failed:', { name: 'Error' }],
    ]);
    expect(sent.map(({ error }) => error.message)).toEqual(['a', 'b']);
  });

  it('is under the same floor as an error at that place', () => {
    const { report, reportCondition, sent } = recorder();
    report('GET /api/probe', failure());
    reportCondition('GET /api/probe', 'UnreportedServerError', 500);
    expect(sent).toHaveLength(1);
    expect(lines).toHaveLength(2);
  });
});

describe('the mark: one failure is one report', () => {
  it('reporting the same error again does nothing: no line, no event, no count against the floor', () => {
    const { report, sent, advance } = recorder();
    const err = failure();
    report('GET /api/probe', err);
    report('GET /api/probe', err);
    report('uncaught /api/probe', err);
    expect(lines).toHaveLength(1);
    expect(sent).toHaveLength(1);
    advance(WINDOW_MS);
    report('GET /api/probe', failure());
    expect(sent.at(-1)?.suppressed).toBe(0);
  });

  it('holds across reporters: the mark belongs to the module, not to one floor', () => {
    const first = recorder();
    const second = recorder();
    const err = failure();
    first.report('GET /api/probe', err);
    second.report('uncaught /api/probe', err);
    expect(second.sent).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(isReported(err)).toBe(true);
  });

  it('a scrubbed error it built is marked: reporting it does nothing, and the backstop knows it', () => {
    const { report, sent } = recorder();
    const err = failure();
    const handedOn = scrubbed('GET /api/probe', err);
    expect(handedOn.message).toBe('GET /api/probe (code XX000)');
    expect(isReported(handedOn)).toBe(true);
    expect(isBuiltHere(handedOn)).toBe(true);
    expect(isBuiltHere(err)).toBe(false);
    expect(isReported(err)).toBe(false);
    report('uncaught /api/probe', handedOn);
    expect(sent).toEqual([]);
    expect(lines).toEqual([]);
    report('GET /api/probe', err);
    expect(isBuiltHere(sent[0]!.error)).toBe(true);
  });

  it('a value with no identity is reported each time it is given', () => {
    const { report } = recorder();
    report('GET /api/probe', 'text');
    report('GET /api/probe', 'text');
    expect(lines).toHaveLength(2);
    expect(isReported('text')).toBe(false);
  });
});

describe('the floor, through the module', () => {
  const summary = (sent: Sent[]) => sent.map(({ where, suppressed }) => ({ where, suppressed }));

  it('50 failures at one place in one window are one event and 50 lines; the next window carries suppressed: 49', () => {
    const { report, sent, advance } = recorder();
    for (let i = 0; i < 50; i++) {
      report('GET /api/probe', failure());
      advance(WINDOW_MS / 100);
    }
    expect(summary(sent)).toEqual([{ where: 'GET /api/probe', suppressed: 0 }]);
    expect(lines).toEqual(Array(50).fill(['error', 'GET /api/probe failed:', { name: 'Error', code: 'XX000' }]));
    advance(WINDOW_MS);
    report('GET /api/probe', failure());
    expect(summary(sent).at(-1)).toEqual({ where: 'GET /api/probe', suppressed: 49 });
    advance(WINDOW_MS);
    report('GET /api/probe', failure());
    expect(sent.at(-1)?.suppressed).toBe(0);
  });

  it('two places do not share a window', () => {
    const { report, sent } = recorder();
    report('GET /api/probe', failure());
    report('GET /api/probe', failure());
    report('require-user', failure());
    expect(summary(sent)).toEqual([
      { where: 'GET /api/probe', suppressed: 0 },
      { where: 'require-user', suppressed: 0 },
    ]);
  });

  it('the window is 60 seconds unless one is given', () => {
    const { report, sent, advance } = recorder();
    report('GET /api/probe', failure());
    advance(WINDOW_MS - 1);
    report('GET /api/probe', failure());
    expect(sent).toHaveLength(1);
    advance(1);
    report('GET /api/probe', failure());
    expect(sent).toHaveLength(2);
    const short = recorder(10);
    short.report('GET /api/probe', failure());
    short.advance(10);
    short.report('GET /api/probe', failure());
    expect(short.sent).toHaveLength(2);
  });
});

describe('the reporter never throws into a request', () => {
  it('a send that throws: the failure line, then `report send failed:` with the send error reduced; nothing is thrown', () => {
    const reporter = createReporter({
      now: () => 0,
      send: () => {
        throw Object.assign(new TypeError(`transport ${MARKER}`), { code: 'ESEND' });
      },
    });
    expect(() => reporter.report('GET /api/probe', failure())).not.toThrow();
    expect(lines).toEqual([
      ['error', 'GET /api/probe failed:', { name: 'Error', code: 'XX000' }],
      ['error', 'report send failed:', { place: 'GET /api/probe', name: 'TypeError', code: 'ESEND' }],
    ]);
    expect(text()).not.toContain(MARKER);
    // Bounded by the floor: the next failure in the window attempts no send.
    reporter.report('GET /api/probe', failure());
    expect(lines.filter(([, line]) => line === 'report send failed:')).toHaveLength(1);
  });

  it('a console that throws stops neither the event nor the request', () => {
    const { report, sent } = recorder();
    vi.mocked(console.error).mockImplementation(() => {
      throw new Error(MARKER);
    });
    expect(() => report('GET /api/probe', failure())).not.toThrow();
    expect(sent).toHaveLength(1);
    expect(() => logLine('error', 'a line')).not.toThrow();
  });

  it('with Sentry off, the service reporter still writes the line and sends nothing', () => {
    expect(() => report(uncaughtPlace('/api/probe'), failure())).not.toThrow();
    expect(() => reportCondition(uncaughtPlace('/api/other'), 'UnreportedServerError', 500)).not.toThrow();
    expect(() => diagnostic('probe diagnostic', 'warning', { error: failure() }, { reason: 'probe' })).not.toThrow();
    expect(lines).toEqual([
      ['error', 'uncaught /api/probe failed:', { name: 'Error', code: 'XX000' }],
      ['error', 'uncaught /api/other failed:', { name: 'UnreportedServerError', code: '500' }],
    ]);
  });
});

describe('logLine and its fields', () => {
  it('writes the text alone, or the text and its fields, at the level given', () => {
    logLine('warn', 'a warning');
    logLine('info', 'an info line', { count: 3 });
    logLine('log', 'a plain line', { ok: true, none: null });
    expect(lines).toEqual([
      ['warn', 'a warning'],
      ['info', 'an info line', { count: 3 }],
      ['log', 'a plain line', { ok: true, none: null }],
    ]);
  });

  it('an Error given as the fields, or nested at any depth, is reduced to its shape', () => {
    logLine('error', 'thread naming failed:', failure('E2'));
    logLine('error', 'nested:', { a: { b: [{ c: { d: failure('E3') } }] }, missing: undefined });
    expect(lines).toEqual([
      ['error', 'thread naming failed:', { name: 'Error', code: 'E2' }],
      ['error', 'nested:', { a: { b: [{ c: { d: { name: 'Error', code: 'E3' } } }] }, missing: undefined }],
    ]);
    expect(text()).not.toContain(MARKER);
  });

  it('a value a field may not hold is written as a fixed word, never as itself', () => {
    class Holder {
      secret = MARKER;
    }
    const cycle: Record<string, unknown> = { id: 1 };
    cycle.self = cycle;
    const deep = Array.from({ length: 12 }).reduce<unknown>((inner) => ({ inner }), MARKER);
    const value = loggedValue({
      holder: new Holder(),
      fn: () => MARKER,
      map: new Map([[MARKER, MARKER]]),
      date: new Date(0),
      big: BigInt(5),
      cycle,
      deep,
    } as never);
    expect(value).toMatchObject({
      holder: '[unsupported]',
      fn: '[unsupported]',
      map: '[unsupported]',
      date: '[unsupported]',
      big: '[unsupported]',
      cycle: { id: 1, self: '[unsupported]' },
    });
    expect(JSON.stringify(value)).not.toContain(MARKER);
  });

  it('the same object twice, side by side, is not taken for a cycle', () => {
    const shared = { id: 7 };
    expect(loggedValue({ a: shared, b: shared, list: [shared, shared] })).toEqual({
      a: { id: 7 },
      b: { id: 7 },
      list: [{ id: 7 }, { id: 7 }],
    });
  });

  it('goes through the live console: a console.error replaced after import receives the line', () => {
    const received: unknown[][] = [];
    const earlier = console.error;
    console.error = (...args: unknown[]) => void received.push(args);
    try {
      logLine('error', 'after replacement');
      recorder().report('GET /api/probe', failure());
    } finally {
      console.error = earlier;
    }
    expect(received).toEqual([['after replacement'], ['GET /api/probe failed:', { name: 'Error', code: 'XX000' }]]);
    expect(lines).toEqual([]);
  });
});

describe('places', () => {
  it('the table is frozen and its values are unique', () => {
    expect(Object.isFrozen(PLACES)).toBe(true);
    const values: string[] = Object.values(PLACES);
    expect(values.length).toBeGreaterThan(0);
    expect(new Set(values).size).toBe(values.length);
    // The uncaught path's places are built at run time, and only there.
    expect(values.filter((value) => value.startsWith('uncaught '))).toEqual([]);
  });

  it('the uncaught place is `uncaught <route pattern>` for a pattern as Next supplies it', () => {
    expect(uncaughtPlace('/api/v2/threads/[id]')).toBe('uncaught /api/v2/threads/[id]');
    expect(uncaughtPlace('/')).toBe('uncaught /');
  });

  it.each([
    ['a query', `/api/v2/mcp-complete?q=${MARKER}`],
    ['a fragment', `/api/x#${MARKER}`],
    ['no leading slash', `api/${MARKER}`],
    ['white space', `/api/x ${MARKER}`],
    ['a line break', `/api/x\n${MARKER}`],
    ['200 characters or more', `/${'a'.repeat(200)}`],
    ['no string at all', { path: MARKER }],
    ['nothing', undefined],
  ])('anything else (%s) is the one place for an unknown route', (_what, value) => {
    expect(uncaughtPlace(value)).toBe('uncaught (unknown route)');
  });
});
