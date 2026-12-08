// POST /api/account/apple/revoke (#466, S10), against the running service with
// Apple's token, revoke and key endpoints stubbed through the injected fetch
// and a P-256 key generated here. Nothing touches the network.
import { generateKeyPairSync } from 'node:crypto';
import { request } from 'node:http';

import { limits } from '@ansari/auth';
import { decodeJwt, decodeProtectedHeader, importSPKI, jwtVerify } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { APPLE_BUNDLE, APPLE_SERVICES_ID, clearSocialEnv, setSocialEnv, signToken, testKey, type TestKey } from '../../../packages/auth/tests/social/helpers';
import { APPLE_JWKS_URL } from '../../../packages/auth/src/social/jwks-cache';
import {
  APPLE_AUDIENCE,
  APPLE_REVOKE_URL,
  APPLE_TOKEN_URL,
  APPLE_WEB_REDIRECT_PATH,
  CLIENT_SECRET_LIFETIME_SECONDS,
} from '../src/apple/client';
import { resolveAppleRevocation, type AppleRevocation } from '../src/apple/revocation-config';
import { accountLimitKey, APPLE_ID_MISMATCH, APPLE_NOT_LINKED, APPLE_REVOKE_INVALID, APPLE_UNAVAILABLE } from '../src/routes/account';
import { BASE, signUpTokens, startService, type Service } from './helpers/service';

const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';
const REVOKE_PATH = '/api/account/apple/revoke';

let on: Service;
let off: Service;
let config: AppleRevocation;
let publicPem: string;
let appleSigningKey: TestKey;
const alerts: { stage: string; appleStatus: number }[] = [];

type Call = { url: string; form: Record<string, string> };

/** Apple's three endpoints, recording each form it receives. */
const apple = {
  calls: [] as Call[],
  tokenStatus: 200,
  tokenAnswer: {} as Record<string, unknown>,
  revokeStatus: 200,
  down: false,
  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = String(input);
    if (url === APPLE_JWKS_URL) return Response.json({ keys: [appleSigningKey.jwk] });
    const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')));
    apple.calls.push({ url, form });
    if (apple.down) throw new TypeError('fetch failed');
    if (url === APPLE_TOKEN_URL) return Response.json(apple.tokenAnswer, { status: apple.tokenStatus });
    if (url === APPLE_REVOKE_URL) return new Response(null, { status: apple.revokeStatus });
    return new Response('not found', { status: 404 });
  },
  reset() {
    apple.calls.length = 0;
    apple.tokenStatus = 200;
    apple.tokenAnswer = {};
    apple.revokeStatus = 200;
    apple.down = false;
  },
};
const calls = (url: string) => apple.calls.filter((c) => c.url === url);

beforeAll(async () => {
  setSocialEnv();
  appleSigningKey = await testKey('apple-k1');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const resolved = resolveAppleRevocation({
    APPLE_TEAM_ID: TEAM_ID,
    APPLE_KEY_ID: KEY_ID,
    APPLE_PRIVATE_KEY: pem.replace(/\n/g, '\\n'),
    APPLE_CLIENT_ID: APPLE_SERVICES_ID,
    APPLE_APP_BUNDLE_IDENTIFIER: [APPLE_BUNDLE],
  });
  if (!resolved) throw new Error('test key rejected');
  config = resolved;
  on = await startService({
    account: {
      apple: config,
      fetch: (input, init) => apple.fetch(input as string, init),
      appleAlert: (stage, appleStatus) => alerts.push({ stage, appleStatus }),
    },
  });
  off = await startService();
});

afterAll(async () => {
  clearSocialEnv();
  await on?.close();
  await off?.close();
});

beforeEach(() => {
  apple.reset();
  alerts.length = 0;
});

let seq = 0;
/** A signed-up user with an Apple identity whose `sub` is returned. */
async function appleUser(service = on) {
  const user = await signUpTokens(service, `apple-revoke-${++seq}@example.com`);
  const sub = `apple-sub-${seq}`;
  await service.client.query(
    `insert into auth.account (id, account_id, provider_id, user_id, created_at, updated_at) values (gen_random_uuid(), $1, 'apple', $2, now(), now())`,
    [sub, user.id]
  );
  return { ...user, sub };
}

