// POST /api/auth/sign-in/social over HTTP (#466, phase 3): the one spelling
// (S1), the request shape (S2), the two per-IP limits (S6), section 1's
// answers, the 503 edge and the origin check, against the running service with
// Google and Apple configured. Tokens are real RS256 JWTs signed by test keys;
// only the providers' key endpoints are stubbed, through the injected fetch.
import { request } from 'node:http';

import { limits } from '@ansari/auth';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_JWT_AUDIENCE, TEST_JWT_ISSUER } from '../../../packages/auth/tests/helpers/auth-db';
import {
  APPLE_BUNDLE,
  appleClaims,
  clearSocialEnv,
  GOOGLE_ANDROID,
  GOOGLE_WEB,
  googleClaims,
  KeyEndpoints,
  NONCE,
  nextSub,
  setSocialEnv,
  signToken,
  testKey,
  type TestKey,
} from '../../../packages/auth/tests/social/helpers';
import { APPLE_JWKS_URL, GOOGLE_JWKS_URL } from '../../../packages/auth/src/social/jwks-cache';
import { pathVariants } from './helpers/path-variants';
import { BASE, freshIp, startService, type Service } from './helpers/service';
import {
  finalAnswer,
  INVALID_REQUEST_BODY,
  SERVICE_UNAVAILABLE_BODY,
  SOCIAL_SIGN_IN_PATH,
  UNABLE_TO_CREATE_USER,
} from '../src/routes/social-sign-in';
import { socialRefusalKey } from '../src/limits/social-limiter';
import { generalAuthHandler } from '../src/app';
import { routesToSocialSignIn } from '../src/routes/social-sign-in';
import { createServerErrorReporter } from '../src/server-errors';

let service: Service;
let endpoints: KeyEndpoints;
let gKey: TestKey;
let aKey: TestKey;
const clock = Date.now();
const roleLines: string[] = [];
const reports: string[] = [];
// #470's real reporter (it writes the log line), with Sentry's send stubbed;
// each report's `where` is recorded.
const realReport = createServerErrorReporter({ send: () => {} });

beforeAll(async () => {
  setSocialEnv();
  gKey = await testKey('g1');
  aKey = await testKey('a1');
  endpoints = new KeyEndpoints();
  endpoints.sets.set(GOOGLE_JWKS_URL, [gKey.jwk]);
  endpoints.sets.set(APPLE_JWKS_URL, [aKey.jwk]);
  service = await startService({
    socialDeps: { fetch: endpoints.fetch, logRole: (line) => roleLines.push(line) },
    social: { now: () => clock },
    reportServerError: (where, err, logAs) => {
      reports.push(where);
      realReport(where, err, logAs);
    },
  });
});

afterAll(async () => {
  clearSocialEnv();
  await service?.close();
});

type Raw = { status: number; headers: Record<string, string | string[] | undefined>; text: string; json: unknown };

type SendOptions = {
  method?: string;
  ip?: string | null;
  headers?: Record<string, string>;
  body?: string;
  contentType?: string | null;
};

