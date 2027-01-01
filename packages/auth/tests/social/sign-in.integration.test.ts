// Google and Apple ID-token sign-in, in process (#466, phase 2): the real
// createAuth() on a pglite database built from the journal, real RS256 tokens
// signed by test keys, and only the providers' key endpoints stubbed (the
// injected fetch). `/sign-in/social` is still refused over HTTP in this phase;
// `auth.api.signInSocial` bypasses the router (routes.test.ts pins that).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { PGlite } from '@electric-sql/pglite';
import { APIError } from 'better-auth';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAuth, stripProviderTokens, type Auth, type EmailMessage } from '../../src/index';
import { APPLE_JWKS_URL, GOOGLE_JWKS_URL } from '../../src/social/jwks-cache';
import { ROLE_LINE_PREFIX } from '../../src/social/role-log';
import { drizzleFor, migrate, setAuthEnv } from '../helpers/auth-db';
import { BASE } from '../helpers/http';
import {
  APPLE_SERVICES_ID,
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
} from './helpers';

const IMPORT_SQL = fileURLToPath(new URL('../../../../apps/auth/scripts/cutover/02-import-auth.sql', import.meta.url));
const PASSWORD = 'Correct-horse-battery-9';

let client: PGlite;
let auth: Auth;
let endpoints: KeyEndpoints;
let gKey: TestKey;
let aKey: TestKey;
const roleLines: string[] = [];
const mail: EmailMessage[] = [];

beforeAll(async () => {
  setAuthEnv(BASE);
  setSocialEnv();
  client = await migrate();
  gKey = await testKey('g1');
  aKey = await testKey('a1');
  endpoints = new KeyEndpoints();
  endpoints.sets.set(GOOGLE_JWKS_URL, [gKey.jwk]);
  endpoints.sets.set(APPLE_JWKS_URL, [aKey.jwk]);
  auth = createAuth(drizzleFor(client), {
    social: { fetch: endpoints.fetch, logRole: (line) => roleLines.push(line) },
    mailer: async (message) => {
      mail.push(message);
    },
  });
});

afterAll(async () => {
  clearSocialEnv();
  await client?.close();
});

beforeEach(() => {
  roleLines.length = 0;
});

type Answer = { status: number; body: Record<string, unknown> | null };

type SignInOptions = {
  nonce?: string;
  client?: string;
  user?: { name?: { firstName?: string; lastName?: string } };
  extra?: Record<string, unknown>;
};

