/**
 * The place in a user's thread list where a page ended (issue #630): the last
 * row's `updated_at` and id. Opaque to clients. It holds no user id, and the
 * query that takes it is always scoped to the caller's own.
 */
export interface ThreadCursor {
  /** UTC with microseconds, as PostgreSQL stores it: a JS Date keeps only
   * milliseconds, and a rounded one would skip or repeat rows. Null for a row
   * without `updated_at` (the column is nullable). */
  updatedAt: string | null;
  id: string;
}

const NO_TIME = 'null';
const CURSOR =
  /^(null|([12]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3})\d{3}Z)_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export function encodeThreadCursor({ updatedAt, id }: ThreadCursor): string {
  return Buffer.from(`${updatedAt ?? NO_TIME}_${id}`).toString('base64url');
}

/** Undefined for anything encodeThreadCursor would not have written. */
export function decodeThreadCursor(value: string): ThreadCursor | undefined {
  const match = CURSOR.exec(Buffer.from(value, 'base64url').toString('utf8'));
  if (!match) return undefined;
  const [, time, toMilliseconds, id] = match;

  // A date that does not exist (30 February) would be a database error, not a 422.
  if (toMilliseconds) {
    const parsed = new Date(`${toMilliseconds}Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== `${toMilliseconds}Z`) return undefined;
  }

  const cursor = { updatedAt: time === NO_TIME ? null : time, id };
  // Buffer skips characters that are not base64url: accept the one spelling only.
  return encodeThreadCursor(cursor) === value ? cursor : undefined;
}
