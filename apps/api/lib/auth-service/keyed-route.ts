import type { NextRequest } from 'next/server';
import * as Sentry from '@sentry/nextjs';
import { parseClientId } from '@ansari/types/attribution';
import { CLIENT_HEADER } from '@/lib/attribution';
import { diagnostic } from '@/lib/report';
import { isServiceKeyShape } from './client';

/**
 * What the two keyed routes (`/v2/mcp-complete`, `/v1/chat/completions`) share
 * around the verify at apps/auth (#459): reading the bearer before it, and
 * attributing the request to the verified key's client after it.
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
 * How often a keyed route may report that a request's `X-Ansari-Client` header
 * disagrees with its key's client id (#441, spec §5; both routes since #459). A
 * harness with a stale header sends it on every request of a run, so one event
 * per request would be thousands; a key is reported at most once per `MISMATCH_WARNING_INTERVAL_MS`.
 *
 * In process, per instance, keyed by key id (never the key). The two routes share
 * the one map; a key belongs to one service, so neither can use up the other's warning.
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

/**
 * Who a verified key's request is attributed to: the key's client id, which
 * apps/auth returned and the verify client checked against the client-id rule.
 * The request never decides. `X-Ansari-Client` is parsed alone; one that is
 * malformed or names another client raises a mismatch warning carrying ids
 * only (never the raw value), at most once per key per 5 minutes, and is
 * otherwise ignored.
 */
export function keyAttribution(
  request: NextRequest,
  key: { clientId: string; keyId: string },
  route: string
): string {
  Sentry.setTag('client', key.clientId);
  const header = parseClientId(request.headers.get(CLIENT_HEADER), null);
  if (header.kind !== 'absent' && header.clientId !== key.clientId && shouldWarnMismatch(key.keyId)) {
    diagnostic(`${route} client mismatch`, 'warning', undefined, {
      client: key.clientId,
      header_client: header.clientId,
    });
  }
  return key.clientId;
}
