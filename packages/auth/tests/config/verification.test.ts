// Email verification by one-time code (#483): the settings it rests on, each
// pinned, and who a code is issued for. Over HTTP, in apps/auth's
// tests/email-verification.test.ts.
import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAuth, hashCode, type Auth, type AuthExtensions, type Db, type EmailMessage } from '../../src/index';
import { createCodeRequest, emailCodeOptions } from '../../src/verification';
import { drizzleFor, migrate, setAuthEnv } from '../helpers/auth-db';
import { GUEST_ADDRESSES } from '../helpers/guest-addresses';
import { BASE, call } from '../helpers/http';

const PASSWORD = 'Correct-Horse-9-Battery';
const SECRET = 'test-secret-at-least-32-characters-long-000';

let client: PGlite;
let db: Db;
let auth: Auth;
const mail: EmailMessage[] = [];
const mailer = async (message: EmailMessage) => void mail.push(message);

const withRule = (extensions: AuthExtensions = {}) => createAuth(db, { mailer, ...extensions });

beforeAll(async () => {
  setAuthEnv(BASE, { emailVerificationRequired: true });
  client = await migrate();
  db = drizzleFor(client);
  auth = withRule();
});
afterAll(async () => {
  setAuthEnv(BASE);
  await client?.close();
});
beforeEach(() => {
  mail.length = 0;
});

const signUp = (instance: Auth, email: string) =>
  call(instance, '/sign-up/email', { body: { email, password: PASSWORD, name: 'V' } });
const signIn = (instance: Auth, email: string) => call(instance, '/sign-in/email', { body: { email, password: PASSWORD } });
const codes = async () =>
  (await client.query<{ id: string; identifier: string; value: string }>('select id, identifier, value from auth.verification order by identifier')).rows;

describe('the settings', () => {
  it('with the rule on: required, sent at a sign-up and a sign-in, and verifying signs nobody in', () => {
    expect(auth.options.emailAndPassword?.requireEmailVerification).toBe(true);
    expect(auth.options.emailVerification).toMatchObject({
      sendOnSignUp: true,
      sendOnSignIn: true,
      // Everything rests on this one: a code alone must open nothing.
      autoSignInAfterVerification: false,
    });
    expect(typeof auth.options.emailVerification?.sendVerificationEmail).toBe('function');
  });

  it('with the rule off: not required, and no sender at all', () => {
    try {
      setAuthEnv(BASE);
      const off = withRule();
      expect(off.options.emailAndPassword?.requireEmailVerification).toBe(false);
      expect(off.options.emailVerification).toMatchObject({ sendOnSignUp: false, sendOnSignIn: false, autoSignInAfterVerification: false });
      expect(off.options.emailVerification?.sendVerificationEmail).toBeUndefined();
    } finally {
      setAuthEnv(BASE, { emailVerificationRequired: true });
    }
  });

  it('the plugin runs with exactly these options', () => {
    const plugin = (auth.options.plugins as { id: string; options?: Record<string, unknown> }[]).find((p) => p.id === 'email-otp');
    expect(plugin?.options).toEqual({
      otpLength: 6,
      expiresIn: 600,
      allowedAttempts: 3,
      storeOTP: { hash: expect.any(Function) as unknown },
      resendStrategy: 'rotate',
      disableSignUp: true,
      overrideDefaultEmailVerification: false,
      sendVerificationOnSignUp: false,
      sendVerificationOTP: expect.any(Function) as unknown,
    });
  });

  it("the plugin's other kinds of code are never mailed", async () => {
    const { sendVerificationOTP } = emailCodeOptions(SECRET, mailer);
    for (const type of ['sign-in', 'forget-password', 'change-email']) {
      await sendVerificationOTP({ email: 'kinds@example.com', otp: '123456', type });
    }
    expect(mail).toEqual([]);
    await sendVerificationOTP({ email: 'kinds@example.com', otp: '123456', type: 'email-verification' });
    expect(mail).toHaveLength(1);
  });
});

