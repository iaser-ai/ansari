import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { isServiceKeyShape } from '@/lib/auth-service/client';

/**
 * What the keyed routes (`/v2/mcp-complete`, `/v1/chat/completions`) share
 * before they ask apps/auth about a key: reading the bearer, and the memory of
 * a rate-limit answer (#441).
 */

/**
 * The bearer token, or null when the header is absent or malformed
 * (case-insensitive scheme, one token, no whitespace) or the token is outside
 * the envelope apps/auth's verify route reads (printable ASCII, 1–256
 * characters). Such a token can never be a key; sent on, apps/auth would answer
 * 400 and the request would get a 503 instead of the 401 it deserves.
 */
export function bearerOf(request: NextRequest): string | null {
  const header = request.headers.get('authorization');
  if (header === null) return null;
  const token = /^Bearer ([^\s]+)$/i.exec(header)?.[1];
  return token !== undefined && isServiceKeyShape(token) ? token : null;
}

/**
 * The memory of a rate-limit answer (spec 441 §2). At apps/auth a verify
 * refused for the key's window has already spent one unit of its daily budget,
 * so a harness retrying against its window would drain the budget. While an
 * answer is remembered the route refuses the key itself, with no call to
 * apps/auth, so nothing is spent.
 *
 * This is the one exception to "no verdict cache": it can only refuse, never
 * serve, and it expires by itself. Its cost is that a key revoked while it is
 * remembered is answered as limited until the time passes. A budget answer is
 * never remembered: an exhausted key spends nothing more when refused.
 *
 * In process, per instance. Keyed by the SHA-256 of the key, never the key.
 */

/** A remembered answer is held at least this long, so a wait of zero cannot become a retry loop. */
export const LIMITED_KEY_MIN_HOLD_MS = 1_000;

/** And at most this long: the longest rate-limit window a key's bounds allow (24 hours). */
export const LIMITED_KEY_MAX_HOLD_MS = 24 * 60 * 60 * 1_000;

/** Past this many entries the memory is cleared, as in `lib/rate-limit.ts`: forgetting costs one verify per key. */
export const LIMITED_KEYS_MAX_ENTRIES = 10_000;

/** Key hash → the time (ms since the epoch) its window frees. */
const limitedUntil = new Map<string, number>();

function hashOf(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/**
 * Remember that apps/auth answered "limited: rate" for `key`, for
 * `retryAfterMs` from `now`, held to `[LIMITED_KEY_MIN_HOLD_MS, LIMITED_KEY_MAX_HOLD_MS]`.
 */
export function rememberRateLimited(key: string, retryAfterMs: number, now: number = Date.now()): void {
  if (limitedUntil.size >= LIMITED_KEYS_MAX_ENTRIES) limitedUntil.clear();
  // A time that is not a number is held for the minimum: NaN would never expire.
  const stated = Number.isNaN(retryAfterMs) ? LIMITED_KEY_MIN_HOLD_MS : retryAfterMs;
  const hold = Math.min(Math.max(stated, LIMITED_KEY_MIN_HOLD_MS), LIMITED_KEY_MAX_HOLD_MS);
  limitedUntil.set(hashOf(key), now + hold);
}

/**
 * The milliseconds left (more than zero) before `key` may be verified again,
 * or null when nothing is remembered for it. An expired entry is dropped here.
 */
export function rateLimitedFor(key: string, now: number = Date.now()): number | null {
  const hash = hashOf(key);
  const until = limitedUntil.get(hash);
  if (until === undefined) return null;
  if (now >= until) {
    limitedUntil.delete(hash);
    return null;
  }
  return until - now;
}

/** Forget everything. Used in tests, so none inherits another's memory. */
export function resetLimitedKeys(): void {
  limitedUntil.clear();
}

/** The stored map keys (hashes). Used in tests. */
export function limitedKeyHashes(): string[] {
  return [...limitedUntil.keys()];
}
