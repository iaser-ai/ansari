import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';

/**
 * The app check's request, its limit, and what an answer means (#530). The
 * native modules are mocked at their boundary and `fetch` is the platform's.
 */
const native = vi.hoisted(() => ({
  build: '120' as string | null,
  channel: 'production' as string | null,
  broken: false,
}));
vi.mock('expo-application', () => ({
  nativeApplicationVersion: '4.0.0',
  get nativeBuildVersion() {
    return native.build;
  },
}));
vi.mock('expo-updates', () => ({
  get channel() {
    if (native.broken) throw new Error('no channel');
    return native.channel;
  },
}));

import { APP_CHECK_TIMEOUT_MS, askAppCheck, verdictOf, type AppCheckAnswer } from './check';
import { setAuthTokenGetter } from '@/vendor/api-client-react/custom-fetch';

const answer = (over: Partial<AppCheckAnswer> = {}): AppCheckAnswer => ({
  maintenance_mode: false,
  update_available: false,
  force_update_required: false,
  ...over,
});
const json = (body: unknown, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const webOS = Platform.OS;
const ask = () => askAppCheck(new AbortController().signal);

beforeEach(() => {
  Object.assign(native, { build: '120', channel: 'production', broken: false });
  Platform.OS = 'ios';
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('EXPO_PUBLIC_API_URL', 'https://api.test/');
});
afterEach(() => {
  Platform.OS = webOS;
  setAuthTokenGetter(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the request', () => {
  it.each(['ios', 'android'] as const)('on %s is exactly what the released app sends', async (os) => {
    Platform.OS = os;
    fetchMock.mockResolvedValue(json(answer()));
    expect(await ask()).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/api/v2/app-check');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      platform: os,
      native_application_version: '4.0.0',
      native_build_version: '120',
    });
  });

  it('carries no token even when the app has one, and a 401 is just a failed check', async () => {
    const token = vi.fn(async () => 'a.jwt');
    setAuthTokenGetter(token);
    fetchMock.mockResolvedValue(json({ detail: 'no' }, 401));
    expect(await ask()).toBeNull();
    // One request: no refresh, no retry.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(token).not.toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    expect(init.credentials).toBe('omit');
  });

  it.each([null, '', '1.2', 'abc', ' 12'])('is not sent with the build number %j', async (build) => {
    native.build = build;
    expect(await ask()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('on the web (#419)', () => {
  beforeEach(() => {
    Platform.OS = 'web';
  });

  it('names the platform, leaves both versions empty, and carries no token and no cookie', async () => {
    const token = vi.fn(async () => 'a.jwt');
    setAuthTokenGetter(token);
    fetchMock.mockResolvedValue(json(answer()));
    expect(await ask()).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/api/v2/app-check');
    expect(JSON.parse(init.body as string)).toEqual({
      platform: 'web',
      native_application_version: '',
      native_build_version: '',
    });
    expect(token).not.toHaveBeenCalled();
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    expect(init.credentials).toBe('omit');
  });

  it.each(
    [false, true].flatMap((update_available) =>
      [false, true].map((force_update_required) => ({ update_available, force_update_required })),
    ),
  )('only maintenance means anything, with %j', async (updates) => {
    fetchMock.mockImplementation(async () => json(answer(updates)));
    expect(await ask()).toBe('ok');
    fetchMock.mockImplementation(async () => json(answer({ ...updates, maintenance_mode: true })));
    expect(await ask()).toBe('maintenance');
  });
});

describe.each(['ios', 'web'] as const)('a failed check on %s is null', (os) => {
  beforeEach(() => {
    Platform.OS = os;
  });


  it('when the network fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    expect(await ask()).toBeNull();
  });

  // The body asks for everything, so only the status can be what refuses it.
  const alarming = answer({ maintenance_mode: true, force_update_required: true });
  it.each([400, 429, 500, 503])('on a %i', async (status) => {
    fetchMock.mockResolvedValue(json(alarming, status));
    expect(await ask()).toBeNull();
  });

  it.each([
    ['not JSON', '<html>'],
    ['null', 'null'],
    ['a missing field', { maintenance_mode: true, update_available: true }],
    ['a field that is not a boolean', { ...alarming, maintenance_mode: 'true' }],
  ])('on %s', async (_name, body) => {
    fetchMock.mockResolvedValue(json(body));
    expect(await ask()).toBeNull();
  });

  it.each([
    ['headers', () => new Promise<Response>(() => {})],
    ['body', async () => ({ ok: true, json: () => new Promise(() => {}) }) as unknown as Response],
  ])('when the %s stall past the limit, which also aborts the request', async (_name, stalled) => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(stalled);
    let result: unknown = 'pending';
    void ask().then((verdict) => (result = verdict));
    await vi.advanceTimersByTimeAsync(APP_CHECK_TIMEOUT_MS - 1);
    expect(result).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBeNull();
    expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true);
  });

  it('the limit is five seconds', () => expect(APP_CHECK_TIMEOUT_MS).toBe(5_000));
});

describe('what an answer means', () => {
  const all = answer({ maintenance_mode: true, update_available: true, force_update_required: true });

  it('maintenance, then a required update, then an offered one', () => {
    expect(verdictOf(all, 'production')).toBe('maintenance');
    expect(verdictOf({ ...all, maintenance_mode: false }, 'production')).toBe('update-required');
    expect(verdictOf(answer({ update_available: true }), 'production')).toBe('update-available');
    expect(verdictOf(answer(), 'production')).toBe('ok');
  });

  it.each(['development', 'preview', '', null])('channel %j ignores build numbers but not maintenance', async (channel) => {
    native.channel = channel;
    fetchMock.mockImplementation(async () => json({ ...all, maintenance_mode: false }));
    expect(await ask()).toBe('ok');
    fetchMock.mockImplementation(async () => json(all));
    expect(await ask()).toBe('maintenance');
  });

  it('a channel that cannot be read is not a store build', async () => {
    fetchMock.mockImplementation(async () => json({ ...all, maintenance_mode: false }));
    expect(await ask()).toBe('update-required');
    native.broken = true;
    expect(await ask()).toBe('ok');
  });
});
