import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { config as appConfig } from '@/lib/config';
import { limitByIp } from '@/lib/ip-rate-limit';

/**
 * The service-wide per-IP cap (#441, Amendment A3). Every `/api/*` request
 * passes here before its route handler: the rules, buckets and exemptions are
 * `lib/ip-rate-limit.ts`'s. The number is `API_IP_RATE_LIMIT_PER_MINUTE`.
 *
 * Node runtime: the limiter reads `node:net` and `node:crypto`, and its two
 * stores must live in one long-lived process.
 */
export function middleware(request: NextRequest): NextResponse {
  return limitByIp(request, appConfig.ipRateLimitPerMinute) ?? NextResponse.next();
}

export const config = {
  runtime: 'nodejs',
  matcher: '/api/:path*',
};
