import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { SERVICE_KEY_MAX_LENGTH } from '@/lib/auth-service/client';
import {
  bearerOf,
  LIMITED_KEY_MAX_HOLD_MS,
  LIMITED_KEY_MIN_HOLD_MS,
  LIMITED_KEYS_MAX_ENTRIES,
  limitedKeyHashes,
  rateLimitedFor,
  rememberRateLimited,
  resetLimitedKeys,
} from '@/lib/auth-service/limited-keys';
import { serviceUsers } from '../../../../packages/auth/src';

/**
 * The memory of a rate-limit answer (spec 441 §2) under an explicit clock, and
 * the bearer rule the two keyed routes share.
 */

const KEY = `ansari_api_staging_${'aB'.repeat(32)}`;
const OTHER_KEY = `ansari_api_staging_${'cD'.repeat(32)}`;
const T0 = 1_800_000_000_000;

beforeEach(() => {
  resetLimitedKeys();
});

describe('the rate-limit answer memory', () => {
  it('nothing is remembered for a key never seen', () => {
    expect(rateLimitedFor(KEY, T0)).toBeNull();
  });

  it('a key is remembered for the stated time, with the time left, and gone after it', () => {
    rememberRateLimited(KEY, 30_000, T0);
    expect(rateLimitedFor(KEY, T0)).toBe(30_000);
    expect(rateLimitedFor(KEY, T0 + 12_345)).toBe(17_655);
    expect(rateLimitedFor(KEY, T0 + 29_999)).toBe(1);
    expect(rateLimitedFor(KEY, T0 + 30_000)).toBeNull();
    expect(rateLimitedFor(KEY, T0 + 30_001)).toBeNull();
  });

  it.each([0, 1, 999])('a stated time of %i ms is held for one second', (ms) => {
    expect(LIMITED_KEY_MIN_HOLD_MS).toBe(1_000);
    rememberRateLimited(KEY, ms, T0);
    expect(rateLimitedFor(KEY, T0)).toBe(1_000);
    expect(rateLimitedFor(KEY, T0 + 999)).toBe(1);
    expect(rateLimitedFor(KEY, T0 + 1_000)).toBeNull();
  });

  it('the longest hold is the longest rate-limit window any verified service allows', () => {
    const windows = Object.values(serviceUsers.SERVICES)
      .filter((entry) => entry.verify !== null)
      .map((entry) => entry.bounds.rateLimitTimeWindow.max);
    expect(windows.length).toBeGreaterThan(0);
    expect(LIMITED_KEY_MAX_HOLD_MS).toBe(Math.max(...windows));
  });

  it('a stated time over 24 hours is held for 24 hours', () => {
    expect(LIMITED_KEY_MAX_HOLD_MS).toBe(86_400_000);
    rememberRateLimited(KEY, LIMITED_KEY_MAX_HOLD_MS * 10, T0);
    expect(rateLimitedFor(KEY, T0)).toBe(LIMITED_KEY_MAX_HOLD_MS);
    expect(rateLimitedFor(KEY, T0 + LIMITED_KEY_MAX_HOLD_MS)).toBeNull();
  });

  it.each([
    ['NaN', Number.NaN, LIMITED_KEY_MIN_HOLD_MS],
    ['a negative time', -5_000, LIMITED_KEY_MIN_HOLD_MS],
    ['-Infinity', Number.NEGATIVE_INFINITY, LIMITED_KEY_MIN_HOLD_MS],
    ['Infinity', Number.POSITIVE_INFINITY, LIMITED_KEY_MAX_HOLD_MS],
  ])('%s is held for a bounded time and expires', (_label, stated, hold) => {
    rememberRateLimited(KEY, stated, T0);
    expect(rateLimitedFor(KEY, T0)).toBe(hold);
    expect(rateLimitedFor(KEY, T0 + hold)).toBeNull();
  });

  it('a different key is not affected', () => {
    rememberRateLimited(KEY, 30_000, T0);
    expect(rateLimitedFor(OTHER_KEY, T0)).toBeNull();
    expect(rateLimitedFor(KEY, T0)).toBe(30_000);
  });

  it('a later answer for the same key replaces the earlier one', () => {
    rememberRateLimited(KEY, 30_000, T0);
    rememberRateLimited(KEY, 5_000, T0 + 30_000);
    expect(rateLimitedFor(KEY, T0 + 30_000)).toBe(5_000);
    expect(limitedKeyHashes()).toHaveLength(1);
  });

  it('an expired entry is dropped on read', () => {
    rememberRateLimited(KEY, 1_000, T0);
    expect(limitedKeyHashes()).toHaveLength(1);
    expect(rateLimitedFor(KEY, T0 + 1_000)).toBeNull();
    expect(limitedKeyHashes()).toHaveLength(0);
  });

  it('the stored map holds a SHA-256 hex digest and no key text', () => {
    rememberRateLimited(KEY, 30_000, T0);
    const [stored] = limitedKeyHashes();
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toContain(KEY);
    expect(stored).not.toContain('ansari_api');
    // The known digest, so the hash is of the key alone and nothing else.
    expect(stored).toBe('c638896a92293486945f7beea019f310dfa134b579dfa977b6505a7b4fa44728');
  });

  it('the memory is cleared when it reaches its bound, and never grows past it', () => {
    for (let i = 0; i < LIMITED_KEYS_MAX_ENTRIES; i += 1) rememberRateLimited(`key-${i}`, 60_000, T0);
    expect(limitedKeyHashes()).toHaveLength(LIMITED_KEYS_MAX_ENTRIES);
    expect(rateLimitedFor('key-0', T0)).toBe(60_000);

    rememberRateLimited(KEY, 60_000, T0);
    expect(limitedKeyHashes()).toHaveLength(1);
    expect(rateLimitedFor(KEY, T0)).toBe(60_000);
    expect(rateLimitedFor('key-0', T0)).toBeNull();
  });

  it('resetLimitedKeys forgets everything', () => {
    rememberRateLimited(KEY, 30_000, T0);
    resetLimitedKeys();
    expect(rateLimitedFor(KEY, T0)).toBeNull();
  });

  it('the default clock is the wall clock', () => {
    rememberRateLimited(KEY, 60_000);
    const left = rateLimitedFor(KEY);
    expect(left).not.toBeNull();
    expect(left).toBeGreaterThan(50_000);
    expect(left).toBeLessThanOrEqual(60_000);
  });
});

