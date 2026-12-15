import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { config as appConfig } from '@/lib/config';
import { limitByIp } from '@/lib/ip-rate-limit';
import { PLACES } from '@/lib/report/places';
import { withReportingSync } from '@/lib/report/route';

/**
 * The service-wide per-IP cap (#441, Amendment A3). Every `/api/*` request
 * passes here before its route handler: the rules, buckets and exemptions are
 * `lib/ip-rate-limit.ts`'s. The number is `API_IP_RATE_LIMIT_PER_MINUTE`.
 *
 * Node runtime: the limiter reads `node:net` and `node:crypto`, and its two
 * stores must live in one long-lived process.
 *
 * It is synchronous and stays so. An error that escapes it is reported at the
 * middleware's place and rethrown in its scrubbed form.
 */
export const middleware = withReportingSync(PLACES.middleware, function middleware(request: NextRequest): NextResponse {
  return limitByIp(request, appConfig.ipRateLimitPerMinute) ?? NextResponse.next();
});

export const config = {
  runtime: 'nodejs',
  matcher: '/api/:path*',
};
