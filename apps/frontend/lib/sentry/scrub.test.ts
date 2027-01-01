import { describe, expect, it } from 'vitest';

import { MARKERS, markersIn } from '../../tests/fixtures/sentry-markers';
import { safeCode, safeName, safeValue } from './fields';
import { safeFile, scrubEvent } from './scrub';

const BUNDLE = '/_expo/static/js/web/index-e92dad4f1d5033320e75c2ea391d61f3.js';
const ORIGIN = 'https://app.example';
const DEBUG_ID = 'e23d8bb0-1a1d-558f-af58-f9c9697de6aa';

function webEvent(extra: object = {}) {
  return {
    event_id: '0123456789abcdef0123456789abcdef',
    timestamp: 1_790_000_000.5,
    platform: 'javascript',
    level: 'error',
    release: 'ansari-web@4.0.0+0123456789ab',
    environment: 'staging',
    sdk: { name: 'sentry.javascript.browser', version: '11.29.0' },
    exception: {
      values: [
        {
          type: 'TypeError',
          value: 'x is not a function',
          mechanism: { type: 'onerror', handled: false },
          stacktrace: { frames: [{ function: 'run', filename: ORIGIN + BUNDLE, lineno: 9, colno: 480, in_app: true }] },
        },
      ],
    },
    debug_meta: { images: [{ type: 'sourcemap', code_file: ORIGIN + BUNDLE, debug_id: DEBUG_ID }] },
    tags: { route: '/share/[id]' },
    ...extra,
  };
}

type Exceptions = { exception: { values: Record<string, unknown>[] } };
const values = (event: unknown) => (event as Exceptions).exception.values;

