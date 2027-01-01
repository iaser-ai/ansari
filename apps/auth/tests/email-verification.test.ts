// Email verification by one-time code over HTTP (#483). With the rule on, no
// password account gets a session before its address is proven by a code; with
// it off, nothing differs from before. Races and stops in between are in
// verification-races.test.ts, limits in verification-limits.test.ts.
import { EMAIL_CODE_PATHS, getEnv, hashCode, isReservedAddress, whatsappAddress } from '@ansari/auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  clearSocialEnv,
  googleClaims,
  appleClaims,
  KeyEndpoints,
  NONCE,
  setSocialEnv,
  signToken,
  testKey,
} from '../../../packages/auth/tests/social/helpers';
import { APPLE_JWKS_URL, GOOGLE_JWKS_URL } from '../../../packages/auth/src/social/jwks-cache';
import { VERIFY_EMAIL_ROUTE } from '../src/routes/verify-email';
import {
  accountRow,
  allowNextCode,
  codeMailedTo,
  codesMailedTo,
  insertSession,
  outcome,
  recordSessionInserts,
  storedCode,
  verify,
  wrongFor,
} from './helpers/email-code';
import { pathVariants, sendRaw } from './helpers/path-variants';
import { BASE, send, signIn, signUp, startService, STRONG_PASSWORD, tokenStatus, type Service } from './helpers/service';

const NEW_PASSWORD = 'Another-Strong-Passphrase-42';
const WRONG_PASSWORD = 'Not-The-Password-77';
/** A deadline for a hook that starts a service and generates keys (secrets.test.ts has the reason). */
const SETUP_DEADLINE_MS = 100_000;

let service: Service;
let sessionInserts: () => Promise<number>;
let seq = 0;
const nextEmail = (label: string) => `${label}-${++seq}@example.com`;

beforeAll(async () => {
  service = await startService({ emailVerificationRequired: true });
  sessionInserts = await recordSessionInserts(service.client);
}, SETUP_DEADLINE_MS);
afterAll(async () => {
  await service.close();
});

/** A new account whose address is not proven; its first code is in the mail. */
async function unproven(label: string): Promise<string> {
  const email = nextEmail(label);
  expect((await signUp(service, email)).status).toBe(200);
  return email;
}

/** A new account with a proven address. */
async function proven(label: string): Promise<string> {
  const email = await unproven(label);
  expect((await verify(service, email, codeMailedTo(service, email))).status).toBe(200);
  return email;
}

describe('the rule', () => {
  it('a sign-up answers 200 without a session, and mails a code', async () => {
    const before = await sessionInserts();
    const email = nextEmail('up');
    const res = await signUp(service, email);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.json()).toMatchObject({ token: null, user: { email, emailVerified: false } });
    expect(codesMailedTo(service, email)).toHaveLength(1);
    expect(await sessionInserts()).toBe(before);
  });

  it('the right password on an unproven address answers 403 without a session, and mails a code', async () => {
    const email = await unproven('in');
    await allowNextCode(service, email);
    const before = await sessionInserts();
    const res = await signIn(service, email, STRONG_PASSWORD);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await outcome(res)).toEqual([403, 'EMAIL_NOT_VERIFIED']);
    expect(codesMailedTo(service, email)).toHaveLength(2);
    expect(await sessionInserts()).toBe(before);
  });

  it('the record of session rows sees one when there is one', async () => {
    const email = await proven('recorded');
    const before = await sessionInserts();
    expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(200);
    expect(await sessionInserts()).toBe(before + 1);
  });

  it('no header a caller can send opens the way', async () => {
    const email = await unproven('headers');
    for (const headers of [
      { origin: 'https://api.test.example' },
      { 'x-ansari-client': 'askansari-web' },
      { 'x-forwarded-for': '10.0.0.1', 'x-ansari-internal-auth': 'x' },
    ]) {
      expect(await outcome(signIn(service, email, STRONG_PASSWORD, { headers }))).toEqual([403, 'EMAIL_NOT_VERIFIED']);
    }
  });

  it('a wrong password gives the same bytes for an unproven, a proven and an unknown address, and mails nothing', async () => {
    const addresses = [await unproven('bytes'), await proven('bytes'), nextEmail('nobody')];
    const mails = service.mail.length;
    const answers = await Promise.all(
      addresses.map(async (email) => {
        const res = await signIn(service, email, WRONG_PASSWORD);
        const headers = [...res.headers.entries()].filter(([name]) => name !== 'date');
        return { status: res.status, headers, body: await res.text() };
      })
    );
    expect(answers[0]?.status).toBe(401);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(service.mail).toHaveLength(mails);
  });

  it('a taken address still answers 409, and its owner gets no mail', async () => {
    const email = await unproven('taken');
    const mails = service.mail.length;
    expect(await outcome(signUp(service, email))).toEqual([409, 'USER_ALREADY_EXISTS']);
    expect(service.mail).toHaveLength(mails);
  });
});

