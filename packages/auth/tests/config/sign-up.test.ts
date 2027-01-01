// Sign-up (spec 300, phase 3): the legacy guard order with no oracle
// (validation → reserved/taken → strength → create), name derivation,
// `registered_via` from X-Ansari-Client, the newsletter opt-in, no verification
// email, and the profile-changing routes that stay off.
import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAuth, EMAIL_TAKEN_MESSAGE, schema, type Auth, type Db } from '../../src/index';
import { drizzleFor, migrate, setAuthEnv, TEST_ADMIN_EMAIL } from '../helpers/auth-db';
import { GUEST_ADDRESSES } from '../helpers/guest-addresses';
import { BASE, call, insertLegacyUser, json, signIn } from '../helpers/http';

let client: PGlite;
let db: Db;
let auth: Auth;

const STRONG = 'Sign-Up-Passw0rd!';
const WEAK = 'aaaaaaaa';

beforeAll(async () => {
  setAuthEnv(BASE);
  client = await migrate();
  db = drizzleFor(client);
  auth = createAuth(db);
  await insertLegacyUser(db, {
    id: randomUUID(),
    email: 'taken@example.com',
    passwordHash: '$2b$12$abcdefghijklmnopqrstuuJ1yJ0wTfT0b8nq0vO4dYQ7xT5uQm6Wy',
  });
});