describe('a web event', () => {
  it('keeps what is needed to read it, and no message', () => {
    expect(scrubEvent(webEvent(), {}, 'web')).toEqual({
      event_id: '0123456789abcdef0123456789abcdef',
      timestamp: 1_790_000_000.5,
      platform: 'javascript',
      level: 'error',
      release: 'ansari-web@4.0.0+0123456789ab',
      environment: 'staging',
      sdk: { name: 'sentry.javascript.browser', version: '11.29.0' },
      exception: {
        values: [
          {
            type: 'TypeError',
            mechanism: { type: 'onerror', handled: false },
            stacktrace: { frames: [{ function: 'run', filename: `app://${BUNDLE}`, lineno: 9, colno: 480, in_app: true }] },
          },
        ],
      },
      debug_meta: { images: [{ type: 'sourcemap', code_file: `app://${BUNDLE}`, debug_id: DEBUG_ID }] },
      tags: { route: '/share/[id]' },
    });
  });

  it('leaves out every field it does not know, at every level', () => {
    const plant = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(plant);
      if (typeof value !== 'object' || value === null) return value;
      const out: Record<string, unknown> = { zz_unknown: MARKERS.question };
      for (const [key, inner] of Object.entries(value)) out[key] = plant(inner);
      return out;
    };
    const planted = plant(webEvent());
    expect(JSON.stringify(planted).match(/zz_unknown/g)?.length).toBeGreaterThan(8);
    expect(scrubEvent(planted, {}, 'web')).toEqual(scrubEvent(webEvent(), {}, 'web'));
  });

  it('carries no marker from any place an SDK can put one', () => {
    const all = Object.values(MARKERS).join(' ');
    const event = webEvent({
      message: all,
      logentry: { message: all },
      transaction: `/share/${MARKERS.shareId}`,
      fingerprint: [all],
      server_name: all,
      user: { id: MARKERS.shareId, email: MARKERS.email, ip_address: '203.0.113.9' },
      request: { url: `${ORIGIN}/share/${MARKERS.shareId}`, headers: { Authorization: MARKERS.authorization, Referer: all } },
      breadcrumbs: [{ category: 'console', message: all }, { category: 'navigation', data: { to: `/share/${MARKERS.shareId}` } }],
      extra: { __serialized__: { text: all } },
      tags: { route: `/share/${MARKERS.shareId}`, 'event.origin': all, other: all },
      contexts: { react: { componentStack: all }, trace: { data: { url: all } }, device: { model: { all } } },
      exception: {
        values: [
          {
            type: all,
            value: all,
            module: all,
            mechanism: { type: 'onerror', handled: false, description: all, data: { all }, help_link: all, meta: { errno: { name: all } } },
            stacktrace: {
              frames: [
                { function: all, filename: `${ORIGIN}/share/${MARKERS.shareId}`, abs_path: `${ORIGIN}/auth/apple/?code=${MARKERS.appleCode}`, module: all, context_line: all, pre_context: [all], vars: { all } },
                { function: 'f', filename: `${ORIGIN}${BUNDLE}?token=${MARKERS.resetToken}#${MARKERS.nonce}` },
              ],
            },
          },
        ],
      },
      debug_meta: { images: [{ type: 'sourcemap', code_file: `${ORIGIN}/share/${MARKERS.shareId}`, debug_id: all }] },
    });
    // The control: every marker is there to be found.
    expect(markersIn(JSON.stringify(event)).sort()).toEqual(Object.keys(MARKERS).sort());
    const sent = JSON.stringify(scrubEvent(event, {}, 'web'));
    expect(markersIn(sent)).toEqual([]);
    expect(sent).not.toContain('203.0.113.9');
    expect(sent).toContain('<page>');
    expect(sent).toContain(`app://${BUNDLE}`);
  });

  it('carries no one-time code, wherever it was (#483)', () => {
    // Not in MARKERS: those are also searched for in bytes with real times in them,
    // where six digits can turn up by chance.
    const CODE = '830461';
    const body = JSON.stringify({ email: MARKERS.email, otp: CODE });
    const cause = Object.assign(new Error(`refused ${CODE}`), { code: CODE, body });
    const error = Object.assign(new TypeError(`could not check ${CODE}`, { cause }), { code: CODE });
    const event = webEvent({
      request: { url: `${ORIGIN}/`, data: body },
      breadcrumbs: [{ category: 'fetch', message: CODE, data: { body } }],
      exception: { values: [cause, error].map(({ message }) => ({ type: 'TypeError', value: message })) },
    });
    expect(JSON.stringify(event).split(CODE)).toHaveLength(6);
    const sent = JSON.stringify(scrubEvent(event, { originalException: error }, 'web'));
    expect(sent).toContain('TypeError');
    expect(sent).not.toContain(CODE);
  });

  it('is not sent without an exception, or when reading it throws', () => {
    expect(scrubEvent({ message: 'only text' }, {}, 'web')).toBeNull();
    expect(scrubEvent(null, {}, 'web')).toBeNull();
    const hostile = { exception: { values: new Proxy([1], { get: () => { throw new Error('no'); } }) } };
    expect(scrubEvent(hostile, {}, 'web')).toBeNull();
  });
});

