import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Two first requests of one new account at once, on a real PostgreSQL with
// separate connections. `ON CONFLICT (id)` covers only the id, so the loser can
// fail on the email of the winner's row, which is the account's own.

const h = vi.hoisted(() => ({
  db: null as unknown,
  alerts: [] as unknown[],
  violations: 0,
  beforeNextLookup: null as (() => Promise<void>) | null,
}));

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

// The real functions. The check is counted, which shows that the insert did fail
// on a unique index; a test can act between that failure and the lookup by id.
vi.mock('@/lib/db/users', async (original) => {
  const real = await original<typeof import('@/lib/db/users')>();
  return {
    ...real,
    isUniqueViolation: (err: unknown) => {
      const violated = real.isUniqueViolation(err);
      if (violated) h.violations += 1;
      return violated;
    },
    findUserById: async (id: string) => {
      const act = h.violations > 0 ? h.beforeNextLookup : null;
      if (act) {
        h.beforeNextLookup = null;
        await act();
      }
      return real.findUserById(id);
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
const ACCOUNTS = 50;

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
      // `end()` returns before its connections have closed. A plain DROP waits
      // for them; FORCE would kill them, which is an uncaught error here.
      await server.query(`DROP DATABASE IF EXISTS ${database}`);
      await server.end();
    }
  });

  beforeEach(() => {
    h.alerts = [];
    h.violations = 0;
    h.beforeNextLookup = null;
  });

  it('two requests at once are both the user, with one row and no alert', async () => {
    // Whether a loser fails on the email here is chance, and rare on a quiet
    // machine. The next test forces that failure.
    for (let account = 0; account < ACCOUNTS; account += 1) {
      const sub = randomUUID();
      const results = await Promise.all([resolveUser(sub, 'jwt'), resolveUser(sub, 'jwt')]);
      expect(results.map((r) => (r.kind === 'user' ? r.user.id : r.kind))).toEqual([sub, sub]);
    }
    expect(h.alerts).toEqual([]);
    const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
    expect(rows[0].n).toBe(ACCOUNTS);
  });

  it('a request that fails on the email of its own new row is the user, with no alert', async () => {
    // No lock can hold the real race open: the winner's row must land between the
    // loser's id check and its insert. So the email is held under another id until
    // the insert has failed on it, and that row then becomes the account's own,
    // which is what the loser finds after the real race.
    const sub = randomUUID();
    const holder = randomUUID();
    h.beforeNextLookup = async () => {
      await pool.query('UPDATE users SET id = $1 WHERE id = $2', [sub, holder]);
    };
    const result = await resolveWhileEmailIsHeldBy(holder, sub);

    expect(h.violations).toBe(1);
    expect(result.kind === 'user' ? result.user.id : result.kind).toBe(sub);
    expect(h.beforeNextLookup).toBeNull();
    expect(h.alerts).toEqual([]);
  });

  it('an email another account takes during the insert is refused, with the alert', async () => {
    const sub = randomUUID();
    const holder = randomUUID();
    const result = await resolveWhileEmailIsHeldBy(holder, sub);

    expect(result).toEqual({ kind: 'refused' });
    expect(h.violations).toBe(1);
    expect(h.alerts).toEqual([
      { message: 'auth user has no app row: email-conflict', extra: { sub, holderId: holder } },
    ]);
    expect((await pool.query('SELECT 1 FROM users WHERE id = $1', [sub])).rowCount).toBe(0);
  });

  /** Resolve `sub` while an uncommitted row holds its email under another id. */
  async function resolveWhileEmailIsHeldBy(holder: string, sub: string) {
    const other = await pool.connect();
    try {
      await other.query('BEGIN');
      await other.query('INSERT INTO users (id, email) VALUES ($1, $2)', [holder, `${sub}@first-use.test`]);
      // Not committed, so the email check passes and the insert waits on the index.
      const pending = resolveUser(sub, 'jwt');
      await untilOneIsBlocked().finally(() => other.query('COMMIT'));
      return await pending;
    } finally {
      other.release();
    }
  }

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
