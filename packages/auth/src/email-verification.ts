// The operator's side of email verification (#483): what
// apps/auth/scripts/email-verification.ts reads and writes, and the probe of
// apps/auth's start-up check. Each function is one SQL statement, so a stop
// leaves it done or not done.
import { and, count, eq, sql, type SQL } from 'drizzle-orm';

import type { Db } from './db';
import { guestAddressSql } from './guest';
import { account, emailVerificationCleared, session, users } from './schema';

/** Succeeds when migration 0003's table can be read, empty or not; no row is read. */
export async function probeClearedTable(db: Db): Promise<void> {
  await db.select({ userId: emailVerificationCleared.userId }).from(emailVerificationCleared).limit(0);
}

/** How many accounts 0003 cleared, less those deleted since. */
export async function countCleared(db: Db): Promise<number> {
  const [row] = await db.select({ n: count() }).from(emailVerificationCleared);
  return row?.n ?? 0;
}

/**
 * Mark every guest address that is not marked. `updated_at` stays as it is:
 * nothing about the guest changed. Returns how many were marked.
 */
export async function markGuests(db: Db): Promise<number> {
  const marked = await db
    .update(users)
    .set({ emailVerified: true, updatedAt: sql`${users.updatedAt}` })
    .where(and(eq(users.emailVerified, false), guestAddressSql(users.email)))
    .returning({ id: users.id });
  return marked.length;
}

export type SessionCounts = { accounts: number; sessions: number };

/**
 * The live sessions that the rule would not give today: of accounts that are
 * not verified, have a password and no other way to sign in, and are not guests.
 */
const unprovenLiveSession: SQL = sql`
  ${session.expiresAt} > now()
  and ${users.emailVerified} = false
  and not ${guestAddressSql(users.email)}
  and exists (
    select 1 from ${account}
     where ${account.userId} = ${users.id} and ${account.providerId} = 'credential' and ${account.password} is not null
  )
  and not exists (
    select 1 from ${account} where ${account.userId} = ${users.id} and ${account.providerId} <> 'credential'
  )`;

function countsOf(result: unknown): SessionCounts {
  const row = (result as { rows: { accounts: number; sessions: number }[] }).rows[0];
  return { accounts: Number(row?.accounts ?? 0), sessions: Number(row?.sessions ?? 0) };
}

/** How many unverified password accounts have a live session, and how many such sessions there are. */
export async function countUnprovenSessions(db: Db): Promise<SessionCounts> {
  return countsOf(
    await db.execute(sql`
      select count(distinct ${session.userId})::int as accounts, count(*)::int as sessions
        from ${session} join ${users} on ${users.id} = ${session.userId}
       where ${unprovenLiveSession}`)
  );
}

/** End those sessions, of at most `limit` accounts when it is given. Returns what was ended. */
export async function endUnprovenSessions(db: Db, limit?: number): Promise<SessionCounts> {
  return countsOf(
    await db.execute(sql`
      with live as (
        select ${session.id} as id, dense_rank() over (order by ${session.userId}) as nth
          from ${session} join ${users} on ${users.id} = ${session.userId}
         where ${unprovenLiveSession}
      ), ended as (
        delete from ${session}
         where ${session.id} in (select live.id from live ${limit === undefined ? sql`` : sql`where live.nth <= ${limit}`})
        returning ${session.userId} as user_id
      )
      select count(distinct user_id)::int as accounts, count(*)::int as sessions from ended`)
  );
}