/** One request whose target and headers are sent byte for byte. */
function send(target: string, { method = 'POST', ip, headers = {}, body, contentType = 'application/json' }: SendOptions = {}): Promise<Raw> {
  const { hostname, port } = new URL(service.publicUrl);
  // A header given as '' is left out.
  const all: Record<string, string> = Object.fromEntries(
    Object.entries({ origin: BASE, 'x-ansari-client': 'askansari-web', ...headers }).filter(([, v]) => v !== '')
  );
  const realIp = ip === undefined ? freshIp() : ip;
  if (realIp !== null) all['x-real-ip'] = realIp;
  if (contentType !== null) all['content-type'] = contentType;
  return new Promise((resolve, reject) => {
    const req = request({ host: hostname, port: Number(port), method, path: target, headers: all }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => {
        let json: unknown = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

type Payload = { provider: string; idToken: Record<string, unknown> } & Record<string, unknown>;

async function googleBody(claims = googleClaims(), idToken: Record<string, unknown> = {}): Promise<Payload> {
  return { provider: 'google', idToken: { token: await signToken(claims, { key: gKey }), nonce: NONCE, ...idToken } };
}
async function appleBody(claims = appleClaims(), idToken: Record<string, unknown> = {}): Promise<Payload> {
  return { provider: 'apple', idToken: { token: await signToken(claims, { key: aKey }), nonce: NONCE, ...idToken } };
}

const post = (payload: unknown, options: SendOptions = {}) =>
  send(SOCIAL_SIGN_IN_PATH, { ...options, body: JSON.stringify(payload) });

/**
 * POST an endless chunked body to `path` with `contentType`; resolves with the
 * answer and whether the server then closed the socket (it must, or a refusal
 * decided before the body read leaves the upload held open).
 */
function endlessTo(path: string, contentType: string): Promise<{ status: number; closed: boolean }> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    let status: number | null = null;
    const req = request(
      {
        host: hostname,
        port: Number(port),
        method: 'POST',
        path,
        headers: { origin: BASE, 'x-real-ip': freshIp(), 'content-type': contentType, 'transfer-encoding': 'chunked' },
      },
      (res) => {
        res.resume();
        res.on('end', () => {
          status = res.statusCode ?? 0;
        });
      }
    );
    const chunk = 'x'.repeat(1024);
    const timer = setInterval(() => req.write(chunk), 5);
    req.on('close', () => {
      clearInterval(timer);
      if (status !== null) resolve({ status, closed: true });
    });
    req.on('error', () => {
      /* the server destroys the connection after answering */
    });
    req.write('{"provider":"');
    setTimeout(() => {
      clearInterval(timer);
      reject(new Error(`connection still open; status ${String(status)}`));
    }, 10_000).unref();
  });
}

/** A chunked body with no Content-Length that keeps coming past `bytes`; the answer once the server replies. */
function streamWithoutLength(ip: string, bytes: number): Promise<{ status: number; json: unknown }> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: hostname,
        port: Number(port),
        method: 'POST',
        path: SOCIAL_SIGN_IN_PATH,
        headers: { origin: BASE, 'x-real-ip': ip, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null }));
      }
    );
    req.on('error', () => {
      /* the server may close the socket after answering */
    });
    req.write('{"provider":"google","pad":"');
    let sent = 0;
    const chunk = 'x'.repeat(4096);
    const pump = () => {
      while (sent < bytes) {
        sent += chunk.length;
        if (!req.write(chunk)) return void req.once('drain', pump);
      }
      // Never finished: no closing quote, no end of stream.
    };
    pump();
    setTimeout(() => reject(new Error('no answer at the bound')), 10_000).unref();
  });
}

async function rows(sql: string, params: unknown[] = []) {
  return (await service.client.query<Record<string, unknown>>(sql, params)).rows;
}
async function snapshot() {
  return {
    users: await rows('select * from auth.users order by id'),
    account: await rows('select * from auth.account order by id'),
    session: await rows('select * from auth.session order by id'),
  };
}
async function refusals(ip: string | null): Promise<number> {
  const [row] = await rows('select count from auth.rate_limit where key = $1', [socialRefusalKey(ip)]);
  return row ? Number(row.count) : 0;
}

/** Role lines written since `mark`: each is one request that reached the Google verifier with an authentic token. */
const reachedSince = (mark: number) => roleLines.length - mark;

