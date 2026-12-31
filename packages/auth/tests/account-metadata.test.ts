// `auth.account.metadata` (#637), on a pglite database built from the journal:
// the migration, better-auth's handling of the column (its writes, its answers,
// the undocumented option that hides it), and the module that owns the shape.
import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth';
import { getAuthTables, parseAccountInput } from 'better-auth/db';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { accountMetadata, createAuth, KEPT_AUTH_PATHS, redactError, schema, USED_AUTH_PATHS, whatsapp, type Auth, type Db } from '../src/index';
import { GOOGLE_JWKS_URL } from '../src/social/jwks-cache';
import { drizzleFor, migrate, setAuthEnv } from './helpers/auth-db';
import { BASE, call, decodeJwt } from './helpers/http';
import { clearSocialEnv, googleClaims, KeyEndpoints, nextSub, NONCE, setSocialEnv, signToken, testKey, type TestKey } from './social/helpers';

const { IDENTITY_CHANGE_REASONS, IDENTITY_HISTORY_LIMIT, identityHistory, InvalidAccountMetadataError, withIdentityChange } =
  accountMetadata;
type IdentityChange = accountMetadata.IdentityChange;

const { account } = schema;
const PREVIOUS_ID = 'previous-id-marker';
const METADATA = {
  identity_history: [{ previous_id: PREVIOUS_ID, changed_at: '2026-12-01T00:00:00.000Z', reason: 'user_changed_user_id' }],
};

let client: PGlite;
let db: Db;
let auth: Auth;
let key: TestKey;
const endpoints = new KeyEndpoints();

beforeAll(async () => {
  setAuthEnv(BASE);
  setSocialEnv();
  client = await migrate();
  db = drizzleFor(client);
  key = await testKey('g1');
  endpoints.sets.set(GOOGLE_JWKS_URL, [key.jwk]);
  auth = createAuth(db, { social: { fetch: endpoints.fetch, logRole: () => {} } });
});

afterAll(async () => {
  clearSocialEnv();
  await client?.close();
});

const change = (previous_id: string, reason: IdentityChange['reason'] = 'user_changed_user_id'): IdentityChange => ({
  previous_id,
  changed_at: '2026-12-31T08:00:00.000Z',
  reason,
});

/** Sign in with Google over HTTP; the first sign-in of a `sub` creates its user and account row. */
async function google(sub: string, email = `${sub}@gmail.com`) {
  const token = await signToken(googleClaims({ sub, email }), { key });
  return call(auth, '/sign-in/social', { body: { provider: 'google', idToken: { token, nonce: NONCE } } });
}

async function rowOf(providerId: string, accountId: string) {
  const [row] = await db
    .select()
    .from(account)
    .where(and(eq(account.providerId, providerId), eq(account.accountId, accountId)));
  return row;
}

/** A signed-in Google user whose account row has `metadata` set. */
async function markedUser() {
  const sub = nextSub('marked');
  const res = await google(sub);
  expect(res.status).toBe(200);
  const { token } = (await res.json()) as { token: string };
  await db.update(account).set({ metadata: METADATA }).where(eq(account.accountId, sub));
  const row = (await rowOf('google', sub))!;
  expect(row.metadata).toEqual(METADATA);
  return { sub, token, row };
}

function expectNoMetadata(text: string) {
  expect(text).not.toContain('metadata');
  expect(text).not.toContain('identity_history');
  expect(text).not.toContain(PREVIOUS_ID);
}

describe('the migration', () => {
  it('adds a nullable jsonb column with no default; a row from before it reads null', async () => {
    const before = await migrate('0001_api_key');
    try {
      const id = '11111111-1111-4111-8111-111111111111';
      await before.query(`INSERT INTO auth.users (id, name, email) VALUES ($1, 'U', 'before@example.com')`, [id]);
      await before.query(
        `INSERT INTO auth.account (account_id, provider_id, user_id, updated_at) VALUES ('old', 'whatsapp', $1, now())`,
        [id]
      );
      await before.exec(readFileSync(new URL('../drizzle/0002_account_metadata.sql', import.meta.url), 'utf8'));
      expect((await before.query('SELECT account_id, metadata FROM auth.account')).rows).toEqual([
        { account_id: 'old', metadata: null },
      ]);
      const { rows } = await before.query(
        `SELECT data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'auth' AND table_name = 'account' AND column_name = 'metadata'`
      );
      expect(rows).toEqual([{ data_type: 'jsonb', is_nullable: 'YES', column_default: null }]);
    } finally {
      await before.close();
    }
  });
});

