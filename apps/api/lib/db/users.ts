import { eq, sql } from 'drizzle-orm';
import { db, type Executor } from './index';
import { users, type User } from '@/db/schema';
import { registryAccount, type SystemAccount, type SystemKey } from '@/lib/auth/system-accounts';

// User operations. Credentials, sessions and roles live in apps/auth's
// database (spec 300); the app row carries identity and attribution only.

/**
 * Resolve a system account by its durable `system_key` (spec 4) — never by email.
 * Returns undefined if no row carries that key (a pre-registered look-alike, which
 * has `system_key = NULL`, is therefore never resolved as a system account).
 */
export async function findSystemUser(
  systemKey: string,
  exec: Executor = db
): Promise<User | undefined> {
  const result = await exec.select().from(users).where(eq(users.systemKey, systemKey)).limit(1);
  return result[0];
}

/**
 * Whether a database error carries this SQLSTATE. Walks the `.cause` chain
 * because drizzle wraps the driver error (the pg/pglite error, which carries
 * `code`, is nested under `.cause`).
 */
function hasSqlState(err: unknown, code: string): boolean {
  let e: unknown = err;
  for (let depth = 0; depth < 5 && e && typeof e === 'object'; depth++) {
    if ((e as { code?: unknown }).code === code) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** True for a Postgres unique-constraint violation (SQLSTATE 23505). */
export function isUniqueViolation(err: unknown): boolean {
  return hasSqlState(err, '23505');
}

/** True for a Postgres foreign-key violation (SQLSTATE 23503). */
export function isForeignKeyViolation(err: unknown): boolean {
  return hasSqlState(err, '23503');
}

/**
 * Resolve, or lazily provision, the system account for `systemKey`. The created
 * row is identified by `system_key` (unregisterable) and has no credential:
 * apps/auth holds no account for it, so it can never be logged into.
 *
 * If the canonical system email is already held by a NON-system account
 * (pre-registration / hijack — the vulnerability spec 4 closes), provisioning
 * fails fast with an operator-actionable error rather than misrouting system data
 * or looping. The migration's inspect-before-apply step prevents this in practice.
 */
export async function getOrCreateSystemUser(
  key: SystemKey | SystemAccount,
  exec: Executor = db
): Promise<User> {
  // A registry key, or an account record: a registry account, or one derived
  // for an API client by `clientSystemAccount` (#441, Amendment A2). Both take
  // the same path, so first use is race-safe for both.
  const account = typeof key === 'string' ? registryAccount(key) : key;
  const { systemKey } = account;
  const existing = await findSystemUser(systemKey, exec);
  if (existing) return existing;

  // DO NOTHING rather than a caught unique violation, which would abort a
  // caller's transaction and make the re-read below impossible. The re-read
  // relies on READ COMMITTED, where it sees the row the insert lost to. Under
  // REPEATABLE READ or SERIALIZABLE it could not; there the insert that loses
  // that race fails with 40001 before the re-read, so give no such executor.
  const [created] = await exec
    .insert(users)
    .values({
      email: account.email,
      firstName: account.firstName,
      lastName: account.lastName,
      source: account.source,
      systemKey,
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;

  // No row inserted is one of two cases:
  //  - system_key race: a concurrent request created the row first → re-read by key.
  const raced = await findSystemUser(systemKey, exec);
  if (raced) return raced;
  //  - the email is held by a non-system row (hijack): cannot proceed safely.
  throw new Error(
    `System account '${systemKey}' cannot be provisioned: its address is already held by a ` +
      `non-system account. Remediate the occupying row before deploy (migration inspect-before-apply step).`
  );
}

export async function findUserById(id: string, exec: Executor = db): Promise<User | undefined> {
  const result = await exec.select().from(users).where(eq(users.id, id)).limit(1);
  return result[0];
}

/**
 * The app row of a user apps/auth created (spec 300): the same id, the email
 * normalized, the names and `registered_via` copied once. `password_hash`
 * stays NULL, because the credential lives in the auth database (0011 drops
 * its NOT NULL). `ON CONFLICT (id) DO NOTHING`, so concurrent creators make
 * one row; an email another row holds raises the unique violation.
 */
export async function insertAppUserRow(
  row: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    registeredVia: string | null;
  },
  exec: Executor = db
): Promise<void> {
  await exec.execute(sql`
    INSERT INTO ${users} (id, email, first_name, last_name, registered_via)
    VALUES (${row.id}, ${row.email.trim().toLowerCase()}, ${row.firstName}, ${row.lastName}, ${row.registeredVia})
    ON CONFLICT (id) DO NOTHING
  `);
}