describe('one spelling (S1)', () => {
  const ABSOLUTE = () => `http://localhost:${new URL(service.publicUrl).port}${SOCIAL_SIGN_IN_PATH}`;
  const variants = () => [
    ...pathVariants('/api/auth', '/sign-in/social').filter((t) => t !== SOCIAL_SIGN_IN_PATH && !t.endsWith('?x=1')),
    '/api/auth/sign-in/Social',
    '/api/auth/sign-in/social%2F',
    '/api/auth/sign-in/%73ocial',
    ABSOLUTE(),
  ];

  it('every variant is the empty 404, with and without a query, and reaches no verifier', async () => {
    const targets = [...variants(), ...variants().map((t) => `${t}?src=askansari-web`)];
    expect(targets.length).toBeGreaterThanOrEqual(28);
    const mark = roleLines.length;
    for (const target of targets) {
      const res = await send(target, { body: JSON.stringify(await googleBody()) });
      expect({ target, status: res.status, text: res.text }).toEqual({ target, status: 404, text: '' });
    }
    expect(reachedSince(mark)).toBe(0);

    // Not vacuous: the exact path, same body, reaches the route and the verifier.
    const exact = await post(await googleBody());
    expect(exact.status).toBe(200);
    expect(reachedSince(mark)).toBe(1);
  });

  it('the general Better Auth handler refuses the route by construction: only the social handler can reach it', async () => {
    const general = generalAuthHandler(service.auth, () => {});
    const spellings = [
      SOCIAL_SIGN_IN_PATH,
      '/api/auth/sign-in/social/',
      '/api/auth/sign-in/Social',
      '/api/auth/sign-in/%73ocial',
      '/api/auth/sign-in/social%2F',
    ];
    const mark = roleLines.length;
    for (const path of spellings) {
      const res = await general(
        new Request(`${BASE}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: BASE, 'x-real-ip': freshIp() },
          body: JSON.stringify(await googleBody()),
        })
      );
      expect({ path, status: res.status, text: await res.text() }).toEqual({ path, status: 404, text: '' });
    }
    expect(reachedSince(mark)).toBe(0);
    // Every other path still goes through.
    const jwks = await general(new Request(`${BASE}/api/auth/jwks`, { headers: { 'x-real-ip': freshIp() } }));
    expect(jwks.status).toBe(200);
    expect(routesToSocialSignIn(`${BASE}/api/auth/sign-in/email`)).toBe(false);
    expect(routesToSocialSignIn(`${BASE}/api/auth/sign-in/socialx`)).toBe(false);
  });

  it.each(['GET', 'PUT', 'DELETE', 'PATCH'])('%s on the exact path gets better-auth’s own answer', async (method) => {
    const res = await send(SOCIAL_SIGN_IN_PATH, { method, contentType: null });
    expect(res.status).toBe(METHOD_STATUS);
  });
});

/** better-auth 1.7.29's answer to another method on a POST route: better-call's router has no match. */
const METHOD_STATUS = 404;

describe('request shape (S2)', () => {
  const refusedBodies: [string, () => Promise<unknown>][] = [
    ['no idToken', async () => ({ provider: 'google' })],
    ['a provider other than google or apple', async () => ({ ...(await googleBody()), provider: 'github' })],
    ['a non-string token', async () => ({ provider: 'google', idToken: { token: 42, nonce: NONCE } })],
    ['an empty token', async () => ({ provider: 'google', idToken: { token: '', nonce: NONCE } })],
    ['no nonce', async () => ({ provider: 'google', idToken: { token: (await googleBody()).idToken.token } })],
    ['a nonce of 31', async () => googleBody(undefined, { nonce: 'n'.repeat(31) })],
    ['a nonce of 129', async () => googleBody(undefined, { nonce: 'n'.repeat(129) })],
    ['idToken.accessToken', async () => googleBody(undefined, { accessToken: 'ya29.x' })],
    ['idToken.refreshToken', async () => googleBody(undefined, { refreshToken: '1//x' })],
    ['idToken.expiresAt', async () => googleBody(undefined, { expiresAt: Date.now() })],
    ['idToken.user.email', async () => appleBody(undefined, { user: { email: 'x@example.com' } })],
    ['an extra key in the name', async () => appleBody(undefined, { user: { name: { firstName: 'A', middleName: 'B' } } })],
    ['a name part of 101', async () => appleBody(undefined, { user: { name: { firstName: 'a'.repeat(101) } } })],
    // A trusted callbackURL, so S2 is what refuses it (an untrusted one is better-auth's 403, below).
    ['callbackURL', async () => ({ ...(await googleBody()), callbackURL: BASE })],
    ['requestSignUp', async () => ({ ...(await googleBody()), requestSignUp: true })],
    ['scopes', async () => ({ ...(await googleBody()), scopes: ['openid'] })],
    ['additionalData', async () => ({ ...(await googleBody()), additionalData: { a: 1 } })],
    ['a body that is an array', async () => [await googleBody()]],
  ];

  it.each(refusedBodies)('%s: 400, the fixed body, no verifier, no outbound request, no row', async (_label, make) => {
    const body = await make();
    const before = await snapshot();
    const calls = endpoints.calls.length;
    const mark = roleLines.length;
    const res = await post(body);
    expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: INVALID_REQUEST_BODY });
    expect(reachedSince(mark)).toBe(0);
    expect(endpoints.calls.length).toBe(calls);
    expect(await snapshot()).toEqual(before);
  });

  it("an untrusted callbackURL is S2's 400 too: apps/auth checks the body before better-auth's own origin check can answer 403", async () => {
    const mark = roleLines.length;
    const res = await post({ ...(await googleBody()), callbackURL: 'https://evil.example' });
    expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: INVALID_REQUEST_BODY });
    expect(reachedSince(mark)).toBe(0);
  });

  it('a body over the bound is the fixed 400, counted, and never reaches better-auth: 1 MB with a length, and a stream with none', async () => {
    const ip = freshIp();
    const mark = roleLines.length;
    const big = JSON.stringify({ ...(await googleBody()), pad: 'x'.repeat(1024 * 1024) });
    const res = await send(SOCIAL_SIGN_IN_PATH, { ip, body: big });
    expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: INVALID_REQUEST_BODY });
    const streamed = await streamWithoutLength(ip, limits.SIGN_IN_SOCIAL_BODY_LIMIT * 4);
    expect(streamed).toEqual({ status: 400, json: INVALID_REQUEST_BODY });
    expect(reachedSince(mark)).toBe(0);
    expect(await refusals(ip)).toBe(2);
  });

  it('a refusal decided before the body read closes the connection on an endless upload', async () => {
    expect(await endlessTo(SOCIAL_SIGN_IN_PATH, 'text/plain')).toEqual({ status: 400, closed: true });
    // The body is read here, up to the bound, before the refusal (#517: this
    // path once had a close of its own, which raced the answer).
    expect(await endlessTo(SOCIAL_SIGN_IN_PATH, 'application/json')).toEqual({ status: 400, closed: true });
    expect(await endlessTo(`${SOCIAL_SIGN_IN_PATH}/`, 'application/json')).toEqual({ status: 404, closed: true });
  });

  it('a body just under the bound with a good shape still reaches better-auth intact', async () => {
    const body = await appleBody(undefined, { user: { name: { firstName: 'a'.repeat(100), lastName: 'b'.repeat(100) } } });
    expect(JSON.stringify(body).length).toBeLessThan(limits.SIGN_IN_SOCIAL_BODY_LIMIT);
    expect((await post(body)).status).toBe(200);
  });

  it('a name part of exactly 100 is admitted', async () => {
    const res = await post(await appleBody(undefined, { user: { name: { firstName: 'a'.repeat(100), lastName: 'b' } } }));
    expect(res.status).toBe(200);
  });

  const refusedRequests: [string, () => Promise<SendOptions & { target?: string }>][] = [
    ['a form-encoded body', async () => ({ contentType: 'application/x-www-form-urlencoded', body: 'provider=google' })],
    ['a text body', async () => ({ contentType: 'text/plain', body: JSON.stringify(await googleBody()) })],
    ['a multipart body', async () => ({ contentType: 'multipart/form-data; boundary=x', body: '--x--' })],
    ['no content type', async () => ({ contentType: null, body: JSON.stringify(await googleBody()) })],
    ['an empty body', async () => ({ body: '' })],
    ['src twice', async () => ({ target: `${SOCIAL_SIGN_IN_PATH}?src=a&src=b`, body: JSON.stringify(await googleBody()) })],
    ['another query parameter', async () => ({ target: `${SOCIAL_SIGN_IN_PATH}?foo=1`, body: JSON.stringify(await googleBody()) })],
    ...['idToken', 'callbackURL', 'requestSignUp', 'scopes'].map(
      (field): [string, () => Promise<SendOptions & { target?: string }>] => [
        `${field} in the query`,
        async () => ({ target: `${SOCIAL_SIGN_IN_PATH}?${field}=x`, body: JSON.stringify(await googleBody()) }),
      ]
    ),
  ];

  it.each(refusedRequests)('%s: 400 and no verifier', async (_label, make) => {
    const { target = SOCIAL_SIGN_IN_PATH, ...options } = await make();
    const mark = roleLines.length;
    const res = await send(target, options);
    expect(res.status).toBe(400);
    expect(reachedSince(mark)).toBe(0);
  });

  it.each(['application/json', 'Application/JSON', 'application/json; charset=utf-8', 'APPLICATION/JSON;CHARSET=UTF-8', 'application/json;charset=utf-8'])(
    'media type %s is admitted',
    async (contentType) => {
      const res = await send(SOCIAL_SIGN_IN_PATH, { contentType, body: JSON.stringify(await googleBody()) });
      expect(res.status).toBe(200);
    }
  );

  it.each(['application/json; charset=latin1', 'application/json; foo=bar', 'application/json;charset=utf-8;x=y', 'text/json', 'application/jsonx'])(
    'media type %s is 400',
    async (contentType) => {
      const res = await send(SOCIAL_SIGN_IN_PATH, { contentType, body: JSON.stringify(await googleBody()) });
      expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: INVALID_REQUEST_BODY });
    }
  );

  it('one ?src= is admitted and sets registered_via when the header is absent; an empty query counts as none', async () => {
    const res = await send(`${SOCIAL_SIGN_IN_PATH}?src=askansari-ios`, {
      headers: { 'x-ansari-client': '' },
      body: JSON.stringify(await googleBody(googleClaims({ email: 'via-src@gmail.com' }))),
    });
    expect(res.status).toBe(200);
    expect((await rows('select registered_via from auth.users where email = $1', ['via-src@gmail.com']))[0]).toEqual({ registered_via: 'askansari-ios' });
    expect((await send(`${SOCIAL_SIGN_IN_PATH}?`, { body: JSON.stringify(await googleBody()) })).status).toBe(200);
  });

  // A bare ?src is present but empty, so parseClientId's lenient rule (#87)
  // stores the INVALID_CLIENT sentinel, as it does for email sign-up; no
  // query at all stores null.
  it('a bare ?src (no value) is admitted and records registered_via "invalid"; no query records null', async () => {
    const send2 = async (target: string, email: string) => {
      const res = await send(target, {
        headers: { 'x-ansari-client': '' },
        body: JSON.stringify(await googleBody(googleClaims({ email, sub: `sub-${email}` }))),
      });
      expect(res.status).toBe(200);
      return (await rows('select registered_via from auth.users where email = $1', [email]))[0];
    };
    const bare = await send2(`${SOCIAL_SIGN_IN_PATH}?src`, 'bare-src@gmail.com');
    const none = await send2(SOCIAL_SIGN_IN_PATH, 'no-src@gmail.com');
    expect(bare).toEqual({ registered_via: 'invalid' });
    expect(none).toEqual({ registered_via: null });
  });
});

describe("section 1's answers over HTTP", () => {
  it('a new person: 200 {redirect: false, token, user}, and /token mints a {sub, sid} JWT that verifies against the JWKS', async () => {
    const claims = googleClaims({ email: 'http-new@gmail.com', aud: GOOGLE_WEB, azp: GOOGLE_ANDROID });
    const res = await post(await googleBody(claims), { headers: { 'x-ansari-client': 'askansari-android' } });
    expect(res.status).toBe(200);
    const body = res.json as { redirect: boolean; token: string; user: { id: string; email: string; first_name: string } };
    expect(body).toMatchObject({ redirect: false, token: expect.any(String), user: { email: 'http-new@gmail.com', first_name: 'Aisha' } });

    const token = await fetch(`${service.publicUrl}/api/auth/token`, {
      headers: { authorization: `Bearer ${body.token}`, 'x-real-ip': freshIp(), origin: BASE },
    });
    expect(token.status).toBe(200);
    const { token: jwt } = (await token.json()) as { token: string };
    // apps/api verifies exactly this way (lib/auth/verify-jwt.ts): the JWKS, EdDSA, iss, aud.
    const { payload } = await jwtVerify(jwt, createRemoteJWKSet(new URL(`${service.publicUrl}/api/auth/jwks`)), {
      algorithms: ['EdDSA'],
      issuer: TEST_JWT_ISSUER,
      audience: TEST_JWT_AUDIENCE,
    });
    expect(payload.sub).toBe(body.user.id);
    expect(typeof payload.sid).toBe('string');
  });

  it('the copied, post-cutover, provider-only, guest and reserved cases are byte-identical: status, Content-Type, body', async () => {
    await rows(
      `insert into auth.users (name, email, email_verified, role, banned) values ('Copied', 'http-copied@gmail.com', true, 'user', false)`
    );
    await fetch(`${service.publicUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, 'x-real-ip': freshIp() },
      body: JSON.stringify({ email: 'http-post@gmail.com', password: 'Correct-horse-battery-9', name: 'Post' }),
    });
    const guest = `guest_${crypto.randomUUID()}@ansari.chat`;
    await fetch(`${service.publicUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, 'x-real-ip': freshIp() },
      body: JSON.stringify({ email: guest, password: 'Correct-horse-battery-9', name: 'Guest' }),
    });
    expect((await post(await appleBody(appleClaims({ email: 'http-both@gmail.com' })))).status).toBe(200);

    const answers = [
      await post(await googleBody(googleClaims({ email: 'http-copied@gmail.com' }))),
      await post(await googleBody(googleClaims({ email: 'http-post@gmail.com' }))),
      await post(await googleBody(googleClaims({ email: 'http-both@gmail.com' }))),
      await post(await googleBody(googleClaims({ email: guest }))),
      await post(await googleBody(googleClaims({ email: 'someone@system.ansari.chat' }))),
      await post(await appleBody(appleClaims({ email: 'service-x@noreply.askansari.ai' }))),
    ].map((r) => ({ status: r.status, type: r.headers['content-type'], text: r.text }));
    expect(answers[0]).toEqual({ status: 401, type: 'application/json', text: JSON.stringify({ message: 'account not linked', code: 'OAUTH_LINK_ERROR' }) });
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });

  it('a token that fails verification, and an unvouched email: 401', async () => {
    expect((await post(await googleBody(googleClaims({ azp: undefined })))).status).toBe(401);
    expect((await post(await googleBody(googleClaims({ email: 'unvouched-http@example.com', email_verified: false })))).status).toBe(401);
    expect((await post(await appleBody(appleClaims({ aud: 'com.example.other' })))).status).toBe(401);
  });

  it('a banned user: 403 BANNED_USER', async () => {
    const sub = nextSub('http-banned');
    expect((await post(await googleBody(googleClaims({ sub, email: 'http-banned@gmail.com' })))).status).toBe(200);
    await rows(`update auth.users set banned = true where email = 'http-banned@gmail.com'`);
    const res = await post(await googleBody(googleClaims({ sub, email: 'http-banned@gmail.com' })));
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: 'BANNED_USER' });
  });

  it('S8, origin: a trusted Origin reaches the route; an untrusted one gets better-auth’s 403', async () => {
    const mark = roleLines.length;
    const evil = await post(await googleBody(), { headers: { origin: 'https://evil.example' } });
    expect(evil.status).toBe(403);
    expect(reachedSince(mark)).toBe(0);
    expect((await post(await googleBody())).status).toBe(200);
  });

  describe("S8: email sign-in's own origin rule, the same answer on both routes", () => {
    const EMAIL = 'origin-parity@gmail.com';
    const PASSWORD = 'Correct-horse-battery-9';
    const evil = 'https://evil.example';
    const HEADER_SETS: [string, Record<string, string>][] = [
      ['a trusted Origin', { origin: BASE }],
      ['the app scheme Origin', { origin: 'ansarichat://' }],
      ['an untrusted Origin', { origin: evil }],
      ["Origin 'null'", { origin: 'null' }],
      ['a trusted Referer only', { origin: '', referer: `${BASE}/sign-in` }],
      ['an untrusted Referer only', { origin: '', referer: `${evil}/x` }],
      ['a cross-site navigate', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }],
      ['a Cookie with a trusted Origin', { cookie: 'probe=1' }],
      ['a Cookie with no Origin', { origin: '', cookie: 'probe=1' }],
      ['no Origin and no Fetch-Metadata (the phones)', { origin: '' }],
    ];

    beforeAll(async () => {
      await fetch(`${service.publicUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: BASE, 'x-real-ip': freshIp() },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: 'Origin Parity' }),
      });
    });

    it('the trusted list has the app scheme, so it is in the table', () => {
      expect(service.auth.options.trustedOrigins).toContain('ansarichat://');
    });

    it.each(HEADER_SETS)('%s', async (_label, headers) => {
      const email = await send('/api/auth/sign-in/email', { headers, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
      const calls = endpoints.calls.length;
      const social = await post(await googleBody(), { headers });
      expect({ email: email.status, social: social.status }).toEqual({ email: email.status, social: email.status });
      expect([200, 403]).toContain(email.status);
      // A request the origin rule refuses causes no outbound fetch.
      if (social.status === 403) expect(endpoints.calls.length).toBe(calls);
    });

    it('the phones pass, and an untrusted origin is refused, on both (the table is not uniform)', async () => {
      const phone = await post(await googleBody(), { headers: { origin: '' } });
      const evilAnswer = await post(await googleBody(), { headers: { origin: evil } });
      expect([phone.status, evilAnswer.status]).toEqual([200, 403]);
    });

    it('an origin refusal is counted', async () => {
      const ip = freshIp();
      expect((await post(await googleBody(), { ip, headers: { origin: evil } })).status).toBe(403);
      expect(await refusals(ip)).toBe(1);
    });
  });

  it('an Apple token for the bundle id signs in over HTTP', async () => {
    expect((await post(await appleBody(appleClaims({ aud: APPLE_BUNDLE })))).status).toBe(200);
  });
});