describe('better-auth and the column', () => {
  it('its own account rows leave metadata null, social and email alike, and a returning sign-in keeps what is there', async () => {
    const sub = nextSub('fresh');
    expect((await google(sub)).status).toBe(200);
    expect((await rowOf('google', sub))!.metadata).toBeNull();

    const { user } = await auth.api.signUpEmail({ body: { name: 'E', email: 'email-row@example.com', password: 'correct-horse-battery' } });
    expect((await rowOf('credential', user.id))!.metadata).toBeNull();

    await db.update(account).set({ metadata: METADATA }).where(eq(account.accountId, sub));
    expect((await google(sub)).status).toBe(200);
    expect((await rowOf('google', sub))!.metadata).toEqual(METADATA);
  });

  it('honours account.additionalFields: in its model, refused from input, stripped from output', async () => {
    expect(getAuthTables(auth.options as never).account!.fields.metadata).toMatchObject({
      type: 'json',
      required: false,
      input: false,
      returned: false,
    });
    expect(() => parseAccountInput(auth.options as never, { metadata: METADATA })).toThrow(/not allowed to be set/);

    // The behaviour itself, with its control: declared without `returned: false`,
    // the same row through the same endpoint carries the column. So better-auth
    // reads the option, and that flag is what hides the value.
    const { token, row } = await markedUser();
    const headers = new Headers({ authorization: `Bearer ${token}` });
    const listed = await auth.api.listUserAccounts({ headers });
    expect(listed.map((a) => a.id)).toEqual([row.id]);
    expectNoMetadata(JSON.stringify(listed));

    const shown = betterAuth({
      ...auth.options,
      account: { ...auth.options.account, additionalFields: { metadata: { type: 'json', required: false } } },
    });
    const leaked = await shown.api.listUserAccounts({ headers });
    expect(JSON.stringify(leaked)).toContain(PREVIOUS_ID);
  });

  it('no account endpoint returns it, called in process, where the refused ones still answer', async () => {
    const { sub, token, row } = await markedUser();
    // With a stored access token, get-access-token and account-info go past their "no token" refusals.
    await db
      .update(account)
      .set({ accessToken: 'stored-access-token', accessTokenExpiresAt: new Date(Date.now() + 3_600_000) })
      .where(eq(account.id, row.id));
    const headers = new Headers({ authorization: `Bearer ${token}`, origin: BASE });
    const idToken = { token: await signToken(googleClaims({ sub, email: `${sub}@gmail.com` }), { key }), nonce: NONCE };
    const selection = { accountId: row.id };
    const answers: Record<string, Response> = {
      list: await auth.api.listUserAccounts({ headers, asResponse: true }),
      link: await auth.api.linkSocialAccount({ headers, body: { provider: 'google', idToken }, asResponse: true }),
      accessToken: await auth.api.getAccessToken({ headers, body: selection, asResponse: true }),
      refresh: await auth.api.refreshToken({ headers, body: selection, asResponse: true }),
      info: await auth.api.accountInfo({ headers, query: selection, asResponse: true }),
      unlink: await auth.api.unlinkAccount({ headers, body: selection, asResponse: true }),
    };
    const statuses: Record<string, number> = {};
    for (const [name, res] of Object.entries(answers)) {
      statuses[name] = res.status;
      expectNoMetadata((await res.text()) + JSON.stringify([...res.headers]));
    }
    // refresh: no refresh token is ever stored. info: Ansari's provider answers no profile without an ID token.
    // unlink: the last account stays. Their refusals are answers too, and are read above.
    expect(statuses).toEqual({ list: 200, link: 200, accessToken: 200, refresh: 400, info: 401, unlink: 400 });
    expect((await rowOf('google', sub))!.metadata).toEqual(METADATA);
  });

  it('no open route returns it over HTTP, nor the session or the JWT', async () => {
    const { sub, token } = await markedUser();
    const idToken = { token: await signToken(googleClaims({ sub, email: `${sub}@gmail.com` }), { key }), nonce: NONCE };
    const email = `${sub}@gmail.com`;
    const password = 'correct-horse-battery';
    const requests: Record<string, { body?: unknown; status: number }> = {
      '/sign-in/social': { body: { provider: 'google', idToken }, status: 200 },
      '/get-session': { status: 200 },
      '/token': { status: 200 },
      '/jwks': { status: 200 },
      '/sign-in/email': { body: { email, password }, status: 401 },
      '/sign-up/email': { body: { email, password, name: 'X' }, status: 409 },
      '/request-password-reset': { body: { email: 'nobody@example.com' }, status: 200 },
      '/reset-password': { body: { token: 'unknown', newPassword: password }, status: 400 },
      '/sign-out': { body: {}, status: 200 },
    };
    // Every route that is not refused is asked, so a newly opened one must be added here.
    expect(Object.keys(requests).sort()).toEqual([...USED_AUTH_PATHS, ...Object.keys(KEPT_AUTH_PATHS)].sort());
    for (const [path, { body, status }] of Object.entries(requests)) {
      const res = await call(auth, path, { body, bearer: token });
      const text = await res.text();
      expect(`${path} ${res.status}`).toBe(`${path} ${status}`);
      expectNoMetadata(text + JSON.stringify([...res.headers]));
      if (path === '/token') {
        const { payload } = decodeJwt((JSON.parse(text) as { token: string }).token);
        expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'sid', 'sub']);
      }
    }
  });
});

