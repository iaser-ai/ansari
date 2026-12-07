import type { NextRequest } from 'next/server';
import * as Sentry from '@sentry/nextjs';
import { parseClientId } from '@ansari/types/attribution';
import { CLIENT_HEADER } from '@/lib/attribution';
import { config } from '@/lib/config';
import { AuthServiceUnavailableError, verifyServiceKey } from './client';
import { bearerOf, rateLimitedFor, rememberRateLimited } from './limited-keys';
import { shouldWarnMismatch } from './mismatch-warnings';

/**
 * The API-key gate (#441, Amendment A): any route that is reached with an
 * `api` service key runs this before it reads its body. The key is issued by
 * apps/auth's service-keys script, one per client, and verified at apps/auth
 * on every request; nothing here knows which clients exist. What the route
 * does with a verdict (its error shape) is the route's own.
 *
 * - `valid`: apps/auth confirmed a live `api` key holding `api: complete`;
 * - `missing`: no `Authorization: Bearer <token>`, or a malformed one (no call made);
 * - `refused`: apps/auth answered `{ valid: false }`;
 * - `limited`: the key is at its rate-limit window (told by apps/auth, or
 *   remembered from its last answer with no call made) or its daily budget;
 * - `unverified`: apps/auth gave no usable answer, is not configured on this
 *   server, or the check failed in any other way.
 */
export type ApiKeyVerdict = 'valid' | 'missing' | 'refused' | 'limited' | 'unverified';

/** A verified key: the client it was issued to, and its id (never the key). */
export type ApiKey = { clientId: string; keyId: string };

export type ApiKeyCheck =
  | { verdict: 'valid'; key: ApiKey }
  | { verdict: 'missing' | 'refused' | 'unverified' }
  | { verdict: 'limited'; limit: 'rate'; retryAfterMs: number }
  | { verdict: 'limited'; limit: 'budget' };

/** Whether this server has apps/auth's coordinates (`AUTH_URL` and its companions). */
function authServiceConfigured(): boolean {
  try {
    void config.authService;
    return true;
  } catch {
    return false;
  }
}

/**
 * The check itself: bearer, then the memory of a rate-limit answer, then
 * apps/auth. A rate-limit answer is remembered before it is returned, and while
 * it is remembered the key is refused here with no call to apps/auth: there,
 * each refused verify spends one unit of the key's daily budget.
 */
async function verdictFor(request: NextRequest, route: string): Promise<ApiKeyCheck> {
  const token = bearerOf(request);
  if (token === null) return { verdict: 'missing' };

  try {
    const rememberedMs = rateLimitedFor(token);
    if (rememberedMs !== null) return { verdict: 'limited', limit: 'rate', retryAfterMs: rememberedMs };

    const result = await verifyServiceKey('api', token);
    if (result.valid) return { verdict: 'valid', key: { clientId: result.clientId, keyId: result.keyId } };
    if (!('limited' in result)) return { verdict: 'refused' };
    if (result.limited === 'budget') return { verdict: 'limited', limit: 'budget' };
    rememberRateLimited(token, result.retryAfterMs);
    return { verdict: 'limited', limit: 'rate', retryAfterMs: result.retryAfterMs };
  } catch (error) {
    if (error instanceof AuthServiceUnavailableError) {
      console.warn(`[api-key] ${route} key verify unavailable`, { status: error.status });
    } else {
      // Only the error's name on the log line: nothing there may carry the caller's key.
      console.error(
        authServiceConfigured()
          ? `[api-key] ${route} key check failed`
          : `[api-key] ${route} key check failed: apps/auth is not configured (AUTH_URL and its companions)`,
        { name: error instanceof Error ? error.name : typeof error }
      );
      Sentry.captureException(error);
    }
    return { verdict: 'unverified' };
  }
}

/**
 * Check the request's API key and record the verdict (a log line and the
 * `api_key_verdict` Sentry tag, with the key id when valid; never the key).
 * It fails closed: nothing but a valid verdict from apps/auth is `valid`, and
 * any failure of the check itself (apps/auth not configured on this server
 * included) is `unverified`, never a throw. `route` names the caller in the
 * log lines.
 */
export async function checkApiKey(request: NextRequest, route: string): Promise<ApiKeyCheck> {
  const check = await verdictFor(request, route);
  Sentry.setTag('api_key_verdict', check.verdict);
  console.log(
    `[api-key] ${route} key verdict`,
    check.verdict === 'valid' ? { verdict: check.verdict, keyId: check.key.keyId } : { verdict: check.verdict }
  );
  return check;
}

/**
 * Who a verified key's request is attributed to: the key's client id, which
 * apps/auth returned and the verify client checked against the client-id rule.
 * The request never decides. `X-Ansari-Client` is parsed alone; one that is
 * malformed or names another client raises a mismatch warning carrying ids
 * only (never the raw value), at most once per key per 5 minutes, and is
 * otherwise ignored.
 */
export function apiKeyClient(request: NextRequest, key: ApiKey, route: string): string {
  Sentry.setTag('client', key.clientId);
  const header = parseClientId(request.headers.get(CLIENT_HEADER), null);
  if (header.kind !== 'absent' && header.clientId !== key.clientId && shouldWarnMismatch(key.keyId)) {
    Sentry.captureMessage(`${route} client mismatch`, {
      level: 'warning',
      tags: { client: key.clientId, header_client: header.clientId },
    });
  }
  return key.clientId;
}
