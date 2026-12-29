import { describe, expect, it } from 'vitest';

import {
  SERVER_ERROR_EVENT_WINDOW_SECONDS,
  callSites,
  createFixedWindowTally,
  createServerErrorFloor,
  scrubbedError,
  type ErrorMeta,
  type ServerErrorEvent,
} from '../src/index';

const WINDOW_MS = SERVER_ERROR_EVENT_WINDOW_SECONDS * 1000;
// Assembled at run time, so no source line holds it whole.
const MARKER = ['planted', 'marker', 'value'].join('-');

const errorMeta: ErrorMeta = (err) => {
  if (!(err instanceof Error)) return { name: 'unknown' };
  const code = (err as { code?: unknown }).code;
  return code === undefined ? { name: err.name } : { name: err.name, code };
};

const failure = () => Object.assign(new Error(`Failed query: select 1\nparams: ${MARKER}`), { code: 'XX000' });

describe('createFixedWindowTally', () => {
  function tallyAt() {
    let now = 0;
    return { tally: createFixedWindowTally(1000, () => now), advance: (ms: number) => void (now += ms) };
  }

  it('says true once per window, when the count reaches the threshold', () => {
    const { tally } = tallyAt();
    expect([tally('a', 3), tally('a', 3), tally('a', 3), tally('a', 3)]).toEqual([false, false, true, false]);
  });

  it('opens a window at the first event and a new one only after it has ended', () => {
    const { tally, advance } = tallyAt();
    expect(tally('a', 1)).toBe(true);
    advance(999);
    expect(tally('a', 1)).toBe(false);
    advance(1);
    expect(tally('a', 1)).toBe(true);
    // The new window runs from its own first event, not from the old one's end.
    advance(999);
    expect(tally('a', 1)).toBe(false);
  });

  it('keeps each name its own window and count', () => {
    const { tally } = tallyAt();
    expect(tally('a', 2)).toBe(false);
    expect(tally('b', 2)).toBe(false);
    expect(tally('a', 2)).toBe(true);
    expect(tally('b', 2)).toBe(true);
  });

  it('uses the real clock when none is given', () => {
    const tally = createFixedWindowTally(60_000);
    expect([tally('a', 1), tally('a', 1)]).toEqual([true, false]);
  });
});

describe('callSites', () => {
  it('gives the call-site lines of an error, without its header', () => {
    const sites = callSites(failure());
    expect(sites.length).toBeGreaterThan(0);
    for (const line of sites) expect(line).toMatch(/^ {4}at .*:\d+:\d+\)?$/);
    expect(sites.join('\n')).not.toContain(MARKER);
  });

  it('drops a message line shaped like a call site', () => {
    const forged = `    at forged (${MARKER}:1:2)`;
    const err = new Error(`boom\n${forged}`);
    expect(err.stack).toContain(forged);
    const sites = callSites(err);
    expect(sites.length).toBeGreaterThan(0);
    expect(sites.join('\n')).not.toContain(MARKER);
  });

  it('gives no frames when the stack does not start with its header', () => {
    const err = new Error(`boom\n    at forged (${MARKER}:1:2)`);
    // V8 formats the stack on first read, from the message at that moment.
    expect(err.stack).toContain(MARKER);
    err.message = 'changed';
    expect(callSites(err)).toEqual([]);
  });

  it('gives no frames for a value that is not an Error, or an Error whose stack is not a string', () => {
    expect(callSites(MARKER)).toEqual([]);
    expect(callSites({ stack: `Error: x\n    at forged (${MARKER}:1:2)` })).toEqual([]);
    expect(callSites(Object.assign(new Error('x'), { stack: undefined }))).toEqual([]);
  });

  it('gives no frames, and does not throw, for an error whose stack or toString throws when read', () => {
    const stackThrows = new Error('x');
    Object.defineProperty(stackThrows, 'stack', {
      get() {
        throw new Error(MARKER);
      },
    });
    const toStringThrows = new Error('x');
    toStringThrows.toString = () => {
      throw new Error(MARKER);
    };

    expect(callSites(stackThrows)).toEqual([]);
    expect(callSites(toStringThrows)).toEqual([]);

    const scrubbed = scrubbedError('GET /x', stackThrows, () => ({ name: 'Error' }));
    expect(scrubbed.message).toBe('GET /x');
    expect(scrubbed.stack).toBe('Error: GET /x');
  });
});

