// One call, one physical line (#651). Railway stores each physical line as an
// entry of its own, so a line broken by the console is a record in pieces.
// Nothing here replaces the console with a recorder: what is asserted is the
// text Node's own `Console` writes to its stream.
import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { format, inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createReporter, loggedValue, logLine, type LogValue } from '@/lib/report';

const MARKER = ['planted', 'marker', 'text'].join('-');

let output: string;

beforeEach(() => {
  output = '';
  const stream = new Writable({
    write(chunk, _encoding, done) {
      output += String(chunk);
      done();
    },
  });
  const real = new Console({ stdout: stream, stderr: stream });
  for (const level of ['error', 'warn', 'info', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => real[level](...args));
  }
});
afterEach(() => vi.restoreAllMocks());

/** What was written, after checking that it is one line with its end. */
function onlyLine(): string {
  expect(output.endsWith('\n')).toBe(true);
  const line = output.slice(0, -1);
  expect(line).not.toMatch(/[\r\n]/);
  return line;
}

const TWELVE: LogValue = {
  trigger: 'T1',
  terminalPath: 'done',
  elapsedMs: 41234,
  iterations: 7,
  toolCallCount: 9,
  degradedCount: 2,
  nested: { verdict: 'over', counts: { verses: 3, hadith: 4 } },
  list: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  error: Object.assign(new TypeError(`first ${MARKER}\nsecond ${MARKER}`), { code: 'E651', detail: MARKER }),
  none: null,
  missing: undefined,
  last: true,
};

describe('a line is one physical line, whatever its fields', () => {
  it('twelve fields, nested values and an Error among them', () => {
    // The witness: the console breaks these same fields when left to itself.
    expect(format('record', loggedValue(TWELVE)).split('\n').length).toBeGreaterThan(12);

    logLine('warn', '[probe] record', TWELVE);

    expect(onlyLine()).toBe(
      "[probe] record { trigger: 'T1', terminalPath: 'done', elapsedMs: 41234, iterations: 7, toolCallCount: 9, " +
        "degradedCount: 2, nested: { verdict: 'over', counts: { verses: 3, hadith: 4 } }, " +
        "list: [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 ], error: { name: 'TypeError', code: 'E651' }, " +
        'none: null, missing: undefined, last: true }'
    );
  });

  it.each(['error', 'warn', 'info', 'log'] as const)('at level %s', (level) => {
    logLine(level, '[probe] record', TWELVE);
    onlyLine();
  });

  it('two fields longer than the console puts on one line', () => {
    logLine('warn', '[probe] ids', { first: 'a'.repeat(200), second: 'b'.repeat(200) });
    expect(onlyLine()).toBe(`[probe] ids { first: '${'a'.repeat(200)}', second: '${'b'.repeat(200)}' }`);
  });

  it('fields given as a list', () => {
    logLine('warn', '[probe] list', Array.from({ length: 30 }, (_, i) => ({ id: i })));
    expect(onlyLine()).toContain('{ id: 0 }, { id: 1 }');
  });

  it('a newline in the text, in a field, in a key, or in a string given as the fields is written escaped', () => {
    logLine('warn', 'one\ntwo\r\nthree', { 'a\nb': `${'x'.repeat(40)}\n${'y'.repeat(40)}` });
    expect(onlyLine()).toBe(`one\\ntwo\\r\\nthree { 'a\\nb': '${'x'.repeat(40)}\\n${'y'.repeat(40)}' }`);
    output = '';
    logLine('warn', 'text', 'one\ntwo');
    expect(onlyLine()).toBe('text one\\ntwo');
  });

  it('the line of a reported failure, with its fields', () => {
    const { report } = createReporter({ now: () => 0, send: () => undefined });
    report('GET /api/probe', new RangeError(MARKER), { fields: { record: TWELVE } });
    expect(onlyLine()).toMatch(/^GET \/api\/probe failed: \{ name: 'RangeError' \} \{ record: \{ trigger: 'T1', .* \} \}$/);
    expect(output).not.toContain(MARKER);
  });
});

describe('what a line holds is what the console wrote before', () => {
  it.each<[string, LogValue]>([
    ['one field', { count: 3 }],
    ['two fields', { rule: 'anon', path: '/api/v2/share/abc' }],
    ['an error', new TypeError('not written')],
    ['no fields in it', {}],
    ['a short list', ['a', 'b']],
    ['a string', 'a word'],
    ['null', null],
  ])('a short line keeps its layout: %s', (_name, fields) => {
    logLine('warn', '[probe] short', fields);
    expect(onlyLine()).toBe(format('[probe] short', loggedValue(fields)));
  });

  it('the limits on depth, list length and string length still hold', () => {
    const wide = { deep: { a: { b: { c: MARKER } } }, list: Array.from({ length: 150 }, (_, i) => i), long: 'z'.repeat(20_000) };
    logLine('warn', '[probe] limits', wide);
    const line = onlyLine();
    expect(line).toContain('b: [Object]');
    expect(line).not.toContain(MARKER);
    expect(line).toContain('99, ... 50 more items ]');
    expect(line).toContain('... 10000 more characters');
    // The same characters as before, white space apart.
    const bare = (value: string) => value.replace(/\s+/g, '');
    expect(bare(line)).toBe(bare(format('[probe] limits', loggedValue(wide))));
  });

  it('a console replaced at run time is still given the fields as an object, not as text', () => {
    const received: unknown[][] = [];
    vi.mocked(console.warn).mockImplementation((...args: unknown[]) => void received.push(args));
    logLine('warn', '[probe] record', TWELVE);
    expect(received).toEqual([['[probe] record', loggedValue(TWELVE)]]);
    expect(JSON.stringify(received[0]![1])).toBe(JSON.stringify(loggedValue(TWELVE)));
    expect(Object.keys(received[0]![1] as object)).toEqual(Object.keys(TWELVE as object));
  });

  it('the values returned to other callers carry no print form of their own', () => {
    expect(Object.getOwnPropertySymbols(loggedValue(TWELVE) as object)).toEqual([]);
    expect(inspect(loggedValue(TWELVE))).toContain('\n');
  });
});
