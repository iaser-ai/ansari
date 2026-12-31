import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// setPreferences and getOrCreateSystemUser against other connections (#629).
// pglite has one connection, so it cannot show these; the rest is in
// preferences-users-transactions.test.ts.

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '@/db/schema';
import { getPreferences, setPreferences } from '@/lib/db/preferences';
import { getOrCreateSystemUser, insertAppUserRow } from '@/lib/db/users';

const POSTGRES_TEST_URL = process.env.POSTGRES_TEST_URL;
const DRIZZLE_DIR = fileURLToPath(new URL('../drizzle/', import.meta.url));

// As in thread-share.postgres.integration.test.ts: skipped locally without the
// variable, but a skip in CI would hide an untested race.
if (process.env.CI === 'true' && !POSTGRES_TEST_URL) {
  throw new Error('POSTGRES_TEST_URL must be set in CI');
}

describe.skipIf(!POSTGRES_TEST_URL)('multi-step writes while another connection writes', () => {
  // A database of its own: other integration files may run at the same time.
  const database = `preferences_${randomUUID().replaceAll('-', '')}`;
  let server: Pool | undefined;
  let pool: Pool | undefined;

  beforeAll(async () => {
    server = new Pool({ connectionString: POSTGRES_TEST_URL, max: 1 });
    await server.query(`CREATE DATABASE ${database}`);
    const url = new URL(POSTGRES_TEST_URL!);
    url.pathname = `/${database}`;
    pool = new Pool({ connectionString: url.toString(), max: 5 });
    const { entries } = JSON.parse(readFileSync(`${DRIZZLE_DIR}meta/_journal.json`, 'utf8')) as {
      entries: { tag: string }[];
    };
    for (const { tag } of entries) {
      for (const statement of readFileSync(`${DRIZZLE_DIR}${tag}.sql`, 'utf8').split('--> statement-breakpoint')) {
        if (statement.trim()) await pool.query(statement);
      }
    }
    // Each row is slow to write, so the other connection always arrives between two rows of one statement.
    await pool.query(`
      CREATE FUNCTION test_slow_write() RETURNS trigger AS $$
      BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER test_slow_write BEFORE INSERT ON preferences
        FOR EACH ROW EXECUTE FUNCTION test_slow_write();
    `);
    h.db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    h.db = null;
    if (pool) await pool.end();
    if (server) {
      await server.query(`DROP DATABASE IF EXISTS ${database}`);
      await server.end();
    }
  });

  async function addUser() {
    const id = randomUUID();
    await insertAppUserRow({ id, email: `${id}@prefs.test`, firstName: null, lastName: null, registeredVia: null });
    return id;
  }

  /** Resolves once a preference row is inside its slow trigger. */
  const writing = () =>
    vi.waitFor(
      async () => {
        const { rows } = await pool!.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event = 'PgSleep'`,
          [database]
        );
        expect(rows).toHaveLength(1);
      },
      { timeout: 5000, interval: 10 }
    );

  /** Resolves once one statement is waiting on another connection's lock. */
  const waiting = () =>
    vi.waitFor(
      async () => {
        const { rows } = await pool!.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'`,
          [database]
        );
        expect(rows).toHaveLength(1);
      },
      { timeout: 5000, interval: 10 }
    );

  it('two calls naming the same keys in opposite orders both succeed, one after the other', async () => {
    const userId = await addUser();
    const first = setPreferences(userId, { a: '1', b: '1' });
    await writing();
    const second = setPreferences(userId, { b: '2', a: '2' });
    const values = (await Promise.all([first, second])).map((prefs) =>
      Object.fromEntries(prefs!.map((p) => [p.key, p.value]))
    );
    expect(values).toEqual([
      { a: '1', b: '1' },
      { a: '2', b: '2' },
    ]);
  });

  it('a deletion of the account waits for the call, then removes what it saved', async () => {
    const userId = await addUser();
    await setPreferences(userId, { a: '1' });
    const saving = setPreferences(userId, { a: '2', b: '2' });
    await writing();
    const deleting = pool!.query('DELETE FROM users WHERE id = $1', [userId]);
    const [prefs, deleted] = await Promise.all([saving, deleting]);
    expect(prefs).toHaveLength(2);
    expect(deleted.rowCount).toBe(1);
    expect(await getPreferences(userId)).toEqual([]);
  });

  it('a call that waits for a deletion of the account returns null and saves nothing', async () => {
    const userId = await addUser();
    await setPreferences(userId, { a: '1' });
    const other = await pool!.connect();
    try {
      await other.query('BEGIN');
      await other.query('DELETE FROM users WHERE id = $1', [userId]);
      const saving = setPreferences(userId, { a: '2', b: '2' });
      await waiting();
      await other.query('COMMIT');
      expect(await saving).toBeNull();
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
    expect(await getPreferences(userId)).toEqual([]);
  });

  it('two first writes of one key both succeed', async () => {
    const userId = await addUser();
    const first = setPreferences(userId, { a: '1' });
    await writing();
    await Promise.all([first, setPreferences(userId, { a: '2' })]);
    expect((await getPreferences(userId)).map((p) => p.value)).toEqual(['2']);
  });

  it('a system account another connection is creating is waited for and returned', async () => {
    const other = await pool!.connect();
    try {
      await other.query('BEGIN');
      const { rows } = await other.query<{ id: string }>(
        `INSERT INTO users (email, system_key) VALUES ('ai-skill@system.ansari.chat', 'ai-skill') RETURNING id`
      );
      const resolving = getOrCreateSystemUser('ai-skill');
      // Its insert is now waiting on the uncommitted row.
      await waiting();
      await other.query('COMMIT');
      expect((await resolving).id).toBe(rows[0].id);
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
  });
});
