import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messageClock } from '@/lib/db/message-clock';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('messageClock', () => {
  it('starts now, and each call in the same millisecond is one later', () => {
    const next = messageClock();
    expect([next(), next(), next()].map((d) => d.getTime())).toEqual([T0, T0 + 1, T0 + 2]);
  });

  it('follows the wall clock once it has moved on', () => {
    const next = messageClock();
    next();
    vi.setSystemTime(T0 + 30_000);
    expect(next().getTime()).toBe(T0 + 30_000);
  });

  it('still moves forward when the wall clock is set back', () => {
    const next = messageClock();
    next();
    vi.setSystemTime(T0 - 60_000);
    expect(next().getTime()).toBe(T0 + 1);
  });
});
