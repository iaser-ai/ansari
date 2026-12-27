import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseEnvelope, placesOf, wrongIn } from '../scripts/sentry-phone/envelope.mjs';
import list from './fixtures/sentry-fields.json';

/**
 * CI cannot run the phones' builds (#534). It holds that the list of names that
 * may leave was seen with the SDK that is installed, and that
 * scripts/check-sentry-phone.mjs, which reads the bytes a phone sent, sees what
 * is not on it.
 */
type Fields = Record<string, unknown>;
const EVENT = {
  event_id: '0123456789abcdef0123456789abcdef',
  platform: 'cocoa',
  sdk: { settings: { infer_ip: 'never' } },
  exception: { values: [{ type: 'SIGABRT' }] },
};
const SDK = { name: 'sentry.cocoa.react-native', version: '9.29.3', settings: { infer_ip: 'never' } };

/** A request as the collector keeps it. */
function request({ header = {}, sdk = {}, event = {}, headers = {}, more = '' }: { header?: Fields; sdk?: Fields; event?: Fields; headers?: Fields; more?: string } = {}) {
  const body = JSON.stringify({ ...EVENT, ...event });
  const lines = [JSON.stringify({ event_id: EVENT.event_id, sdk: { ...SDK, ...sdk }, ...header }), JSON.stringify({ type: 'event', length: Buffer.byteLength(body) }), body];
  return { headers: { 'content-type': 'application/x-sentry-envelope', ...headers }, body: Buffer.from(`${lines.join('\n')}\n${more}`) };
}
/** As from Android's native half, which says nothing of the address. */
const SILENT = { sdk: { settings: undefined }, event: { sdk: { name: 'sentry.native.android.react-native' } } };
const exception = (fields: Fields) => ({ exception: { values: [{ ...EVENT.exception.values[0], ...fields }] } });

describe('the list of names a report may have', () => {
  it('was recorded with the installed SDK. If not: run "node scripts/check-sentry-phone.mjs" for both systems, then set its version here', () => {
    const sdk = JSON.parse(readFileSync(join(resolve(__dirname, '..'), 'node_modules/@sentry/react-native/package.json'), 'utf8')) as { version: string };
    expect(list.sdk).toBe(sdk.version);
  });

  it('leaves out what Android could add to its trace', () => {
    expect(JSON.stringify(list)).not.toMatch(/user_id|replay_id|transaction/);
  });
});