describe('a guest', () => {
  it.each(['guest_0123456789@ansari.chat', 'guest_abcdefghij@askansari.ai'])(
    '%s signs up without a session, signs in at once, and is sent nothing',
    async (email) => {
      const res = await signUp(service, email);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ token: null, user: { emailVerified: true } });
      expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(200);
      expect(service.mail.filter((m) => m.to === email)).toEqual([]);
      expect(await storedCode(service, email)).toBeUndefined();
    }
  );
});

describe('the code', () => {
  it('proves the address and signs nobody in; the log-in that follows does', async () => {
    const email = await unproven('right');
    const before = await sessionInserts();
    const res = await verify(service, email, codeMailedTo(service, email));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.json()).toMatchObject({ status: true, token: null, user: { email, emailVerified: true } });
    expect(await sessionInserts()).toBe(before);

    const signedIn = await signIn(service, email, STRONG_PASSWORD);
    expect(signedIn.status).toBe(200);
    expect(await tokenStatus(service, ((await signedIn.json()) as { token: string }).token)).toBe(200);
  });

  it('works once', async () => {
    const email = await unproven('once');
    const code = codeMailedTo(service, email);
    expect((await verify(service, email, code)).status).toBe(200);
    expect(await outcome(verify(service, email, code))).toEqual([400, 'INVALID_OTP']);
  });

  it('is replaced by a newer one', async () => {
    const email = await unproven('replaced');
    const first = codeMailedTo(service, email);
    await allowNextCode(service, email);
    await signIn(service, email, STRONG_PASSWORD);
    expect(codesMailedTo(service, email)).toHaveLength(2);
    const second = codeMailedTo(service, email);
    // One in a million is the same again; then there is nothing to tell apart.
    if (first !== second) expect(await outcome(verify(service, email, first))).toEqual([400, 'INVALID_OTP']);
    expect((await verify(service, email, second)).status).toBe(200);
  });

  it('lasts ten minutes', async () => {
    const email = await unproven('expiry');
    const code = codeMailedTo(service, email);
    const { rows } = await service.client.query<{ seconds: number }>(
      `select extract(epoch from expires_at - created_at)::float as seconds from auth.verification where identifier = $1`,
      [`email-verification-otp-${email}`]
    );
    expect(rows[0]?.seconds).toBeGreaterThan(599);
    expect(rows[0]?.seconds).toBeLessThan(601);
    await service.client.query(
      `update auth.verification set expires_at = now() - interval '1 second' where identifier = $1`,
      [`email-verification-otp-${email}`]
    );
    expect(await outcome(verify(service, email, code))).toEqual([400, 'OTP_EXPIRED']);
    expect((await accountRow(service, email))?.email_verified).toBe(false);
  });

  it('survives two wrong tries, and not three', async () => {
    const [two, three] = [await unproven('two'), await unproven('three')];
    for (const [email, tries] of [[two, 2], [three, 3]] as const) {
      for (let i = 0; i < tries; i++) {
        expect(await outcome(verify(service, email, wrongFor(codeMailedTo(service, email))))).toEqual([400, 'INVALID_OTP']);
      }
    }
    expect((await verify(service, two, codeMailedTo(service, two))).status).toBe(200);
    expect(await outcome(verify(service, three, codeMailedTo(service, three)))).toEqual([403, 'TOO_MANY_ATTEMPTS']);
    expect((await accountRow(service, three))?.email_verified).toBe(false);
  });

  it('may start with 0', async () => {
    const email = await unproven('zero');
    await service.client.query('update auth.verification set value = $1 where identifier = $2', [
      `${hashCode(getEnv().BETTER_AUTH_SECRET, '012345')}:0`,
      `email-verification-otp-${email}`,
    ]);
    expect(await outcome(verify(service, email, '12345'))).toEqual([400, 'INVALID_OTP']);
    expect((await verify(service, email, '012345')).status).toBe(200);
  });

  it('is for its own address only', async () => {
    const [mine, other] = [await unproven('mine'), await unproven('other')];
    if (codeMailedTo(service, mine) === codeMailedTo(service, other)) return;
    expect(await outcome(verify(service, other, codeMailedTo(service, mine)))).toEqual([400, 'INVALID_OTP']);
  });

  it('is stored as an HMAC and never as it is', async () => {
    const email = await unproven('stored');
    const code = codeMailedTo(service, email);
    expect(await storedCode(service, email)).toBe(`${hashCode(getEnv().BETTER_AUTH_SECRET, code)}:0`);
  });
});

