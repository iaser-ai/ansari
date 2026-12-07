import { isIP } from 'node:net';
import { NextRequest } from 'next/server';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const MAX_STORE_SIZE = 10_000;

export type RateLimitVerdict = { allowed: boolean; retryAfter: number };

/** A fixed-window counter over its own store. */
export interface RateLimiter {
  /** Count one request against `key`; `retryAfter` is whole seconds until the window resets. */
  check(key: string, limit?: number, windowMs?: number): RateLimitVerdict;
  /** The requests counted for `key` in its current window (0 when none or expired). Counts nothing. */
  count(key: string): number;
  /** Empty the store. Used in tests. */
  reset(): void;
}

/**
 * A limiter with a store of its own. A store is cleared whole above
 * MAX_STORE_SIZE keys (to bound memory under key rotation), which forgives
 * every counter in it: so counters whose keys a caller can mint freely must
 * never share a store with counters that must hold (#441, Amendment A3).
 */
export function createRateLimiter(): RateLimiter {
  const store = new Map<string, RateLimitEntry>();
  return {
    check(key, limit = 30, windowMs = 60_000) {
      const now = Date.now();

      // Prevent unbounded memory growth from key rotation attacks
      if (store.size > MAX_STORE_SIZE) {
        store.clear();
      }

      const entry = store.get(key);

      // No entry or expired window — start fresh
      if (!entry || now >= entry.resetAt) {
        store.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, retryAfter: 0 };
      }

      // Within window — check count
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);

      if (entry.count >= limit) {
        return { allowed: false, retryAfter };
      }

      entry.count++;
      return { allowed: true, retryAfter: 0 };
    },
    count(key) {
      const entry = store.get(key);
      return entry && Date.now() < entry.resetAt ? entry.count : 0;
    },
    reset() {
      store.clear();
    },
  };
}

/** The routes' store: `mcp-complete`'s per-IP counter and the `/v2/users` layer's (`legacy:<route>|<ip>`). */
const routeLimiter = createRateLimiter();

/**
 * The client IP Railway's edge stamped in `X-Real-IP`, or null when there is
 * no single valid address there (spec 300, Client IP). `X-Forwarded-For` is
 * never read: the edge does not sanitize a caller's own entries, so its first
 * entry is whatever the caller chose.
 */
export function getRealIp(request: NextRequest): string | null {
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (!realIp || realIp.includes('%') || !isIP(realIp)) return null;
  return realIp;
}

/**
 * The rate-limit key for a request: its `X-Real-IP`, or 127.0.0.1 when there
 * is none (local development). Exact addresses, with no IPv6 /64 grouping
 * (spec 300 N-2, decided no).
 */
export function getClientIp(request: NextRequest): string {
  return getRealIp(request) ?? '127.0.0.1';
}

/**
 * Check if a request from the given IP is allowed under the rate limit, in the
 * routes' store.
 *
 * Uses a fixed-window counter. Returns whether the request is allowed
 * and how many seconds until the window resets.
 */
export function checkRateLimit(ip: string, limit: number = 30, windowMs: number = 60_000): RateLimitVerdict {
  return routeLimiter.check(ip, limit, windowMs);
}

/** The requests counted for `key` in the routes' store. Used in tests. */
export function rateLimitCount(key: string): number {
  return routeLimiter.count(key);
}

/**
 * Reset the routes' rate limit store. Used in tests.
 */
export function resetRateLimitStore(): void {
  routeLimiter.reset();
}