/** Apple's token answer for this code: an ID token for `sub`, audience `aud`. */
async function answerFor(sub: string, aud: string, extra: Record<string, unknown> = { refresh_token: 'r-token', access_token: 'a-token' }) {
  const idToken = await signToken({ iss: 'https://appleid.apple.com', aud, sub }, { key: appleSigningKey });
  apple.tokenAnswer = { id_token: idToken, token_type: 'bearer', expires_in: 3600, ...extra };
}

type Sent = { status: number; json: unknown; text: string };
function revoke(
  service: Service,
  { jwt, body, contentType = 'application/json', origin, path = REVOKE_PATH }: { jwt?: string; body?: string; contentType?: string | null; origin?: string; path?: string }
): Promise<Sent> {
  const { hostname, port } = new URL(service.publicUrl);
  const headers: Record<string, string> = {};
  if (jwt) headers.authorization = `Bearer ${jwt}`;
  if (contentType) headers['content-type'] = contentType;
  if (origin) headers.origin = origin;
  return new Promise((resolve, reject) => {
    const req = request({ host: hostname, port: Number(port), method: 'POST', path, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => {
        let json: unknown = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, json, text });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
const body = (client: string, code = 'c.apple-code') => JSON.stringify({ code, client });

async function me(service: Service, jwt: string) {
  const res = await fetch(`${service.publicUrl}/api/account/me`, { headers: { authorization: `Bearer ${jwt}` } });
  return (await res.json()) as { apple_linked: boolean };
}

describe('revocation off (no Apple key configured)', () => {
  it('the endpoint is the empty 404, and apple_linked is false even for an Apple-linked account', async () => {
    const user = await appleUser(off);
    expect(await revoke(off, { jwt: user.jwt, body: body('ios') })).toMatchObject({ status: 404, text: '' });
    expect((await me(off, user.jwt)).apple_linked).toBe(false);
  });
});

describe('revoked: 204 only when the exchanged token is the caller’s own Apple ID', () => {
  it('iOS: the bundle id as client, no redirect_uri, the refresh token revoked with its hint', async () => {
    const user = await appleUser();
    expect((await me(on, user.jwt)).apple_linked).toBe(true);
    await answerFor(user.sub, APPLE_BUNDLE);
    const res = await revoke(on, { jwt: user.jwt, body: body('ios'), origin: 'https://evil.example' });
    expect(res.status).toBe(204);
    const [token] = calls(APPLE_TOKEN_URL);
    expect(token?.form).toMatchObject({ client_id: APPLE_BUNDLE, code: 'c.apple-code', grant_type: 'authorization_code' });
    expect(token?.form).not.toHaveProperty('redirect_uri');
    const [revoked] = calls(APPLE_REVOKE_URL);
    expect(revoked?.form).toMatchObject({ client_id: APPLE_BUNDLE, token: 'r-token', token_type_hint: 'refresh_token' });
    expect(alerts).toEqual([]);
  });

  it('web: the Services ID as client, and redirect_uri = the page origin + the fixed path', async () => {
    const user = await appleUser();
    await answerFor(user.sub, APPLE_SERVICES_ID);
    const res = await revoke(on, { jwt: user.jwt, body: body('web'), origin: BASE });
    expect(res.status).toBe(204);
    expect(calls(APPLE_TOKEN_URL)[0]?.form).toMatchObject({ client_id: APPLE_SERVICES_ID, redirect_uri: `${BASE}${APPLE_WEB_REDIRECT_PATH}` });
  });

  it('no refresh token in the answer: the access token is revoked with its hint', async () => {
    const user = await appleUser();
    await answerFor(user.sub, APPLE_BUNDLE, { access_token: 'a-only' });
    expect((await revoke(on, { jwt: user.jwt, body: body('ios') })).status).toBe(204);
    expect(calls(APPLE_REVOKE_URL)[0]?.form).toMatchObject({ token: 'a-only', token_type_hint: 'access_token' });
  });

  it('the client secret: ES256 with kid; iss, aud, sub, iat; exp at most 5 minutes ahead; minted per request', async () => {
    const user = await appleUser();
    await answerFor(user.sub, APPLE_BUNDLE);
    await revoke(on, { jwt: user.jwt, body: body('ios') });
    await answerFor(user.sub, APPLE_BUNDLE);
    await revoke(on, { jwt: user.jwt, body: body('ios') });
    const secrets = calls(APPLE_TOKEN_URL).map((c) => c.form.client_secret ?? '');
    expect(secrets).toHaveLength(2);
    expect(secrets[0]).not.toBe(secrets[1]);
    for (const secret of secrets) {
      expect(decodeProtectedHeader(secret)).toEqual({ alg: 'ES256', kid: KEY_ID });
      const { payload } = await jwtVerify(secret, await importSPKI(publicPem, 'ES256'), { issuer: TEAM_ID, audience: APPLE_AUDIENCE, subject: APPLE_BUNDLE });
      expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'sub']);
      expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(CLIENT_SECRET_LIFETIME_SECONDS);
      expect(CLIENT_SECRET_LIFETIME_SECONDS).toBeLessThanOrEqual(300);
    }
    // The revoke call carries the same request's secret.
    expect(calls(APPLE_REVOKE_URL).map((c) => c.form.client_secret)).toEqual(secrets);
    expect(decodeJwt(secrets[0] ?? '').sub).toBe(APPLE_BUNDLE);
  });
});

describe('never revoked on an unverified answer: the 502 path, nothing revoked', () => {
  it.each([
    ['no id_token in the answer', async () => {
      apple.tokenAnswer = { refresh_token: 'r', access_token: 'a' };
    }],
    ['an id_token for another audience', async (sub: string) => answerFor(sub, 'com.example.other')],
    ['an id_token Apple never signed', async (sub: string) => {
      const forger = await testKey('apple-k1');
      apple.tokenAnswer = { id_token: await signToken({ iss: 'https://appleid.apple.com', aud: APPLE_BUNDLE, sub }, { key: forger }), refresh_token: 'r' };
    }],
    ['neither a refresh nor an access token', async (sub: string) => answerFor(sub, APPLE_BUNDLE, {})],
  ])('%s', async (_label, arrange) => {
    const user = await appleUser();
    await arrange(user.sub);
    const res = await revoke(on, { jwt: user.jwt, body: body('ios') });
    expect({ status: res.status, json: res.json }).toEqual({ status: 502, json: APPLE_UNAVAILABLE });
    expect(calls(APPLE_REVOKE_URL)).toEqual([]);
    expect(alerts).toEqual([{ stage: 'token', appleStatus: 200 }]);
  });
});

describe('another Apple ID, or none', () => {
  it('a code for another Apple ID: 409 APPLE_ID_MISMATCH, no revoke request, nothing deleted', async () => {
    const user = await appleUser();
    await answerFor('someone-else', APPLE_BUNDLE);
    const res = await revoke(on, { jwt: user.jwt, body: body('ios') });
    expect({ status: res.status, json: res.json }).toEqual({ status: 409, json: APPLE_ID_MISMATCH });
    expect(calls(APPLE_REVOKE_URL)).toEqual([]);
    expect((await on.client.query('select id from auth.users where id = $1', [user.id])).rows).toHaveLength(1);
  });

  it('no Apple identity on the caller’s own account: 400 before anything outbound, even when another account has one', async () => {
    const other = await appleUser();
    const caller = await signUpTokens(on, `no-apple-${++seq}@example.com`);
    await answerFor(other.sub, APPLE_BUNDLE);
    const res = await revoke(on, { jwt: caller.jwt, body: body('ios') });
    expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: APPLE_NOT_LINKED });
    expect(apple.calls).toEqual([]);
    expect((await me(on, caller.jwt)).apple_linked).toBe(false);
  });
});

