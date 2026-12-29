import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { API_CORS_HEADERS } from './cors-headers';
import { createRateLimiter, getClientIp } from './rate-limit';
import { logLine } from './report';

/**
 * The service-wide per-IP cap (#441, Amendment A3): the rules the middleware
 * (`src/middleware.ts`) applies to every `/api/*` request before any route
 * handler runs. It only counts. It never calls apps/auth and never verifies a
 * token.
 *
 * The first matching rule decides:
 *
 * - `OPTIONS` (any path): exempt; a preflight reaches no handler logic.
 * - anything under `/api/v1/` (`keyed`): per IP, whatever the bearer. The one
 *   route there, `/api/v1/chat/completions`, verifies a key at apps/auth, and
 *   this count runs before that call, so an unauthenticated flood reaches
 *   apps/auth at most `limit` times a minute per IP per instance. It is the
 *   ONLY bound on that, so the match fails toward `keyed`: it is made on the
 *   path decoded, lower-cased, with repeated slashes and dot segments
 *   resolved, and a path that cannot be decoded is `keyed` too. No spelling of
 *   the route can fall to the per-bearer rule below.
 * - `/api/health`, `/api/v2/users/refresh_token` (any method): exempt. A 429
 *   on the health check fails a deploy; the released mobile app signs out on
 *   any non-OK refresh, so that path is never answered 429 from here. Matched
 *   exactly: a variant spelling only loses the exemption.
 * - `/api/v2/mcp-complete` (any method): not counted. Its own 120 a minute per
 *   IP runs in the route, before its verify call, with its own bucket and body.
 * - any other request with a bearer (`token`): per IP and bearer. A server-side
 *   client that relays many users reaches `/api/v2/threads*` from one egress
 *   IP with each user's own JWT, so each user has their own bucket. The bearer
 *   is hashed, never verified.
 * - any other request (`anon`): per IP.
 *
 * The IP is the edge-stamped `X-Real-IP` only (`getClientIp`); a request with
 * none counts as 127.0.0.1, so all such requests share one bucket per rule.
 *
 * THREE STORES, one per rule, because a store is cleared whole above 10,000
 * keys and that forgives every counter in it. A token bucket's key holds a
 * hash of an unverified bearer, so one address can mint a new bucket with
 * every request: 10,000 made-up bearers clear token buckets only. `anon` keys
 * are edge-stamped IPs, which one caller cannot mint but real traffic grows
 * (every app launch makes a bearer-less call): 10,000 distinct addresses in a
 * window clear `anon` only. `keyed`, the bound on verify traffic, shares its
 * store with neither. None is the routes' store (`legacy:<route>|<ip>`,
 * mcp-complete's bare IP).
 */

export type IpRule = 'exempt' | 'keyed' | 'token' | 'anon';

const HEALTH_PATH = '/api/health';
const REFRESH_PATH = '/api/v2/users/refresh_token';
const MCP_COMPLETE_PATH = '/api/v2/mcp-complete';
/** Everything under this prefix is `keyed`. Its one route is `/api/v1/chat/completions`. */
const KEYED_PREFIX = '/api/v1';

const WINDOW_MS = 60_000;

/** The 429 `detail` outside `/api/v1/`: the legacy layer's own (`LEGACY_DETAIL.tooManyRequests`, pinned by a test). */
export const TOO_MANY_REQUESTS_DETAIL = 'Too many requests. Please try again later.';

const keyedLimiter = createRateLimiter();
const anonLimiter = createRateLimiter();
const tokenLimiter = createRateLimiter();