afterAll(async () => {
  await client?.close();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function signUp(body: Record<string, unknown>, headers?: Record<string, string>) {
  return call(auth, '/sign-up/email', { body, headers });
}

async function userRow(email: string) {
  const [row] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  return row;
}

describe('guard order: validation → reserved/taken → strength', () => {
  it('a taken address gets 409 with the one message', async () => {
    const res = await signUp({ email: 'taken@example.com', password: STRONG, name: 'X' });
    expect(res.status).toBe(409);
    expect((await json(res)).message).toBe(EMAIL_TAKEN_MESSAGE);
  });

  it('a taken address in another case gets the same 409', async () => {
    const res = await signUp({ email: 'Taken@Example.com', password: STRONG, name: 'X' });
    expect(res.status).toBe(409);
  });

  it('a reserved address with a WEAK password gets the identical 409, not the strength 400', async () => {
    const reserved = await signUp({ email: 'ai-skill@system.ansari.chat', password: WEAK, name: 'X' });
    const taken = await signUp({ email: 'taken@example.com', password: WEAK, name: 'X' });
    expect(reserved.status).toBe(409);
    expect(taken.status).toBe(409);
    expect(await reserved.json()).toEqual(await taken.json());
  });

  it.each([
    ['any @system.ansari.chat address', 'anything@system.ansari.chat'],
    ['the system domain in mixed case', 'Leaderboard@SYSTEM.Ansari.Chat'],
    ['any @noreply.askansari.ai address (spec 329)', 'whatsapp-anything@noreply.askansari.ai'],
    ['the noreply domain in mixed case', 'Service-WhatsApp@NoReply.AskAnsari.AI'],
  ])('reserves %s, and creates no row', async (_label, email) => {
    const res = await signUp({ email, password: STRONG, name: 'X' });
    expect(res.status).toBe(409);
    expect((await json(res)).message).toBe(EMAIL_TAKEN_MESSAGE);
    expect(await userRow(email.toLowerCase())).toBeUndefined();
  });

  it('the answer depends only on the input shape, never on reserved / taken / fresh (no oracle)', async () => {
    // Validation runs first (the legacy register order), so a padded address is
    // one identical 400 for every class; unpadded, a noreply and a taken address
    // are one identical 409. Compared byte for byte, not as separate statuses.
    const fresh = `fresh-${Date.now()}@example.com`;
    const answer = async (email: string) => {
      const res = await signUp({ email, password: STRONG, name: 'X' });
      return { status: res.status, body: await res.text() };
    };
    const padded = await Promise.all(
      ['service-whatsapp@noreply.askansari.ai', 'taken@example.com', fresh].map((e) => answer(`  ${e}  `))
    );
    expect(padded[0]!.status).toBe(400);
    expect(padded[1]).toEqual(padded[0]);
    expect(padded[2]).toEqual(padded[0]);
    expect(await userRow(fresh)).toBeUndefined();

    const noreply = await answer('service-whatsapp@noreply.askansari.ai');
    const taken = await answer('taken@example.com');
    expect(noreply.status).toBe(409);
    expect(taken).toEqual(noreply);
  });

  it.each([
    ['someone@askansari.ai'],
    ['x@noreply.askansari.ai.example.com'],
    ['x@notnoreply.askansari.ai'],
  ])('a near miss of the noreply domain signs up normally: %s', async (email) => {
    const res = await signUp({ email, password: STRONG, name: 'X' });
    expect(res.status).toBe(200);
    expect(await userRow(email)).toBeDefined();
  });

  it('an address that would once have been a configured admin registers like any other (no admin list)', async () => {
    const res = await signUp({ email: TEST_ADMIN_EMAIL, password: STRONG, name: 'X' });
    expect(res.status).toBe(200);
    expect((await userRow(TEST_ADMIN_EMAIL))?.role).not.toBe('admin');
  });

  it('an invalid email is refused before the reservation check', async () => {
    const res = await signUp({ email: 'not-an-email', password: STRONG, name: 'X' });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('INVALID_EMAIL');
  });

  it('a too-short password on a reserved address is refused as too short, not 409', async () => {
    const res = await signUp({ email: 'x@system.ansari.chat', password: 'Ab1!', name: 'X' });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('PASSWORD_TOO_SHORT');
  });

  it('a too-long password on a taken address is refused as too long, not 409', async () => {
    const res = await signUp({ email: 'taken@example.com', password: `Aa1!${'x'.repeat(125)}`, name: 'X' });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('PASSWORD_TOO_LONG');
  });

  it('a new address with a weak password gets 400 with the legacy detail, and no row', async () => {
    const res = await signUp({ email: 'weak@example.com', password: WEAK, name: 'X' });
    expect(res.status).toBe(400);
    expect((await json(res)).message).toBe(
      'Password is too weak. Add uppercase letters Add numbers Add special characters'
    );
    expect(await userRow('weak@example.com')).toBeUndefined();
  });

  it('a common pattern is weak even when long and varied enough otherwise', async () => {
    const res = await signUp({ email: 'common@example.com', password: 'Password123', name: 'X' });
    expect(res.status).toBe(400);
    expect((await json(res)).message).toContain('Avoid common patterns');
  });

  it('a new address with a strong password is created', async () => {
    const res = await signUp({ email: 'ok@example.com', password: STRONG, name: 'Ok' });
    expect(res.status).toBe(200);
    expect(await userRow('ok@example.com')).toBeDefined();
  });
});

describe('defence in depth: no path creates a reserved address', () => {
  it('the user create hook refuses a reserved address even past the sign-up guard', async () => {
    const ctx = await auth.$context;
    await expect(
      ctx.internalAdapter.createUser({
        email: 'direct@system.ansari.chat',
        name: 'Direct',
        emailVerified: false,
      })
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(await userRow('direct@system.ansari.chat')).toBeUndefined();
  });

  it('the user create hook refuses a noreply address too (spec 329)', async () => {
    const ctx = await auth.$context;
    await expect(
      ctx.internalAdapter.createUser({
        email: 'whatsapp-direct@noreply.askansari.ai',
        name: 'Direct',
        emailVerified: false,
      })
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(await userRow('whatsapp-direct@noreply.askansari.ai')).toBeUndefined();
  });
});

describe('names', () => {
  it('stores first_name and last_name, and returns them', async () => {
    const res = await signUp({
      email: 'named@example.com',
      password: STRONG,
      name: 'Given Name',
      first_name: 'Amina',
      last_name: 'Yusuf',
    });
    expect(res.status).toBe(200);
    const { user } = await json<{ user: Record<string, unknown> }>(res);
    expect(user.first_name).toBe('Amina');
    expect(user.last_name).toBe('Yusuf');
    const row = await userRow('named@example.com');
    expect([row?.name, row?.firstName, row?.lastName]).toEqual(['Given Name', 'Amina', 'Yusuf']);
  });

  it.each([
    ['first and last', { first_name: ' Amina ', last_name: 'Yusuf' }, 'derive1@example.com', 'Amina  Yusuf'],
    ['first only', { first_name: 'Amina' }, 'derive2@example.com', 'Amina'],
    ['no names: the email local-part', {}, 'derive3@example.com', 'derive3'],
    ['a blank name and blank parts', { name: '  ', first_name: ' ', last_name: '' }, 'derive4@example.com', 'derive4'],
  ])('derives name when the client sent none (%s)', async (_label, extra, email, expected) => {
    const res = await signUp({ email, password: STRONG, ...extra });
    expect(res.status).toBe(200);
    expect((await userRow(email))?.name).toBe(expected);
  });
});

describe('registered_via (X-Ansari-Client, through the shared parser)', () => {
  it('records the normalized client id', async () => {
    const res = await signUp(
      { email: 'via-web@example.com', password: STRONG, name: 'X' },
      { 'X-Ansari-Client': '  Askansari-Web ' }
    );
    expect(res.status).toBe(200);
    expect((await userRow('via-web@example.com'))?.registeredVia).toBe('askansari-web');
  });

  // The ids apps/frontend sends (apps/frontend/lib/auth/client-id.ts, whose
  // test pins the same three against the shared parser). A value the parser
  // refused would be recorded as `invalid`, silently.
  it.each(['askansari-web', 'askansari-ios', 'askansari-android'])(
    'records the apps/frontend id %s as sent',
    async (id) => {
      const email = `via-${id}@example.com`;
      const res = await signUp({ email, password: STRONG, name: 'X' }, { 'X-Ansari-Client': id });
      expect(res.status).toBe(200);
      expect((await userRow(email))?.registeredVia).toBe(id);
    }
  );

  it('records the sentinel for a malformed header', async () => {
    await signUp(
      { email: 'via-bad@example.com', password: STRONG, name: 'X' },
      { 'X-Ansari-Client': 'bad client!' }
    );
    expect((await userRow('via-bad@example.com'))?.registeredVia).toBe('invalid');
  });

  it('records NULL when the header is absent', async () => {
    await signUp({ email: 'via-none@example.com', password: STRONG, name: 'X' });
    expect((await userRow('via-none@example.com'))?.registeredVia).toBeNull();
  });

  it('a client cannot set registered_via itself', async () => {
    const res = await signUp({
      email: 'via-forged@example.com',
      password: STRONG,
      name: 'X',
      registered_via: 'forged',
    });
    expect(res.status).toBe(400);
    expect(await userRow('via-forged@example.com')).toBeUndefined();
  });
});

describe('newsletter opt-in', () => {
  let newsletterAuth: Auth;
  let newsletterClient: PGlite;

  beforeAll(async () => {
    process.env.MARKETMAKER_URL = 'https://marketmaker.test/subscribe';
    const { resetEnvCache } = await import('../../src/index');
    resetEnvCache();
    newsletterClient = await migrate();
    newsletterAuth = createAuth(drizzleFor(newsletterClient));
    setAuthEnv(BASE);
  });

  afterAll(async () => {
    await newsletterClient?.close();
  });

  function subscribeCalls(spy: ReturnType<typeof vi.spyOn>) {
    return spy.mock.calls.filter(([url]) => String(url) === 'https://marketmaker.test/subscribe');
  }

  it('subscribes when register_to_mail_list is true, with the legacy payload', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const res = await call(newsletterAuth, '/sign-up/email', {
      body: {
        email: 'optin@example.com',
        password: STRONG,
        first_name: 'Amina',
        last_name: 'Yusuf',
        register_to_mail_list: true,
      },
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(subscribeCalls(fetchSpy)).toHaveLength(1));
    const [, init] = subscribeCalls(fetchSpy)[0]!;
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      email: 'optin@example.com',
      name: 'Amina Yusuf',
      projectSlug: 'ansari',
      interests: ['islamic'],
    });
  });

  it.each([
    ['false', { register_to_mail_list: false }],
    ['absent', {}],
    ['a truthy non-boolean', { register_to_mail_list: 'true' }],
  ])('never subscribes when the opt-in is %s', async (_label, extra) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const email = `optout-${randomUUID().slice(0, 8)}@example.com`;
    const res = await call(newsletterAuth, '/sign-up/email', {
      body: { email, password: STRONG, ...extra },
    });
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subscribeCalls(fetchSpy)).toHaveLength(0);
  });

  it('never subscribes for a refused sign-up', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const res = await call(newsletterAuth, '/sign-up/email', {
      body: { email: 'weak-optin@example.com', password: WEAK, register_to_mail_list: true },
    });
    expect(res.status).toBe(400);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subscribeCalls(fetchSpy)).toHaveLength(0);
  });

  it('a failing subscribe does not fail the sign-up, and logs no email', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('optfail@example.com', { status: 500 }));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call(newsletterAuth, '/sign-up/email', {
      body: { email: 'optfail@example.com', password: STRONG, register_to_mail_list: true },
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(errors).toHaveBeenCalled());
    expect(JSON.stringify(errors.mock.calls)).not.toContain('optfail@example.com');
  });
});

