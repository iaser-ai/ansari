import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// GET /api/v2/threads (issue #630): the bare array released apps rely on, and
// the pages asked for with `limit`. The real route and SQL against pglite, on
// the shipped migrations.

const h = vi.hoisted(() => ({ db: null as unknown, requireUser: vi.fn() }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));
vi.mock('@/lib/auth/require-user', () => ({ requireUser: h.requireUser }));

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { NextRequest } from 'next/server';

import * as schema from '@/db/schema';
import { decodeThreadCursor, encodeThreadCursor } from '@/lib/db/thread-cursor';
import { insertAppUserRow } from '@/lib/db/users';
import { migrateAppDb } from './auth/helpers';
import { GET } from '../src/app/api/v2/threads/route';

const USER = '00000000-0000-4000-8000-000000000630';
const OTHER = '00000000-0000-4000-8000-000000000631';
const threadId = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let client: PGlite;

beforeAll(async () => {
  client = await migrateAppDb();
  h.db = drizzle(client, { schema });
  for (const id of [USER, OTHER]) {
    await insertAppUserRow({ id, email: `${id}@example.com`, firstName: 'A', lastName: 'B', registeredVia: 'web' });
  }
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.query('DELETE FROM threads');
  h.requireUser.mockResolvedValue({ user: { id: USER } });
});

async function seed(n: number, updatedAt: string | null, userId = USER, name: string | null = `Thread ${n}`) {
  await client.query(
    `INSERT INTO threads (id, user_id, name, source, client, created_at, updated_at)
     VALUES ($1, $2, $3, 'web', 'app', '2026-01-01T00:00:00Z', $4::text::timestamptz)`,
    [threadId(n), userId, name, updatedAt]
  );
}

const list = (query = '') => GET(new NextRequest(`http://localhost/api/v2/threads${query}`));

interface Page {
  threads: { thread_id: string }[];
  next_cursor: string | null;
}