describe('Apple unreachable or refusing: 502 and the alert', () => {
  it('unreachable at the token stage: appleStatus 0', async () => {
    const user = await appleUser();
    apple.down = true;
    expect((await revoke(on, { jwt: user.jwt, body: body('ios') })).status).toBe(502);
    expect(alerts).toEqual([{ stage: 'token', appleStatus: 0 }]);
  });

  it('a refused code (400 invalid_grant): the token stage, Apple’s status', async () => {
    const user = await appleUser();
    apple.tokenStatus = 400;
    apple.tokenAnswer = { error: 'invalid_grant' };
    expect((await revoke(on, { jwt: user.jwt, body: body('ios') })).status).toBe(502);
    expect(alerts).toEqual([{ stage: 'token', appleStatus: 400 }]);
    expect(calls(APPLE_REVOKE_URL)).toEqual([]);
  });

  it('the revoke call refused: the revoke stage', async () => {
    const user = await appleUser();
    await answerFor(user.sub, APPLE_BUNDLE);
    apple.revokeStatus = 500;
    expect((await revoke(on, { jwt: user.jwt, body: body('ios') })).status).toBe(502);
    expect(alerts).toEqual([{ stage: 'revoke', appleStatus: 500 }]);
  });
});

describe('a client this deployment cannot serve', () => {
  it('iOS with no bundle id configured (Services ID only): 400, nothing outbound', async () => {
    const webOnly = await startService({
      account: { apple: { ...config, bundleIds: [] }, fetch: (input, init) => apple.fetch(input as string, init), appleAlert: () => {} },
    });
    try {
      const user = await appleUser(webOnly);
      const res = await revoke(webOnly, { jwt: user.jwt, body: body('ios') });
      expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: APPLE_REVOKE_INVALID });
      expect(apple.calls).toEqual([]);
    } finally {
      await webOnly.close();
    }
  });
});

