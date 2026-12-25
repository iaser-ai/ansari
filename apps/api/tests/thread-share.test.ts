/**
 * POST /api/v2/threads/{id}/share (#319): the full link it returns, the frozen
 * snapshot behind it, and that a refused or failed create leaves no row.
 * Tables from the real migrations, on pglite; only the JWT check is replaced.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { NextRequest, NextResponse } from 'next/server';
import * as schema from '../db/schema';
import { migrateAppDb } from './auth/helpers';

const h = vi.hoisted(() => ({ db: undefined as unknown, requireUser: vi.fn() }));
vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
}));
vi.mock('@/lib/auth/require-user', () => ({ requireUser: h.requireUser }));

import { GET as shareGet } from '../src/app/api/v2/share/[id]/route';
import { POST as shareThread } from '../src/app/api/v2/threads/[id]/share/route';
import { resetEnvCache } from '@/lib/config';
import { createShare, createThreadSnapshot, findShareById } from '@/lib/db/shares';

const USER_ID = '11111111-1111-1111-1111-111111111111';
const OTHER_USER_ID = '66666666-6666-6666-6666-666666666666';
const THREAD_ID = '22222222-2222-2222-2222-222222222222';
const FOREIGN_THREAD_ID = '77777777-7777-7777-7777-777777777777';

let client: PGlite;

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const create = (id: string) =>
  shareThread(new NextRequest(`http://localhost/api/v2/threads/${id}/share`, { method: 'POST' }), context(id));
const open = (id: string) => shareGet(new NextRequest(`http://localhost/api/v2/share/${id}`), context(id));
// Each message a second after the last: two quick inserts can share a clock
// reading here, and the order would then fall to their random ids.
let said = 0;
const say = (role: string, text: string) =>
  client.query('INSERT INTO messages (thread_id, role, content, created_at) VALUES ($1, $2, $3, $4)', [
    THREAD_ID,
    role,
    JSON.stringify([{ type: 'text', text }]),
    new Date(Date.UTC(2026, 0, 1, 0, 0, said++)).toISOString(),
  ]);
const shareRows = async () => (await client.query<{ n: number }>('SELECT count(*)::int AS n FROM shares')).rows[0].n;

beforeAll(async () => {
  client = await migrateAppDb();
  h.db = drizzle(client, { schema });
  await client.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'a@example.com', 'x'), ($2, 'b@example.com', 'x')`,
    [USER_ID, OTHER_USER_ID]
  );
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  vi.unstubAllEnvs();
  // Every variable the schema requires, so the suite needs no .env file.
  vi.stubEnv('DATABASE_URL', 'postgresql://unused.invalid/db');
  vi.stubEnv('KALEMAT_API_KEY', 'placeholder');
  vi.stubEnv('USUL_API_TOKEN', 'placeholder');
  vi.stubEnv('ENVIRONMENT', 'development');
  vi.stubEnv('FRONTEND_URL', 'https://web.example.test');
  resetEnvCache();
  h.requireUser.mockReset().mockResolvedValue({ user: { id: USER_ID } });
  await client.exec('DELETE FROM threads');
  await client.query(`INSERT INTO threads (id, user_id, name) VALUES ($1, $2, 'Sabr'), ($3, $4, 'Foreign')`, [
    THREAD_ID,
    USER_ID,
    FOREIGN_THREAD_ID,
    OTHER_USER_ID,
  ]);
  await say('user', 'What is sabr?');
  await say('assistant', 'Sabr is patience.');
});

describe('POST /api/v2/threads/[id]/share', () => {
  it.each(['https://web.example.test', 'https://web.example.test/'])(
    'returns a full link built from FRONTEND_URL=%s, and it opens the conversation',
    async (frontendUrl) => {
      vi.stubEnv('FRONTEND_URL', frontendUrl);
      resetEnvCache();
      const response = await create(THREAD_ID);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(Object.keys(body).sort()).toEqual(['created_at', 'id', 'share_url']);
      expect(body.share_url).toBe(`https://web.example.test/share/${body.id}`);

      const shared = await (await open(body.id)).json();
      expect(shared.thread_name).toBe('Sabr');
      expect(shared.messages.map((m: { content: string }) => m.content)).toEqual(['What is sabr?', 'Sabr is patience.']);
    }
  );

  it('freezes the conversation: a later message is not in an existing link, and is in a new one', async () => {
    const first = await (await create(THREAD_ID)).json();
    await say('user', 'And shukr?');
    const second = await (await create(THREAD_ID)).json();
    expect((await (await open(first.id)).json()).messages).toHaveLength(2);
    expect((await (await open(second.id)).json()).messages).toHaveLength(3);
  });

  it("answers 404 for someone else's conversation and leaves no row", async () => {
    expect((await create(FOREIGN_THREAD_ID)).status).toBe(404);
    expect(await shareRows()).toBe(0);
  });

  it('passes on the refusal of a request with no session and leaves no row', async () => {
    h.requireUser.mockResolvedValue({ error: NextResponse.json({ detail: 'Not authenticated' }, { status: 401 }) });
    expect((await create(THREAD_ID)).status).toBe(401);
    expect(await shareRows()).toBe(0);
  });

  it('with FRONTEND_URL unset answers 500, never a broken link, and leaves no row', async () => {
    vi.stubEnv('FRONTEND_URL', undefined);
    resetEnvCache();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await create(THREAD_ID);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('/share/');
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
    expect(await shareRows()).toBe(0);
  });
});

describe('ownership fails closed', () => {
  // findThreadById drops its owner condition when the user id is falsy.
  it.each([['empty', ''], ['undefined', undefined as unknown as string], ["another user's", OTHER_USER_ID]])(
    'an %s user id gets no share',
    async (_name, userId) => {
      expect(await createThreadSnapshot(THREAD_ID, userId)).toBeUndefined();
      expect(await shareRows()).toBe(0);
    }
  );
});

describe('the snapshot is one transaction', () => {
  it('reads and writes only through its transaction, never the module-level db', async () => {
    const real = h.db as ReturnType<typeof drizzle>;
    const opened: unknown[] = [];
    h.db = new Proxy(real, {
      get(target, prop) {
        if (prop !== 'transaction') throw new Error(`used the global db: ${String(prop)}`);
        return (...args: Parameters<typeof real.transaction>) => {
          opened.push(args[1]);
          return target.transaction(...args);
        };
      },
    });
    try {
      expect(await createThreadSnapshot(THREAD_ID, USER_ID)).toBeDefined();
    } finally {
      h.db = real;
    }
    expect(opened).toEqual([{ isolationLevel: 'repeatable read' }]);
    expect(await shareRows()).toBe(1);
  });

  it('leaves no row, and rejects, when the transaction fails after the insert', async () => {
    // Deferred to COMMIT: the insert itself succeeds and returns its row.
    await client.exec(`
      CREATE FUNCTION test_refuse_share() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'refused at commit'; END;
      $$ LANGUAGE plpgsql;
      CREATE CONSTRAINT TRIGGER test_refuse_share AFTER INSERT ON shares
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_refuse_share();
    `);
    try {
      await expect(createThreadSnapshot(THREAD_ID, USER_ID)).rejects.toThrow();
      expect(await shareRows()).toBe(0);
    } finally {
      await client.exec('DROP TRIGGER test_refuse_share ON shares; DROP FUNCTION test_refuse_share();');
    }
    expect(await createThreadSnapshot(THREAD_ID, USER_ID)).toBeDefined();
  });

  it("createShare and findShareById run on the caller's transaction and roll back with it", async () => {
    const db = h.db as ReturnType<typeof drizzle<typeof schema>>;
    let id = '';
    await expect(
      db.transaction(async (tx) => {
        const share = await createShare({ threadId: THREAD_ID, content: { threadName: 'Sabr', messages: [] } }, tx);
        id = share.id;
        expect(await findShareById(id, tx)).toBeDefined();
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(await findShareById(id)).toBeUndefined();
  });
});
