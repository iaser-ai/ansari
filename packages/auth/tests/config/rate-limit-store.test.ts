// The fixed-window store apps/auth's own limiters use (rate-limit-store.ts),
// and the retention rule that stops
// better-auth's pruner from deleting apps/auth's longer-window rows.
import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  clearWindow,
  consumeWindow,
  createAuth,
  keysSeenSince,
  peekWindow,
  schema,
  touchKey,
  type Auth,
  type Db,
} from '../../src/index';
import { CODE_PER_EMAIL_DAY, CODE_TRIES_PER_EMAIL, LONGEST_WINDOW, RESET_REQUEST_PER_EMAIL } from '../../src/limits';
import { drizzleFor, migrate, setAuthEnv } from '../helpers/auth-db';
import { BASE, call } from '../helpers/http';

let client: PGlite;
let db: Db;
let auth: Auth;

beforeAll(async () => {
  setAuthEnv(BASE);
  client = await migrate();
  db = drizzleFor(client);
  auth = createAuth(db);
});

afterAll(async () => {
  await client?.close();
});

const RULE = { window: 60, max: 3 };

async function row(key: string) {
  const [r] = await db.select().from(schema.rateLimit).where(eq(schema.rateLimit.key, key));
  return r;
}

describe('consumeWindow: a fixed window anchored at its first request', () => {
  it('counts up from 1 and keeps the window start', async () => {
    const t0 = 1_000_000;
    expect((await consumeWindow(db, 'email:a|/x', RULE, t0)).count).toBe(1);
    expect((await consumeWindow(db, 'email:a|/x', RULE, t0 + 10_000)).count).toBe(2);
    const third = await consumeWindow(db, 'email:a|/x', RULE, t0 + 20_000);
    expect(third).toEqual({ count: 3, retryAfter: 40 });
    expect(Number((await row('email:a|/x'))?.lastRequest)).toBe(t0);
  });

  it('keeps counting past max without moving the window (no extension)', async () => {
    const t0 = 2_000_000;
    for (let i = 0; i < RULE.max; i++) await consumeWindow(db, 'email:b|/x', RULE, t0);
    const over = await consumeWindow(db, 'email:b|/x', RULE, t0 + 59_000);
    expect(over).toEqual({ count: RULE.max + 1, retryAfter: 1 });
  });

  it('restarts at 1 once the window has ended', async () => {
    const t0 = 3_000_000;
    for (let i = 0; i < 5; i++) await consumeWindow(db, 'email:c|/x', RULE, t0);
    expect((await consumeWindow(db, 'email:c|/x', RULE, t0 + 60_000)).count).toBe(1);
  });

  it('is atomic: concurrent requests each get a distinct count', async () => {
    const t0 = 4_000_000;
    const counts = await Promise.all(
      Array.from({ length: 10 }, () => consumeWindow(db, 'email:d|/x', RULE, t0))
    );
    expect(counts.map((c) => c.count).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('peekWindow and touchKey', () => {
  it('peeks without counting, and reads an ended window as empty', async () => {
    const t0 = 5_000_000;
    await consumeWindow(db, 'email:e|/x', RULE, t0);
    expect((await peekWindow(db, 'email:e|/x', RULE, t0 + 1000)).count).toBe(1);
    expect((await peekWindow(db, 'email:e|/x', RULE, t0 + 1000)).count).toBe(1);
    expect((await peekWindow(db, 'email:e|/x', RULE, t0 + 60_000)).count).toBe(0);
    expect((await peekWindow(db, 'email:none|/x', RULE, t0)).count).toBe(0);
  });

  it('counts distinct touched keys under a prefix since a time', async () => {
    const t0 = 6_000_000;
    await touchKey(db, 'walk:1111', t0);
    await touchKey(db, 'walk:2222', t0 + 5000);
    await touchKey(db, 'walk:2222', t0 + 6000);
    await touchKey(db, 'walk:3333', t0 - 10_000);
    const seen = await keysSeenSince(db, 'walk:', t0 - 1, 10);
    expect(seen.total).toBe(2);
    expect(seen.sample.sort()).toEqual(['walk:1111', 'walk:2222']);
  });
});

describe('clearWindow', () => {
  it('forgets that key, and no other', async () => {
    const t0 = 7_000_000;
    for (const key of ['email:f|/x', 'email:f|/x', 'email:g|/x']) await consumeWindow(db, key, RULE, t0);
    await clearWindow(db, 'email:f|/x');
    expect(await row('email:f|/x')).toBeUndefined();
    expect(await row('email:g|/x')).toBeDefined();
    expect((await consumeWindow(db, 'email:f|/x', RULE, t0)).count).toBe(1);
    await clearWindow(db, 'email:never-seen|/x');
  });
});

describe('a window longer than the pruner keeps rows for (#483)', () => {
  const DAY_MS = 24 * 3_600_000;
  const MONTH = { window: 30 * 24 * 3600, max: 3 };

  it('is anchored at its first request, ends on time, and restarts at 1', async () => {
    const t0 = 50 * DAY_MS;
    const key = 'email:month|/x';
    expect(await consumeWindow(db, key, MONTH, t0)).toEqual({ count: 1, retryAfter: MONTH.window });
    expect(await consumeWindow(db, key, MONTH, t0 + 29 * DAY_MS)).toEqual({ count: 2, retryAfter: 24 * 3600 });
    expect(await peekWindow(db, key, MONTH, t0 + 30 * DAY_MS - 1)).toEqual({ count: 2, retryAfter: 1 });
    expect((await peekWindow(db, key, MONTH, t0 + 30 * DAY_MS)).count).toBe(0);
    expect(await consumeWindow(db, key, MONTH, t0 + 30 * DAY_MS)).toEqual({ count: 1, retryAfter: MONTH.window });
    // The second window is as long as the first.
    expect((await peekWindow(db, key, MONTH, t0 + 60 * DAY_MS - 1)).count).toBe(1);
  });

  it('a window of exactly the longest is stamped with its start, as before', async () => {
    await consumeWindow(db, 'email:hour|/x', { window: LONGEST_WINDOW, max: 3 }, 9_000_000);
    expect(Number((await row('email:hour|/x'))?.lastRequest)).toBe(9_000_000);
  });

  it.each([
    ['the 100 tries', CODE_TRIES_PER_EMAIL],
    ['the codes of a day', CODE_PER_EMAIL_DAY],
  ])("better-auth's pruner keeps %s until the window is over, and deletes the row then", async (_name, rule) => {
    const now = Date.now();
    const windowMs = rule.window * 1000;
    const second = 1000;
    await consumeWindow(db, 'email:running|/x', rule, now - windowMs + 60 * second);
    await consumeWindow(db, 'email:over|/x', rule, now - windowMs - second);
    await db.insert(schema.rateLimit).values({ key: '203.0.113.202|/jwks', count: 5, lastRequest: now - 2 * 60_000 });
    await call(auth, '/jwks', { ip: '203.0.113.202' });
    expect(await row('email:over|/x')).toBeUndefined();
    expect((await row('email:running|/x'))?.count).toBe(1);
    await db.delete(schema.rateLimit).where(eq(schema.rateLimit.key, '203.0.113.202|/jwks'));
    await clearWindow(db, 'email:running|/x');
  });
});

describe("better-auth's pruner keeps apps/auth rows for the longest window", () => {
  it('a 30-minute-old per-email reset row survives a prune; a 2-hour-old row does not', async () => {
    expect(LONGEST_WINDOW).toBe(RESET_REQUEST_PER_EMAIL.window);
    expect(LONGEST_WINDOW).toBe(3600);
    const now = Date.now();
    await db.insert(schema.rateLimit).values([
      { key: 'email:keep|/request-password-reset', count: 3, lastRequest: now - 30 * 60_000 },
      { key: 'email:gone|/request-password-reset', count: 3, lastRequest: now - 2 * 3_600_000 },
      // An expired router row: the next request from this IP resets it, which prunes.
      { key: '203.0.113.201|/jwks', count: 5, lastRequest: now - 2 * 60_000 },
    ]);
    await call(auth, '/jwks', { ip: '203.0.113.201' });
    expect(await row('email:gone|/request-password-reset')).toBeUndefined();
    expect(await row('email:keep|/request-password-reset')).toBeDefined();
  });
});
