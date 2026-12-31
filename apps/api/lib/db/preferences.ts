import { and, eq, sql } from 'drizzle-orm';
import { db, type Executor } from './index';
import { preferences, users, type Preference } from '@/db/schema';

export async function getPreferences(userId: string, exec: Executor = db): Promise<Preference[]> {
  return exec.select().from(preferences).where(eq(preferences.userId, userId));
}

export async function getPreference(
  userId: string,
  key: string,
  exec: Executor = db
): Promise<Preference | undefined> {
  const result = await exec
    .select()
    .from(preferences)
    .where(and(eq(preferences.userId, userId), eq(preferences.key, key)))
    .limit(1);
  return result[0];
}

/**
 * Save every value or none, and return all the user's preferences as saved.
 * Returns null, saving nothing, when the account no longer exists.
 *
 * The user's row is locked first. Without that, two calls naming the same keys
 * in a different order can deadlock, and so can a call and the deletion of the
 * account: the deletion waits on a preference this call has updated, while this
 * call's insert waits on the user row for its foreign key. NO KEY UPDATE, so
 * inserts that reference the user (threads) are not held up.
 *
 * One statement writes every key, so the lock is held for one write however
 * many there are. Two arrays rather than a VALUES list, which binds parameters
 * per key and fails past Postgres's 65,535.
 */
export async function setPreferences(
  userId: string,
  values: Record<string, string>
): Promise<Preference[] | null> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('no key update');
    if (!user) return null;
    const keys = Object.keys(values);
    if (keys.length > 0) {
      await tx
        .insert(preferences)
        .select(
          sql`SELECT ${userId}::uuid, key, value, now()
              FROM unnest(${sql.param(keys)}::text[], ${sql.param(Object.values(values))}::text[])
                WITH ORDINALITY AS given (key, value, position)
              ORDER BY position`
        )
        .onConflictDoUpdate({
          target: [preferences.userId, preferences.key],
          set: { value: sql`excluded.value`, updatedAt: new Date() },
        });
    }
    return getPreferences(userId, tx);
  });
}

export async function deletePreference(
  userId: string,
  key: string,
  exec: Executor = db
): Promise<boolean> {
  const result = await exec
    .delete(preferences)
    .where(and(eq(preferences.userId, userId), eq(preferences.key, key)))
    .returning();
  return result.length > 0;
}