describe('bearerOf', () => {
  function request(authorization?: string): NextRequest {
    return new NextRequest('https://api.test.example/api/v1/chat/completions', {
      headers: authorization === undefined ? {} : { authorization },
    });
  }

  it.each(['Bearer', 'bearer', 'BEARER', 'bEaReR'])('reads the token after the scheme %s', (scheme) => {
    expect(bearerOf(request(`${scheme} ${KEY}`))).toBe(KEY);
  });

  it('a token at the longest length apps/auth reads is a token', () => {
    const longest = 'k'.repeat(SERVICE_KEY_MAX_LENGTH);
    expect(bearerOf(request(`Bearer ${longest}`))).toBe(longest);
  });

  it.each([
    ['no header', undefined],
    ['the scheme alone', 'Bearer'],
    ['another scheme', `Basic ${KEY}`],
    ['the token alone', KEY],
    ['two tokens', `Bearer ${KEY} ${KEY}`],
    ['two spaces after the scheme', `Bearer  ${KEY}`],
    ['a tab inside the token', `Bearer abc\tdef`],
    ['a token one over the longest length', `Bearer ${'k'.repeat(SERVICE_KEY_MAX_LENGTH + 1)}`],
    ['a token outside printable ASCII', 'Bearer kéy'],
  ])('%s is no token', (_label, authorization) => {
    expect(bearerOf(request(authorization))).toBeNull();
  });
});
