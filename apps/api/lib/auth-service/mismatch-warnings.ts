/**
 * How often a keyed route may report that a request's `X-Ansari-Client` header
 * disagrees with its key's client id (#441, spec §5). A harness with a stale
 * header sends it on every request of a run, so one event per request would be
 * thousands; a key is reported at most once per `MISMATCH_WARNING_INTERVAL_MS`.
 *
 * In process, per instance, keyed by key id (never the key).
 */

export const MISMATCH_WARNING_INTERVAL_MS = 5 * 60 * 1_000;

/** Past this many key ids the map is cleared: forgetting costs one extra warning per key. */
export const MISMATCH_WARNINGS_MAX_ENTRIES = 1_000;

/** Key id → the time (ms since the epoch) it was last reported. */
const lastWarned = new Map<string, number>();

/**
 * Whether a mismatch for `keyId` should be reported now. True at most once per
 * interval per key id; a true answer starts that key's interval.
 */
export function shouldWarnMismatch(keyId: string, now: number = Date.now()): boolean {
  const last = lastWarned.get(keyId);
  if (last !== undefined && now - last < MISMATCH_WARNING_INTERVAL_MS) return false;
  if (lastWarned.size >= MISMATCH_WARNINGS_MAX_ENTRIES) lastWarned.clear();
  lastWarned.set(keyId, now);
  return true;
}

/** Forget everything. Used in tests, so none inherits another's interval. */
export function resetMismatchWarnings(): void {
  lastWarned.clear();
}