describe('a verification', () => {
  it('changes email_verified and updated_at only, also for an address spelled in capitals', async () => {
    const email = await unproven('columns');
    const before = await accountRow(service, email);
    expect((await verify(service, email.toUpperCase(), codeMailedTo(service, email))).status).toBe(200);
    const after = await accountRow(service, email);
    const changed = Object.keys(before ?? {}).filter((key) => String(before?.[key]) !== String(after?.[key]));
    expect(changed.filter((key) => key !== 'updated_at')).toEqual(['email_verified']);
    expect(Object.keys(before ?? {}).length).toBeGreaterThan(8);
  });

  it("ends the account's sessions, and nobody else's", async () => {
    const email = await unproven('sessions');
    const bystander = await unproven('bystander');
    const [theirs, other] = [await insertSession(service, email), await insertSession(service, bystander)];
    expect(await tokenStatus(service, theirs)).toBe(200);
    expect((await verify(service, email, codeMailedTo(service, email))).status).toBe(200);
    expect(await tokenStatus(service, theirs)).toBe(401);
    expect(await tokenStatus(service, other)).toBe(200);
  });

  it('leaves a pending reset link working, after a new code too', async () => {
    const email = await unproven('reset-pending');
    await send(service.publicUrl, '/api/auth/request-password-reset', { body: { email } });
    const link = service.mail.filter((m) => m.to === email).at(-1)?.html ?? '';
    const token = /reset-password\?token=([A-Za-z0-9_-]+)"/.exec(link)?.[1];
    expect(token).toBeDefined();
    await allowNextCode(service, email);
    await signIn(service, email, STRONG_PASSWORD);
    expect(codesMailedTo(service, email)).toHaveLength(2);
    expect((await verify(service, email, codeMailedTo(service, email))).status).toBe(200);
    const reset = await send(service.publicUrl, '/api/auth/reset-password', { body: { token, newPassword: NEW_PASSWORD } });
    expect(reset.status).toBe(200);
    expect((await signIn(service, email, NEW_PASSWORD)).status).toBe(200);
  });

  it('after a reset and a log-in, a code that is still live ends no session', async () => {
    const email = await unproven('reset-first');
    const code = codeMailedTo(service, email);
    await send(service.publicUrl, '/api/auth/request-password-reset', { body: { email } });
    const token = /token=([A-Za-z0-9_-]+)"/.exec(service.mail.filter((m) => m.to === email).at(-1)?.html ?? '')?.[1];
    await send(service.publicUrl, '/api/auth/reset-password', { body: { token, newPassword: NEW_PASSWORD } });
    const signedIn = await signIn(service, email, NEW_PASSWORD);
    expect(signedIn.status).toBe(200);
    const session = ((await signedIn.json()) as { token: string }).token;
    expect((await verify(service, email, code)).status).toBe(200);
    expect(await tokenStatus(service, session)).toBe(200);
  });
});

