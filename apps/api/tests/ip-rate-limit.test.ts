/**
 * The service-wide per-IP cap (#441, Amendment A3): the real middleware
 * (`src/middleware.ts`) over the real rules and stores
 * (`lib/ip-rate-limit.ts`), one describe per row of the amendment's table.
 * Nothing here is mocked. The production-shaped run (review document) shows
 * the same through a built server.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware, config as middlewareConfig } from '../src/middleware';
import {
  anonBucket,
  ipRateLimitCount,
  ipRuleFor,
  keyedBucket,
  resetIpRateLimit,
  tokenBucket,
  TOO_MANY_REQUESTS_DETAIL,
} from '@/lib/ip-rate-limit';
import { API_CORS_HEADERS } from '@/lib/cors-headers';
import { checkRateLimit, rateLimitCount, resetRateLimitStore } from '@/lib/rate-limit';
import { LEGACY_IP_LIMITS, legacyLimitKey, limitLegacyRoute } from '@/lib/auth-service/limits';
import { LEGACY_DETAIL } from '@/lib/auth-service/legacy';
import { envSchema, resetEnvCache } from '@/lib/config';

const IP = '203.0.113.7';
const OTHER_IP = '203.0.113.8';
const LIMIT = 5;

type Options = { method?: string; ip?: string | null; bearer?: string | null; headers?: Record<string, string> };

function request(path: string, { method = 'POST', ip = IP, bearer = null, headers = {} }: Options = {}): NextRequest {
  const all: Record<string, string> = { ...headers };
  if (ip !== null) all['x-real-ip'] = ip;
  if (bearer !== null) all.authorization = `Bearer ${bearer}`;
  return new NextRequest(`http://localhost${path}`, { method, headers: all });
}

/** True when the middleware let the request through to its route. */
const passed = (response: Response) => response.status === 200 && response.headers.get('x-middleware-next') === '1';

/** Send `n` requests; returns how many passed. */
function send(n: number, path: string, options: Options = {}): number {
  let through = 0;
  for (let i = 0; i < n; i += 1) if (passed(middleware(request(path, options)))) through += 1;
  return through;
}

function setLimit(value: string | undefined): void {
  if (value === undefined) delete process.env.API_IP_RATE_LIMIT_PER_MINUTE;
  else process.env.API_IP_RATE_LIMIT_PER_MINUTE = value;
  resetEnvCache();
}

beforeEach(() => {
  resetIpRateLimit();
  resetRateLimitStore();
  setLimit(String(LIMIT));
});

afterEach(() => {
  setLimit(undefined);
});

const OPENAI_429 = {
  error: {
    message: 'Rate limit reached for requests from this IP address. Retry after the time in the Retry-After header.',
    type: 'rate_limit_error',
    code: 'rate_limit_exceeded',
  },
};

async function expect429(response: Response, body: unknown) {
  expect(response.status).toBe(429);
  expect(await response.json()).toStrictEqual(body);
  const retryAfter = Number(response.headers.get('Retry-After'));
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThanOrEqual(1);
  expect(retryAfter).toBeLessThanOrEqual(60);
  // A browser reports a response without these as a network failure, not a 429.
  for (const { key, value } of API_CORS_HEADERS) expect(response.headers.get(key)).toBe(value);
}

describe('where it runs', () => {
  it('on every /api/* path, in the Node runtime', () => {
    expect(middlewareConfig).toEqual({ runtime: 'nodejs', matcher: '/api/:path*' });
  });

  it('the CORS headers are the three next.config.ts sends', () => {
    expect(API_CORS_HEADERS.map((h) => h.key)).toEqual([
      'Access-Control-Allow-Origin',
      'Access-Control-Allow-Methods',
      'Access-Control-Allow-Headers',
    ]);
    expect(API_CORS_HEADERS[0].value).toBe('*');
  });
});