describe('S6: the two per-IP limits', () => {
  it('refusals of every class count; the 10th is answered, the 11th request of any kind is 429', async () => {
    const ip = freshIp();
    const max = limits.SIGN_IN_SOCIAL_REFUSED_PER_IP.max;
    const classes: (() => Promise<Raw>)[] = [
      async () => send('/api/auth/sign-in/SOCIAL', { ip, body: JSON.stringify(await googleBody()) }),
      async () => send(SOCIAL_SIGN_IN_PATH, { ip, contentType: 'text/plain', body: '{}' }),
      async () => send(`${SOCIAL_SIGN_IN_PATH}?foo=1`, { ip, body: JSON.stringify(await googleBody()) }),
      async () => post({ provider: 'google' }, { ip }),
      async () => post(await googleBody(googleClaims({ azp: undefined })), { ip }),
      async () => post(await googleBody(googleClaims({ email: 'someone@system.ansari.chat' })), { ip }),
    ];
    const statuses: number[] = [];
    for (let i = 0; i < max; i++) statuses.push((await classes[i % classes.length]!()).status);
    expect(statuses.every((s) => s >= 400 && s < 500 && s !== 429)).toBe(true);
    expect(await refusals(ip)).toBe(max);
    const next = await post(await googleBody(), { ip });
    expect(next.status).toBe(429);
    expect(next.headers['x-retry-after']).toMatch(/^\d+$/);
    // The 429 is not counted.
    expect(await refusals(ip)).toBe(max);
  });

  it('successes and 503s never count; the next refusal is answered normally', async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) expect((await post(await googleBody(), { ip })).status).toBe(200);
    const context = await service.auth.$context;
    const failing = vi.spyOn(context.internalAdapter, 'findUserByEmail').mockRejectedValue(new Error('connection terminated'));
    try {
      for (let i = 0; i < 20; i++) expect((await post(await googleBody(), { ip })).status).toBe(503);
    } finally {
      failing.mockRestore();
    }
    expect(await refusals(ip)).toBe(0);
    expect((await post({ provider: 'google' }, { ip })).status).toBe(400);
    expect(await refusals(ip)).toBe(1);
  });

  it('the 61st request in a minute from one IP gets the router’s 429, which does not count', async () => {
    const ip = freshIp();
    const max = limits.SIGN_IN_SOCIAL_PER_IP.max;
    const body = await googleBody();
    const statuses: number[] = [];
    for (let i = 0; i <= max; i++) statuses.push((await post(body, { ip })).status);
    expect(statuses.slice(0, max).every((s) => s !== 429)).toBe(true);
    expect(statuses[max]).toBe(429);
    expect(await refusals(ip)).toBe(0);
  });

  it('concurrent refusals cannot pass the limit: each is counted as it is answered, and those over it are 429', async () => {
    const ip = freshIp();
    const max = limits.SIGN_IN_SOCIAL_REFUSED_PER_IP.max;
    const answers = await Promise.all(Array.from({ length: 25 }, () => post({ provider: 'google' }, { ip })));
    const statuses = answers.map((a) => a.status);
    expect(statuses.filter((s) => s === 400)).toHaveLength(max);
    expect(statuses.filter((s) => s === 429)).toHaveLength(25 - max);
  });

  it('the 60-a-minute ceiling counts every request, the ones apps/auth refuses itself included', async () => {
    const ip = freshIp();
    const ceiling = limits.SIGN_IN_SOCIAL_PER_IP.max;
    for (let i = 0; i < 9; i++) expect((await post({ provider: 'google' }, { ip })).status).toBe(400);
    for (let i = 9; i < ceiling; i++) expect((await post(await googleBody(), { ip })).status).toBe(200);
    const next = await post(await googleBody(), { ip });
    expect(next.status).toBe(429);
    expect(next.headers['x-retry-after']).toMatch(/^\d+$/);
  });

  it('two IPs have separate budgets', async () => {
    const a = freshIp();
    const b = freshIp();
    for (let i = 0; i < limits.SIGN_IN_SOCIAL_REFUSED_PER_IP.max; i++) await post({ provider: 'google' }, { ip: a });
    expect((await post({ provider: 'google' }, { ip: a })).status).toBe(429);
    expect((await post({ provider: 'google' }, { ip: b })).status).toBe(400);
  });
});