/** `/a/b/` and `/a/b` are one path. */
function normalized(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

/** The bearer's text when the request carries `Authorization: Bearer <something>`, else null. Never verified. */
function bearerText(request: NextRequest): string | null {
  const match = /^Bearer\s+(\S.*)$/i.exec(request.headers.get('authorization') ?? '');
  return match ? match[1] : null;
}

/**
 * True when `pathname`, in any spelling a router might accept, is under
 * KEYED_PREFIX. Decoded (a path that cannot be decoded counts as keyed),
 * lower-cased, repeated slashes collapsed, `.` and `..` segments resolved.
 * Deliberately wider than what Next.js routes: a spelling that is 404 anyway
 * costs one count in the keyed bucket, and none can escape it.
 */
export function isKeyedPath(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  const segments: string[] = [];
  for (const segment of decoded.toLowerCase().replace(/\\/g, '/').split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(segment);
  }
  const canonical = `/${segments.join('/')}`;
  return canonical === KEYED_PREFIX || canonical.startsWith(`${KEYED_PREFIX}/`);
}

/** Which rule a request falls under. */
export function ipRuleFor(request: NextRequest): IpRule {
  if (request.method === 'OPTIONS') return 'exempt';
  // Before the exemptions: nothing under the keyed prefix is ever exempt.
  if (isKeyedPath(request.nextUrl.pathname)) return 'keyed';
  const path = normalized(request.nextUrl.pathname);
  if (path === HEALTH_PATH || path === REFRESH_PATH || path === MCP_COMPLETE_PATH) return 'exempt';
  return bearerText(request) === null ? 'anon' : 'token';
}

export const keyedBucket = (ip: string) => `mw:keyed|${ip}`;
export const anonBucket = (ip: string) => `mw:anon|${ip}`;
export const tokenBucket = (ip: string, bearer: string) =>
  `mw:token|${ip}|${createHash('sha256').update(bearer).digest('hex')}`;

function tooManyRequests(request: NextRequest, retryAfter: number): NextResponse {
  const headers = new Headers({ 'Retry-After': String(Math.max(1, retryAfter)) });
  for (const { key, value } of API_CORS_HEADERS) headers.set(key, value);
  const body = isKeyedPath(request.nextUrl.pathname)
    ? {
        error: {
          message:
            'Rate limit reached for requests from this IP address. Retry after the time in the Retry-After header.',
          type: 'rate_limit_error',
          code: 'rate_limit_exceeded',
        },
      }
    : { detail: TOO_MANY_REQUESTS_DETAIL };
  return NextResponse.json(body, { status: 429, headers });
}

/**
 * Count `request` against its rule's bucket. Returns the 429 that ends it, or
 * null to go on to the route. `limit` is requests per minute.
 */
export function limitByIp(request: NextRequest, limit: number): NextResponse | null {
  const rule = ipRuleFor(request);
  if (rule === 'exempt') return null;
  const ip = getClientIp(request);
  const verdict =
    rule === 'keyed'
      ? keyedLimiter.check(keyedBucket(ip), limit, WINDOW_MS)
      : rule === 'anon'
        ? anonLimiter.check(anonBucket(ip), limit, WINDOW_MS)
        : tokenLimiter.check(tokenBucket(ip, bearerText(request)!), limit, WINDOW_MS);
  if (verdict.allowed) return null;
  logRefusal(rule, normalized(request.nextUrl.pathname));
  return tooManyRequests(request, verdict.retryAfter);
}

/** When each rule last logged a refusal. Three entries at most. */
const lastRefusalLog = new Map<IpRule, number>();
const REFUSAL_LOG_INTERVAL_MS = 60_000;

/**
 * One line per rule per minute: under a flood every request is a refusal, and
 * a line each would be the flood again in the logs. The line holds the rule
 * and the path of the first refusal in the interval; never an IP's bearer or
 * its hash.
 */
function logRefusal(rule: IpRule, path: string): void {
  const now = Date.now();
  const last = lastRefusalLog.get(rule);
  if (last !== undefined && now - last < REFUSAL_LOG_INTERVAL_MS) return;
  lastRefusalLog.set(rule, now);
  logLine('warn', '[ip-rate-limit] refused', { rule, path });
}

/** The count in a middleware bucket. Used in tests. */
export function ipRateLimitCount(bucket: string): number {
  if (bucket.startsWith('mw:token|')) return tokenLimiter.count(bucket);
  return bucket.startsWith('mw:keyed|') ? keyedLimiter.count(bucket) : anonLimiter.count(bucket);
}

/** Empty the three middleware stores. Used in tests. */
export function resetIpRateLimit(): void {
  keyedLimiter.reset();
  anonLimiter.reset();
  tokenLimiter.reset();
  lastRefusalLog.clear();
}