describe('the number (API_IP_RATE_LIMIT_PER_MINUTE)', () => {
  it('absent → 600: the 600th request passes and the 601st is refused', () => {
    setLimit(undefined);
    expect(send(600, '/api/v2/share/abc')).toBe(600);
    expect(middleware(request('/api/v2/share/abc')).status).toBe(429);
  });

  it('set → that number', () => {
    setLimit('3');
    expect(send(10, '/api/v2/share/abc')).toBe(3);
  });

  it.each([['0'], ['-1'], ['1.5'], ['abc'], ['100001'], ['']])('%j is refused by the config schema, so the server does not boot on it', (value) => {
    const parsed = envSchema.safeParse({ ...process.env, API_IP_RATE_LIMIT_PER_MINUTE: value });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(JSON.stringify(parsed.error.issues)).toContain('API_IP_RATE_LIMIT_PER_MINUTE');
  });

  it.each([['1', 1], ['600', 600], ['100000', 100000]])('%j is accepted', (value, expected) => {
    const parsed = envSchema.safeParse({ ...process.env, API_IP_RATE_LIMIT_PER_MINUTE: value });
    expect(parsed.success && parsed.data.API_IP_RATE_LIMIT_PER_MINUTE).toBe(expected);
  });
});

describe('exempt: never counted, never 429', () => {
  it.each([
    ['OPTIONS to a keyed path', '/api/v1/chat/completions', { method: 'OPTIONS' }],
    ['OPTIONS to an anonymous path', '/api/v2/users/login', { method: 'OPTIONS' }],
    ['OPTIONS with a bearer', '/api/v2/threads', { method: 'OPTIONS', bearer: 'some.jwt.value' }],
    ['GET /api/health', '/api/health', { method: 'GET' }],
    ['GET /api/health/', '/api/health/', { method: 'GET' }],
    ['POST /api/v2/users/refresh_token', '/api/v2/users/refresh_token', {}],
    ['POST /api/v2/users/refresh_token with a bearer', '/api/v2/users/refresh_token', { bearer: 'a-session-token' }],
    ['POST /api/v2/mcp-complete', '/api/v2/mcp-complete', {}],
    ['POST /api/v2/mcp-complete with a key', '/api/v2/mcp-complete', { bearer: 'ansari_mcp_development_x' }],
  ] as [string, string, Options][])('%s: 100 times the cap all pass, and no bucket moves', (_name, path, options) => {
    expect(ipRuleFor(request(path, options))).toBe('exempt');
    expect(send(LIMIT * 100, path, options)).toBe(LIMIT * 100);
    expect(ipRateLimitCount(keyedBucket(IP))).toBe(0);
    expect(ipRateLimitCount(anonBucket(IP))).toBe(0);
    if (options.bearer) expect(ipRateLimitCount(tokenBucket(IP, options.bearer))).toBe(0);
    expect(rateLimitCount(IP)).toBe(0);
  });

  it('near-misses of the exempt paths are counted', () => {
    for (const path of ['/api/healthz', '/api/health/deep', '/api/v2/users/refresh_tokens', '/api/v2/mcp-complete/x', '/api/v2/mcp-completes']) {
      expect([path, ipRuleFor(request(path))]).toEqual([path, 'anon']);
    }
  });

  it("mcp-complete keeps its own limit, in its own bucket: the middleware moves neither, and a spent middleware budget does not touch it", () => {
    // The route's own check, as the route makes it: 120 a minute on the bare IP.
    for (let i = 0; i < 119; i += 1) expect(checkRateLimit(IP, 120).allowed).toBe(true);
    send(LIMIT * 10, '/api/v2/mcp-complete');
    send(LIMIT * 10, '/api/v2/share/abc');
    send(LIMIT * 10, '/api/v1/chat/completions');
    expect(rateLimitCount(IP)).toBe(119);
    expect(checkRateLimit(IP, 120).allowed).toBe(true);
    expect(checkRateLimit(IP, 120).allowed).toBe(false);
  });
});

