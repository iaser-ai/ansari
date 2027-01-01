// Contract pins for apps/frontend's apps/auth client (plan phase 10; app
// architect's condition). The client is hand-rolled over customFetch, so it
// depends on better-auth's response shapes: the session token in the sign-in
// and sign-up bodies, the /token body, sign-out's body, and the status codes
// that separate a refused credential (401) from a rate limit (429). This suite
// runs the frontend's OWN module (apps/frontend/lib/auth/api.ts, imported by
// path) against a real apps/auth, so a better-auth bump that changes a shape
// goes red here, not in production.
//
// Two transports, both bearer-only:
// - native: a fetch over node:http that sends exactly the client's headers —
//   no Origin, no Cookie, no Sec-Fetch-* (React Native's fetch sends none);
// - web: Node's fetch plus the Origin a browser adds, from the allowed web
//   origin (Node's fetch also sends Sec-Fetch-Mode, so better-auth's CSRF
//   check runs, exactly as for a browser).
// Each request carries a fresh X-Real-IP, as Railway's edge sets one.
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { INVALID_RESET_TOKEN_MESSAGE, isGuestAddress } from '@ansari/auth';

import {
  AuthError,
  createAuthApi,
  INVALID_RESET_TOKEN_MESSAGE as CLIENT_INVALID_RESET_TOKEN_MESSAGE,
  needsCode,
  providerCopy,
  SERVER_COPY,
  type AuthApi,
  type AuthCopyKey,
} from '../../frontend/lib/auth/api';
import { CLIENT_IDS } from '../../frontend/lib/auth/client-id-values';
import { generateGuestCredentials, isGuestAddress as clientIsGuestAddress } from '../../frontend/lib/auth/guest';
import { GUEST_ADDRESSES } from '../../../packages/auth/tests/helpers/guest-addresses';
import { allowNextCode, codeMailedTo, codesMailedTo, wrongFor } from './helpers/email-code';
import { toPosixPath } from './helpers/posix';
import { BASE, freshIp, startService, type Service } from './helpers/service';
import {
  clearSocialEnv,
  googleClaims,
  KeyEndpoints,
  NONCE,
  nextSub,
  setSocialEnv,
  signToken,
  testKey,
  type TestKey,
} from '../../../packages/auth/tests/social/helpers';
import { GOOGLE_JWKS_URL } from '../../../packages/auth/src/social/jwks-cache';

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const realFetch = globalThis.fetch;

function headerRecord(init: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/** React Native's fetch, as far as the server can tell: only the given headers. */
const nativeFetch: FetchLike = (input, init) =>
  new Promise((resolve, reject) => {
    const url = new URL(input);
    const headers = { ...headerRecord(init), 'x-real-ip': freshIp() };
    const req = httpRequest(
      { host: url.hostname, port: url.port, path: url.pathname, method: init.method, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value !== undefined) responseHeaders.set(key, String(value));
          }
          const status = res.statusCode ?? 0;
          const body = [204, 304].includes(status) ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers: responseHeaders }));
        });
      }
    );
    req.on('error', reject);
    if (typeof init.body === 'string') req.write(init.body);
    req.end();
  });

/** A browser on the allowed web origin. */
const webFetch: FetchLike = (input, init) => {
  const headers = { ...headerRecord(init), origin: BASE, 'x-real-ip': freshIp() };
  return realFetch(input, { ...init, headers });
};

/** Every request the client made, as the transport saw it. */
const seen: { url: string; init: RequestInit }[] = [];

/** The body of the last error response apps/auth served, as JSON. */
let lastServed: { code?: unknown; message?: unknown } | null = null;

function using(transport: FetchLike): void {
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    seen.push({ url: String(input), init });
    const response = await transport(input, init);
    if (response.status >= 400) {
      lastServed = await response
        .clone()
        .json()
        .catch(() => null);
    }
    return response;
  }) as typeof fetch;
}

let service: Service;

beforeAll(async () => {
  // Sign-in failures count per email (5/60 s), as in production.
  service = await startService();
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await service?.close();
});

function client(clientId: string): AuthApi {
  return createAuthApi({ baseUrl: service.publicUrl, clientId });
}