describe('the verify route and the session a request carries', () => {
  /** A proven account's session, with a code for it still live, as after a reset. */
  async function signedInWithLiveCode(label: string) {
    const email = await unproven(label);
    await service.client.query('update auth.users set email_verified = true where email = $1', [email]);
    const res = await signIn(service, email, STRONG_PASSWORD);
    expect(res.status).toBe(200);
    const cookie = (res.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    expect(cookie).toContain('session_token=');
    return { email, cookie, token: ((await res.json()) as { token: string }).token };
  }

  it.each(['cookie', 'bearer'] as const)('its own, live: no Set-Cookie, and the session lives (%s)', async (as) => {
    const { email, cookie, token } = await signedInWithLiveCode('own');
    const carried = as === 'cookie' ? { headers: { cookie } } : { bearer: token };
    const res = await verify(service, email, codeMailedTo(service, email), carried);
    expect([res.status, res.headers.get('set-cookie')]).toEqual([200, null]);
    expect(((await res.json()) as { token: unknown }).token).toBeNull();
    expect(await tokenStatus(service, token)).toBe(200);
  });

  it.each(['cookie', 'bearer'] as const)('expired: no Set-Cookie (%s)', async (as) => {
    const { email, cookie, token } = await signedInWithLiveCode('expired');
    await service.client.query(`update auth.session set expires_at = now() - interval '1 day' where token = $1`, [token]);
    const carried = as === 'cookie' ? { headers: { cookie } } : { bearer: token };
    const res = await verify(service, email, codeMailedTo(service, email), carried);
    expect([res.status, res.headers.get('set-cookie')]).toEqual([200, null]);
  });

  it.each(['cookie', 'bearer'] as const)("somebody else's: no Set-Cookie, and that session lives (%s)", async (as) => {
    const { cookie, token } = await signedInWithLiveCode('else');
    const email = await unproven('carrier');
    const carried = as === 'cookie' ? { headers: { cookie } } : { bearer: token };
    const res = await verify(service, email, codeMailedTo(service, email), carried);
    expect([res.status, res.headers.get('set-cookie')]).toEqual([200, null]);
    expect(await tokenStatus(service, token)).toBe(200);
  });
});

describe('who can reach the verify route', () => {
  it.each([['an origin'], ['an origin, with a cookie']])('a foreign web page is refused, and spends no try: %s', async (kind) => {
    const email = await unproven('foreign');
    const headers = { origin: 'https://evil.example', ...(kind.includes('cookie') ? { cookie: 'a=b' } : {}) };
    for (let i = 0; i < 4; i++) {
      const res = await verify(service, email, wrongFor(codeMailedTo(service, email)), { headers });
      expect(await outcome(res)).toEqual([403, 'INVALID_ORIGIN']);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect((await verify(service, email, codeMailedTo(service, email))).status).toBe(200);
  });

  it('the app on a phone, which sends no origin, passes', async () => {
    const email = await unproven('phone');
    const body = JSON.stringify({ email, otp: codeMailedTo(service, email) });
    // Raw: fetch adds Sec-Fetch-Mode, which a phone does not send.
    const { hostname, port } = new URL(service.publicUrl);
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: hostname, port, method: 'POST', path: VERIFY_EMAIL_ROUTE, headers: { 'content-type': 'application/json', 'x-real-ip': '198.19.0.1' } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end(body);
    });
    expect(status).toBe(200);
  });

  it('the web app gets its CORS headers', async () => {
    const res = await verify(service, nextEmail('cors'), '123456');
    expect(res.headers.get('access-control-allow-origin')).toBe(BASE);
    const preflight = await send(service.publicUrl, VERIFY_EMAIL_ROUTE, {
      method: 'OPTIONS',
      headers: { 'access-control-request-method': 'POST' },
    });
    expect([preflight.status, preflight.headers.get('access-control-allow-origin')]).toEqual([204, BASE]);
  });

  it("of the plugin's nine routes, in every spelling, only the exact verify route answers", async () => {
    const answered: string[] = [];
    let sent = 0;
    for (const path of EMAIL_CODE_PATHS) {
      for (const target of pathVariants('/api/auth', path)) {
        const res = await sendRaw(service.publicUrl, target, { method: 'POST', body: '{"email":"x@example.com","otp":"123456"}' });
        sent += 1;
        if (res.status !== 404 || res.body !== '') answered.push(target);
      }
    }
    expect(sent).toBe(9 * 12);
    expect(answered).toEqual([VERIFY_EMAIL_ROUTE]);
  });

  it('no address but the one given is asked about: an unknown one answers as a wrong code', async () => {
    expect(await outcome(verify(service, nextEmail('unknown'), '123456'))).toEqual([400, 'INVALID_OTP']);
  });
});