describe('keyed (/api/v1/chat/completions): per IP, whatever the bearer', () => {
  const PATH = '/api/v1/chat/completions';

  it('the cap counts keyless, garbage-key and real-shaped-key requests in one bucket, and answers in the OpenAI shape', async () => {
    expect(passed(middleware(request(PATH)))).toBe(true);
    expect(passed(middleware(request(PATH, { bearer: 'garbage-1' })))).toBe(true);
    expect(passed(middleware(request(PATH, { bearer: 'garbage-2' })))).toBe(true);
    expect(passed(middleware(request(PATH, { bearer: `ansari_api_development_${'q'.repeat(64)}` })))).toBe(true);
    expect(passed(middleware(request(PATH, { method: 'GET' })))).toBe(true);
    expect(ipRateLimitCount(keyedBucket(IP))).toBe(LIMIT);
    // Over the cap: a new garbage key cannot buy a new bucket.
    await expect429(middleware(request(PATH, { bearer: 'garbage-3' })), OPENAI_429);
    await expect429(middleware(request(PATH)), OPENAI_429);
    // Another IP is unaffected.
    expect(passed(middleware(request(PATH, { ip: OTHER_IP })))).toBe(true);
  });

  it('a trailing slash is the same path', () => {
    expect(send(LIMIT, PATH)).toBe(LIMIT);
    expect(middleware(request(`${PATH}/`)).status).toBe(429);
  });

  it('at the default, twice an api key\'s initial window (300) passes from one IP', () => {
    setLimit(undefined);
    expect(send(600, PATH, { bearer: 'one-key' })).toBe(600);
  });

  it('its count is its own: an anonymous flood and a token flood from the same IP leave it untouched', () => {
    send(LIMIT * 3, '/api/v2/share/abc');
    send(LIMIT * 3, '/api/v2/threads', { bearer: 'a.jwt' });
    expect(ipRateLimitCount(keyedBucket(IP))).toBe(0);
    expect(send(LIMIT, PATH)).toBe(LIMIT);
  });
});

describe('token (any other request with a bearer): per IP and bearer', () => {
  const PATH = '/api/v2/threads/3f1f3e0e-0000-4000-8000-000000000000/chat';

  it('a WhatsApp-sized burst: 200 users behind one address, each at the cap, and nobody is refused', () => {
    for (let user = 0; user < 200; user += 1) {
      expect(send(LIMIT, PATH, { bearer: `jwt-of-user-${user}` })).toBe(LIMIT);
    }
    // 1,000 requests from one IP in one window, where the per-IP rules would have stopped at 5.
    expect(ipRateLimitCount(anonBucket(IP))).toBe(0);
    expect(ipRateLimitCount(keyedBucket(IP))).toBe(0);
  });

  it('one bearer over the cap is refused alone, with { detail }; the same bearer from another IP is its own bucket', async () => {
    expect(send(LIMIT, PATH, { bearer: 'jwt-a' })).toBe(LIMIT);
    await expect429(middleware(request(PATH, { bearer: 'jwt-a' })), { detail: TOO_MANY_REQUESTS_DETAIL });
    expect(passed(middleware(request(PATH, { bearer: 'jwt-b' })))).toBe(true);
    expect(passed(middleware(request(PATH, { bearer: 'jwt-a', ip: OTHER_IP })))).toBe(true);
  });

  it('the bucket key holds a hash, never the bearer', () => {
    const bucket = tokenBucket(IP, 'a-secret-bearer');
    expect(bucket).toMatch(/^mw:token\|203\.0\.113\.7\|[0-9a-f]{64}$/);
    expect(bucket).not.toContain('a-secret-bearer');
  });

  it('`bearer` in any case with a token is the token rule; anything else is anonymous', () => {
    const rule = (authorization: string) => ipRuleFor(request('/api/v2/threads', { headers: { authorization } }));
    expect(rule('Bearer abc')).toBe('token');
    expect(rule('bearer abc')).toBe('token');
    expect(rule('Bearer')).toBe('anon');
    expect(rule('Bearer ')).toBe('anon');
    expect(rule('Basic abc')).toBe('anon');
    expect(rule('abc')).toBe('anon');
  });

  it('a sign-in request carrying a bearer is counted here, and LEGACY_IP_LIMITS still answers first in the route', () => {
    const login = () => request('/api/v2/users/login', { bearer: 'anything' });
    expect(ipRuleFor(login())).toBe('token');
    let routeRefusedAt = 0;
    for (let i = 1; i <= LIMIT; i += 1) {
      expect(passed(middleware(login()))).toBe(true);
      if (limitLegacyRoute(login(), 'login') !== null && routeRefusedAt === 0) routeRefusedAt = i;
    }
    expect(LEGACY_IP_LIMITS.login.max).toBe(5);
    expect(routeRefusedAt).toBe(0);
    // The 6th: the route's own rule refuses, whatever the middleware counted.
    expect(limitLegacyRoute(login(), 'login')?.status).toBe(429);
  });
});