async function registeredVia(email: string): Promise<string | null | undefined> {
  const { rows } = await service.client.query<{ registered_via: string | null }>(
    'select registered_via from auth.users where email = $1',
    [email]
  );
  return rows[0]?.registered_via;
}

async function failure(call: () => Promise<unknown>): Promise<AuthError> {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(AuthError);
    return error as AuthError;
  }
  throw new Error('expected the call to fail');
}

/**
 * #499: a failure whose server message a screen may show translated. The
 * client's `message` is the message apps/auth served, word for word, and its
 * `copy.key` is the one the client lists for that code and message.
 * apps/frontend/lib/auth/copy-keys.test.ts checks each key's English is that
 * message, so the catalogue's English is what apps/auth says.
 */
async function servedCopy(call: () => Promise<unknown>, key: AuthCopyKey): Promise<AuthError> {
  lastServed = null;
  const error = await failure(call);
  expect(typeof lastServed?.message).toBe('string');
  expect(error.message).toBe(lastServed?.message);
  expect(error.copy?.key).toBe(key);
  expect(SERVER_COPY).toContainEqual({ code: lastServed?.code, message: lastServed?.message, key });
  return error;
}

describe.each([
  ['native', nativeFetch, CLIENT_IDS.ios],
  ['web', webFetch, CLIENT_IDS.web],
] as const)('the frontend client over the %s transport', (label, transport, clientId) => {
  const api = () => client(clientId);
  const email = `frontend-${label}@example.com`;
  const password = 'Frontend-pass-123!';

  beforeAll(() => using(transport));

  it('sign-up answers with a session token and the names; X-Ansari-Client is recorded', async () => {
    const session = await api().signUp({
      email,
      password,
      firstName: 'Amina',
      lastName: 'Yusuf',
      registerToMailList: true,
    });
    expect(session.sessionToken).toMatch(/\S{20,}/);
    expect([session.firstName, session.lastName]).toEqual(['Amina', 'Yusuf']);
    expect(await registeredVia(email)).toBe(clientId);
  });

  it('sign-in answers with a session token and the stored names', async () => {
    const session = await api().signIn(email, password);
    expect(session.sessionToken).toMatch(/\S{20,}/);
    expect([session.firstName, session.lastName]).toEqual(['Amina', 'Yusuf']);
  });

  it('/token mints a JWT for the session: three segments, sub = the user id', async () => {
    const { sessionToken } = await api().signIn(email, password);
    const jwt = await api().mintJwt(sessionToken);
    const segments = jwt.split('.');
    expect(segments).toHaveLength(3);
    const payload = JSON.parse(Buffer.from(segments[1] as string, 'base64url').toString()) as {
      sub: string;
    };
    const { rows } = await service.client.query<{ id: string }>(
      'select id from auth.users where email = $1',
      [email]
    );
    expect(payload.sub).toBe(rows[0]?.id);
  });

  it('a wrong password is 401 from sign-in (the one failure that replaces a guest)', async () => {
    const error = await servedCopy(
      () => api().signIn(email, 'Wrong-pass-123!'),
      'auth:serverInvalidEmailOrPassword'
    );
    expect([error.status, error.endpoint]).toEqual([401, 'sign-in']);
  });

  it('an unknown account is 401 from sign-in too', async () => {
    const error = await failure(() => api().signIn(`nobody-${label}@example.com`, password));
    expect([error.status, error.endpoint]).toEqual([401, 'sign-in']);
  });

  it('a taken email is 409 from sign-up, with the legacy message', async () => {
    const error = await servedCopy(() => api().signUp({ email, password }), 'auth:serverEmailTaken');
    expect([error.status, error.endpoint, error.message]).toEqual([
      409,
      'sign-up',
      'An account with this email already exists',
    ]);
  });

  it('a short password is 400 from sign-up, with its key', async () => {
    const error = await servedCopy(
      () => api().signUp({ email: `short-${label}@example.com`, password: 'Ab1!' }),
      'auth:serverPasswordTooShort'
    );
    expect([error.status, error.endpoint]).toEqual([400, 'sign-up']);
  });

  it('sign-out ends the session: /token then answers 401', async () => {
    const { sessionToken } = await api().signIn(email, password);
    await api().signOut(sessionToken);
    const error = await failure(() => api().mintJwt(sessionToken));
    expect([error.status, error.endpoint]).toEqual([401, 'token']);
  });

  it('a generated guest signs up, then signs back in with the stored credentials', async () => {
    const guest = generateGuestCredentials();
    const before = seen.length;
    const first = await api().signUp(guest);
    // With the rule off (#483) the sign-up is the one request it always was.
    expect(seen.length - before).toBe(1);
    expect([first.firstName, first.lastName]).toEqual(['Welcome', 'Guest']);
    // The app's guests are the service's guests (#483): marked when they are made.
    expect(isGuestAddress(guest.email)).toBe(true);
    const { rows } = await service.client.query('select email_verified from auth.users where email = $1', [
      guest.email.toLowerCase(),
    ]);
    expect(rows).toEqual([{ email_verified: true }]);
    const again = await api().signIn(guest.email, guest.password);
    expect(again.sessionToken).not.toBe(first.sessionToken);
  });

  it('sign-in failures past the limit are 429, never 401 (a guest is never replaced)', async () => {
    const locked = `locked-${label}@example.com`;
    await api().signUp({ email: locked, password });
    for (let i = 0; i < 5; i++) {
      expect((await failure(() => api().signIn(locked, 'Wrong-pass-123!'))).status).toBe(401);
    }
    const error = await failure(() => api().signIn(locked, password));
    expect([error.status, error.endpoint]).toEqual([429, 'sign-in']);
  });

  it('no request carried a cookie or asked for one', () => {
    expect(seen.length).toBeGreaterThan(0);
    for (const { init } of seen) {
      expect(init.credentials).toBe('omit');
      expect(new Headers(init.headers).has('cookie')).toBe(false);
    }
  });
});