describe('withIdentityChange', () => {
  /** A WhatsApp account row with `metadata`, moved to a new id in one UPDATE. */
  async function move(metadata: unknown, entry: IdentityChange) {
    const from = nextSub('from');
    const to = nextSub('to');
    const { userId } = await whatsapp.resolveOrCreateWhatsappUser(db, from);
    await db.update(account).set({ metadata }).where(eq(account.accountId, from));
    const moved = await db
      .update(account)
      .set({ accountId: to, metadata: withIdentityChange(entry) })
      .where(and(eq(account.providerId, 'whatsapp'), eq(account.accountId, from)))
      .returning();
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({ accountId: to, userId });
    return { from, to, userId, row: moved[0]! };
  }

  it('starts the history on a null column, in the same UPDATE as the new account_id', async () => {
    const { row } = await move(null, change('first'));
    expect(row.metadata).toEqual({ identity_history: [change('first')] });
  });

  it('appends newest last and keeps every other section', async () => {
    const { row } = await move({ note: { kept: [1, 2] }, identity_history: [change('a')] }, change('b', 'user_changed_number'));
    expect(row.metadata).toEqual({ note: { kept: [1, 2] }, identity_history: [change('a'), change('b', 'user_changed_number')] });
    expect(identityHistory(row)).toEqual([change('a'), change('b', 'user_changed_number')]);
  });

  it('starts the history beside another section', async () => {
    const { row } = await move({ note: 1 }, change('a'));
    expect(row.metadata).toEqual({ note: 1, identity_history: [change('a')] });
  });

  it('keeps the 10 newest entries, dropping the oldest', async () => {
    expect(IDENTITY_HISTORY_LIMIT).toBe(10);
    const ids = Array.from({ length: 10 }, (_, i) => `id-${i}`);
    const nine = await move({ identity_history: ids.slice(0, 9).map((id) => change(id)) }, change('id-9'));
    expect(identityHistory(nine.row).map((e) => e.previous_id)).toEqual(ids);
    const ten = await move({ identity_history: ids.map((id) => change(id)) }, change('id-10'));
    expect(identityHistory(ten.row).map((e) => e.previous_id)).toEqual([...ids.slice(1), 'id-10']);
  });

  it('stores an id with quotes and SQL in it as it is', async () => {
    const id = `'"); DROP TABLE auth.account; --`;
    const { row } = await move(null, change(id));
    expect(identityHistory(row)).toEqual([change(id)]);
  });

  it.each([
    ['a reason outside the list', { ...change('secret-id'), reason: 'secret free text' }],
    ['a time that is not ISO 8601', { ...change('secret-id'), changed_at: 'secret yesterday' }],
    ['an empty previous id', change('')],
    ['an extra key', { ...change('secret-id'), note: 'secret' }],
  ])('refuses %s, naming no content', (_, entry) => {
    expectNamesNoContent(() => withIdentityChange(entry as IdentityChange));
  });

  it.each([
    ['metadata that is a list', ['stored-secret']],
    ['metadata that is a scalar', 'stored-secret'],
    ['metadata that is a JSON null', null],
    ['a history that is a scalar', { identity_history: 'stored-secret' }],
    ['a history that is an object', { identity_history: change('stored-secret') }],
    ['a history that is a JSON null', { identity_history: null }],
  ])('fails the whole UPDATE on %s: the account does not move, and the error names no stored content', async (_, stored) => {
    const from = nextSub('from');
    const to = nextSub('to');
    await whatsapp.resolveOrCreateWhatsappUser(db, from);
    await db
      .update(account)
      .set({ metadata: sql`${JSON.stringify(stored)}::jsonb` })
      .where(eq(account.accountId, from));
    const err = await db
      .update(account)
      .set({ accountId: to, metadata: withIdentityChange(change(from)) })
      .where(eq(account.accountId, from))
      .then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(`${err!.message} ${(err!.cause as Error).message}`).not.toContain('stored-secret');
    expect(redactError(err!)).toEqual({ name: expect.any(String), code: expect.stringMatching(/^22/) });
    expect(await rowOf('whatsapp', to)).toBeUndefined();
    const { rows } = await client.query('SELECT metadata::text AS m FROM auth.account WHERE account_id = $1', [from]);
    expect(rows.map((r) => JSON.parse((r as { m: string }).m))).toEqual([stored]);
  });

  it('a failed write, once redacted for a log, is a name and a code: the id is in the raw error only', async () => {
    const taken = nextSub('taken');
    const from = nextSub('secret');
    await whatsapp.resolveOrCreateWhatsappUser(db, taken);
    await whatsapp.resolveOrCreateWhatsappUser(db, from);
    const err = await db
      .update(account)
      .set({ accountId: taken, metadata: withIdentityChange(change(from)) })
      .where(eq(account.accountId, from))
      .then(() => null, (e: unknown) => e as Error);
    expect(err!.message).toContain(from);
    const logged = redactError(err!);
    expect(Object.keys(logged).sort()).toEqual(['code', 'name']);
    expect(logged.code).toBe('23505');
    expect((await rowOf('whatsapp', from))!.metadata).toBeNull();
  });

  it('is a record, never an identity: an id only in the history finds no account', async () => {
    const { from, to, userId } = await move(null, change('placeholder'));
    await db.update(account).set({ metadata: { identity_history: [change(from)] } }).where(eq(account.accountId, to));
    expect(await whatsapp.resolveOrCreateWhatsappUser(db, to)).toEqual({ userId, created: false });
    // A message under the old id finds no account, so it is a new person.
    const old = await whatsapp.resolveOrCreateWhatsappUser(db, from);
    expect(old.created).toBe(true);
    expect(old.userId).not.toBe(userId);

    // The same for a sign-in: the old Google sub does not reach the moved account.
    const { sub, row } = await markedUser();
    const moved = nextSub('moved');
    await db.update(account).set({ accountId: moved, metadata: withIdentityChange(change(sub)) }).where(eq(account.id, row.id));
    const res = await google(sub, `${nextSub('other')}@gmail.com`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { id: string } }).user.id).not.toBe(row.userId);
  });
});

