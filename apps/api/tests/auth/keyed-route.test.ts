import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { SERVICE_KEY_MAX_LENGTH } from '@/lib/auth-service/client';
import {
  bearerOf,
  MISMATCH_WARNING_INTERVAL_MS,
  MISMATCH_WARNINGS_MAX_ENTRIES,
  resetMismatchWarnings,
  shouldWarnMismatch,
} from '@/lib/auth-service/keyed-route';

// What the two keyed routes share (#459): the bearer rule, and how often a header
// that disagrees with its key is reported (#441, spec §5): at most once per key id
// per 5 minutes.

const KEY = `ansari_api_staging_${'aB'.repeat(32)}`;
const T0 = Date.parse('2026-12-01T10:00:00.000Z');

beforeEach(() => {
  resetMismatchWarnings();
});

describe('shouldWarnMismatch', () => {
  it('the interval is 5 minutes', () => {
    expect(MISMATCH_WARNING_INTERVAL_MS).toBe(300_000);
  });

  it('is true once per key id per interval, and again at the interval', () => {
    expect(shouldWarnMismatch('key-a', T0)).toBe(true);
    expect(shouldWarnMismatch('key-a', T0)).toBe(false);
    expect(shouldWarnMismatch('key-a', T0 + MISMATCH_WARNING_INTERVAL_MS - 1)).toBe(false);
    expect(shouldWarnMismatch('key-a', T0 + MISMATCH_WARNING_INTERVAL_MS)).toBe(true);
    // The interval restarts from the warning, not from the refused attempts in between.
    expect(shouldWarnMismatch('key-a', T0 + 2 * MISMATCH_WARNING_INTERVAL_MS - 1)).toBe(false);
    expect(shouldWarnMismatch('key-a', T0 + 2 * MISMATCH_WARNING_INTERVAL_MS)).toBe(true);
  });

  it('each key id has its own interval', () => {
    expect(shouldWarnMismatch('key-a', T0)).toBe(true);
    expect(shouldWarnMismatch('key-b', T0 + 1)).toBe(true);
    expect(shouldWarnMismatch('key-a', T0 + 2)).toBe(false);
    expect(shouldWarnMismatch('key-b', T0 + 2)).toBe(false);
  });

  it('the clock defaults to now', () => {
    expect(shouldWarnMismatch('key-a')).toBe(true);
    expect(shouldWarnMismatch('key-a')).toBe(false);
  });

  it('is bounded: at the cap the map is cleared, which costs one extra warning per key and never grows', () => {
    for (let i = 0; i < MISMATCH_WARNINGS_MAX_ENTRIES; i += 1) {
      expect(shouldWarnMismatch(`key-${i}`, T0)).toBe(true);
    }
    expect(shouldWarnMismatch('key-0', T0 + 1)).toBe(false);
    // One more distinct key clears the map: an already-warned key warns again.
    expect(shouldWarnMismatch('one-more', T0 + 1)).toBe(true);
    expect(shouldWarnMismatch('key-0', T0 + 2)).toBe(true);
    expect(shouldWarnMismatch('one-more', T0 + 2)).toBe(false);
  });

  it('reset forgets every key', () => {
    expect(shouldWarnMismatch('key-a', T0)).toBe(true);
    resetMismatchWarnings();
    expect(shouldWarnMismatch('key-a', T0)).toBe(true);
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
