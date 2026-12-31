import { and, eq } from 'drizzle-orm';
import { db } from './index';
import { isForeignKeyViolation } from './users';
import { termsAcceptances, type TermsAcceptance } from '@/db/schema';

// The record of agreement to the terms (#484). These two functions are the
// only code that names the table: nothing updates a row, and only deleting the
// account removes one (by cascade).

export async function getAcceptance(
  userId: string,
  version: string
): Promise<TermsAcceptance | undefined> {
  const result = await db
    .select()
    .from(termsAcceptances)
    .where(and(eq(termsAcceptances.userId, userId), eq(termsAcceptances.termsVersion, version)))
    .limit(1);
  return result[0];
}

/**
 * Record that the account agreed to `version`, and return when it first did.
 * Repeating it, or racing another call, leaves one row and returns the first
 * row's time. Returns null when the account no longer exists: a deletion that
 * commits first makes the insert fail its foreign key, and one that commits
 * after it removes the row by cascade.
 */
export async function recordAcceptance(input: {
  userId: string;
  version: string;
  client: string | null;
}): Promise<Date | null> {
  try {
    const inserted = await db
      .insert(termsAcceptances)
      .values({ userId: input.userId, termsVersion: input.version, client: input.client })
      .onConflictDoNothing({ target: [termsAcceptances.userId, termsAcceptances.termsVersion] })
      .returning({ acceptedAt: termsAcceptances.acceptedAt });
    if (inserted[0]) return inserted[0].acceptedAt;
  } catch (err) {
    // The table's one foreign key is the account.
    if (isForeignKeyViolation(err)) return null;
    throw err;
  }
  // Already recorded. No row here means the account went in between.
  const existing = await getAcceptance(input.userId, input.version);
  return existing?.acceptedAt ?? null;
}
