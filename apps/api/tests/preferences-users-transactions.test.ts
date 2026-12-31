/**
 * The multi-step writes of lib/db/preferences.ts and lib/db/users.ts (#629), on
 * pglite with the real migrations: all or nothing, and every statement on the
 * executor given. What needs a second connection is in
 * preferences.postgres.integration.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { NextRequest } from 'next/server';
import * as schema from '../db/schema';
import { migrateAppDb } from './auth/helpers';

const h = vi.hoisted(() => ({ db: undefined as unknown, requireUser: vi.fn() }));
vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
}));
vi.mock('@/lib/auth/require-user', async (original) => ({
  ...(await original<typeof import('@/lib/auth/require-user')>()),
  requireUser: h.requireUser,
}));

import {
  deletePreference,
  getPreference,
  getPreferences,
  setPreferences,
} from '@/lib/db/preferences';
import { findSystemUser, findUserById, getOrCreateSystemUser } from '@/lib/db/users';
import { ACCOUNT_GONE_DETAIL } from '@/lib/auth/require-user';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PUT } from '../src/app/api/v2/preferences/route';

const USER_ID = '11111111-1111-1111-1111-111111111111';
// Postgres text cannot hold a NUL, so the statement that writes it fails.
const UNSTORABLE = 'a\u0000b';

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;
const statements: string[] = [];

const saved = async () => Object.fromEntries((await getPreferences(USER_ID)).map((p) => [p.key, p.value]));
const put = (body: unknown) =>
  PUT(new NextRequest('http://localhost/api/v2/preferences', { method: 'PUT', body: JSON.stringify(body) }));

/** Runs `fn` while the module-level db refuses everything but the members named. */
async function withGlobalDbLimitedTo<T>(allowed: string[], fn: () => Promise<T>): Promise<T> {
  h.db = new Proxy(db, {
    get(target, prop) {
      if (!allowed.includes(String(prop))) throw new Error(`used the global db: ${String(prop)}`);
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  try {
    return await fn();
  } finally {
    h.db = db;
  }
}

beforeAll(async () => {
  client = await migrateAppDb();
  db = drizzle(client, { schema, logger: { logQuery: (query) => statements.push(query) } });
  h.db = db;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec('DELETE FROM users');
  await client.query(`INSERT INTO users (id, email) VALUES ($1, 'a@example.com')`, [USER_ID]);
  h.requireUser.mockReset().mockResolvedValue({ user: { id: USER_ID } });
});

describe('setPreferences', () => {
  it('saves new and changed values and returns all of them', async () => {
    await setPreferences(USER_ID, { language: 'en', theme: 'dark' });
    const all = await setPreferences(USER_ID, { language: 'ar', size: 'large' });
    expect(Object.fromEntries(all!.map((p) => [p.key, p.value]))).toEqual({
      language: 'ar',
      theme: 'dark',
      size: 'large',
    });
    expect(await saved()).toEqual({ language: 'ar', theme: 'dark', size: 'large' });
  });

  it('writes every key in one statement, in the order given, past the 65,535 parameters of a VALUES list', async () => {
    await setPreferences(USER_ID, { k3: 'old' });
    const values = Object.fromEntries(Array.from({ length: 33_000 }, (_, i) => [`k${i}`, `v${i}`]));
    statements.length = 0;
    const all = await setPreferences(USER_ID, values);
    expect(statements.filter((s) => /^insert into "preferences"/i.test(s))).toHaveLength(1);
    expect(Object.fromEntries(all!.map((p) => [p.key, p.value]))).toEqual(values);

    await client.exec('DELETE FROM preferences');
    const named = await setPreferences(USER_ID, { zeta: '1', alpha: '2', mid: '3' });
    expect(named!.map((p) => p.key)).toEqual(['zeta', 'alpha', 'mid']);
  });

  it('an empty object writes nothing', async () => {
    statements.length = 0;
    expect(await setPreferences(USER_ID, {})).toEqual([]);
    expect(statements.filter((s) => /preferences/i.test(s) && !/^select/i.test(s))).toEqual([]);
  });

  it('moves updated_at on a changed value', async () => {
    await setPreferences(USER_ID, { language: 'en' });
    await client.exec(`UPDATE preferences SET updated_at = '2020-01-01'`);
    const before = Date.now();
    const [changed] = (await setPreferences(USER_ID, { language: 'ar' }))!;
    expect(changed.updatedAt!.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('leaves every write unwritten when one value cannot be stored', async () => {
    await setPreferences(USER_ID, { language: 'en' });
    await expect(
      setPreferences(USER_ID, { language: 'ar', theme: 'dark', bad: UNSTORABLE })
    ).rejects.toThrow();
    expect(await saved()).toEqual({ language: 'en' });
  });

  it('returns null and saves nothing when the account is gone', async () => {
    await client.query('DELETE FROM users WHERE id = $1', [USER_ID]);
    expect(await setPreferences(USER_ID, { language: 'en' })).toBeNull();
    expect(await saved()).toEqual({});
  });

  it('uses only its transaction, never the module-level db', async () => {
    await withGlobalDbLimitedTo(['transaction'], () => setPreferences(USER_ID, { language: 'en' }));
    expect(await saved()).toEqual({ language: 'en' });
  });
});

describe('PUT /api/v2/preferences', () => {
  it('answers with every preference', async () => {
    await setPreferences(USER_ID, { theme: 'dark' });
    const response = await put({ language: 'en' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ theme: 'dark', language: 'en' });
  });

  it('an empty object changes nothing and answers with what is saved', async () => {
    await setPreferences(USER_ID, { theme: 'dark' });
    const response = await put({});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ theme: 'dark' });
  });

  it('an account deleted after the sign-in check gets the 401 of one already gone, and no error is reported', async () => {
    await client.query('DELETE FROM users WHERE id = $1', [USER_ID]);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await put({ language: 'en' });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ detail: ACCOUNT_GONE_DETAIL });
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it('a failure part-way gives the fixed 500 and saves none of the request', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await put({ language: 'en', bad: UNSTORABLE });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ detail: FAILURE_TEXTS.updatePreferences });
    } finally {
      logged.mockRestore();
    }
    expect(await saved()).toEqual({});
  });
});