describe('who is sent a code', () => {
  it('an account without a password gets none: WhatsApp and service accounts', async () => {
    const email = whatsappAddress('00000000-0000-4000-8000-000000000001');
    expect(isReservedAddress(email)).toBe(true);
    await service.client.query(`insert into auth.users (name, email) values ('W', $1)`, [email]);
    const mails = service.mail.length;
    expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(401);
    expect((await signUp(service, email)).status).toBe(409);
    expect(service.mail).toHaveLength(mails);
    expect(await storedCode(service, email)).toBeUndefined();
  });

  it('a sign-in with the right password to a proven address mails nothing', async () => {
    const email = await proven('quiet');
    const mails = service.mail.length;
    expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(200);
    expect(service.mail).toHaveLength(mails);
  });

  it('a Google and an Apple sign-up get a session, and no code', async () => {
    setSocialEnv();
    const key = await testKey('k1');
    const endpoints = new KeyEndpoints();
    endpoints.sets.set(GOOGLE_JWKS_URL, [key.jwk]);
    endpoints.sets.set(APPLE_JWKS_URL, [key.jwk]);
    const social = await startService({ emailVerificationRequired: true, socialDeps: { fetch: endpoints.fetch, logRole: () => {} } });
    try {
      for (const [provider, claims] of [['google', googleClaims()], ['apple', appleClaims()]] as const) {
        const res = await send(social.publicUrl, '/api/auth/sign-in/social', {
          body: { provider, idToken: { token: await signToken(claims, { key }), nonce: NONCE } },
        });
        expect({ provider, status: res.status }).toEqual({ provider, status: 200 });
        expect(((await res.json()) as { token: unknown }).token).toEqual(expect.any(String));
      }
      expect(social.mail).toEqual([]);
      const { rows } = await social.client.query('select id from auth.verification');
      expect(rows).toEqual([]);
    } finally {
      clearSocialEnv();
      await social.close();
    }
  });

  it('no mail of this file holds a link to verify an address, and every code mail holds none at all', () => {
    const codeMails = service.mail.filter((m) => />\d{6}<\/p>/.test(m.html));
    expect(codeMails.length).toBeGreaterThan(10);
    for (const { html } of service.mail) expect(html).not.toMatch(/verify-email|callbackURL/);
    for (const { html } of codeMails) expect(html).not.toMatch(/https?:|href/);
  });
});

describe('the mailing list', () => {
  it('a sign-up that gets no session asks for no subscription', async () => {
    process.env.MARKETMAKER_URL = 'https://marketmaker.test/subscribe';
    // setAuthEnv deletes the variable, so the service is built by hand over it.
    const { createAuth, resetEnvCache } = await import('@ansari/auth');
    resetEnvCache();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const auth = createAuth(service.db, { mailer: async () => undefined });
      fetchSpy.mockResolvedValue(new Response(null, { status: 200 }));
      await service.client.query("delete from auth.rate_limit where key = 'global|/sign-up/email'");
      const res = await auth.handler(
        new Request(`${BASE}/api/auth/sign-up/email`, {
          method: 'POST',
          headers: { origin: BASE, 'content-type': 'application/json', 'x-real-ip': '198.19.0.2' },
          body: JSON.stringify({ email: nextEmail('list'), password: STRONG_PASSWORD, name: 'L', register_to_mail_list: true }),
        })
      );
      expect([res.status, ((await res.json()) as { token: unknown }).token]).toEqual([200, null]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      delete process.env.MARKETMAKER_URL;
      resetEnvCache();
    }
  });
});

// Last: starting this service turns the rule off for the whole process.
describe('with the rule off', () => {
  let off: Service;
  beforeAll(async () => {
    off = await startService();
  }, SETUP_DEADLINE_MS);
  afterAll(async () => {
    await off.close();
  });

  it('a sign-up and a sign-in give a session at once, and nothing is mailed or stored', async () => {
    const email = nextEmail('off');
    const up = await signUp(off, email);
    expect(up.status).toBe(200);
    expect(up.headers.get('set-cookie')).toContain('session_token=');
    expect(await up.json()).toMatchObject({ token: expect.any(String) as string, user: { emailVerified: false } });
    const signedIn = await signIn(off, email, STRONG_PASSWORD);
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get('set-cookie')).toContain('session_token=');
    expect(off.mail).toEqual([]);
    expect(await storedCode(off, email)).toBeUndefined();
  });

  it('the verify route is the empty 404 in every spelling', async () => {
    for (const target of pathVariants('/api/auth', '/email-otp/verify-email')) {
      const res = await sendRaw(off.publicUrl, target, { method: 'POST', body: '{"email":"x@example.com","otp":"123456"}' });
      expect({ target, ...res }).toEqual({ target, status: 404, body: '' });
    }
  });
});