describe('codes', () => {
  // W4: a UUID, an Apple-style code and a reset-token-shaped value.
  const secrets = [MARKERS.shareId, MARKERS.appleCode, MARKERS.resetToken];

  it.each(secrets)('%s leaves neither as a code nor as a name', (secret) => {
    const error = Object.assign(new Error('x'), { code: secret, name: secret });
    const event = webEvent({ exception: { values: [{ type: secret, value: 'x' }] } });
    const sent = scrubEvent(event, { originalException: error }, 'web');
    expect(values(sent)).toEqual([{ type: 'Error' }]);
  });

  it.each([
    ['INVALID_TOKEN', 'INVALID_TOKEN'],
    [401, '401'],
    [100, '100'],
    [599, '599'],
    ['A'.repeat(40), 'A'.repeat(40)],
    ['A'.repeat(41), undefined],
    ['A', undefined],
    ['1ABC', undefined],
    ['INVALID-TOKEN', undefined],
    ['invalid_token', undefined],
    ['INVALID_TOKEN\n', undefined],
    [99, undefined],
    [600, undefined],
    [401.5, undefined],
    ['401', undefined],
    [{}, undefined],
  ])('the code %j gives %j', (code, expected) => {
    expect(safeCode(code)).toBe(expected);
  });

  it('the status stands in for a code that is not allowed', () => {
    expect(safeValue({ code: MARKERS.appleCode, status: 401 })).toBe('401');
  });

  it("a minified React error keeps its number and loses the page's text", () => {
    const message = `Minified React error #418; visit https://react.dev/errors/418?args[]=${MARKERS.question} for more`;
    expect(safeValue(new Error(message))).toBe('React #418');
    expect(safeValue(new Error(`see Minified React error #418; ${MARKERS.question}`))).toBeUndefined();
  });

  it('comes from the thrown error and from each cause, matched to its own exception', () => {
    const cause = Object.assign(new RangeError('inner'), { code: 'INNER_CODE' });
    const error = Object.assign(new TypeError('outer', { cause }), { status: 503 });
    const event = webEvent({ exception: { values: [{ type: 'RangeError', value: 'inner' }, { type: 'TypeError', value: 'outer' }] } });
    expect(values(scrubEvent(event, { originalException: error }, 'web'))).toEqual([
      { type: 'RangeError', value: 'INNER_CODE' },
      { type: 'TypeError', value: '503' },
    ]);
  });

  it('a cause that is its own cause, and more than five causes, end', () => {
    const loop = new Error('a') as Error & { cause?: unknown };
    loop.cause = loop;
    expect(values(scrubEvent(webEvent(), { originalException: loop }, 'web'))).toHaveLength(1);
    const many = webEvent({ exception: { values: Array.from({ length: 9 }, () => ({ type: 'Error' })) } });
    expect(values(scrubEvent(many, {}, 'web'))).toHaveLength(5);
  });

  it('an error whose fields throw when read is still reported', () => {
    const error = {};
    for (const key of ['code', 'status', 'message', 'name', 'cause', 'stack']) {
      Object.defineProperty(error, key, { get: () => { throw new Error(MARKERS.question); } });
    }
    expect(values(scrubEvent(webEvent(), { originalException: error }, 'web'))[0]).toMatchObject({ type: 'TypeError' });
  });

  it.each([['text'], [undefined], [42], [{ a: 1 }]])('a thrown %j gives an event', (thrown) => {
    const event = webEvent({ exception: { values: [{ type: 'UnhandledRejection', value: 'Non-Error' }] } });
    expect(values(scrubEvent(event, { originalException: thrown }, 'web'))).toEqual([{ type: 'UnhandledRejection' }]);
  });
});

describe('names', () => {
  it.each([
    'Error', 'TypeError', 'ChatStreamError', 'NotAllowedError', 'DOMException', 'UnhandledRejection',
    'NSInvalidArgumentException', 'SIGSEGV', 'EXC_BAD_ACCESS', 'C++ Exception',
  ])('%s stays', (name) => expect(safeName(name)).toBe(name));

  it.each([
    'What is zakat', 'my secret Error', 'reader@example.org', `${'a'.repeat(60)}Error`, 'Type-Error', '4Error', '', undefined, 7,
    // On the shape of a class name, and still not one.
    'WhatBreaksTheFastError', 'MarkerException', 'SIGMARKER', 'EXC_MARKER', 'AbortError\n', 'aborterror', 'constructor',
    MARKERS.email, 'https://app.example/share/x', MARKERS.resetToken,
  ])('%j becomes Error', (name) => expect(safeName(name)).toBe('Error'));
});

