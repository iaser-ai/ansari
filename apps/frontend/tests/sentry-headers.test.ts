import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseEnvelope, wrongIn } from '../scripts/sentry-phone/envelope.mjs';
import list from './fixtures/sentry-headers.json';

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
  exception: { values: [{ type: 'SIGABRT', stacktrace: { frames: [{ filename: 'app:///main.jsbundle', package: 'Ansari' }] } }] },
};
const SDK = { name: 'sentry.cocoa.react-native', version: '9.29.3', settings: { infer_ip: 'never' } };

/** A request as the collector keeps it. */
function request({ header = {}, sdk = {}, event = {}, headers = {}, more = '' }: { header?: Fields; sdk?: Fields; event?: Fields; headers?: Fields; more?: string } = {}) {
  const body = JSON.stringify({ ...EVENT, ...event });
  const lines = [JSON.stringify({ event_id: EVENT.event_id, sdk: { ...SDK, ...sdk }, ...header }), JSON.stringify({ type: 'event', length: Buffer.byteLength(body) }), body];
  return { headers: { 'content-type': 'application/x-sentry-envelope', ...headers }, body: Buffer.from(`${lines.join('\n')}\n${more}`) };
}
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
    for (const from of ['native', 'javascript']) expect(wrongIn(request(), system, from)).toEqual([]);
  });

  it.each([
    ['a request header', { headers: { 'x-device-id': '1' } }, 'request header x-device-id'],
    ['an envelope header', { header: { trace: { user_id: '1' } } }, 'envelope header trace.user_id'],
    ['an address asked for', { sdk: { settings: { infer_ip: 'auto' } } }, 'infer_ip is not never'],
    ['a second item', { more: '{"type":"session"}\n{"sid":"1"}\n' }, 'items: event,session'],
    ['an event field', { event: { user: { id: '1' } } }, 'event field user.id'],
    ['a field deep in it', { event: exception({ stacktrace: { frames: [{ vars: { a: 1 } }] } }) }, 'event field exception.values[].stacktrace.frames[].vars.a'],
    ['a path', { event: exception({ stacktrace: { frames: [{ package: '/private/var/Ansari' }] } }) }, 'path /private/var/Ansari'],
  ])('sees %s', (_name, given, wrong) => {
    expect(wrongIn(request(given), 'ios', 'native')).toEqual([wrong]);
  });

  it('sees a value on an exception from JavaScript, an empty one too; a native crash has its message there', () => {
    for (const value of ['INVALID_TOKEN', '', null]) {
      const given = request({ event: exception({ value }) });
      expect(wrongIn(given, 'ios', 'javascript')).toEqual(['an exception from JavaScript has a value']);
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
    for (const [system, from] of [['ios', 'native'], ['android', 'javascript'], ['android', 'native']]) {
      expect(wrongIn(request({ sdk: EMPTY }), system, from)).toEqual(each);
    }
  });
});
