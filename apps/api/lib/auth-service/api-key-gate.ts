import type { NextRequest } from 'next/server';
import * as Sentry from '@sentry/nextjs';
import { parseClientId } from '@ansari/types/attribution';
import { CLIENT_HEADER } from '@/lib/attribution';
import { config } from '@/lib/config';
import { diagnostic, logLine } from '@/lib/report';
import type { Failure } from '@/lib/report/answers';
import { KEY_VERIFY_UNAVAILABLE } from '@/lib/report/places';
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
 *   server, or the check failed in any other way. The verdict carries what
 *   failed, for the route to report with its 503: the gate itself reports
 *   nothing, so the failure is one log line and one event, not two.
 */
export type ApiKeyVerdict = 'valid' | 'missing' | 'refused' | 'limited' | 'unverified';

/** A verified key: the client it was issued to, and its id (never the key). */
export type ApiKey = { clientId: string; keyId: string };

export type ApiKeyCheck =
  | { verdict: 'valid'; key: ApiKey }
  | { verdict: 'missing' | 'refused' }
  | { verdict: 'unverified'; failure: Failure }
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
    // Nothing here may carry the caller's key. An outage is a named condition
    // with apps/auth's status; any other error is handed over whole, and the
    // reporter keeps its name, code and call sites only.
    if (error instanceof AuthServiceUnavailableError) {
      return {
        verdict: 'unverified',
        failure: {
          condition: KEY_VERIFY_UNAVAILABLE,
          logAs: `[api-key] ${route} key verify unavailable`,
          fields: { status: error.status },
        },
      };
    }
    return {
      verdict: 'unverified',
      failure: {
        error,
        logAs: authServiceConfigured()
          ? `[api-key] ${route} key check failed`
          : `[api-key] ${route} key check failed: apps/auth is not configured (AUTH_URL and its companions)`,
      },
    };
  }
}

/**
 * Check the request's API key and record the verdict (a log line and the
 * `api_key_verdict` Sentry tag, with the key id when valid; never the key).
 * It fails closed: nothing but a valid verdict from apps/auth is `valid`, and
 * any failure of the check itself (apps/auth not configured on this server
 * included) is `unverified`, never a throw. `route` names the caller in the
 * log lines. An `unverified` verdict is not reported here: the route reports
 * its `failure` when it answers.
 */
export async function checkApiKey(request: NextRequest, route: string): Promise<ApiKeyCheck> {
  const check = await verdictFor(request, route);
  Sentry.setTag('api_key_verdict', check.verdict);
  logLine(
    'log',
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
    diagnostic(`${route} client mismatch`, 'warning', undefined, {
      client: key.clientId,
      header_client: header.clientId,
    });
  }
  return key.clientId;
}