describe('the web Origin', () => {
  it.each([
    ['no Origin', undefined],
    ['an untrusted Origin', 'https://evil.example'],
    ['an Origin that differs by a trailing slash', `${BASE}/`],
  ])('%s: 400, nothing outbound', async (_label, origin) => {
    const user = await appleUser();
    const res = await revoke(on, { jwt: user.jwt, body: body('web'), origin });
    expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: APPLE_REVOKE_INVALID });
    expect(apple.calls).toEqual([]);
  });
});

describe('the order of checks', () => {
  it('no JWT, or a session that has ended: 401, and the body is never read', async () => {
    expect((await revoke(on, { body: 'x'.repeat(1024 * 1024) })).status).toBe(401);
    const user = await appleUser();
    await on.client.query('delete from auth.session where user_id = $1', [user.id]);
    expect((await revoke(on, { jwt: user.jwt, body: body('ios') })).status).toBe(401);
    expect(apple.calls).toEqual([]);
  });

  it('over the 5-an-hour budget: 429', async () => {
    const user = await appleUser();
    const statuses: number[] = [];
    for (let i = 0; i <= limits.APPLE_REVOKE_PER_USER.max; i++) {
      apple.tokenStatus = 400;
      statuses.push((await revoke(on, { jwt: user.jwt, body: body('ios') })).status);
    }
    expect(statuses.slice(0, limits.APPLE_REVOKE_PER_USER.max).every((s) => s === 502)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it('the 429 carries X-Retry-After in seconds (phase 7 reads it)', async () => {
    const user = await appleUser();
    for (let i = 0; i < limits.APPLE_REVOKE_PER_USER.max; i++) {
      apple.tokenStatus = 400;
      await revoke(on, { jwt: user.jwt, body: body('ios') });
    }
    const res = await fetch(`${on.publicUrl}${REVOKE_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${user.jwt}`, 'content-type': 'application/json' },
      body: body('ios'),
    });
    expect(res.status).toBe(429);
    const seconds = Number(res.headers.get('x-retry-after'));
    expect(Number.isInteger(seconds) && seconds > 0 && seconds <= 3600).toBe(true);
  });

  it('over the account endpoint budget: 429', async () => {
    const user = await appleUser();
    await on.client.query(
      `insert into auth.rate_limit (key, count, last_request) values ($1, $2, $3)`,
      [accountLimitKey(user.id, 'apple-revoke'), limits.ACCOUNT_ENDPOINT.max, Date.now()]
    );
    expect((await revoke(on, { jwt: user.jwt, body: body('ios') })).status).toBe(429);
    expect(apple.calls).toEqual([]);
  });
});

describe('the body: the same 400, nothing outbound', () => {
  const cases: [string, { body?: string; contentType?: string | null }][] = [
    ['malformed JSON', { body: '{"code":' }],
    ['a wrong content type', { body: body('ios'), contentType: 'text/plain' }],
    ['a charset other than utf-8', { body: body('ios'), contentType: 'application/json; charset=latin1' }],
    ['no content type', { body: body('ios'), contentType: null }],
    ['more than 2 KB', { body: JSON.stringify({ code: 'c', client: 'ios', pad: 'x'.repeat(limits.APPLE_REVOKE_BODY_LIMIT) }) }],
    ['an extra key', { body: JSON.stringify({ code: 'c', client: 'ios', id: 'x' }) }],
    ['a missing key', { body: JSON.stringify({ code: 'c' }) }],
    ['a code over 512 characters', { body: body('ios', 'c'.repeat(limits.APPLE_REVOKE_CODE_MAX_LENGTH + 1)) }],
    ['an unknown client', { body: body('android') }],
    ['a redirect URI of its own', { body: JSON.stringify({ code: 'c', client: 'web', redirect_uri: 'https://evil.example/x' }) }],
  ];
  it.each(cases)('%s', async (_label, opts) => {
    const user = await appleUser();
    const res = await revoke(on, { jwt: user.jwt, ...opts });
    expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: APPLE_REVOKE_INVALID });
    expect(apple.calls).toEqual([]);
  });
});