describe('the 503 edge', () => {
  const driverError = (email: string) =>
    Object.assign(new Error(`duplicate key value violates unique constraint; Key (email)=(${email})`), { code: '23505' });

  it.each(['findAccountOwnerByKey', 'findUserByEmail'] as const)(
    'a database failure at %s (better-auth redirects to /error): 503, the fixed body, no Location, no Set-Cookie, no row, nothing raw logged, not counted',
    async (method) => {
      const email = `db-fail-${method.toLowerCase()}@gmail.com`;
      const ip = freshIp();
      const context = await service.auth.$context;
      const failing = vi.spyOn(context.internalAdapter, method).mockRejectedValue(driverError(email));
      const logged: string[] = [];
      const capture = (...args: unknown[]) => logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      const spies = (['error', 'warn', 'info', 'log'] as const).map((level) => vi.spyOn(console, level).mockImplementation(capture));
      const before = await snapshot();
      let res: Raw;
      try {
        res = await post(await googleBody(googleClaims({ email })), { ip });
      } finally {
        failing.mockRestore();
        spies.forEach((s) => s.mockRestore());
      }
      expect({ status: res.status, json: res.json }).toEqual({ status: 503, json: SERVICE_UNAVAILABLE_BODY });
      expect(res.headers.location).toBeUndefined();
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await snapshot()).toEqual(before);
      expect(await refusals(ip)).toBe(0);
      expect(logged.join('\n')).not.toContain(email);
      expect(logged.join('\n')).not.toContain('duplicate key');
      // The redirect is an outage like a 5xx: logged by status, reported under this path.
      expect(logged.some((line) => line.includes('social-sign-in answered 302'))).toBe(true);
      expect(reports.slice(-1)).toEqual(['social-sign-in']);
    }
  );

  it('a failing session insert: the 503, not counted, reported under this path, and nothing printed raw (#470)', async () => {
    const ip = freshIp();
    const context = await service.auth.$context;
    const failing = vi.spyOn(context.internalAdapter, 'createSession').mockRejectedValue(new Error('connection terminated: raw-marker@example.com'));
    const logged: string[] = [];
    const capture = (...args: unknown[]) => logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    const spies = (['error', 'warn', 'info', 'log'] as const).map((level) => vi.spyOn(console, level).mockImplementation(capture));
    const reportsBefore = reports.length;
    try {
      const res = await post(await googleBody(), { ip });
      expect({ status: res.status, json: res.json }).toEqual({ status: 503, json: SERVICE_UNAVAILABLE_BODY });
    } finally {
      failing.mockRestore();
      spies.forEach((spy) => spy.mockRestore());
    }
    expect(await refusals(ip)).toBe(0);
    const output = logged.join('\n');
    expect(output).not.toContain('raw-marker@example.com');
    expect(output).not.toContain('connection terminated');
    expect(output).not.toContain('# SERVER_ERROR');
    expect(logged.filter((line) => line.startsWith('social-sign-in failed:'))).toHaveLength(1);
    expect(reports.slice(reportsBefore)).toEqual(['social-sign-in']);
  });
});