describe('anon (any other request without a bearer): per IP', () => {
  it('share reads, app-check and the diag route share one bucket per IP, answered { detail }', async () => {
    expect(passed(middleware(request('/api/v2/share/abc', { method: 'GET' })))).toBe(true);
    expect(passed(middleware(request('/api/v2/app-check', { method: 'GET' })))).toBe(true);
    expect(passed(middleware(request('/api/v2/_diag/client-ip', { method: 'GET' })))).toBe(true);
    expect(send(LIMIT - 3, '/api/v2/feedback')).toBe(LIMIT - 3);
    expect(ipRateLimitCount(anonBucket(IP))).toBe(LIMIT);
    await expect429(middleware(request('/api/v2/share/abc', { method: 'GET' })), { detail: TOO_MANY_REQUESTS_DETAIL });
    expect(passed(middleware(request('/api/v2/share/abc', { method: 'GET', ip: OTHER_IP })))).toBe(true);
  });

  it('the body outside /api/v1 is the legacy layer\'s own 429 body', async () => {
    expect(TOO_MANY_REQUESTS_DETAIL).toBe(LEGACY_DETAIL.tooManyRequests);
    send(LIMIT, '/api/v2/users/login');
    await expect429(middleware(request('/api/v2/users/login')), { detail: LEGACY_DETAIL.tooManyRequests });
    await expect429(middleware(request('/api/v2/request_password_reset')), { detail: LEGACY_DETAIL.tooManyRequests });
  });

  it('the sign-in limits are not consumed, not changed, and still answer first', () => {
    setLimit(undefined);
    const login = () => request('/api/v2/users/login');
    // What a client sees: the middleware, then the route's own rule.
    const outcomes: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      if (!passed(middleware(login()))) outcomes.push('middleware');
      else outcomes.push(limitLegacyRoute(login(), 'login') === null ? 'served' : 'route');
    }
    expect(outcomes).toEqual(['served', 'served', 'served', 'served', 'served', 'route', 'route', 'route']);
    expect(LEGACY_IP_LIMITS).toEqual({
      login: { max: 5, windowMs: 60_000 },
      register: { max: 3, windowMs: 60_000 },
      request_password_reset: { max: 5, windowMs: 15 * 60_000 },
      reset_password: { max: 5, windowMs: 15 * 60_000 },
    });
    // The route's bucket holds the route's count only; the middleware's holds its own.
    expect(rateLimitCount(legacyLimitKey('login', IP))).toBe(5);
    expect(ipRateLimitCount(anonBucket(IP))).toBe(8);
  });
});

