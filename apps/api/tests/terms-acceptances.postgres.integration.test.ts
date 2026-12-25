import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The acceptance record's races (#484), on a real PostgreSQL with separate
// connections. Each order is forced: one transaction is held open until
// pg_stat_activity shows the other statement waiting on its lock.

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

import { Pool, type PoolClient } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

import * as schema from '@/db/schema';
import { recordAcceptance } from '@/lib/db/terms-acceptances';
import { insertAppUserRow } from '@/lib/db/users';
import { CURRENT_TERMS } from '@/lib/terms/version';
import { POST } from '../src/app/api/v2/terms/acceptance/route';
import { newKey, setApiEnv, signToken, startJwksServer } from './auth/helpers';
import { jsonRequest } from './failure-answers/harness';

const POSTGRES_TEST_URL = process.env.POSTGRES_TEST_URL;
const DRIZZLE_DIR = fileURLToPath(new URL('../drizzle/', import.meta.url));
const VERSION = '2026-10-06';

// Skipped locally without the variable, so a local run never connects to
// whatever database PG* names. In CI a skip would hide untested races behind a
// green check, so there its absence fails the file.
if (process.env.CI === 'true' && !POSTGRES_TEST_URL) {
  throw new Error('POSTGRES_TEST_URL must be set in CI');
}

describe.skipIf(!POSTGRES_TEST_URL)('terms acceptances with concurrent PostgreSQL connections', () => {
  // A database of its own: thread-lifecycle.postgres.integration.test.ts
  // migrates the shared one and may run at the same time.
  const database = `terms_acceptances_${randomUUID().replaceAll('-', '')}`;
  let server: Pool | undefined;
  let pool: Pool;

  beforeAll(async () => {
    server = new Pool({ connectionString: POSTGRES_TEST_URL, max: 1 });
    await server.query(`CREATE DATABASE ${database}`);
    const url = new URL(POSTGRES_TEST_URL!);
    url.pathname = `/${database}`;
    pool = new Pool({ connectionString: url.toString(), max: 10 });
    const { entries } = JSON.parse(readFileSync(`${DRIZZLE_DIR}meta/_journal.json`, 'utf8')) as {
      entries: { tag: string }[];
    };
    for (const { tag } of entries) {
      const migration = readFileSync(`${DRIZZLE_DIR}${tag}.sql`, 'utf8');
      for (const statement of migration.split('--> statement-breakpoint')) {
        if (statement.trim()) await pool.query(statement);
      }
    }
    h.db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    h.db = null;
    if (pool) await pool.end();
    if (server) {
      // `end()` returns before its connections have closed. A plain DROP waits
      // for them; FORCE would kill them, which is an uncaught error here.
      await server.query(`DROP DATABASE IF EXISTS ${database}`);
      await server.end();
    }
  });

  async function createUser(): Promise<string> {
    const id = randomUUID();
    await insertAppUserRow({
      id,
      email: `${id}@terms.test`,
      firstName: null,
      lastName: null,
      registeredVia: null,
    });
    return id;
  }

  async function rows(userId: string) {
    const result = await pool.query<{ accepted_at: Date; client: string | null }>(
      'SELECT accepted_at, client FROM terms_acceptances WHERE user_id = $1',
      [userId]
    );
    return result.rows;
  }

  /** Runs `work` in a transaction left open; `finish` ends it. The connection is always given back. */
  async function holdOpen<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await pool.connect();
    const finish = async (end: 'COMMIT' | 'ROLLBACK') => {
      try {
        await client.query(end);
      } finally {
        client.release();
      }
    };
    try {
      await client.query('BEGIN');
      return { result: await work(client), finish };
    } catch (err) {
      await finish('ROLLBACK');
      throw err;
    }
  }

  /** The real helper, on the held transaction's connection. */
  async function recordOn(client: PoolClient, input: Parameters<typeof recordAcceptance>[0]) {
    const pooled = h.db;
    h.db = drizzle(client, { schema });
    try {
      return await recordAcceptance(input);
    } finally {
      h.db = pooled;
    }
  }

  async function untilOneIsBlocked(): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const { rows: found } = await pool.query<{ blocked: number }>(
        `SELECT count(*)::int AS blocked FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`
      );
      if (found[0].blocked === 1) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('no statement waited on the held transaction');
  }

  it('two acceptances at once: the second waits, then returns the first one’s time', async () => {
    const userId = await createUser();
    const first = await holdOpen((client) => recordOn(client, { userId, version: VERSION, client: 'askansari-web' }));
    const second = recordAcceptance({ userId, version: VERSION, client: 'askansari-ios' });
    await untilOneIsBlocked().finally(() => first.finish('COMMIT'));

    expect(first.result).toBeInstanceOf(Date);
    expect(await second).toEqual(first.result);
    expect(await rows(userId)).toEqual([{ accepted_at: first.result, client: 'askansari-web' }]);
  });

  it('when the first of two is rolled back, the second is recorded', async () => {
    const userId = await createUser();
    const first = await holdOpen((client) => recordOn(client, { userId, version: VERSION, client: 'askansari-web' }));
    const second = recordAcceptance({ userId, version: VERSION, client: 'askansari-ios' });
    await untilOneIsBlocked().finally(() => first.finish('ROLLBACK'));

    const acceptedAt = await second;
    expect(acceptedAt).toBeInstanceOf(Date);
    expect(await rows(userId)).toEqual([{ accepted_at: acceptedAt, client: 'askansari-ios' }]);
  });

  it('the deletion commits first: the acceptance returns null and leaves no row', async () => {
    const userId = await createUser();
    const deletion = await holdOpen((client) => client.query('DELETE FROM users WHERE id = $1', [userId]));
    const acceptance = recordAcceptance({ userId, version: VERSION, client: null });
    await untilOneIsBlocked().finally(() => deletion.finish('COMMIT'));

    expect(await acceptance).toBeNull();
    expect(await rows(userId)).toEqual([]);
  });

  it('the deletion commits first, through the POST route: 401, not 500, and no row', async () => {
    const key = await newKey();
    const jwks = await startJwksServer([key]);
    try {
      setApiEnv(jwks.url);
      const userId = await createUser();
      const jwt = await signToken({ key, sub: userId });
      const deletion = await holdOpen((client) => client.query('DELETE FROM users WHERE id = $1', [userId]));
      const answer = POST(
        jsonRequest(
          '/api/v2/terms/acceptance',
          'POST',
          { version: CURRENT_TERMS.version },
          { Authorization: `Bearer ${jwt}` }
        )
      );
      // Blocked on the insert: the route has already found the account.
      await untilOneIsBlocked().finally(() => deletion.finish('COMMIT'));

      const response = await answer;
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ detail: 'Token not found or expired' });
      expect(await rows(userId)).toEqual([]);
    } finally {
      await jwks.stop();
    }
  });

  it('the acceptance commits first: it succeeds, and the deletion then removes the row', async () => {
    const userId = await createUser();
    const acceptance = await holdOpen((client) => recordOn(client, { userId, version: VERSION, client: null }));
    const deletion = pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await untilOneIsBlocked().finally(() => acceptance.finish('COMMIT'));

    expect(acceptance.result).toBeInstanceOf(Date);
    expect((await deletion).rowCount).toBe(1);
    expect(await rows(userId)).toEqual([]);
  });
});
