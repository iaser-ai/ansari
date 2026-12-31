import { eq, and } from 'drizzle-orm';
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

/** One upsert, so two first writes of a key cannot collide on the primary key. */
export async function setPreference(
  userId: string,
  key: string,
  value: string,
  exec: Executor = db
): Promise<Preference> {
  const result = await exec
    .insert(preferences)
    .values({ userId, key, value })
    .onConflictDoUpdate({
      target: [preferences.userId, preferences.key],
      set: { value, updatedAt: new Date() },
    })
    .returning();
  return result[0];
}

/**
 * Save every value or none, and return all the user's preferences as saved.
 *
 * The user's row is locked first. Without that, two calls naming the same keys
 * in a different order can deadlock, and so can a call and the deletion of the
 * account: the deletion waits on a preference this call has updated, while this
 * call's next insert waits on the user row for its foreign key. NO KEY UPDATE,
 * so inserts that reference the user (threads) are not held up.
 */
export async function setPreferences(
  userId: string,
  values: Record<string, string>
): Promise<Preference[]> {
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
    for (const [key, value] of Object.entries(values)) {
      await setPreference(userId, key, value, tx);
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