describe('the race loser (architect, 2026-12-08)', () => {
  it('two simultaneous first sign-ins: one 200, the loser the 503 (not counted), and the same request again is a 200 for the same user', async () => {
    const context = await service.auth.$context;
    const original = context.internalAdapter.findUserByEmail.bind(context.internalAdapter);
    let arrived = 0;
    let release: () => void = () => {};
    const bothLooked = new Promise<void>((resolve) => (release = resolve));
    const lookup = vi.spyOn(context.internalAdapter, 'findUserByEmail').mockImplementation(async (...args) => {
      const found = await original(...args);
      if (++arrived === 2) release();
      await bothLooked;
      return found;
    });
    const ip = freshIp();
    const body = await googleBody(googleClaims({ sub: nextSub('http-race'), email: 'http-race@gmail.com' }));
    let answers: Raw[];
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      answers = await Promise.all([post(body, { ip }), post(body, { ip })]);
    } finally {
      lookup.mockRestore();
      quiet.mockRestore();
    }
    const sorted = answers.sort((x, y) => x.status - y.status);
    expect(sorted[0]?.status).toBe(200);
    expect({ status: sorted[1]?.status, json: sorted[1]?.json }).toEqual({ status: 503, json: SERVICE_UNAVAILABLE_BODY });
    expect(await refusals(ip)).toBe(0);
    const winner = (sorted[0]?.json as { user: { id: string } }).user.id;
    const again = await post(body, { ip });
    expect(again.status).toBe(200);
    expect((again.json as { user: { id: string } }).user.id).toBe(winner);
  });

  it("the mapping is exact: better-auth 1.7.29's message, and nothing one character away", async () => {
    // Fact pin: the message better-auth uses (dist/oauth2/link-account.mjs:334, :352, :359).
    expect(UNABLE_TO_CREATE_USER).toBe('unable to create user');
    const answer = (status: number, body: object) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const mapped = await finalAnswer(answer(401, { message: 'unable to create user', code: 'OAUTH_LINK_ERROR' }));
    expect(mapped.status).toBe(503);
    for (const [status, body] of [
      [401, { message: 'unable to create users', code: 'OAUTH_LINK_ERROR' }],
      [401, { message: 'Unable to create user', code: 'OAUTH_LINK_ERROR' }],
      [401, { message: 'unable to create user', code: 'OAUTH_LINK_ERRORS' }],
      [401, { message: 'account not linked', code: 'OAUTH_LINK_ERROR' }],
      [400, { message: 'unable to create user', code: 'OAUTH_LINK_ERROR' }],
    ] as const) {
      const out = await finalAnswer(answer(status, body));
      expect({ body, status: out.status, json: await out.json() }).toEqual({ body, status, json: body });
    }
  });
});
