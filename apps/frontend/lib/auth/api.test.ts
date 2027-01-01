import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthError, createAuthApi, needsCode } from '@/lib/auth/api';
import {
  customFetch,
  setAuthTokenGetter,
  setBaseUrl,
} from '@/vendor/api-client-react/custom-fetch';

/**
 * The apps/auth client against a fetch double. What it must hold on every
 * platform: one bearer transport (no cookies: `credentials: 'omit'` on every
 * request), the session token only where a session is needed, the apps/api JWT
 * never sent to apps/auth, and `X-Ansari-Client` on every call. The response
 * shapes themselves are pinned against a REAL apps/auth in
 * apps/auth/tests/frontend-client.test.ts.
 */

const AUTH = 'https://auth.test';
const API = 'https://api.test';

type Call = { url: string; init: RequestInit & { headers: Headers } };
let calls: Call[];
let reply: () => Response | Promise<Response>;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const SESSION_BODY = {
  token: 'session-abc',
  user: { id: 'u1', email: 'a@example.com', first_name: 'Amina', last_name: null },
};

beforeEach(() => {
  calls = [];
  reply = () => json(200, SESSION_BODY);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit & { headers: Headers }) => {
    calls.push({ url: String(url), init });
    return reply();
  });
  setBaseUrl(API);
  // The provider's getter: the apps/api JWT. It must never reach apps/auth.
  setAuthTokenGetter(() => 'APP-JWT');
});

afterEach(() => {
  vi.unstubAllGlobals();
  setBaseUrl(null);
  setAuthTokenGetter(null);
});

const api = createAuthApi({ baseUrl: AUTH, clientId: 'askansari-ios' });

describe('one bearer transport', () => {
  const paths: [string, () => Promise<unknown>, () => Response][] = [
    ['sign-in', () => api.signIn('a@example.com', 'pw'), () => json(200, SESSION_BODY)],
    [
      'sign-up',
      () => api.signUp({ email: 'a@example.com', password: 'pw' }),
      () => json(200, SESSION_BODY),
    ],
    ['token', () => api.mintJwt('session-abc'), () => json(200, { token: 'jwt' })],
    ['sign-out', () => api.signOut('session-abc'), () => json(200, { success: true })],
    [
      'request-password-reset',
      () => api.requestPasswordReset('a@example.com'),
      () => json(200, { status: true }),
    ],
    [
      'reset-password',
      () => api.resetPassword('reset-tok', 'New-pass-123!'),
      () => json(200, { status: true }),
    ],
    ['verify-email', () => api.verifyEmail('a@example.com', '123456'), () => json(200, { status: true, token: null })],
    ['apps/api (customFetch)', () => customFetch('/api/v2/threads'), () => json(200, [])],
  ];

  it.each(paths)('%s sends credentials: omit', async (_label, call, response) => {
    reply = response;
    await call();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.credentials).toBe('omit');
  });

  it('a caller cannot turn cookies back on', async () => {
    reply = () => json(200, []);
    await customFetch('/api/v2/threads', { credentials: 'include' });
    expect(calls[0]!.init.credentials).toBe('omit');
  });
});