/** Every page's ids, following next_cursor to the end. */
async function walk(limit: number): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const response = await list(`?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
    expect(response.status).toBe(200);
    const page = (await response.json()) as Page;
    pages.push(page.threads.map((t) => t.thread_id));
    cursor = page.next_cursor;
  } while (cursor && pages.length < 50);
  expect(cursor).toBeNull();
  return pages;
}

describe('without limit: frozen for released apps', () => {
  it.each(['', '?cursor=anything', '?q=term'])('answers the whole list as a bare array, byte for byte (%s)', async (query) => {
    await seed(1, '2026-03-01T00:00:00.123456Z');
    await seed(2, '2026-03-02T00:00:00Z', USER, null);
    await seed(3, '2026-03-03T00:00:00Z', OTHER);

    const response = await list(query);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      `[{"thread_id":"${threadId(2)}","thread_name":null,"source":"web","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-03-02T00:00:00.000Z"},` +
        `{"thread_id":"${threadId(1)}","thread_name":"Thread 1","source":"web","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-03-01T00:00:00.123Z"}]`
    );
  });

  it('has no page size of its own', async () => {
    for (let n = 1; n <= 101; n++) await seed(n, '2026-03-01T00:00:00Z');
    expect(await (await list()).json()).toHaveLength(101);
  });
});

describe('with limit', () => {
  it('answers { threads, next_cursor }, newest first, with the list item unchanged', async () => {
    await seed(1, '2026-03-01T00:00:00Z');
    await seed(2, '2026-03-02T00:00:00Z');

    const page = await (await list('?limit=1')).json();

    expect(Object.keys(page)).toEqual(['threads', 'next_cursor']);
    expect(page.threads).toEqual([(await (await list()).json())[0]]);
    expect(page.next_cursor).toEqual(expect.any(String));
    expect(await walk(1)).toEqual([[threadId(2)], [threadId(1)]]);
  });

  it('ends with a null cursor when the last page is exactly full, and on an empty list', async () => {
    expect(await (await list('?limit=2')).json()).toEqual({ threads: [], next_cursor: null });
    for (let n = 1; n <= 4; n++) await seed(n, `2026-03-0${n}T00:00:00Z`);
    expect(await walk(2)).toEqual([
      [threadId(4), threadId(3)],
      [threadId(2), threadId(1)],
    ]);
  });

  it('skips and repeats nothing when a page ends inside a tie', async () => {
    await seed(9, '2026-03-02T00:00:00Z');
    for (const n of [3, 1, 5, 2, 4]) await seed(n, '2026-03-01T00:00:00.123456Z');
    await seed(8, '2026-02-01T00:00:00Z');
    expect(await walk(2)).toEqual([
      [threadId(9), threadId(5)],
      [threadId(4), threadId(3)],
      [threadId(2), threadId(1)],
      [threadId(8)],
    ]);
  });

  it('keeps rows apart that differ only in microseconds', async () => {
    // Ids run against the times, so an order by milliseconds would differ.
    await seed(1, '2026-03-01T00:00:00.123900Z');
    await seed(2, '2026-03-01T00:00:00.123500Z');
    await seed(3, '2026-03-01T00:00:00.123100Z');
    expect(await walk(1)).toEqual([[threadId(1)], [threadId(2)], [threadId(3)]]);
  });

  it('pages over rows without updated_at, first as in the whole list', async () => {
    await seed(1, null);
    await seed(2, null);
    await seed(3, '2026-03-01T00:00:00Z');
    await seed(4, '2026-02-01T00:00:00Z');
    expect(await walk(1)).toEqual([[threadId(2)], [threadId(1)], [threadId(3)], [threadId(4)]]);
  });

  it.each([
    ['a dated', '2027-01-01T00:00:00.000000Z'],
    ['an undated', null],
  ])("%s cursor naming another user's thread gives only the caller's own", async (_name, updatedAt) => {
    await seed(1, '2026-03-01T00:00:00Z');
    await seed(2, '2026-03-01T00:00:00Z', OTHER);
    await seed(3, null, OTHER);

    const response = await list(`?limit=100&cursor=${encodeThreadCursor({ updatedAt, id: threadId(3) })}`);

    const page = (await response.json()) as Page;
    expect(page.threads.map((t) => t.thread_id)).toEqual([threadId(1)]);
  });

  it('takes the largest limit', async () => {
    expect((await list('?limit=100')).status).toBe(200);
  });
});

describe('422', () => {
  it.each(['', '0', '-1', '101', '1000', '1.5', '1e1', '05', '%201', 'ten'])('limit "%s"', async (limit) => {
    const response = await list(`?limit=${limit}`);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ detail: 'limit must be a whole number from 1 to 100' });
  });

  const raw = (text: string) => Buffer.from(text).toString('base64url');
  const valid = encodeThreadCursor({ updatedAt: '2026-03-01T00:00:00.123456Z', id: threadId(1) });

  it.each([
    ['empty', ''],
    ['not base64url', '!!!'],
    ['cut short', valid.slice(0, -4)],
    ['with a character base64url skips', `${valid}!`],
    ['with no id', raw('2026-03-01T00:00:00.123456Z')],
    ['with an id that is not a uuid', raw('2026-03-01T00:00:00.123456Z_1')],
    ['with a time that is not one', raw(`yesterday_${threadId(1)}`)],
    ['with a date that does not exist', raw(`2026-02-30T00:00:00.123456Z_${threadId(1)}`)],
    ['with an hour that does not exist', raw(`2026-03-01T25:00:00.123456Z_${threadId(1)}`)],
    ['with SQL in it', raw(`2026-03-01T00:00:00.123456Z_${threadId(1)}' or 1=1`)],
  ])('a cursor %s', async (_name, cursor) => {
    const response = await list(`?limit=10&cursor=${encodeURIComponent(cursor)}`);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ detail: 'cursor is not valid' });
  });

  it('names both when both are bad', async () => {
    const response = await list('?limit=0&cursor=!!!');
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      detail: 'limit must be a whole number from 1 to 100, cursor is not valid',
    });
  });

  it('the cursor those are bent from is valid', () => {
    expect(decodeThreadCursor(valid)).toEqual({ updatedAt: '2026-03-01T00:00:00.123456Z', id: threadId(1) });
  });
});

// Clients hold cursors across deploys. Written out, not built by the encoder:
// a change to encoder and decoder together must not go unnoticed.
describe('the cursor format is frozen', () => {
  it.each([
    [
      'a dated row',
      'MjAyNi0wMy0wMVQwMDowMDowMC4xMjM0NTZaXzEwMDAwMDAwLTAwMDAtNDAwMC04MDAwLTAwMDAwMDAwMDAwMQ',
      { updatedAt: '2026-03-01T00:00:00.123456Z', id: '10000000-0000-4000-8000-000000000001' },
    ],
    [
      'a row without updated_at',
      'bnVsbF8xMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDE',
      { updatedAt: null, id: '10000000-0000-4000-8000-000000000001' },
    ],
  ])('%s', (_name, literal, expected) => {
    expect(decodeThreadCursor(literal)).toEqual(expected);
    expect(encodeThreadCursor(expected)).toBe(literal);
  });
});