describe('the client IP', () => {
  it('X-Forwarded-For is never read: rotating it buys nothing, and it cannot frame another address', () => {
    for (let i = 0; i < LIMIT; i += 1) {
      expect(passed(middleware(request('/api/v2/share/abc', { headers: { 'x-forwarded-for': `198.51.100.${i}` } })))).toBe(true);
    }
    expect(middleware(request('/api/v2/share/abc', { headers: { 'x-forwarded-for': '198.51.100.99' } })).status).toBe(429);
    expect(ipRateLimitCount(anonBucket('198.51.100.99'))).toBe(0);
    expect(passed(middleware(request('/api/v2/share/abc', { ip: OTHER_IP, headers: { 'x-forwarded-for': IP } })))).toBe(true);
  });

  it('with no X-Real-IP, requests share 127.0.0.1 on the anon and keyed rules, and stay per bearer on the token rule', () => {
    expect(send(LIMIT, '/api/v2/share/abc', { ip: null })).toBe(LIMIT);
    expect(middleware(request('/api/v2/share/abc', { ip: null })).status).toBe(429);
    expect(ipRateLimitCount(anonBucket('127.0.0.1'))).toBe(LIMIT);

    expect(send(LIMIT, '/api/v1/chat/completions', { ip: null, bearer: 'k1' })).toBe(LIMIT);
    expect(middleware(request('/api/v1/chat/completions', { ip: null, bearer: 'k2' })).status).toBe(429);
    expect(ipRateLimitCount(keyedBucket('127.0.0.1'))).toBe(LIMIT);

    expect(send(LIMIT, '/api/v2/threads', { ip: null, bearer: 'user-1' })).toBe(LIMIT);
    expect(send(LIMIT, '/api/v2/threads', { ip: null, bearer: 'user-2' })).toBe(LIMIT);
    expect(middleware(request('/api/v2/threads', { ip: null, bearer: 'user-1' })).status).toBe(429);
  });

  it('a malformed X-Real-IP is no IP: it falls in the 127.0.0.1 bucket, never a bucket of its own', () => {
    for (const ip of ['not-an-ip', '203.0.113.7, 198.51.100.1', 'fe80::1%eth0', '']) {
      middleware(request('/api/v2/share/abc', { ip }));
    }
    expect(ipRateLimitCount(anonBucket('127.0.0.1'))).toBe(4);
  });
});

describe('two stores: made-up bearers cannot clear a per-IP count', () => {
  it('10,001 distinct bearers from one address leave its keyed, anon and legacy:login counts unchanged', () => {
    setLimit(undefined);
    send(7, '/api/v1/chat/completions');
    send(9, '/api/v2/share/abc');
    for (let i = 0; i < 4; i += 1) limitLegacyRoute(request('/api/v2/users/login'), 'login');
    checkRateLimit(IP, 120);
    const before = () => ({
      keyed: ipRateLimitCount(keyedBucket(IP)),
      anon: ipRateLimitCount(anonBucket(IP)),
      login: rateLimitCount(legacyLimitKey('login', IP)),
      mcp: rateLimitCount(IP),
    });
    expect(before()).toEqual({ keyed: 7, anon: 9, login: 4, mcp: 1 });

    const first = 'made-up-0';
    for (let i = 0; i < 10_001; i += 1) expect(passed(middleware(request('/api/v2/threads', { bearer: `made-up-${i}` })))).toBe(true);
    // The token store did overflow and clear (which forgives, never refuses)...
    expect(passed(middleware(request('/api/v2/threads', { bearer: 'made-up-10001' })))).toBe(true);
    expect(ipRateLimitCount(tokenBucket(IP, first))).toBe(0);
    // ...and nothing else moved.
    expect(before()).toEqual({ keyed: 7, anon: 9, login: 4, mcp: 1 });
    // The sign-in limit still refuses on its 6th.
    expect(limitLegacyRoute(request('/api/v2/users/login'), 'login')).toBeNull();
    expect(limitLegacyRoute(request('/api/v2/users/login'), 'login')?.status).toBe(429);
  });

  it('no middleware bucket can equal a route bucket', () => {
    for (const bucket of [keyedBucket(IP), anonBucket(IP), tokenBucket(IP, 'x')]) {
      expect(bucket.startsWith('mw:')).toBe(true);
      expect(bucket).not.toBe(IP);
      expect(bucket.startsWith('legacy:')).toBe(false);
    }
  });
});
