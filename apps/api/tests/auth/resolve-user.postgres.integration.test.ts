import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Two first requests of one new account at once, on a real PostgreSQL with
// separate connections. `ON CONFLICT (id)` covers only the id, so the loser can
// fail on the email of the winner's row, which is the account's own.

const h = vi.hoisted(() => ({ db: null as unknown, alerts: [] as unknown[], violations: 0 }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

vi.mock('@sentry/nextjs', () => ({
  captureMessage: (message: string, context: { extra?: unknown }) => {
    h.alerts.push({ message, extra: context.extra });
  },
  captureException: () => {},
  setUser: () => {},
}));

// The real check, counted: it shows that the insert did fail on a unique index.
vi.mock('@/lib/db/users', async (original) => {
  const real = await original<typeof import('@/lib/db/users')>();
  return {
    ...real,
    isUniqueViolation: (err: unknown) => {
      const violated = real.isUniqueViolation(err);
      if (violated) h.violations += 1;
      return violated;
    },
  };
});

// apps/auth's answer: the profile of whichever account is asked for.
vi.mock('@/lib/auth-service/client', async (original) => ({
  ...(await original<typeof import('@/lib/auth-service/client')>()),
  getAuthAccount: async (sub: string) => ({
    id: sub,
    email: `${sub}@first-use.test`,
    first_name: null,
    last_name: null,
    registered_via: null,
  }),
}));

import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

import * as schema from '@/db/schema';
import { resolveUser } from '@/lib/auth/resolve-user';

const POSTGRES_TEST_URL = process.env.POSTGRES_TEST_URL;
const DRIZZLE_DIR = fileURLToPath(new URL('../../drizzle/', import.meta.url));
const MOST_ACCOUNTS = 500;

// As in terms-acceptances.postgres.integration.test.ts: a skip in CI would hide
// an untested race behind a green check.
if (process.env.CI === 'true' && !POSTGRES_TEST_URL) {
  throw new Error('POSTGRES_TEST_URL must be set in CI');
}

describe.skipIf(!POSTGRES_TEST_URL)('first use with concurrent PostgreSQL connections', () => {
  const database = `resolve_user_${randomUUID().replaceAll('-', '')}`;
  let server: Pool | undefined;
  let pool: Pool;

  beforeAll(async () => {
    server = new Pool({ connectionString: POSTGRES_TEST_URL, max: 1 });
    await server.query(`CREATE DATABASE ${database}`);
    const url = new URL(POSTGRES_TEST_URL!);
    url.pathname = `/${database}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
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
      await server.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await server.end();
    }
  });

  beforeEach(() => {
    h.alerts = [];
    h.violations = 0;
  });

  it('both requests are the user, with one row and no alert', async () => {
    // The failure needs the winner's row to land after the loser's id check and
    // before its insert, which no lock can hold open. So new accounts race
    // until it has happened five times (about one race in three).
    let accounts = 0;
    while (h.violations < 5 && accounts < MOST_ACCOUNTS) {
      accounts += 1;
      const sub = randomUUID();
      const results = await Promise.all([resolveUser(sub, 'jwt'), resolveUser(sub, 'jwt')]);
      expect(results.map((r) => (r.kind === 'user' ? r.user.id : r.kind))).toEqual([sub, sub]);
    }
    expect(h.violations).toBeGreaterThanOrEqual(5);
    expect(h.alerts).toEqual([]);
    const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
    expect(rows[0].n).toBe(accounts);
  });

  it('an email another account takes during the insert is refused, with the alert', async () => {
    const sub = randomUUID();
    const holder = randomUUID();
    const other = await pool.connect();
    let result;
    try {
      await other.query('BEGIN');
      await other.query('INSERT INTO users (id, email) VALUES ($1, $2)', [holder, `${sub}@first-use.test`]);
      // Not committed, so the email check passes and the insert waits on the index.
      const pending = resolveUser(sub, 'jwt');
      await untilOneIsBlocked().finally(() => other.query('COMMIT'));
      result = await pending;
    } finally {
      other.release();
    }

    expect(result).toEqual({ kind: 'refused' });
    expect(h.violations).toBe(1);
    expect(h.alerts).toEqual([
      { message: 'auth user has no app row: email-conflict', extra: { sub, holderId: holder } },
    ]);
    expect((await pool.query('SELECT 1 FROM users WHERE id = $1', [sub])).rowCount).toBe(0);
  });

  async function untilOneIsBlocked(): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const { rows } = await pool.query<{ blocked: number }>(
        `SELECT count(*)::int AS blocked FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`
      );
      if (rows[0].blocked === 1) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('no statement waited on the held transaction');
  }
});