describe('the media type: the one rule /sign-in/social uses', () => {
  it.each(['application/json; charset=utf-8', 'Application/JSON', 'application/json;charset=UTF-8'])('%s is admitted', async (contentType) => {
    const user = await appleUser();
    await answerFor(user.sub, APPLE_BUNDLE);
    expect((await revoke(on, { jwt: user.jwt, body: body('ios'), contentType })).status).toBe(204);
  });
});

/** POST an endless chunked body; resolves with the answer and whether the server then closed the socket. */
function endless(service: Service, jwt?: string): Promise<{ status: number; json: unknown; closed: boolean }> {
  const { hostname, port } = new URL(service.publicUrl);
  return new Promise((resolve, reject) => {
    let answer: { status: number; json: unknown } | null = null;
    const req = request(
      {
        host: hostname,
        port: Number(port),
        method: 'POST',
        path: REVOKE_PATH,
        headers: { ...(jwt ? { authorization: `Bearer ${jwt}` } : {}), 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => {
          answer = { status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null };
        });
      }
    );
    const chunk = 'x'.repeat(1024);
    const timer = setInterval(() => req.write(chunk), 5);
    req.on('close', () => {
      clearInterval(timer);
      if (answer) resolve({ ...answer, closed: true });
    });
    req.on('error', () => {
      /* the server destroys the connection after answering */
    });
    req.write('{"code":"');
    setTimeout(() => {
      clearInterval(timer);
      reject(new Error(`connection still open; answer ${JSON.stringify(answer)}`));
    }, 10_000).unref();
  });
}

describe('an endless body is never held open', () => {
  it('refused before the body is read (revocation off, no JWT): answered, and the connection is closed', async () => {
    expect(await endless(off)).toMatchObject({ status: 404, closed: true });
    expect(await endless(on)).toMatchObject({ status: 401, closed: true });
  });

  it('refused after the body check started (too large): answered 400, and the connection is closed', async () => {
    const user = await appleUser();
    expect(await endless(on, user.jwt)).toEqual({ status: 400, json: APPLE_REVOKE_INVALID, closed: true });
    expect(apple.calls).toEqual([]);
  });
});

describe('a body that does not end', () => {
  it('is cut at the bound and answered 400, never read to its end', async () => {
    const user = await appleUser();
    const { hostname, port } = new URL(on.publicUrl);
    const answer = await new Promise<{ status: number; json: unknown }>((resolve, reject) => {
      const req = request(
        {
          host: hostname,
          port: Number(port),
          method: 'POST',
          path: REVOKE_PATH,
          headers: { authorization: `Bearer ${user.jwt}`, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (text += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null }));
        }
      );
      req.on('error', () => {
        /* the server closes the socket after answering */
      });
      req.write('{"code":"');
      const chunk = 'x'.repeat(1024);
      let sent = 0;
      const pump = () => {
        while (sent < limits.APPLE_REVOKE_BODY_LIMIT * 8) {
          sent += chunk.length;
          if (!req.write(chunk)) return void req.once('drain', pump);
        }
      };
      pump();
      setTimeout(() => reject(new Error('no answer at the bound')), 10_000).unref();
    });
    expect(answer).toEqual({ status: 400, json: APPLE_REVOKE_INVALID });
    expect(apple.calls).toEqual([]);
  });
});

describe('one spelling', () => {
  it.each(['/api/account/apple/REVOKE', '/api/account/apple/revoke/', '/API/ACCOUNT/apple/revoke', '/api/account/Apple/revoke'])(
    '%s: the empty 404',
    async (path) => {
      const user = await appleUser();
      expect(await revoke(on, { jwt: user.jwt, body: body('ios'), path })).toMatchObject({ status: 404, text: '' });
      expect(apple.calls).toEqual([]);
    }
  );
});
