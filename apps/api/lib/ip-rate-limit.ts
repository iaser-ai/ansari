import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { API_CORS_HEADERS } from './cors-headers';
import { createRateLimiter, getClientIp } from './rate-limit';

/**
 * The service-wide per-IP cap (#441, Amendment A3): the rules the middleware
 * (`src/middleware.ts`) applies to every `/api/*` request before any route
 * handler runs. It only counts. It never calls apps/auth and never verifies a
 * token.
 *
 * The first matching rule decides:
 *
 * - `OPTIONS`, `GET /api/health`, `/api/v2/users/refresh_token`: exempt. A
 *   429 on the health check fails a deploy; the released mobile app signs out
 *   on any non-OK refresh, so that path is never answered 429 from here.
 * - `/api/v2/mcp-complete`: not counted. Its own 120 a minute per IP runs in
 *   the route, before its verify call, with its own bucket and body.
 * - `/api/v1/chat/completions` (`keyed`): per IP, whatever the bearer. The
 *   count runs before the route's verify call, so an unauthenticated flood
 *   reaches apps/auth at most `limit` times a minute per IP per instance.
 * - any other request with a bearer (`token`): per IP and bearer. A server-side
 *   client that relays many users reaches `/api/v2/threads*` from one egress
 *   IP with each user's own JWT, so each user has their own bucket. The bearer
 *   is hashed, never verified.
 * - any other request (`anon`): per IP.
 *
 * The IP is the edge-stamped `X-Real-IP` only (`getClientIp`); a request with
 * none counts as 127.0.0.1, so all such requests share one bucket per rule.
 *
 * TWO STORES. A token bucket's key holds a hash of an unverified bearer, so
 * one address can mint a new bucket with every request, and a store is cleared
 * whole above 10,000 keys. Token buckets therefore have a store to themselves:
 * 10,000 made-up bearers clear token buckets only, never a `keyed` or `anon`
 * count, whose store holds nothing but edge-stamped IPs. Neither is the
 * routes' store (`legacy:<route>|<ip>`, mcp-complete's bare IP).
 */

export type IpRule = 'exempt' | 'keyed' | 'token' | 'anon';

const HEALTH_PATH = '/api/health';
const REFRESH_PATH = '/api/v2/users/refresh_token';
const MCP_COMPLETE_PATH = '/api/v2/mcp-complete';
const KEYED_PATHS = ['/api/v1/chat/completions'] as const;

const WINDOW_MS = 60_000;

/** The 429 `detail` outside `/api/v1/`: the legacy layer's own (`LEGACY_DETAIL.tooManyRequests`, pinned by a test). */
export const TOO_MANY_REQUESTS_DETAIL = 'Too many requests. Please try again later.';

const ipLimiter = createRateLimiter();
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

/** Which rule a request falls under. */
export function ipRuleFor(request: NextRequest): IpRule {
  const path = normalized(request.nextUrl.pathname);
  if (request.method === 'OPTIONS') return 'exempt';
  if (path === HEALTH_PATH || path === REFRESH_PATH || path === MCP_COMPLETE_PATH) return 'exempt';
  if ((KEYED_PATHS as readonly string[]).includes(path)) return 'keyed';
  return bearerText(request) === null ? 'anon' : 'token';
}

export const keyedBucket = (ip: string) => `mw:keyed|${ip}`;
export const anonBucket = (ip: string) => `mw:anon|${ip}`;
export const tokenBucket = (ip: string, bearer: string) =>
  `mw:token|${ip}|${createHash('sha256').update(bearer).digest('hex')}`;

function tooManyRequests(request: NextRequest, retryAfter: number): NextResponse {
  const headers = new Headers({ 'Retry-After': String(Math.max(1, retryAfter)) });
  for (const { key, value } of API_CORS_HEADERS) headers.set(key, value);
  const body = normalized(request.nextUrl.pathname).startsWith('/api/v1/')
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
      ? ipLimiter.check(keyedBucket(ip), limit, WINDOW_MS)
      : rule === 'anon'
        ? ipLimiter.check(anonBucket(ip), limit, WINDOW_MS)
        : tokenLimiter.check(tokenBucket(ip, bearerText(request)!), limit, WINDOW_MS);
  return verdict.allowed ? null : tooManyRequests(request, verdict.retryAfter);
}

/** The count in a middleware bucket. Used in tests. */
export function ipRateLimitCount(bucket: string): number {
  return bucket.startsWith('mw:token|') ? tokenLimiter.count(bucket) : ipLimiter.count(bucket);
}

/** Empty both middleware stores. Used in tests. */
export function resetIpRateLimit(): void {
  ipLimiter.reset();
  tokenLimiter.reset();
}