describe('files on the web', () => {
  it.each([
    [`${ORIGIN}${BUNDLE}`, `app://${BUNDLE}`],
    [`http://127.0.0.1:8080${BUNDLE}?v=1`, `app://${BUNDLE}`],
    [BUNDLE, `app://${BUNDLE}`],
    ['<anonymous>', '<anonymous>'],
    [`${ORIGIN}/share/${MARKERS.shareId}`, '<page>'],
    [`${ORIGIN}/auth/apple/?code=${MARKERS.appleCode}`, '<page>'],
    [`${ORIGIN}/x?u=${BUNDLE}`, '<page>'],
    [`${ORIGIN}/share/x${BUNDLE}`, '<page>'],
    [`${ORIGIN}/_expo/static/js/web/../../../../share/x.js`, '<page>'],
    ['chrome-extension://abc/inject.js', '<page>'],
    [undefined, undefined],
  ])('%s is %s', (file, expected) => expect(safeFile(file, 'web')).toBe(expected));
});

describe('a native crash', () => {
  const CONTAINER = '/private/var/containers/Bundle/Application/6D0E2B1C-1111-4222-8333-444455556666/Ansari.app/Ansari';
  const crash = {
    platform: 'cocoa',
    level: 'fatal',
    release: 'chat.ansari.app@4.0.0+12',
    dist: '12',
    environment: 'production',
    user: { id: 'installation-id' },
    exception: {
      values: [
        {
          type: 'EXC_BAD_ACCESS',
          value: MARKERS.question,
          thread_id: 0,
          mechanism: { type: 'mach', handled: false, meta: { signal: { number: 11, name: 'SIGSEGV' }, mach_exception: { name: MARKERS.answer } } },
          stacktrace: { frames: [{ platform: 'native', function: '-[Foo bar:]', package: CONTAINER, instruction_addr: '0x1041', image_addr: '0x1000', in_app: true }] },
        },
      ],
    },
    threads: { values: [{ id: 0, name: MARKERS.email, crashed: true, current: true, main: true }] },
    debug_meta: { images: [{ type: 'macho', debug_id: DEBUG_ID, code_file: '/Users/someone/Library/Ansari.app/Ansari', image_addr: '0x1000', image_size: 4096, arch: 'arm64' }] },
    contexts: { device: { model: 'iPhone17,1', id: 'installation-id', simulator: false }, os: { name: 'iOS', version: '27.3' }, ota_updates: { update_id: DEBUG_ID, channel: 'preview', emergency_launch_reason: MARKERS.answer } },
    tags: { 'event.origin': 'ios' },
  };

  it('keeps the signal, addresses and last path components only', () => {
    expect(scrubEvent(crash, {}, 'native')).toEqual({
      platform: 'cocoa',
      level: 'fatal',
      release: 'chat.ansari.app@4.0.0+12',
      dist: '12',
      environment: 'production',
      exception: {
        values: [
          {
            type: 'EXC_BAD_ACCESS',
            thread_id: 0,
            mechanism: { type: 'mach', handled: false, meta: { signal: { number: 11 } } },
            stacktrace: { frames: [{ platform: 'native', function: '-[Foo bar:]', package: 'Ansari', instruction_addr: '0x1041', image_addr: '0x1000', in_app: true }] },
          },
        ],
      },
      threads: { values: [{ id: 0, crashed: true, current: true, main: true }] },
      debug_meta: { images: [{ type: 'macho', debug_id: DEBUG_ID, code_file: 'Ansari', image_addr: '0x1000', image_size: 4096, arch: 'arm64' }] },
      contexts: { device: { model: 'iPhone17,1', simulator: false }, os: { name: 'iOS', version: '27.3' }, ota_updates: { update_id: DEBUG_ID, channel: 'preview' } },
      tags: { 'event.origin': 'ios' },
    });
  });

  it("keeps the SDK's fixed name for the JavaScript bundle", () => {
    expect(safeFile('app:///main.jsbundle', 'native')).toBe('app:///main.jsbundle');
    expect(safeFile('C:\\Users\\someone\\x.dll', 'native')).toBe('x.dll');
  });
});