/** The module's own error: fixed text, name and code, no cause and no zod issues. */
function expectNamesNoContent(run: () => unknown) {
  let err: unknown;
  try {
    run();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(InvalidAccountMetadataError);
  const { name, message, cause } = err as Error;
  expect({ name, message, cause }).toEqual({
    name: 'InvalidAccountMetadataError',
    message: 'Account metadata does not have the expected shape',
    cause: undefined,
  });
  expect(redactError(err as Error)).toEqual({ name: 'InvalidAccountMetadataError', code: 'INVALID_ACCOUNT_METADATA' });
  expect(JSON.stringify(err)).not.toContain('secret');
}

describe('identityHistory', () => {
  it('is empty for a null column and for metadata with no history', () => {
    expect(identityHistory({ metadata: null })).toEqual([]);
    expect(identityHistory({ metadata: { note: 1 } })).toEqual([]);
  });

  // Stored rows hold these names, and the reader refuses a name it does not know:
  // one may be added here, never renamed or removed.
  it('still reads rows stored with each of the two first reasons, by name', () => {
    for (const reason of ['user_changed_number', 'user_changed_user_id']) {
      const stored = [{ ...change('id'), reason }];
      expect(identityHistory({ metadata: { identity_history: stored } })).toEqual(stored);
    }
  });

  it('accepts every reason in the one exported list', () => {
    const history = IDENTITY_CHANGE_REASONS.map((reason) => change('id', reason));
    expect(identityHistory({ metadata: { identity_history: history } })).toEqual(history);
  });

  it.each([
    ['a string', 'secret'],
    ['a list', [change('secret')]],
    ['a history that is no list', { identity_history: change('secret') }],
    ['an entry with a missing key', { identity_history: [{ previous_id: 'secret' }] }],
    ['an unknown reason', { identity_history: [{ ...change('secret'), reason: 'secret' }] }],
    ['more entries than the cap', { identity_history: Array.from({ length: 11 }, () => change('secret')) }],
  ])('rejects %s, naming no content', (_, metadata) => {
    expectNamesNoContent(() => identityHistory({ metadata }));
  });
});