describe('a stored code', () => {
  it('is matched by none of the million codes without the secret', async () => {
    const { createHash, createHmac } = await import('node:crypto');
    const stored = hashCode(SECRET, '042517');
    expect(stored).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const guesses = {
      plain: (code: string) => code,
      'sha-256': (code: string) => createHash('sha256').update(code).digest('base64url'),
      'sha-256 with the label': (code: string) => createHash('sha256').update(`ansari-email-code:${code}`).digest('base64url'),
      'hmac with an empty secret': (code: string) => createHmac('sha256', '').update(`ansari-email-code:${code}`).digest('base64url'),
    };
    const matched: string[] = [];
    for (let n = 0; n < 1_000_000; n++) {
      const code = String(n).padStart(6, '0');
      for (const [how, hash] of Object.entries(guesses)) if (hash(code) === stored) matched.push(`${how}: ${code}`);
    }
    expect(matched).toEqual([]);
    // The same search with the secret finds it, so it could have.
    const found: string[] = [];
    for (let n = 42_000; n < 43_000; n++) {
      const code = String(n).padStart(6, '0');
      if (hashCode(SECRET, code) === stored) found.push(code);
    }
    expect(found).toEqual(['042517']);
  }, 120_000);

  it('is not the HMAC of the bare code: the label keeps this use of the secret apart', async () => {
    const { createHmac } = await import('node:crypto');
    expect(hashCode(SECRET, '042517')).not.toBe(createHmac('sha256', SECRET).update('042517').digest('base64url'));
  }, 120_000); // a million hashes: 17 s on a slow CI machine
});

describe('who a code is issued for', () => {
  const recipient = (email: string, emailVerified = false) => ({ user: { email, emailVerified } });

  it('an unproven address, once the limits allow it', async () => {
    const issue = vi.fn(async () => undefined);
    const mayIssueCode = vi.fn(async () => true);
    const request = new Request(`${BASE}/api/auth/sign-in/email`);
    await createCodeRequest({ issue, mayIssueCode })(recipient('ask@example.com'), request);
    expect(mayIssueCode).toHaveBeenCalledExactlyOnceWith('ask@example.com', request);
    expect(issue).toHaveBeenCalledExactlyOnceWith('ask@example.com');
  });

  it('no proven, guest or reserved address, and the limits are not even asked', async () => {
    const issue = vi.fn(async () => undefined);
    const mayIssueCode = vi.fn(async () => true);
    const ask = createCodeRequest({ issue, mayIssueCode });
    const guests = GUEST_ADDRESSES.filter(([, , guest]) => guest).map(([, email]) => email);
    expect(guests.length).toBeGreaterThan(3);
    for (const email of [...guests, 'whatsapp-x@noreply.askansari.ai', 'ai-skill@system.ansari.chat']) await ask(recipient(email));
    await ask(recipient('proven@example.com', true));
    expect(issue).not.toHaveBeenCalled();
    expect(mayIssueCode).not.toHaveBeenCalled();
  });

  it.each([
    ['refuses', async () => false],
    ['cannot be read', async () => Promise.reject(new Error('down'))],
  ])('none when the limit %s: the answer stands, and the live code stays', async (_how, mayIssueCode) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const email = `limit-${randomUUID().slice(0, 8)}@example.com`;
    expect((await signUp(auth, email)).status).toBe(200);
    const before = (await codes()).find((row) => row.identifier.endsWith(email));
    expect(before).toBeDefined();
    mail.length = 0;

    const limited = withRule({ mayIssueCode });
    const res = await signIn(limited, email);
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([403, 'EMAIL_NOT_VERIFIED']);
    expect((await codes()).find((row) => row.identifier.endsWith(email))).toEqual(before);
    const fresh = `limit-${randomUUID().slice(0, 8)}@example.com`;
    expect((await signUp(limited, fresh)).status).toBe(200);
    expect((await codes()).filter((row) => row.identifier.endsWith(fresh))).toEqual([]);
    expect(mail).toEqual([]);
    vi.restoreAllMocks();
  });
});

describe('one code per address', () => {
  it('two requests at once leave one row, under the id better-auth 1.7.29 derives from the address', async () => {
    const email = 'one-row@example.com';
    expect((await signUp(auth, email)).status).toBe(200);
    await Promise.all([signIn(auth, email), signIn(auth, email)]);
    const rows = (await codes()).filter((row) => row.identifier === `email-verification-otp-${email}`);
    // The id is what allows no second row: the table has no unique identifier.
    // A better-auth that derives it differently, or not at all, fails here.
    expect(rows.map((row) => row.id)).toEqual(['37115c50-3dae-5c0c-b993-1d64bbb446fe']);
  });
});
