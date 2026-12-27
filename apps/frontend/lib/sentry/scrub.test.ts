import { describe, expect, it } from 'vitest';

import cases from '../../tests/fixtures/scrub-cases.json';
import { MARKERS, markersIn } from '../../tests/fixtures/sentry-markers';
import { codeOf, safeCode, safeName } from './fields';
import { safeFile, scrubEvent, type ScrubPlatform } from './scrub';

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

type Sent = { exception: { values: Record<string, unknown>[] }; tags?: Record<string, unknown> };
const values = (event: unknown) => (event as Sent).exception.values;
const codeIn = (event: unknown) => (event as Sent).tags?.error_code;

/** The same, with a field nobody knows at every level. */
function plant(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plant);
  if (typeof value !== 'object' || value === null) return value;
  return { zz_unknown: MARKERS.question, ...Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, plant(inner)])) };
}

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
      tags: { route: `/share/${MARKERS.shareId}`, 'event.origin': all, error_code: all, other: all },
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
    expect(sent).toMatchObject({ tags: { route: '/share/[id]', name_withheld: 'true' } });
    expect(codeIn(sent)).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain(secret);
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
    expect(codeOf({ code: MARKERS.appleCode, status: 401 })).toBe('401');
  });

  it("a minified React error keeps its number and loses the page's text", () => {
    const message = `Minified React error #418; visit https://react.dev/errors/418?args[]=${MARKERS.question} for more`;
    expect(codeOf(new Error(message))).toBe('React #418');
    expect(codeOf(new Error(`see Minified React error #418; ${MARKERS.question}`))).toBeUndefined();
  });

  const chain = (...codes: unknown[]) =>
    codes.reduceRight<Error | undefined>((cause, code) => Object.assign(new Error('x', { cause }), { code }), undefined);

  it.each([
    ["the thrown error's own", ['OUTER', 'MIDDLE', 'INNER'], 'OUTER'],
    ["else the nearest cause's", [undefined, 'MIDDLE', 'INNER'], 'MIDDLE'],
    ['a private one is passed over, not shortened', [MARKERS.appleCode, MARKERS.shareId, 'INNER'], 'INNER'],
    ['none', [undefined, MARKERS.resetToken, undefined], undefined],
  ])('one tag for the whole chain: %s', (_label, codes, expected) => {
    const event = webEvent({ exception: { values: codes.map(() => ({ type: 'Error', value: 'x' })) } });
    for (const platform of ['web', 'phone'] as const) {
      const sent = scrubEvent(event, { originalException: chain(...codes) }, platform);
      expect(codeIn(sent)).toBe(expected);
      expect(values(sent)).toEqual(codes.map(() => ({ type: 'Error' })));
    }
  });

  it('a status and a React number are codes too', () => {
    expect(codeIn(scrubEvent(webEvent(), { originalException: Object.assign(new TypeError('x'), { status: 503 }) }, 'web'))).toBe('503');
    expect(codeIn(scrubEvent(webEvent(), { originalException: new TypeError('Minified React error #418; x') }, 'web'))).toBe('React #418');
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
    'ZodError', 'InternalError',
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

/** Reports as the SDK makes them, on the web and on a phone, and what of each is sent. */
describe('the shared cases', () => {
  const each = cases.flatMap(({ name, on, event, sent }) => on.map((platform) => ({ name, platform: platform as ScrubPlatform, event, sent })));

  it.each(each)('$name ($platform)', ({ platform, event, sent }) => {
    expect(scrubEvent(event, {}, platform)).toEqual(sent);
  });

  it('name only platforms that there are, and both of them', () => {
    expect([...new Set(cases.flatMap(({ on }) => on))].sort()).toEqual(['phone', 'web']);
  });

  it('a whole report from a phone, with an unknown field at every level', () => {
    const { event, sent } = cases[0];
    const planted = plant(event);
    expect(JSON.stringify(planted).match(/zz_unknown/g)?.length).toBeGreaterThan(15);
    expect(scrubEvent(planted, {}, 'phone')).toEqual(sent);
  });
});

/** The ten details of the phone, and what each may be (#534, P20). */
describe("the phone's details", () => {
  const TEXTS = ['model', 'manufacturer', 'brand', 'family'];
  const SIZES = ['memory_size', 'free_memory', 'storage_size', 'free_storage'];
  const report = (device: object, more: object = {}) => ({ exception: { values: [{ type: 'Error' }] }, contexts: { device }, ...more });
  const sentFor = (device: object, platform: ScrubPlatform = 'phone') =>
    (scrubEvent(report(device), {}, platform) as { contexts?: { device?: object } }).contexts?.device;

  const passes = (keys: string[], given: unknown[]) => keys.flatMap((key) => given.map((value) => ({ key, value })));
  const GOOD = [
    // The first ones as release builds on both systems gave them.
    ...passes(['model'], ['iPhone18,3', 'sdk_gphone64_arm64']),
    ...passes(['manufacturer', 'brand'], ['Google', 'google']),
    ...passes(['family'], ['iOS', 'sdk_gphone64_arm64']),
    ...passes(TEXTS, ['Pixel 9 Pro (5G)', 'SM-S938B', 'moto g+', '3', 'a'.repeat(40)]),
    ...passes(SIZES, [25_769_803_776, 224_968_704, 4_104_716_288, 0, Number.MAX_SAFE_INTEGER]),
    ...passes(['locale'], ['en_US', 'ar-EG', 'zh-Hans-CN', 'en', 'a'.repeat(35)]),
    ...passes(['timezone'], ['UTC', 'Asia/Riyadh', 'America/Argentina/Buenos_Aires', 'Etc/GMT+3', 'a'.repeat(64)]),
  ];
  const NOT_TEXT = [7, null, true, {}, ['Pixel'], ''];
  const BAD = [
    ...passes(TEXTS, [
      ...NOT_TEXT, MARKERS.email, '/var/mobile/Containers', 'What is zakat?', 'a'.repeat(41), ' Pixel', '(Pixel', 'Pixel\n', 'Galaxy ş', 'زكاة', 'a:b', 'a"b',
    ]),
    ...passes(SIZES, ['What is zakat', '4104716288', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY, null, true, {}, [1]]),
    ...passes(['locale', 'timezone'], [...NOT_TEXT, 'en US', 'en:US', 'en.US', 'en_ÜS', 'عربي', '_en', '1en', 'en_US\n', MARKERS.email]),
    ...passes(['locale'], ['a', 'a'.repeat(36), 'en/US', 'en+US']),
    ...passes(['timezone'], ['a'.repeat(65), 'a/b/c/d', 'Asia//Riyadh', 'Asia/Riyadh/', 'Asia/', '/Asia', '+03', 'GMT+03:00']),
  ];

  it.each(GOOD)('$key may be $value', ({ key, value }) => {
    expect(sentFor({ [key]: value })).toEqual({ [key]: value });
    expect(sentFor({ [key]: value }, 'web')).toBeUndefined();
  });

  it.each(BAD)('$key may not be $value: it is left out, not cut', ({ key, value }) => {
    expect(sentFor({ [key]: value, simulator: true })).toEqual({ simulator: true });
  });

  it.each(['id', 'name', 'model_id', 'permissions', 'battery_level', 'orientation', 'connection_type', 'boot_time'])('%s is never sent', (key) => {
    for (const value of ['Pixel', 7, true]) expect(sentFor({ [key]: value })).toBeUndefined();
  });

  it('come from the device context alone', () => {
    const ten = Object.fromEntries([...new Set(GOOD.map(({ key }) => key))].map((key) => [key, GOOD.find((one) => one.key === key)?.value]));
    expect(Object.keys(ten)).toHaveLength(10);
    expect(sentFor(ten)).toEqual(ten);
    const elsewhere = report({}, {
      ...ten,
      device: ten,
      tags: { ...ten, device: ten },
      extra: { ...ten, device: ten },
      user: ten,
      contexts: { ...ten, os: ten, app: ten, culture: ten, ota_updates: ten, Device: ten },
    });
    const thrown = Object.assign(new Error('x'), ten, { contexts: { device: ten }, device: ten });
    const hint = { originalException: thrown, contexts: { device: ten }, captureContext: { contexts: { device: ten } }, data: ten };
    expect(scrubEvent(elsewhere, hint, 'phone')).toEqual({ exception: { values: [{ type: 'Error' }] } });
  });
});

describe('a name that is withheld, and the code of a cause', () => {
  const named = (name: string, extra: object = {}) => Object.assign(new Error('x'), { name }, extra);
  const scrub = (types: unknown[], thrown: unknown) =>
    scrubEvent({ platform: 'javascript', exception: { values: types.map((type) => ({ type })) } }, { originalException: thrown }, 'phone');

  it('is told by the thrown error, where the SDK calls it Error', () => {
    expect(scrub(['Error'], named('MarkerError'))).toMatchObject({ tags: { name_withheld: 'true' } });
    expect(scrub(['Error'], named('AbortError'))).not.toHaveProperty('tags');
    expect(scrub(['Error'], named('Error'))).not.toHaveProperty('tags');
  });

  it('is told by a cause', () => {
    const thrown = named('TypeError', { cause: named('MarkerError') });
    expect(scrub(['MarkerError', 'TypeError'], thrown)).toMatchObject({ tags: { name_withheld: 'true' } });
  });

  it('a cause gives its code only when the exception has its own name', () => {
    const thrown = named('TypeError', { cause: named('OneMarkerError', { code: 'INNER_CODE' }) });
    expect(scrub(['OneMarkerError', 'TypeError'], thrown)).toMatchObject({ tags: { error_code: 'INNER_CODE' } });
    expect(codeIn(scrub(['OtherMarkerError', 'TypeError'], thrown))).toBeUndefined();
  });

  it('something thrown without a name keeps its code', () => {
    expect(scrub(['Error'], { code: 'USER_GONE' })).toEqual({
      platform: 'javascript',
      exception: { values: [{ type: 'Error' }] },
      tags: { error_code: 'USER_GONE' },
    });
  });
});