describe('scrubbedError', () => {
  it('carries the name, the place and the code, and call sites only', () => {
    const scrubbed = scrubbedError('probe', failure(), errorMeta);
    expect(scrubbed.name).toBe('Error');
    expect(scrubbed.message).toBe('probe (code XX000)');
    const lines = scrubbed.stack?.split('\n') ?? [];
    expect(lines[0]).toBe('Error: probe (code XX000)');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines.slice(1)) expect(line).toMatch(/^ {4}at /);
    for (const raw of [MARKER, 'Failed query', 'params']) expect(scrubbed.stack).not.toContain(raw);
    expect(scrubbed.cause).toBeUndefined();
  });

  it('has the place alone as its message when there is no code', () => {
    const scrubbed = scrubbedError('probe', new TypeError(MARKER), errorMeta);
    expect(scrubbed.name).toBe('TypeError');
    expect(scrubbed.message).toBe('probe');
    expect(scrubbed.stack).not.toContain(MARKER);
  });

  it('never sends a cause', () => {
    const err = new Error('outer', { cause: new Error(MARKER) });
    const scrubbed = scrubbedError('probe', err, errorMeta);
    expect(scrubbed.cause).toBeUndefined();
    expect(JSON.stringify([scrubbed.message, scrubbed.stack])).not.toContain(MARKER);
  });

  it('takes name and code from the errorMeta it is given, for a value that is not an Error too', () => {
    const scrubbed = scrubbedError('probe', MARKER, errorMeta);
    expect(scrubbed.name).toBe('unknown');
    expect(scrubbed.stack).toBe('unknown: probe');
  });
});

describe('createServerErrorFloor', () => {
  function recorder(windowMs?: number) {
    let now = 0;
    const sent: ServerErrorEvent[] = [];
    const logged: unknown[][] = [];
    const report = createServerErrorFloor({
      windowMs,
      now: () => now,
      send: (event) => void sent.push(event),
      log: (...line) => void logged.push(line),
      errorMeta,
    });
    return { report, sent, logged, advance: (ms: number) => void (now += ms) };
  }
  const summary = (sent: ServerErrorEvent[]) => sent.map(({ where, suppressed }) => ({ where, suppressed }));

  it('50 failures at one place in one window are one event and 50 log lines; the next window carries suppressed: 49', () => {
    const { report, sent, logged, advance } = recorder();
    for (let i = 0; i < 50; i++) {
      report('router', failure());
      advance(WINDOW_MS / 100);
    }
    expect(summary(sent)).toEqual([{ where: 'router', suppressed: 0 }]);
    expect(logged).toEqual(Array(50).fill(['router failed:', { name: 'Error', code: 'XX000' }]));
    advance(WINDOW_MS);
    report('router', failure());
    expect(summary(sent)).toEqual([
      { where: 'router', suppressed: 0 },
      { where: 'router', suppressed: 49 },
    ]);
    // The count is since the last event, so it starts over.
    advance(WINDOW_MS);
    report('router', failure());
    expect(sent.at(-1)?.suppressed).toBe(0);
  });

  it('a different place in the same window still sends, with its own count', () => {
    const { report, sent, advance } = recorder();
    report('router', failure());
    report('router', failure());
    report('health', failure());
    expect(summary(sent)).toEqual([
      { where: 'router', suppressed: 0 },
      { where: 'health', suppressed: 0 },
    ]);
    advance(WINDOW_MS);
    report('health', failure());
    report('router', failure());
    expect(summary(sent).slice(2)).toEqual([
      { where: 'health', suppressed: 0 },
      { where: 'router', suppressed: 1 },
    ]);
  });

  it('logs under the label it is given, {name, code} only', () => {
    const { report, logged } = recorder();
    report('health', failure(), 'health: database unreachable');
    expect(logged).toEqual([['health: database unreachable', { name: 'Error', code: 'XX000' }]]);
  });

  it('sends what it sends scrubbed, and logs nothing of the message', () => {
    const { report, sent, logged } = recorder();
    report('router', failure());
    expect(sent[0]?.error.message).toBe('router (code XX000)');
    expect(sent[0]?.error.stack).not.toContain(MARKER);
    expect(JSON.stringify(logged)).not.toContain(MARKER);
  });

  it('takes the window it is given', () => {
    const { report, sent, advance } = recorder(10);
    report('router', failure());
    advance(10);
    report('router', failure());
    expect(sent).toHaveLength(2);
  });

  it('uses the real clock and the one-minute window when given neither', () => {
    const sent: ServerErrorEvent[] = [];
    const report = createServerErrorFloor({ send: (event) => void sent.push(event), log: () => undefined, errorMeta });
    report('router', failure());
    report('router', failure());
    expect(sent).toHaveLength(1);
  });
});

describe('the window', () => {
  it('is one minute', () => {
    expect(SERVER_ERROR_EVENT_WINDOW_SECONDS).toBe(60);
  });
});
