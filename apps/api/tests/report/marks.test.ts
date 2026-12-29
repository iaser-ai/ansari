// A wrong value under the key of the reporting module's marks (#617). The module
// fails closed: it never throws, no error counts as built or reported, so the
// backstop removes every exception's message, and it says so once. Its own file:
// once the module has made the sets, the key cannot be set again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const KEY = Symbol.for('ansari-api/report/marks');
const LINE = 'report marks unusable: exceptions are sent without their place and code';
const PLACE = 'GET /api/probe' as never;

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, KEY);
});

const unusable = () => vi.mocked(console.error).mock.calls.filter(([text]) => text === LINE);
const failure = () => Object.assign(new Error('raw'), { code: 'XX000' });

it.each<[string, PropertyDescriptor]>([
  ['null', { value: null }],
  ['a string', { value: 'marks' }],
  ['no sets', { value: {} }],
  ['one set only', { value: { reported: new WeakSet() } }],
  ['a Set for a WeakSet', { value: { reported: new WeakSet(), built: new Set() } }],
  ['objects with the prototype of a WeakSet', { value: { reported: Object.create(WeakSet.prototype), built: Object.create(WeakSet.prototype) } }],
  [
    'a getter that throws',
    {
      get() {
        throw new Error('no');
      },
    },
  ],
])('%s: strips every message, throws nothing, logs one line', async (_label, descriptor) => {
  Object.defineProperty(globalThis, KEY, { ...descriptor, configurable: true });
  const { createReporter, isBuiltHere, isReported, scrubbed } = await import('@/lib/report');
  const { stripUnbuiltExceptionMessages } = await import('@/lib/report/backstop');
  const { withReporting } = await import('@/lib/report/route');

  const sent: Error[] = [];
  const reporter = createReporter({ send: ({ error }) => void sent.push(error) });
  const err = failure();
  reporter.report(PLACE, err);
  expect(sent.map((one) => one.message)).toEqual(['GET /api/probe (code XX000)']);
  expect(isReported(err)).toBe(false);

  for (const built of [sent[0]!, scrubbed(PLACE, err)]) {
    expect(isBuiltHere(built)).toBe(false);
    const event = { exception: { values: [{ type: 'Error', value: built.message }] } };
    expect(stripUnbuiltExceptionMessages(event as never, { originalException: built })).toEqual({
      exception: { values: [{ type: 'Error' }] },
    });
  }

  // The wrapper still answers as it did: the scrubbed error, not one of its own.
  await expect(withReporting(PLACE, async () => { throw failure(); })()).rejects.toThrow('GET /api/probe (code XX000)');
  expect(unusable()).toHaveLength(1);
});

it('control, last: with the key free it makes the sets and logs no such line', async () => {
  const { isBuiltHere, scrubbed } = await import('@/lib/report');
  expect(isBuiltHere(scrubbed(PLACE, failure()))).toBe(true);
  expect(unusable()).toEqual([]);
});