describe('the verified mark at creation (#483)', () => {
  const guests = GUEST_ADDRESSES.filter(([, , guest]) => guest);
  const others = GUEST_ADDRESSES.filter(([, , guest]) => !guest);

  it.each(guests)('a guest is marked: %s', async (_why, email) => {
    // The table spells two addresses in capitals; each row is its own account.
    await db.delete(schema.users).where(eq(schema.users.email, email.toLowerCase()));
    const res = await signUp({ email, password: STRONG, name: 'Welcome Guest' });
    expect(res.status).toBe(200);
    const { token, user } = await json<{ token: string; user: { emailVerified: boolean } }>(res);
    expect(token).toEqual(expect.any(String));
    expect(user.emailVerified).toBe(true);
    expect((await userRow(email.toLowerCase()))?.emailVerified).toBe(true);
  });

  it('no near-miss is marked; one the address check refuses creates no row', async () => {
    let created = 0;
    for (const [why, email] of others) {
      const before = await db.$count(schema.users);
      const res = await signUp({ email, password: STRONG, name: 'X' });
      const added = (await db.$count(schema.users)) - before;
      if (res.status === 200) {
        created += 1;
        expect((await userRow(email.toLowerCase()))?.emailVerified, why).toBe(false);
      } else {
        expect([400, 409], why).toContain(res.status);
      }
      // By count: toLowerCase() makes the Kelvin sign's address a real guest's.
      expect(added, why).toBe(res.status === 200 ? 1 : 0);
    }
    // Nine, eleven, the domains, the sub-addresses, the prefix: not all refused.
    expect(created).toBeGreaterThanOrEqual(10);
  });

  it.each([{ emailVerified: true }, { email_verified: true }])('a client cannot set it: %j', async (extra) => {
    const email = `forged-${Object.keys(extra)[0]!.toLowerCase()}@example.com`;
    const res = await signUp({ email, password: STRONG, name: 'X', ...extra });
    // Refused or ignored, but never stored.
    const row = await userRow(email);
    if (res.status === 200) expect(row?.emailVerified).toBe(false);
    else expect(row).toBeUndefined();
  });

  it('no route takes profile fields: update-user stays refused', async () => {
    const email = 'profile-field@example.com';
    await signUp({ email, password: STRONG, name: 'X' });
    const { token } = await signIn(auth, email, STRONG);
    const res = await call(auth, '/update-user', { bearer: token, body: { emailVerified: true } });
    expect(res.status).toBe(404);
    expect((await userRow(email))?.emailVerified).toBe(false);
  });
});