async function signIn(provider: 'google' | 'apple', token: string, opts: SignInOptions = {}): Promise<Answer> {
  // A before-hook refusal (S2) is thrown even with asResponse: it is rethrown
  // outside the endpoint's own catch (better-auth 1.7.29 dist/api/dispatch.mjs:
  // 106-108 vs :255). Over HTTP the router answers it with its own status.
  let res: Response;
  try {
    res = await callSignIn(provider, token, opts);
  } catch (err) {
    if (!(err instanceof APIError)) throw err;
    return { status: err.statusCode, body: err.body as Record<string, unknown> };
  }
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

async function callSignIn(provider: 'google' | 'apple', token: string, opts: SignInOptions): Promise<Response> {
  return auth.api.signInSocial({
    body: {
      provider,
      idToken: { token, nonce: opts.nonce ?? NONCE, ...(opts.user ? { user: opts.user } : {}), ...opts.extra },
    },
    headers: new Headers({ 'X-Ansari-Client': opts.client ?? 'askansari-web' }),
    asResponse: true,
  });
}

const google = async (claims = googleClaims(), opts?: SignInOptions) => signIn('google', await signToken(claims, { key: gKey }), opts);
const apple = async (claims = appleClaims(), opts?: SignInOptions) => signIn('apple', await signToken(claims, { key: aKey }), opts);

async function rows(sql: string, params: unknown[] = []) {
  return (await client.query<Record<string, unknown>>(sql, params)).rows;
}
const userByEmail = async (email: string) => (await rows('select * from auth.users where email = $1', [email]))[0];
const accountsOf = (userId: unknown) => rows('select * from auth.account where user_id = $1 order by provider_id', [userId]);
const sessionsOf = async (userId: unknown) => (await rows('select id from auth.session where user_id = $1', [userId])).length;

/** Every row of the three tables, for "nothing changed". */
async function snapshot() {
  return {
    users: await rows('select * from auth.users order by id'),
    account: await rows('select * from auth.account order by id'),
    session: await rows('select * from auth.session order by id'),
  };
}

const LINK_REFUSAL = { status: 401, body: { message: 'account not linked', code: 'OAUTH_LINK_ERROR' } };

/** A user copied at the cutover, through 02-import-auth.sql's own INSERT statements. */
async function copiedUser(email: string): Promise<string> {
  const sql = readFileSync(IMPORT_SQL, 'utf8');
  const create = /CREATE TEMP TABLE import_users \([^;]*?\) ON COMMIT PRESERVE ROWS;/.exec(sql)?.[0];
  const insertUsers = /INSERT INTO auth\.users \([\s\S]*?FROM import_users i;/.exec(sql)?.[0];
  const insertAccount = /INSERT INTO auth\.account [\s\S]*?DO NOTHING;/.exec(sql)?.[0];
  expect([create, insertUsers, insertAccount].every(Boolean)).toBe(true);
  await client.exec('DROP TABLE IF EXISTS import_users');
  await client.exec(create!.replace(' ON COMMIT PRESERVE ROWS', ''));
  const columns = (await rows(`select column_name from information_schema.columns where table_name = 'import_users'`)).map(
    (r) => r.column_name as string
  );
  const values: Record<string, unknown> = {
    id: crypto.randomUUID(),
    email,
    first_name: 'Copied',
    last_name: 'Person',
    password_hash: '$2b$12$abcdefghijklmnopqrstuuJ0w8gGQ0h9m2bqO1Ck2b0vH1y7l0oW2',
    registered_via: null,
    created_at: new Date('2025-01-01T00:00:00Z'),
    updated_at: new Date('2025-01-01T00:00:00Z'),
  };
  expect(columns.every((c) => c in values)).toBe(true);
  await client.query(
    `insert into import_users (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    columns.map((c) => values[c])
  );
  await client.exec(insertUsers!);
  await client.exec(insertAccount!);
  await client.exec('DROP TABLE import_users');
  return values.id as string;
}

describe('a new person', () => {
  it('Google: one user row, one account row with no provider token, one session', async () => {
    const claims = googleClaims({ email: 'New.Person@Gmail.com', aud: GOOGLE_WEB, azp: GOOGLE_ANDROID });
    const answer = await google(claims, { client: 'askansari-android' });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ redirect: false, token: expect.any(String), user: { email: 'new.person@gmail.com' } });

    const user = await userByEmail('new.person@gmail.com');
    expect(user).toMatchObject({
      email: 'new.person@gmail.com',
      email_verified: true,
      first_name: 'Aisha',
      last_name: 'Rahman',
      name: 'Aisha Rahman',
      image: null,
      registered_via: 'askansari-android',
      role: 'user',
      banned: false,
    });
    const accounts = await accountsOf(user!.id);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      provider_id: 'google',
      account_id: claims.sub,
      access_token: null,
      refresh_token: null,
      id_token: null,
      access_token_expires_at: null,
      refresh_token_expires_at: null,
      scope: null,
      password: null,
    });
    expect(await sessionsOf(user!.id)).toBe(1);
    // The session token in the body is that session's.
    expect((await rows('select token from auth.session where user_id = $1', [user!.id]))[0]?.token).toBe(answer.body?.token);
    // The client header reached the verifier's role line.
    expect(roleLines).toEqual([`${ROLE_LINE_PREFIX} ${JSON.stringify({ client: 'askansari-android', aud: 'web', azp: 'android' })}`]);
  });

  it("Apple with the first authorization's name: the two fields, trimmed; Apple's string email_verified", async () => {
    const claims = appleClaims({ aud: APPLE_SERVICES_ID, email: 'abc123@privaterelay.appleid.com' });
    const answer = await apple(claims, { client: 'askansari-ios', user: { name: { firstName: ' Yusuf ', lastName: 'Ali ' } } });
    expect(answer.status).toBe(200);
    expect(await userByEmail('abc123@privaterelay.appleid.com')).toMatchObject({
      first_name: 'Yusuf',
      last_name: 'Ali',
      name: 'Yusuf Ali',
      registered_via: 'askansari-ios',
      image: null,
    });
    // Apple writes no role line.
    expect(roleLines).toEqual([]);
  });

  it('no name: first_name and last_name null, and name `User`, never the relay local part', async () => {
    const answer = await apple(appleClaims({ email: 'qz9xk2@privaterelay.appleid.com' }));
    expect(answer.status).toBe(200);
    expect(await userByEmail('qz9xk2@privaterelay.appleid.com')).toMatchObject({ first_name: null, last_name: null, name: 'User' });
  });

  it('Google without given or family name is `User` too', async () => {
    const claims = googleClaims({ email: 'nameless@gmail.com', given_name: undefined, family_name: undefined, name: 'Ignored Name' });
    expect((await google(claims)).status).toBe(200);
    expect(await userByEmail('nameless@gmail.com')).toMatchObject({ first_name: null, last_name: null, name: 'User' });
  });
});

describe('a returning person', () => {
  it('signs in to the same user; the user row and account row are byte-for-byte unchanged, also when the email changed (S4, S5)', async () => {
    const sub = nextSub('returning');
    const first = await google(googleClaims({ sub, email: 'returning@gmail.com' }));
    expect(first.status).toBe(200);
    const user = await userByEmail('returning@gmail.com');
    const userBefore = await rows('select * from auth.users where id = $1', [user!.id]);
    const accountBefore = await accountsOf(user!.id);

    const again = await google(googleClaims({ sub, email: 'returning@gmail.com', given_name: 'Changed' }));
    expect(again.status).toBe(200);
    expect((again.body?.user as { id: string }).id).toBe(user!.id);

    const moved = await google(googleClaims({ sub, email: 'moved-elsewhere@gmail.com', family_name: 'Other' }));
    expect(moved.status).toBe(200);
    expect((moved.body?.user as { id: string }).id).toBe(user!.id);
    expect(await userByEmail('moved-elsewhere@gmail.com')).toBeUndefined();

    expect(await rows('select * from auth.users where id = $1', [user!.id])).toEqual(userBefore);
    expect(await accountsOf(user!.id)).toEqual(accountBefore);
    expect(await sessionsOf(user!.id)).toBe(3);
  });

  it('provider tokens in the request are refused by S2 before anything is written (phase 3)', async () => {
    const before = await snapshot();
    for (const extra of [{ accessToken: 'ya29.x' }, { refreshToken: '1//x' }, { expiresAt: Date.now() + 3_600_000 }]) {
      const answer = await google(googleClaims({ email: 'tokens@gmail.com' }), { extra });
      expect(answer).toEqual({ status: 400, body: { message: 'Invalid sign-in request', code: 'INVALID_SOCIAL_REQUEST' } });
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe('never joined at sign-in (D1, option A)', () => {
  async function refusedWithNothingChanged(send: () => Promise<Answer>) {
    const before = await snapshot();
    expect(await send()).toEqual(LINK_REFUSAL);
    expect(await snapshot()).toEqual(before);
  }

  it.each([false, true])('an account copied at the cutover (a credential row), email_verified %s, is refused, and its rows are unchanged', async (verified) => {
    await client.exec(`delete from auth.users where email = 'copied@gmail.com'`);
    const id = await copiedUser('copied@gmail.com');
    // The import marks guests only (#483); production's copy marked everyone, until 0003.
    expect(await userByEmail('copied@gmail.com')).toMatchObject({ id, email_verified: false });
    if (verified) await client.query('update auth.users set email_verified = true where id = $1', [id]);
    await refusedWithNothingChanged(() => google(googleClaims({ email: 'copied@gmail.com' })));
    await refusedWithNothingChanged(() => apple(appleClaims({ email: 'copied@gmail.com' })));
  });

  it('an account made since the cutover (email_verified false) is refused', async () => {
    await auth.api.signUpEmail({ body: { email: 'post-cutover@gmail.com', password: PASSWORD, name: 'Post Cutover' } });
    expect(await userByEmail('post-cutover@gmail.com')).toMatchObject({ email_verified: false });
    await refusedWithNothingChanged(() => google(googleClaims({ email: 'post-cutover@gmail.com' })));
  });

  it('an account made with the other provider, same email, is refused', async () => {
    expect((await apple(appleClaims({ email: 'both@gmail.com' }))).status).toBe(200);
    await refusedWithNothingChanged(() => google(googleClaims({ email: 'both@gmail.com' })));
  });

  it('a guest account is refused', async () => {
    const guest = `guest_${crypto.randomUUID()}@ansari.chat`;
    await auth.api.signUpEmail({ body: { email: guest, password: PASSWORD, name: 'Guest' } });
    await refusedWithNothingChanged(() => google(googleClaims({ email: guest })));
  });

  it('a reserved address gets the identical answer from the profile step, before any account lookup', async () => {
    const context = await auth.$context;
    const lookup = vi.spyOn(context.internalAdapter, 'findUserByEmail');
    try {
      // The spy sees the route's lookups: an ordinary new email reaches it.
      expect((await google(googleClaims({ email: 'spy-check@gmail.com' }))).status).toBe(200);
      expect(lookup).toHaveBeenCalled();
      lookup.mockClear();

      for (const email of ['someone@system.ansari.chat', 'service-api@noreply.askansari.ai']) {
        await refusedWithNothingChanged(() => google(googleClaims({ email })));
        await refusedWithNothingChanged(() => apple(appleClaims({ email })));
      }
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
    }
  });

  it('a banned user gets 403 BANNED_USER and no session', async () => {
    const sub = nextSub('banned');
    expect((await google(googleClaims({ sub, email: 'banned@gmail.com' }))).status).toBe(200);
    const user = await userByEmail('banned@gmail.com');
    await client.query('update auth.users set banned = true where id = $1', [user!.id]);
    const sessions = await sessionsOf(user!.id);
    const answer = await google(googleClaims({ sub, email: 'banned@gmail.com' }));
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ code: 'BANNED_USER' });
    expect(await sessionsOf(user!.id)).toBe(sessions);
  });
});

describe('refused before any row', () => {
  async function refused(send: () => Promise<Answer>, status: number) {
    const before = await snapshot();
    const answer = await send();
    expect(answer.status).toBe(status);
    expect(await snapshot()).toEqual(before);
    return answer;
  }

  it('an email the provider does not vouch for, or no email: 401', async () => {
    await refused(() => google(googleClaims({ email: 'unvouched@example.com', email_verified: false })), 401);
    await refused(() => apple(appleClaims({ email: 'unvouched2@example.com', email_verified: 'false' })), 401);
    await refused(() => google(googleClaims({ email: undefined })), 401);
  });

  it("a token Ansari's verifier refuses and better-auth's would accept (no azp): 401, so the override is in use", async () => {
    await refused(() => google(googleClaims({ azp: undefined })), 401);
  });

  it('a nonce mismatch: 401 with no user and no session', async () => {
    await refused(() => google(googleClaims({ email: 'mismatch@gmail.com' }), { nonce: 'x'.repeat(43) }), 401);
  });
});

describe('the token-nulling hook is scoped to google and apple', () => {
  it('a google or apple row created with provider tokens is stored without them (defence in depth behind S2)', async () => {
    const context = await auth.$context;
    await auth.api.signUpEmail({ body: { email: 'hook-direct@gmail.com', password: PASSWORD, name: 'Hook' } });
    const user = await userByEmail('hook-direct@gmail.com');
    for (const providerId of ['google', 'apple']) {
      await context.internalAdapter.createAccount({
        userId: user!.id as string,
        providerId,
        accountId: `${providerId}-direct`,
        accessToken: 'ya29.x',
        refreshToken: '1//x',
        idToken: 'eyJ.x.y',
        accessTokenExpiresAt: new Date(),
        refreshTokenExpiresAt: new Date(),
        scope: 'openid email',
      });
    }
    const rowsOut = (await accountsOf(user!.id)).filter((a) => a.provider_id !== 'credential');
    expect(rowsOut).toHaveLength(2);
    for (const row of rowsOut) {
      expect(row).toMatchObject({ access_token: null, refresh_token: null, id_token: null, access_token_expires_at: null, refresh_token_expires_at: null, scope: null });
    }
  });

  it('passes every other row through as the same object', () => {
    const credential = { providerId: 'credential', password: 'hash', accessToken: 'kept', idToken: 'kept' };
    expect(stripProviderTokens(credential)).toBe(credential);
    expect(stripProviderTokens({ providerId: 'google', idToken: 'x', password: null })).toMatchObject({ idToken: null });
  });

  it("an email sign-up's credential row keeps its password hash", async () => {
    await auth.api.signUpEmail({ body: { email: 'credential@gmail.com', password: PASSWORD, name: 'Cred' } });
    const user = await userByEmail('credential@gmail.com');
    const [account] = await accountsOf(user!.id);
    expect(account).toMatchObject({ provider_id: 'credential', account_id: user!.id });
    expect(String(account!.password)).toMatch(/^\$2[aby]\$|^[0-9a-f]+:[0-9a-f]+$/);
  });
});

describe('two concurrent first sign-ins with one identity', () => {
  it('create one user and one account; the loser is pinned, and the same request sent again signs in', async () => {
    // pglite runs one query at a time, so two requests would not overlap on
    // their own. A barrier holds each request after its email lookup until
    // both have looked, as two connections to Postgres could: both find no
    // user and both try to create one.
    const context = await auth.$context;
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
    try {
      const sub = nextSub('race');
      const claims = googleClaims({ sub, email: 'race@gmail.com' });
      const answers = await Promise.all([google(claims), google(claims)]);
      expect(arrived).toBe(2);
      lookup.mockRestore();

      expect(await rows('select id from auth.users where email = $1', ['race@gmail.com'])).toHaveLength(1);
      expect(await rows('select id from auth.account where provider_id = $1 and account_id = $2', ['google', sub])).toHaveLength(1);
      // The loser's actual answer at 1.7.29: the unique email refuses its
      // insert, better-auth reports "unable to create user", and the route
      // answers 401 OAUTH_LINK_ERROR (link-account.mjs, sign-in.mjs:210).
      const sorted = [...answers].sort((x, y) => x.status - y.status);
      expect(sorted[0]?.status).toBe(200);
      expect(sorted[1]).toEqual({ status: 401, body: { message: 'unable to create user', code: 'OAUTH_LINK_ERROR' } });
      const user = await userByEmail('race@gmail.com');
      expect(await sessionsOf(user!.id)).toBe(1);

      const again = await google(claims);
      expect(again.status).toBe(200);
      expect((again.body?.user as { id: string }).id).toBe(user!.id);
    } finally {
      lookup.mockRestore();
    }
  });
});

describe('a provider-only account and the reset flow', () => {
  it('can set a password through the reset email, sign in with it, and still reach the same account with the provider', async () => {
    const sub = nextSub('reset');
    expect((await google(googleClaims({ sub, email: 'reset@gmail.com' }))).status).toBe(200);
    const user = await userByEmail('reset@gmail.com');

    mail.length = 0;
    await auth.api.requestPasswordReset({ body: { email: 'reset@gmail.com' } });
    const token = /token=([^"&\s]+)/.exec(mail[0]?.html ?? '')?.[1];
    expect(token).toBeTruthy();
    await auth.api.resetPassword({ body: { token: decodeURIComponent(token!), newPassword: PASSWORD } });

    const accounts = await accountsOf(user!.id);
    expect(accounts.map((a) => a.provider_id)).toEqual(['credential', 'google']);
    expect(accounts.find((a) => a.provider_id === 'credential')?.password).toBeTruthy();

    const email = await auth.api.signInEmail({ body: { email: 'reset@gmail.com', password: PASSWORD } });
    expect(email.user.id).toBe(user!.id);
    const provider = await google(googleClaims({ sub, email: 'reset@gmail.com' }));
    expect((provider.body?.user as { id: string }).id).toBe(user!.id);
  });
});