describe('what each call sends', () => {
  it('sign-in: POST, credentials in the body, client id, no bearer at all', async () => {
    const session = await api.signIn('a@example.com', 'pw');
    const { url, init } = calls[0]!;
    expect(url).toBe(`${AUTH}/api/auth/sign-in/email`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ email: 'a@example.com', password: 'pw' });
    expect(init.headers.get('x-ansari-client')).toBe('askansari-ios');
    expect(init.headers.get('authorization')).toBeNull();
    expect(session).toEqual({ sessionToken: 'session-abc', firstName: 'Amina', lastName: '' });
  });

  it('sign-up: the names and the mail-list opt-in go in the body', async () => {
    await api.signUp({
      email: 'a@example.com',
      password: 'pw',
      firstName: 'Amina',
      lastName: 'Yusuf',
      registerToMailList: true,
    });
    const { url, init } = calls[0]!;
    expect(url).toBe(`${AUTH}/api/auth/sign-up/email`);
    expect(JSON.parse(String(init.body))).toEqual({
      email: 'a@example.com',
      password: 'pw',
      first_name: 'Amina',
      last_name: 'Yusuf',
      register_to_mail_list: true,
    });
    expect(init.headers.get('x-ansari-client')).toBe('askansari-ios');
    expect(init.headers.get('authorization')).toBeNull();
  });

  it('sign-up defaults the opt-in to false', async () => {
    await api.signUp({ email: 'a@example.com', password: 'pw' });
    expect(JSON.parse(String(calls[0]!.init.body)).register_to_mail_list).toBe(false);
  });

  it('/token: GET with the SESSION token as the bearer, never the apps/api JWT', async () => {
    reply = () => json(200, { token: 'fresh-jwt' });
    expect(await api.mintJwt('session-abc')).toBe('fresh-jwt');
    const { url, init } = calls[0]!;
    expect(url).toBe(`${AUTH}/api/auth/token`);
    expect(init.method).toBe('GET');
    expect(init.headers.get('authorization')).toBe('Bearer session-abc');
    expect(init.headers.get('x-ansari-client')).toBe('askansari-ios');
  });

  it('a provider post and /token end with the signal they are given (#535)', async () => {
    const { signal } = new AbortController();
    await api.signInWithProvider('google', { token: 't', nonce: 'n' }, signal);
    reply = () => json(200, { token: 'fresh-jwt' });
    await api.mintJwt('session-abc', signal);
    expect(calls.map(({ init }) => init.signal)).toEqual([signal, signal]);
  });

  it('sign-out: POST with the session token as the bearer', async () => {
    reply = () => json(200, { success: true });
    await api.signOut('session-abc');
    const { url, init } = calls[0]!;
    expect(url).toBe(`${AUTH}/api/auth/sign-out`);
    expect(init.method).toBe('POST');
    expect(init.headers.get('authorization')).toBe('Bearer session-abc');
    // It outlives the page: nobody waits for it at a log-out (#535).
    expect(init.keepalive).toBe(true);
  });

  it('request-password-reset: POST the email, no bearer', async () => {
    reply = () => json(200, { status: true, message: 'If this email exists…' });
    await api.requestPasswordReset('a@example.com');
    const { url, init } = calls[0]!;
    expect(url).toBe(`${AUTH}/api/auth/request-password-reset`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ email: 'a@example.com' });
    expect(init.headers.get('authorization')).toBeNull();
    expect(init.headers.get('x-ansari-client')).toBe('askansari-ios');
  });

  it('reset-password: the token goes in the BODY, never the URL; no bearer', async () => {
    reply = () => json(200, { status: true });
    await api.resetPassword('reset-tok', 'New-pass-123!');
    const { url, init } = calls[0]!;
    expect(url).toBe(`${AUTH}/api/auth/reset-password`);
    expect(url).not.toContain('reset-tok');
    expect(JSON.parse(String(init.body))).toEqual({ token: 'reset-tok', newPassword: 'New-pass-123!' });
    expect(init.headers.get('authorization')).toBeNull();
  });

  it('the apps/api JWT goes to base-URL requests only', async () => {
    reply = () => json(200, []);
    await customFetch('/api/v2/threads');
    await customFetch(`${AUTH}/anything`);
    expect(calls[0]!.url).toBe(`${API}/api/v2/threads`);
    expect(calls[0]!.init.headers.get('authorization')).toBe('Bearer APP-JWT');
    expect(calls[1]!.init.headers.get('authorization')).toBeNull();
  });
});