describe('with verification not required, no email is sent; and profile-changing routes stay off', () => {
  it('sign-up creates no verification record and has no verification sender (scenario 9i)', async () => {
    const before = await db.select().from(schema.verification);
    await signUp({ email: 'noverify@example.com', password: STRONG, name: 'X' });
    const after = await db.select().from(schema.verification);
    expect(after.length).toBe(before.length);
    expect(auth.options.emailVerification?.sendOnSignUp).toBe(false);
    expect(auth.options.emailVerification?.sendVerificationEmail).toBeUndefined();
    expect(auth.options.emailVerification?.sendOnSignIn).toBe(false);
    expect(auth.options.emailAndPassword?.requireEmailVerification).toBe(false);
  });

  it('a new user signs in at once, unverified', async () => {
    await signUp({ email: 'unverified@example.com', password: STRONG, name: 'X' });
    expect((await signIn(auth, 'unverified@example.com', STRONG)).res.status).toBe(200);
  });

  it('change-email is refused and the email is unchanged', async () => {
    await signUp({ email: 'keepmail@example.com', password: STRONG, name: 'X' });
    const { token } = await signIn(auth, 'keepmail@example.com', STRONG);
    const res = await call(auth, '/change-email', {
      bearer: token,
      body: { newEmail: 'moved@example.com' },
    });
    // disabledPaths answers first (404); changeEmail is also off underneath.
    expect(res.status).toBe(404);
    expect(await userRow('keepmail@example.com')).toBeDefined();
    expect(await userRow('moved@example.com')).toBeUndefined();
  });

  it('delete-user is refused and the user remains', async () => {
    await signUp({ email: 'keepme@example.com', password: STRONG, name: 'X' });
    const { token } = await signIn(auth, 'keepme@example.com', STRONG);
    const res = await call(auth, '/delete-user', { bearer: token, body: {} });
    expect(res.status).toBe(404);
    expect(await userRow('keepme@example.com')).toBeDefined();
  });
});