describe.each([
  ['native', nativeFetch, CLIENT_IDS.ios],
  ['web', webFetch, CLIENT_IDS.web],
] as const)('password reset through the frontend client over the %s transport (#304)', (label, transport, clientId) => {
  const api = () => client(clientId);
  const email = `reset-${label}@example.com`;
  const password = 'Before-reset-123!';
  const newPassword = 'After-reset-456!';

  beforeAll(async () => {
    using(transport);
    await api().signUp({ email, password });
  });

  const mailTo = (to: string) => service.mail.filter((m) => m.to === to);

  /**
   * Requests a reset and returns the token from the email THIS request sent,
   * as the link carries it. The mail count is taken before the request, so
   * an earlier message to the same address can never satisfy the wait.
   */
  async function requestToken(to: string): Promise<string> {
    const before = mailTo(to).length;
    await api().requestPasswordReset(to);
    // The send is fire-and-forget on the server; wait for it to land.
    for (let i = 0; i < 50; i++) {
      const message = mailTo(to)[before];
      const match = message?.html.match(/\/reset-password\?token=([^"&<\s]+)/);
      if (match) return decodeURIComponent(match[1] as string);
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('no new reset email');
  }

  it('a request answers the same for a known and an unknown email; only the known one gets mail', async () => {
    const unknown = `nobody-${label}@example.com`;
    await expect(api().requestPasswordReset(unknown)).resolves.toBeUndefined();
    expect(await requestToken(email)).toMatch(/\S{10,}/);
    expect(mailTo(unknown)).toHaveLength(0);
  });

  it('a weak new password is refused with the server message, and the token survives', async () => {
    const token = await requestToken(email);
    const error = await failure(() => api().resetPassword(token, 'weakweak'));
    expect([error.status, error.endpoint]).toEqual([400, 'reset-password']);
    expect(error.message).toMatch(/\S/);
    await expect(api().resetPassword(token, newPassword)).resolves.toBeUndefined();
  });

  it('the new password signs in, the old one does not, and the token is single-use', async () => {
    const session = await api().signIn(email, newPassword);
    expect(session.sessionToken).toMatch(/\S{20,}/);
    expect((await failure(() => api().signIn(email, password))).status).toBe(401);

    const token = await requestToken(email);
    await api().resetPassword(token, 'Third-pass-789!');
    const reused = await servedCopy(
      () => api().resetPassword(token, 'Fourth-pass-012!'),
      'auth:serverInvalidResetToken'
    );
    expect([reused.status, reused.endpoint, reused.message]).toEqual([
      400,
      'reset-password',
      INVALID_RESET_TOKEN_MESSAGE,
    ]);
    // Reset ended every session, the one signed in above included.
    expect((await failure(() => api().mintJwt(session.sessionToken))).status).toBe(401);
  });

  it('an invented token is the same 400', async () => {
    const error = await servedCopy(
      () => api().resetPassword('not-a-real-token', newPassword),
      'auth:serverInvalidResetToken'
    );
    expect([error.status, error.message]).toEqual([400, INVALID_RESET_TOKEN_MESSAGE]);
  });

  it("the client's copy of the invalid-token message is apps/auth's (the reset page keys on it)", () => {
    expect(CLIENT_INVALID_RESET_TOKEN_MESSAGE).toBe(INVALID_RESET_TOKEN_MESSAGE);
  });
});

describe('the web transport, as the browser enforces it', () => {
  it('apps/auth lets the web origin read the response (CORS allow-origin, no credentials)', async () => {
    const res = await realFetch(`${service.publicUrl}/api/auth/token`, {
      headers: { origin: BASE, 'x-real-ip': freshIp() },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe(BASE);
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('the preflight allows every header the client sends', async () => {
    const res = await realFetch(`${service.publicUrl}/api/auth/sign-in/email`, {
      method: 'OPTIONS',
      headers: {
        origin: BASE,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type,x-ansari-client',
        'x-real-ip': freshIp(),
      },
    });
    const allowed = (res.headers.get('access-control-allow-headers') ?? '').toLowerCase();
    for (const header of ['authorization', 'content-type', 'x-ansari-client']) {
      expect(allowed).toContain(header);
    }
  });
});

describe('X-Ansari-Client: the client ids and apps/auth agree', () => {
  it.each(Object.values(CLIENT_IDS))('%s is stored verbatim as registered_via', async (id) => {
    using(webFetch);
    const email = `via-client-${id}@example.com`;
    await client(id).signUp({ email, password: 'Frontend-pass-123!' });
    expect(await registeredVia(email)).toBe(id);
  });
});

// signInWithProvider (#466, spec section 1) against a real apps/auth with
// Google configured and Apple not. Tokens are real RS256 JWTs signed by a
// test key; only Google's key endpoint is stubbed. Every failure must carry
// the client's fixed copy, chosen from status and code, never the server's.
describe('social sign-in: section 1, each answer and its copy', () => {
  let social: Service;
  let endpoints: KeyEndpoints;
  let key: TestKey;
  // The key cache's clock, moved past its 30-second fetch cooldown by hand.
  let cacheNow = Date.now();
  const SERVER_TEXT = /account not linked|banned from|invalid|unable|not found|origin/i;

  const socialClient = (clientId: string = CLIENT_IDS.web) =>
    createAuthApi({ baseUrl: social.publicUrl, clientId });
  const googleToken = async (claims = googleClaims()) => ({
    token: await signToken(claims, { key }),
    nonce: NONCE,
  });

  async function refused(call: () => Promise<unknown>, status: number, copy: string): Promise<void> {
    const error = await failure(call);
    expect(error.endpoint).toBe('sign-in-social');
    expect(error.status).toBe(status);
    expect(error.message).toBe(copy);
  }

  beforeAll(async () => {
    setSocialEnv();
    delete process.env.APPLE_CLIENT_ID;
    delete process.env.APPLE_APP_BUNDLE_IDENTIFIER;
    key = await testKey('frontend-g1');
    endpoints = new KeyEndpoints();
    endpoints.sets.set(GOOGLE_JWKS_URL, [key.jwk]);
    social = await startService({ socialDeps: { fetch: endpoints.fetch, now: () => cacheNow, logRole: () => {} } });
    using(webFetch);
  });

  afterAll(async () => {
    clearSocialEnv();
    await social?.close();
  });

  it("Google's keys cannot be had: 503, shown as unreachable", async () => {
    endpoints.mode = 'down';
    await refused(async () => socialClient().signInWithProvider('google', await googleToken()), 503, providerCopy.unreachable);
    endpoints.mode = 'ok';
    cacheNow += 31_000;
  });

  it.each([
    ['native', nativeFetch, CLIENT_IDS.android],
    ['web', webFetch, CLIENT_IDS.web],
  ] as const)('200 over the %s transport: a session the existing /token exchange accepts', async (_label, transport, clientId) => {
    using(transport);
    const email = `social-${clientId}@gmail.com`;
    const session = await socialClient(clientId).signInWithProvider('google', await googleToken(googleClaims({ email })));
    expect(session.sessionToken).toMatch(/\S{20,}/);
    expect(session).toMatchObject({ firstName: 'Aisha', lastName: 'Rahman' });
    expect((await socialClient(clientId).mintJwt(session.sessionToken)).split('.')).toHaveLength(3);
    const { rows } = await social.client.query<{ registered_via: string | null }>(
      'select registered_via from auth.users where email = $1',
      [email]
    );
    expect(rows[0]?.registered_via).toBe(clientId);
    using(webFetch);
  });

  it('400 (a request shape S2 refuses: a short nonce)', async () => {
    const idToken = { ...(await googleToken()), nonce: 'short' };
    await refused(() => socialClient().signInWithProvider('google', idToken), 400, providerCopy.refused('google'));
  });

  it('404 (a provider this deployment has not configured)', async () => {
    await refused(() => socialClient().signInWithProvider('apple', { token: 'a.b.c', nonce: NONCE }), 404, providerCopy.refused('apple'));
  });

  it('401 (a token that fails verification)', async () => {
    const idToken = await googleToken(googleClaims({ aud: 'someone-else.apps.googleusercontent.com' }));
    await refused(() => socialClient().signInWithProvider('google', idToken), 401, providerCopy.refused('google'));
  });

  it('403 (an untrusted Origin, the origin check)', async () => {
    const idToken = await googleToken();
    using((input, init) => realFetch(input, { ...init, headers: { ...headerRecord(init), origin: 'https://evil.example', 'x-real-ip': freshIp() } }));
    await refused(() => socialClient().signInWithProvider('google', idToken), 403, providerCopy.refused('google'));
    using(webFetch);
  });

  it('401 OAUTH_LINK_ERROR (the email already has an account): the fixed copy, not "account not linked"', async () => {
    const email = 'has-a-password@gmail.com';
    await socialClient().signUp({ email, password: 'Frontend-pass-123!' });
    const idToken = await googleToken(googleClaims({ email }));
    await refused(() => socialClient().signInWithProvider('google', idToken), 401, providerCopy.emailTaken);
  });

  it("403 BANNED_USER: the banned copy, which is what email sign-in shows a banned account", async () => {
    const sub = nextSub('frontend-banned');
    const email = 'frontend-banned@gmail.com';
    await socialClient().signInWithProvider('google', await googleToken(googleClaims({ sub, email })));
    await social.client.query('update auth.users set banned = true where email = $1', [email]);
    await refused(
      async () => socialClient().signInWithProvider('google', await googleToken(googleClaims({ sub, email }))),
      403,
      providerCopy.banned,
    );

    const passwordEmail = 'frontend-banned-password@example.com';
    await socialClient().signUp({ email: passwordEmail, password: 'Frontend-pass-123!' });
    await social.client.query('update auth.users set banned = true where email = $1', [passwordEmail]);
    const emailRefusal = await servedCopy(
      () => socialClient().signIn(passwordEmail, 'Frontend-pass-123!'),
      'auth:banned'
    );
    expect(emailRefusal.status).toBe(403);
    expect(emailRefusal.message).toBe(providerCopy.banned);
  });

  it('429 once one address has spent its refusals', async () => {
    const ip = freshIp();
    using((input, init) => realFetch(input, { ...init, headers: { ...headerRecord(init), origin: BASE, 'x-real-ip': ip } }));
    const bad = await googleToken(googleClaims({ aud: 'not-ours.apps.googleusercontent.com' }));
    for (let i = 0; i < 10; i += 1) {
      await refused(() => socialClient().signInWithProvider('google', bad), 401, providerCopy.refused('google'));
    }
    await refused(() => socialClient().signInWithProvider('google', bad), 429, providerCopy.tooMany);
    using(webFetch);
  });

  it('no answer at all: unreachable, status 0', async () => {
    const offline = createAuthApi({ baseUrl: 'http://127.0.0.1:9', clientId: CLIENT_IDS.web });
    const error = await failure(async () => offline.signInWithProvider('google', await googleToken()));
    expect(error.status).toBe(0);
    expect(error.message).toBe(providerCopy.unreachable);
  });

  it("no copy the client showed is the server's own text", () => {
    for (const copy of [providerCopy.refused('google'), providerCopy.refused('apple'), providerCopy.emailTaken, providerCopy.tooMany, providerCopy.unreachable]) {
      expect(copy).not.toMatch(SERVER_TEXT);
    }
  });

  it('no social request carried a cookie or asked for one, and none named /get-session', () => {
    const social = seen.filter((r) => r.url.includes('/sign-in/social'));
    expect(social.length).toBeGreaterThan(5);
    for (const request of seen) {
      expect(new Headers(request.init.headers).get('cookie')).toBeNull();
      expect(request.init.credentials).toBe('omit');
      expect(request.url).not.toContain('get-session');
    }
  });
});

// #483: the same client against a service that requires a proven address.
describe('while the service requires a proven address', () => {
  let strict: Service;
  const password = 'Frontend-pass-123!';

  beforeAll(async () => {
    strict = await startService({ emailVerificationRequired: true });
  });
  afterAll(() => strict?.close());

  describe.each([
    ['native', nativeFetch, CLIENT_IDS.ios],
    ['web', webFetch, CLIENT_IDS.web],
  ] as const)('over the %s transport', (label, transport, clientId) => {
    const api = () => createAuthApi({ baseUrl: strict.publicUrl, clientId });
    beforeAll(() => using(transport));

    /** The paths of the requests `call` made. */
    async function asked(call: () => Promise<unknown>): Promise<string[]> {
      const before = seen.length;
      await call();
      return seen.slice(before).map(({ url }) => new URL(url).pathname.replace('/api/auth', ''));
    }

    it('a sign-up needs the code; a wrong one is refused; the right one, then a log-in, signs in', async () => {
      const email = `code-${label}@example.com`;
      const signUp = await failure(() => api().signUp({ email, password, firstName: 'Amina' }));
      expect(needsCode(signUp)).toBe(true);
      expect(signUp.endpoint).toBe('sign-up');
      const code = codeMailedTo(strict, email);

      const wrong = await failure(() => api().verifyEmail(email, wrongFor(code)));
      expect([wrong.endpoint, wrong.status, wrong.code]).toEqual(['verify-email', 400, 'INVALID_OTP']);
      expect(wrong.copy?.key).toBe('auth:codeInvalid');
      expect(wrong.message).not.toBe(lastServed?.message);
      expect(needsCode(await failure(() => api().signIn(email, password)))).toBe(true);

      await api().verifyEmail(email, code);
      const session = await api().signIn(email, password);
      expect(session.firstName).toBe('Amina');
      expect((await api().mintJwt(session.sessionToken)).split('.')).toHaveLength(3);
      // A code works once.
      expect((await failure(() => api().verifyEmail(email, code))).code).toBe('INVALID_OTP');
    });

    it('a log-in needs the code too, and made again it mails a new one; a wrong password does not', async () => {
      const email = `again-${label}@example.com`;
      await failure(() => api().signUp({ email, password }));
      await allowNextCode(strict, email);
      const refused = await failure(() => api().signIn(email, password));
      expect([needsCode(refused), refused.endpoint, refused.status]).toEqual([true, 'sign-in', 403]);
      expect(codesMailedTo(strict, email)).toHaveLength(2);
      const guessed = await servedCopy(() => api().signIn(email, 'Wrong-pass-123!'), 'auth:serverInvalidEmailOrPassword');
      expect(needsCode(guessed)).toBe(false);
      await api().verifyEmail(email, codeMailedTo(strict, email));
      await expect(api().signIn(email, password)).resolves.toMatchObject({ sessionToken: expect.any(String) });
    });

    it('a code past its tries, and one past its time, each has its own text', async () => {
      const email = `spent-${label}@example.com`;
      await failure(() => api().signUp({ email, password }));
      const code = codeMailedTo(strict, email);
      for (let i = 0; i < 3; i += 1) await failure(() => api().verifyEmail(email, wrongFor(code)));
      const spent = await failure(() => api().verifyEmail(email, code));
      expect([spent.status, spent.code, spent.copy?.key]).toEqual([403, 'TOO_MANY_ATTEMPTS', 'auth:codeTooManyTries']);

      await allowNextCode(strict, email);
      await failure(() => api().signIn(email, password));
      await strict.client.query("update auth.verification set expires_at = now() - interval '1 minute' where identifier like $1", [
        `%${email}`,
      ]);
      const late = await failure(() => api().verifyEmail(email, codeMailedTo(strict, email)));
      expect([late.status, late.code, late.copy?.key]).toEqual([400, 'OTP_EXPIRED', 'auth:codeExpired']);
    });

    it('a guest signs up and returns with no code: the sign-up logs in by itself', async () => {
      const guest = generateGuestCredentials();
      let sessionToken = '';
      const paths = await asked(async () => ({ sessionToken } = await api().signUp(guest)));
      expect(paths).toEqual(['/sign-up/email', '/sign-in/email']);
      expect((await api().mintJwt(sessionToken)).split('.')).toHaveLength(3);
      await expect(api().signIn(guest.email, guest.password)).resolves.toMatchObject({ firstName: 'Welcome', lastName: 'Guest' });
      expect(codesMailedTo(strict, guest.email.toLowerCase())).toEqual([]);
    });
  });
});

describe("the app's own guest check (#483)", () => {
  it.each(GUEST_ADDRESSES)('%s', (_why, email, guest) => {
    expect(clientIsGuestAddress(email)).toBe(guest);
    expect(isGuestAddress(email)).toBe(guest);
  });

  it('every address the app makes is one', () => {
    for (let i = 0; i < 200; i += 1) expect(clientIsGuestAddress(generateGuestCredentials().email)).toBe(true);
  });
});

describe('the cache sees every client file this suite runs', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const ENTRIES = ['lib/auth/api.ts', 'lib/auth/client-id-values.ts', 'lib/auth/guest.ts'].map(
    (file) => resolve(root, 'apps/frontend', file)
  );

  /** Relative imports, followed transitively (bare specifiers are packages). */
  function importGraph(entries: string[]): string[] {
    const found = new Set<string>();
    const queue = [...entries];
    while (queue.length > 0) {
      const file = queue.pop() as string;
      if (found.has(file)) continue;
      found.add(file);
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/^\s*(?:import|export)[^'"]*from\s+['"](\.[^'"]+)['"]/gm)) {
        queue.push(resolve(dirname(file), `${match[1]}.ts`));
      }
      // An `@/` import would not resolve in this suite at all, and would hide
      // a file from the graph: refuse it.
      expect(source, relative(root, file)).not.toMatch(/from\s+['"]@\//);
    }
    return [...found].map((file) => toPosixPath(relative(root, file)));
  }

  it('the import graph is covered by apps/auth/turbo.json test inputs', () => {
    const turbo = readFileSync(resolve(root, 'apps/auth/turbo.json'), 'utf8');
    const inputs = [...turbo.matchAll(/"\$TURBO_ROOT\$\/([^"]+)"/g)].map((m) => m[1] as string);
    const covered = (file: string) =>
      inputs.some((input) =>
        input.endsWith('/**') ? file.startsWith(input.slice(0, -2)) : file === input
      );
    const graph = importGraph(ENTRIES);
    expect(graph).toContain('apps/frontend/vendor/api-client-react/custom-fetch.ts');
    expect(graph.filter((file) => !covered(file))).toEqual([]);
  });
});