describe('failures become AuthErrors the provider can classify', () => {
  async function failure(call: () => Promise<unknown>): Promise<AuthError> {
    try {
      await call();
    } catch (error) {
      expect(error).toBeInstanceOf(AuthError);
      return error as AuthError;
    }
    throw new Error('expected a failure');
  }

  it('401 from sign-in keeps the status and the server message', async () => {
    reply = () => json(401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' });
    const error = await failure(() => api.signIn('a@example.com', 'wrong'));
    expect([error.status, error.endpoint, error.message]).toEqual([
      401,
      'sign-in',
      'Invalid email or password',
    ]);
  });

  it('409 from sign-up keeps the server message and code', async () => {
    reply = () => json(409, { code: 'USER_ALREADY_EXISTS', message: 'An account with this email already exists' });
    const error = await failure(() => api.signUp({ email: 'a@example.com', password: 'pw' }));
    expect([error.status, error.endpoint, error.message]).toEqual([
      409,
      'sign-up',
      'An account with this email already exists',
    ]);
    // A guest's retry tells "already signed up" by this (#484).
    expect(error.code).toBe('USER_ALREADY_EXISTS');
  });

  it.each([
    ['20', 20],
    ['0', 0],
    [undefined, undefined],
    ['', undefined],
    ['soon', undefined],
    ['-5', undefined],
  ])('a 429 carries the wait it gives (X-Retry-After: %s)', async (header, seconds) => {
    reply = () => json(429, {}, header === undefined ? {} : { 'x-retry-after': header });
    const error = await api.signUp({ email: 'a@example.com', password: 'pw' }).catch((e: unknown) => e as AuthError);
    expect((error as AuthError).retryAfterSeconds).toBe(seconds);
  });

  it('429 is a rate limit, whatever the body', async () => {
    reply = () => json(429, { message: 'Too many requests' }, { 'x-retry-after': '60' });
    const error = await failure(() => api.signIn('a@example.com', 'pw'));
    expect([error.status, error.endpoint]).toEqual([429, 'sign-in']);
    expect(error.message).toMatch(/too many attempts/i);
  });

  it('5xx is unavailable, never a credentials error', async () => {
    reply = () => json(503, { message: 'down' });
    const error = await failure(() => api.signIn('a@example.com', 'pw'));
    expect(error.status).toBe(503);
    expect(error.message).toMatch(/unavailable/i);
  });

  it('a network error is status 0', async () => {
    reply = () => {
      throw new TypeError('Network request failed');
    };
    const error = await failure(() => api.signIn('a@example.com', 'pw'));
    expect([error.status, error.endpoint]).toEqual([0, 'sign-in']);
  });

  it('a 200 of the wrong shape is status 0, not a session', async () => {
    reply = () => json(200, { user: { id: 'u1' } });
    const error = await failure(() => api.signIn('a@example.com', 'pw'));
    expect(error.status).toBe(0);
  });

  it('400 from reset-password keeps the server message (the screen keys on it)', async () => {
    reply = () => json(400, { code: 'INVALID_TOKEN', message: 'Invalid or expired reset token' });
    const error = await failure(() => api.resetPassword('dead', 'New-pass-123!'));
    expect([error.status, error.endpoint, error.message]).toEqual([
      400,
      'reset-password',
      'Invalid or expired reset token',
    ]);
  });

  it('401 from /token is tagged as the token endpoint', async () => {
    reply = () => json(401, { message: 'Unauthorized' });
    const error = await failure(() => api.mintJwt('dead-session'));
    expect([error.status, error.endpoint]).toEqual([401, 'token']);
  });
});

/** #483: while the service requires a proven address. */
describe('a sign-up that gets no session', () => {
  const GUEST = 'guest_12nWBkHpsf@ansari.chat';
  const answer = (emailVerified?: boolean) =>
    json(200, { token: null, user: { id: 'u1', first_name: 'Amina', last_name: null, emailVerified } });
  const signUp = (email: string) => api.signUp({ email, password: 'pw' }).catch((error: unknown) => error);
  const paths = () => calls.map(({ url }) => url.replace(`${AUTH}/api/auth`, ''));

  it('not verified: the code is needed, and nothing more is sent', async () => {
    reply = () => answer(false);
    const error = (await signUp('a@example.com')) as AuthError;
    expect(needsCode(error)).toBe(true);
    expect([error.endpoint, error.code, error.copy?.key]).toEqual(['sign-up', 'EMAIL_NOT_VERIFIED', 'auth:emailNotVerified']);
    expect(paths()).toEqual(['/sign-up/email']);
  });

  it('a guest, verified when made: logged in at once, with the same address and password', async () => {
    reply = () => (calls.length === 1 ? answer(true) : json(200, SESSION_BODY));
    expect(await signUp(GUEST)).toEqual({ sessionToken: 'session-abc', firstName: 'Amina', lastName: '' });
    expect(paths()).toEqual(['/sign-up/email', '/sign-in/email']);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ email: GUEST, password: 'pw' });
  });

  it("a guest whose log-in fails: the log-in's own error", async () => {
    reply = () => (calls.length === 1 ? answer(true) : json(503, {}));
    expect(await signUp(GUEST)).toMatchObject({ name: 'AuthError', endpoint: 'sign-in', status: 503 });
  });

  it.each([
    ['verified, and no guest', 'a@example.com', () => answer(true)],
    ['a guest, with no word on verified', GUEST, () => answer()],
    ['no token field at all', GUEST, () => json(200, { user: { id: 'u1', emailVerified: true } })],
    ['an empty token', GUEST, () => json(200, { token: '', user: { id: 'u1', emailVerified: true } })],
  ])('%s: an answer that cannot be read, and no log-in', async (_label, email, response) => {
    reply = response;
    const error = await signUp(email);
    expect(error).toMatchObject({ name: 'AuthError', endpoint: 'sign-up', status: 0 });
    expect(needsCode(error)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it.each([true, false, undefined])('with a token it is a session, as before (emailVerified: %s)', async (emailVerified) => {
    reply = () => json(200, { ...SESSION_BODY, user: { ...SESSION_BODY.user, emailVerified } });
    expect(await signUp(GUEST)).toMatchObject({ sessionToken: 'session-abc' });
    expect(calls).toHaveLength(1);
  });

  it('a log-in refused for the same reason needs the code too; another 403 does not', async () => {
    const signIn = () => api.signIn('a@example.com', 'pw').catch((error: unknown) => error);
    reply = () => json(403, { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' });
    const error = await signIn();
    expect(needsCode(error)).toBe(true);
    expect(error).toMatchObject({ endpoint: 'sign-in', status: 403, copy: { key: 'auth:emailNotVerified' } });
    reply = () => json(403, { code: 'BANNED_USER', message: 'x' });
    expect(needsCode(await signIn())).toBe(false);
    expect(needsCode(new Error('EMAIL_NOT_VERIFIED'))).toBe(false);
  });
});

describe('verifyEmail (#483)', () => {
  const CODE = '830461';
  const SERVER_TEXT = 'Invalid OTP';
  const verify = () => api.verifyEmail('a@example.com', CODE);

  it('posts exactly the address and the code, with no bearer', async () => {
    reply = () => json(200, { status: true, token: null, user: { id: 'u1' } });
    await expect(verify()).resolves.toBeUndefined();
    const { url, init } = calls[0]!;
    expect(url).toBe(`${AUTH}/api/auth/email-otp/verify-email`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ email: 'a@example.com', otp: CODE });
    expect(init.headers.get('x-ansari-client')).toBe('askansari-ios');
    expect(init.headers.get('authorization')).toBeNull();
  });

  const cases: [string, () => Response | Promise<Response>, number, string, string | undefined][] = [
    ['INVALID_OTP', () => json(400, { code: 'INVALID_OTP', message: SERVER_TEXT }), 400, 'auth:codeInvalid', 'INVALID_OTP'],
    ['OTP_EXPIRED', () => json(400, { code: 'OTP_EXPIRED', message: SERVER_TEXT }), 400, 'auth:codeExpired', 'OTP_EXPIRED'],
    ['TOO_MANY_ATTEMPTS', () => json(403, { code: 'TOO_MANY_ATTEMPTS', message: SERVER_TEXT }), 403, 'auth:codeTooManyTries', 'TOO_MANY_ATTEMPTS'],
    ['another refusal', () => json(400, { code: 'VALIDATION_ERROR', message: SERVER_TEXT }), 400, 'auth:codeFailed', 'VALIDATION_ERROR'],
    ['the route closed: an empty 404', () => new Response(null, { status: 404 }), 404, 'auth:codeFailed', undefined],
    ['429', () => json(429, { message: SERVER_TEXT }), 429, 'auth:tooMany', undefined],
    ['500', () => json(500, { message: SERVER_TEXT }), 500, 'auth:unavailable', undefined],
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch')), 0, 'auth:unreachable', undefined],
    ['a 200 that does not say so', () => json(200, { status: false }), 0, 'auth:unreachable', undefined],
  ];

  it.each(cases)('%s: a fixed text, and neither the server’s words nor the code typed', async (_label, response, status, key, code) => {
    reply = response;
    const error = (await verify().catch((e: unknown) => e)) as AuthError;
    expect(error).toBeInstanceOf(AuthError);
    expect([error.endpoint, error.status, error.copy?.key, error.code]).toEqual(['verify-email', status, key, code]);
    const all = [error, error.cause].map((e) => `${String(e)} ${JSON.stringify(e)} ${(e as Error | undefined)?.stack ?? ''}`).join(' ');
    expect(all).not.toContain(CODE);
    expect(all).not.toContain(SERVER_TEXT);
  });
});

describe('signInWithProvider (#466, section 1 and S9)', () => {
  const ID_TOKEN = { token: 'header.payload.sig', nonce: 'n'.repeat(64) };

  async function refusal(
    response: () => Response | Promise<Response>,
    provider: 'google' | 'apple' = 'google',
  ): Promise<AuthError> {
    reply = response;
    try {
      await api.signInWithProvider(provider, ID_TOKEN);
    } catch (error) {
      expect(error).toBeInstanceOf(AuthError);
      return error as AuthError;
    }
    throw new Error('expected the call to fail');
  }

  it('posts exactly {provider, idToken: {token, nonce}} to /sign-in/social and returns the session', async () => {
    const session = await api.signInWithProvider('google', ID_TOKEN);
    expect(session).toEqual({ sessionToken: 'session-abc', firstName: 'Amina', lastName: '' });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`${AUTH}/api/auth/sign-in/social`);
    expect(call?.init.method).toBe('POST');
    expect(new Headers(call?.init.headers).get('content-type')).toBe('application/json');
    expect(new Headers(call?.init.headers).get('x-ansari-client')).toBe('askansari-ios');
    expect(new Headers(call?.init.headers).get('authorization')).toBeNull();
    expect(JSON.parse(String(call?.init.body))).toEqual({
      provider: 'google',
      idToken: { token: ID_TOKEN.token, nonce: ID_TOKEN.nonce },
    });
  });

  it("Apple's name goes as idToken.user.name with only the parts given", async () => {
    await api.signInWithProvider('apple', { ...ID_TOKEN, user: { name: { firstName: 'Amina' } } });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      provider: 'apple',
      idToken: { ...ID_TOKEN, user: { name: { firstName: 'Amina' } } },
    });
  });

  it('the key set is exact: extra keys a caller smuggles in are never sent', async () => {
    await api.signInWithProvider('apple', {
      ...ID_TOKEN,
      accessToken: 'x',
      refreshToken: 'y',
      expiresAt: 1,
      user: { name: { firstName: 'A', lastName: 'B', middle: 'C' }, email: 'e@x' },
    } as never);
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(Object.keys(body).sort()).toEqual(['idToken', 'provider']);
    expect(Object.keys(body.idToken).sort()).toEqual(['nonce', 'token', 'user']);
    expect(Object.keys(body.idToken.user)).toEqual(['name']);
    expect(Object.keys(body.idToken.user.name).sort()).toEqual(['firstName', 'lastName']);
  });

  it('a name with no part is not sent at all', async () => {
    await api.signInWithProvider('apple', { ...ID_TOKEN, user: { name: {} } });
    expect(JSON.parse(String(calls[0]?.init.body)).idToken).toEqual(ID_TOKEN);
  });

  const SERVER_TEXT = 'account not linked';
  const cases: [string, () => Response, number, string][] = [
    ['400 (request shape)', () => json(400, { code: 'X', message: SERVER_TEXT }), 400, "Couldn't sign in with Google. Use your email below."],
    ['404, empty body (variant or not configured)', () => new Response(null, { status: 404 }), 404, "Couldn't sign in with Google. Use your email below."],
    ['401 (verification)', () => json(401, { code: 'INVALID_TOKEN', message: SERVER_TEXT }), 401, "Couldn't sign in with Google. Use your email below."],
    ['403 (origin check)', () => json(403, { code: 'INVALID_ORIGIN', message: SERVER_TEXT }), 403, "Couldn't sign in with Google. Use your email below."],
    ['401 OAUTH_LINK_ERROR (the email has an account)', () => json(401, { code: 'OAUTH_LINK_ERROR', message: SERVER_TEXT }), 401, 'An Ansari account already uses this email. Sign in the way you did before, or choose Forgot password to set a password.'],
    ['403 BANNED_USER', () => json(403, { code: 'BANNED_USER', message: SERVER_TEXT }), 403, 'You have been banned from this application. Please contact support if you believe this is an error.'],
    ['429', () => json(429, { message: SERVER_TEXT }), 429, 'Too many attempts. Please wait a minute and try again.'],
    ['503 SERVICE_UNAVAILABLE', () => json(503, { code: 'SERVICE_UNAVAILABLE' }), 503, "Couldn't reach Ansari. Check your connection and try again."],
    ['500', () => json(500, { message: SERVER_TEXT }), 500, "Couldn't reach Ansari. Check your connection and try again."],
    ['an unlisted 4xx (413)', () => json(413, { message: SERVER_TEXT }), 413, "Couldn't sign in with Google. Use your email below."],
    ['a 200 of the wrong shape', () => json(200, { redirect: true, url: 'https://x' }), 0, "Couldn't reach Ansari. Check your connection and try again."],
  ];

  it.each(cases)('%s: the fixed copy, never the server message', async (_label, response, status, copy) => {
    const error = await refusal(response);
    expect(error.status).toBe(status);
    expect(error.endpoint).toBe('sign-in-social');
    expect(error.message).toBe(copy);
    expect(error.message).not.toContain(SERVER_TEXT);
  });

  it('no answer at all: unreachable', async () => {
    const error = await refusal(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(error.status).toBe(0);
    expect(error.message).toBe("Couldn't reach Ansari. Check your connection and try again.");
  });

  it("names the provider in the refusal copy: Apple's says Apple", async () => {
    const error = await refusal(() => json(401, {}), 'apple');
    expect(error.message).toBe("Couldn't sign in with Apple. Use your email below.");
  });
});

describe('the account endpoints for deletion with Apple (#466, S10)', () => {
  it("appleLinked: GET {auth}/api/account/me with the caller's own JWT; the boolean read as it is", async () => {
    reply = () => json(200, { id: 'u1', apple_linked: true });
    expect(await api.appleLinked('the-jwt')).toBe('linked');
    expect(calls[0]?.url).toBe(`${AUTH}/api/account/me`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer the-jwt');
    reply = () => json(200, { id: 'u1', apple_linked: false });
    expect(await api.appleLinked('the-jwt')).toBe('not-linked');
    // A server from before #466 sends no field: nothing to disconnect.
    reply = () => json(200, { id: 'u1' });
    expect(await api.appleLinked('the-jwt')).toBe('not-linked');
  });

  it.each([
    ['a 401', () => json(401, {})],
    ['a 5xx', () => json(503, {})],
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a field that is not a boolean', () => json(200, { apple_linked: 'yes' })],
  ])('appleLinked: %s is unknown, never "not linked"', async (_label, response) => {
    reply = response as () => Response;
    expect(await api.appleLinked('the-jwt')).toBe('unknown');
  });

  it('revokeApple: POST {auth}/api/account/apple/revoke with exactly {code, client}, the JWT, JSON', async () => {
    reply = () => new Response(null, { status: 204 });
    expect(await api.revokeApple('the-jwt', 'apple-code', 'web')).toEqual({ kind: 'revoked' });
    const [call] = calls;
    expect(call?.url).toBe(`${AUTH}/api/account/apple/revoke`);
    expect(call?.init.method).toBe('POST');
    const headers = new Headers(call?.init.headers);
    expect(headers.get('authorization')).toBe('Bearer the-jwt');
    expect(headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(call?.init.body))).toEqual({ code: 'apple-code', client: 'web' });
    expect(Object.keys(JSON.parse(String(call?.init.body)))).toEqual(['code', 'client']);
  });

  it('revokeApple: a refusal is carried as status, code and X-Retry-After, never its message', async () => {
    reply = () => json(409, { code: 'APPLE_ID_MISMATCH', message: 'secret server text' });
    expect(await api.revokeApple('j', 'c', 'ios')).toEqual({ kind: 'answered', status: 409, code: 'APPLE_ID_MISMATCH' });
    reply = () => json(429, { message: 'Too many requests' }, { 'X-Retry-After': '120' });
    expect(await api.revokeApple('j', 'c', 'ios')).toEqual({ kind: 'answered', status: 429, retryAfterSeconds: 120 });
    reply = () => new Response(null, { status: 404 });
    expect(await api.revokeApple('j', 'c', 'ios')).toEqual({ kind: 'answered', status: 404 });
    // An unreadable wait is unbounded: "try again" will not be offered.
    reply = () => json(429, {}, { 'X-Retry-After': 'soon' });
    expect(await api.revokeApple('j', 'c', 'ios')).toEqual({
      kind: 'answered',
      status: 429,
      retryAfterSeconds: Number.POSITIVE_INFINITY,
    });
  });

  it('revokeApple: only a 204 is revoked; any other 2xx is carried as its status', async () => {
    reply = () => json(200, {});
    expect(await api.revokeApple('j', 'c', 'web')).toEqual({ kind: 'answered', status: 200 });
    reply = () => new Response(null, { status: 200 });
    expect(await api.revokeApple('j', 'c', 'web')).toEqual({ kind: 'answered', status: 200 });
    reply = () => new Response(null, { status: 205 });
    expect(await api.revokeApple('j', 'c', 'web')).toEqual({ kind: 'answered', status: 205 });
  });

  it('revokeApple: no cookies, as every call here (credentials omit)', async () => {
    reply = () => new Response(null, { status: 204 });
    await api.revokeApple('j', 'c', 'web');
    expect(calls[0]?.init.credentials).toBe('omit');
  });

  it('revokeApple: no answer is no-answer, and nothing throws', async () => {
    reply = () => Promise.reject(new TypeError('Failed to fetch'));
    expect(await api.revokeApple('j', 'c', 'ios')).toEqual({ kind: 'no-answer' });
  });
});