describe('the check of what a phone sent', () => {
  it('reads an envelope by the lengths in it', () => {
    const { items } = parseEnvelope(request({ event: { release: 'a\nb — ç' }, more: '{"type":"session"}\n{"sid":"1"}\n' }).body);
    expect(items.map(({ header }) => header.type)).toEqual(['event', 'session']);
    expect(JSON.parse(items[0].body)).toMatchObject({ release: 'a\nb — ç' });
  });

  it.each(['ios', 'android'])('takes a report on the list, from %s', (system) => {
    for (const from of ['native', 'javascript']) expect(wrongIn(system === 'android' && from === 'native' ? request(SILENT) : request(), system, from)).toEqual([]);
  });

  it.each([
    ['a request header', { headers: { 'x-device-id': '1' } }, 'request header x-device-id'],
    ['an envelope header', { header: { trace: { user_id: '1' } } }, 'envelope header trace.user_id'],
    ['an address asked for', { sdk: { settings: { infer_ip: 'auto' } } }, 'envelope header: infer_ip is auto, not never'],
    ['the same in the event', { event: { sdk: { settings: { infer_ip: 'auto' } } } }, 'event: infer_ip is auto, not never'],
    ['nothing said of the address', { event: { sdk: { name: 'x' } } }, 'event: infer_ip is undefined, not never'],
    ['a second item', { more: '{"type":"session"}\n{"sid":"1"}\n' }, 'items: event,session'],
    ['an event field', { event: { user: { email: '1' } } }, 'event field user.email'],
    ['a field deep in it', { event: exception({ stacktrace: { frames: [{ vars: { a: 1 } }] } }) }, 'event field exception.values[].stacktrace.frames[].vars.a'],
  ])('sees %s', (_name, given, wrong) => {
    expect(wrongIn(request(given), 'ios', 'native')).toEqual([wrong]);
  });

  it("sees a thread's name of a kind that is not on the list, and takes other numbers in one that is", () => {
    const threads = (...names: (string | undefined)[]) => request({ event: { threads: { values: names.map((name, index) => ({ id: String(index), name })) } } });
    expect(wrongIn(threads(undefined, 'hades', 'com.apple.coremedia.rootQueue.fP-7.mP-12'), 'ios', 'native')).toEqual([]);
    expect(wrongIn(threads('hades', 'What is zakat', 'hades 2', 'What is zakat'), 'ios', 'native')).toEqual(['thread name What is zakat', 'thread name hades N']);
    // Each system has its own; what only a control had, with all of the SDK on, is not on the list.
    expect(wrongIn(threads('DefaultDispatcher-worker-1'), 'ios', 'native')).toHaveLength(1);
    expect(JSON.stringify([list.ios.native.threads, list.android.native.threads])).not.toMatch(/hang|sentry-|SentryReplay/);
  });

  it('takes the silence of Android on the address, in a native crash alone, and no other answer', () => {
    const silent = request(SILENT);
    expect(wrongIn(silent, 'android', 'native')).toEqual([]);
    expect(wrongIn(silent, 'android', 'javascript')).toHaveLength(2);
    expect(wrongIn(silent, 'ios', 'native')).toHaveLength(2);
    expect(wrongIn(request({ event: { sdk: { settings: { infer_ip: 'auto' } } } }), 'android', 'native')).toContain('event: infer_ip is auto, not never');
  });

  it('sees a path in a report from JavaScript, and what only a native crash has; a time zone is no path', () => {
    const frames = (frame: Fields) => ({ event: exception({ stacktrace: { frames: [frame] } }) });
    expect(wrongIn(request(frames({ filename: '/private/var/main.jsbundle' })), 'ios', 'javascript')).toEqual(['path /private/var/main.jsbundle']);
    expect(wrongIn(request(frames({ package: 'Ansari' })), 'ios', 'javascript')).toEqual(['event field exception.values[].stacktrace.frames[].package']);
    expect(wrongIn(request({ event: { user: { id: '1' } } }), 'ios', 'javascript')).toEqual(['event field user.id']);
    const zone = (timezone: string) => wrongIn(request({ event: { contexts: { device: { timezone } } } }), 'ios', 'javascript');
    expect(zone('America/Argentina/Ushuaia')).toEqual([]);
    for (const wrong of ['/private/var', 'a/b/c/d', 'a b']) expect(zone(wrong)).toEqual([`time zone ${wrong}`]);
  });

  it('takes any name where the list says so, and only there', () => {
    const contexts = { 'user info': { 'any name': 1 } };
    expect(wrongIn(request({ event: { contexts } }), 'ios', 'native')).toEqual([]);
    expect(wrongIn(request({ event: { contexts } }), 'ios', 'javascript')).toEqual(['event field contexts.user info.any name']);
    expect(wrongIn(request({ event: { contexts: { 'user infos': { a: 1 } } } }), 'ios', 'native')).toEqual(['event field contexts.user infos.a']);
    expect(wrongIn(request({ event: { user: { ip: '1' } } }), 'ios', 'native')).toEqual(['event field user.ip']);
  });

  it('sees a value on an exception from JavaScript, an empty one too; a native crash has its message there', () => {
    for (const value of ['INVALID_TOKEN', '', null]) {
      const given = request({ event: exception({ value }) });
      expect(wrongIn(given, 'ios', 'javascript')).toEqual(['event field exception.values[].value', 'an exception from JavaScript has a value']);
      expect(wrongIn(given, 'ios', 'native')).toEqual([]);
    }
  });
});

describe('the three names that iOS adds to the header of an envelope from JavaScript', () => {
  const NAMES = ['packages', 'integrations', 'features'];
  const EMPTY = Object.fromEntries(NAMES.map((name) => [name, []]));

  it('may be there with empty lists', () => {
    expect(wrongIn(request({ sdk: EMPTY }), 'ios', 'javascript')).toEqual([]);
  });

  it.each(NAMES)('%s may hold nothing', (name) => {
    for (const value of [['x'], [{ name: 'x' }], null, {}, '', 'x', 0, false]) {
      expect(wrongIn(request({ sdk: { ...EMPTY, [name]: value } }), 'ios', 'javascript'), JSON.stringify(value)).not.toEqual([]);
    }
  });

  it('are three, and only there', () => {
    expect(wrongIn(request({ sdk: { ...EMPTY, plugins: [] } }), 'ios', 'javascript')).toEqual(['envelope header sdk.plugins']);
    const each = NAMES.map((name) => `envelope header sdk.${name}`);
    for (const [system, from] of [['ios', 'native'], ['android', 'javascript']]) expect(wrongIn(request({ sdk: EMPTY }), system, from)).toEqual(each);
    expect(wrongIn(request({ ...SILENT, sdk: { ...EMPTY, settings: undefined } }), 'android', 'native')).toEqual(each);
  });
});

describe('where a planted text is', () => {
  const isWanted = (text: string) => text.includes('planted');

  it('is told by place, once, in names too', () => {
    const values = [{ value: 'planted a' }, { value: 'planted b', type: 'X' }];
    expect(placesOf({ exception: { values }, contexts: { 'user info': { 'planted name': 'planted' } }, n: 1, none: null }, isWanted)).toEqual([
      'exception.values[].value',
      'contexts.user info.(its name)',
    ]);
    expect(placesOf({ a: ['b'] }, isWanted)).toEqual([]);
    // A name alone, over what is no text.
    expect(placesOf({ 'planted name': 1 }, isWanted)).toEqual(['(its name)']);
  });
});
