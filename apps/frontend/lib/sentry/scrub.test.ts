import { describe, expect, it } from 'vitest';

import cases from '../../tests/fixtures/scrub-cases.json';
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

/**
 * The cases that every scrub must answer alike: this one, and the two in Swift
 * and Kotlin. `on` says which scrubs a case is for. This one answers the
 * native cases too, since it is what the other two are held to; but not the
 * `native_only` ones. They are the rule that a crash of the old app is dropped,
 * and JavaScript has no crash of an earlier app.
 */
describe('the shared cases', () => {
  const mode = (on: string) => (on === 'web' ? 'web' : 'native');
  const each = cases.filter((one) => !('native_only' in one)).flatMap(({ name, on, event, sent }) => [...new Set(on.map(mode))].map((platform) => ({ name, platform, event, sent }) as const));

  it.each(each)('$name ($platform)', ({ platform, event, sent }) => {
    expect(scrubEvent(event, {}, platform)).toEqual(sent);
  });

  it('name only scrubs that there are, and all of them', () => {
    expect([...new Set(cases.flatMap(({ on }) => on))].sort()).toEqual(['android', 'ios', 'phone-js', 'web']);
  });

  it.each(cases.filter(({ name }) => name.startsWith('a whole')))('$name, with an unknown field at every level', ({ event, sent }) => {
    const plant = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(plant);
      if (typeof value !== 'object' || value === null) return value;
      return { zz_unknown: MARKERS.question, ...Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, plant(inner)])) };
    };
    const planted = plant(event);
    expect(JSON.stringify(planted).match(/zz_unknown/g)?.length).toBeGreaterThan(15);
    expect(scrubEvent(planted, {}, 'native')).toEqual(sent);
  });
});

describe('a name that is withheld, and the code of a cause', () => {
  const named = (name: string, extra: object = {}) => Object.assign(new Error('x'), { name }, extra);
  const scrub = (types: unknown[], thrown: unknown) =>
    scrubEvent({ platform: 'javascript', exception: { values: types.map((type) => ({ type })) } }, { originalException: thrown }, 'native');

  it('is told by the thrown error, where the SDK calls it Error', () => {
    expect(scrub(['Error'], named('MarkerError'))).toMatchObject({ tags: { name_withheld: 'true' } });
    expect(scrub(['Error'], named('AbortError'))).not.toHaveProperty('tags');
    expect(scrub(['Error'], named('Error'))).not.toHaveProperty('tags');
  });

  it('is told by a cause', () => {
    const thrown = named('TypeError', { cause: named('MarkerError') });
    expect(scrub(['MarkerError', 'TypeError'], thrown)).toMatchObject({ tags: { name_withheld: 'true' } });
  });

  it('a cause gives its code to the exception with its own name only', () => {
    const thrown = named('TypeError', { cause: named('OneMarkerError', { code: 'INNER_CODE' }) });
    expect(values(scrub(['OneMarkerError', 'TypeError'], thrown))).toEqual([{ type: 'Error', value: 'INNER_CODE' }, { type: 'TypeError' }]);
    expect(values(scrub(['OtherMarkerError', 'TypeError'], thrown))).toEqual([{ type: 'Error' }, { type: 'TypeError' }]);
  });

  it('something thrown without a name keeps its code', () => {
    expect(scrub(['Error'], { code: 'USER_GONE' })).toEqual({ platform: 'javascript', exception: { values: [{ type: 'Error', value: 'USER_GONE' }] } });
  });
});