describe("the helpers run on the caller's transaction", () => {
  it('preferences: reads see its writes, and all of it rolls back', async () => {
    await setPreferences(USER_ID, { theme: 'dark' });
    await expect(
      db.transaction((tx) =>
        withGlobalDbLimitedTo([], async () => {
          expect((await getPreference(USER_ID, 'theme', tx))?.value).toBe('dark');
          expect(await deletePreference(USER_ID, 'theme', tx)).toBe(true);
          expect(await getPreferences(USER_ID, tx)).toEqual([]);
          throw new Error('boom');
        })
      )
    ).rejects.toThrow('boom');
    expect(await saved()).toEqual({ theme: 'dark' });
  });

  it('users: a system account made in it is found in it, and rolls back with it', async () => {
    await expect(
      db.transaction((tx) =>
        withGlobalDbLimitedTo([], async () => {
          const made = await getOrCreateSystemUser('ai-skill', tx);
          expect((await findSystemUser('ai-skill', tx))?.id).toBe(made.id);
          expect((await findUserById(made.id, tx))?.systemKey).toBe('ai-skill');
          throw new Error('boom');
        })
      )
    ).rejects.toThrow('boom');
    expect(await findSystemUser('ai-skill')).toBeUndefined();
  });

  it('users: an occupied system address does not abort it', async () => {
    await client.query(`INSERT INTO users (email) VALUES ('ai-skill@system.ansari.chat')`);
    await db.transaction(async (tx) => {
      await expect(getOrCreateSystemUser('ai-skill', tx)).rejects.toThrow(/already held by a\s+non-system account/);
      await tx.insert(schema.preferences).values({ userId: USER_ID, key: 'language', value: 'en' });
    });
    expect(await saved()).toEqual({ language: 'en' });
  });
});
