import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, describe, it, vi } from 'vitest';

// createThreadSnapshot against another connection's commits (#30). pglite has
// one connection, so it cannot show this; the rest is in thread-share.test.ts.

const h = vi.hoisted(() => ({
  db: null as unknown,
  afterThreadRead: async () => {},
  requireUser: vi.fn(),
}));
vi.mock('@/lib/auth/require-user', () => ({ requireUser: h.requireUser }));
vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));
// Runs the other connection's writes right after the snapshot's first read.
vi.mock('@/lib/db/threads', async (original) => {
  const real = await original<typeof import('@/lib/db/threads')>();
  return {
    ...real,
    findThreadById: async (...args: Parameters<typeof real.findThreadById>) => {
      const thread = await real.findThreadById(...args);
      await h.afterThreadRead();
      return thread;
    },
  };
});

import { drizzle } from 'drizzle-orm/node-postgres';
import { NextRequest } from 'next/server';
import { Pool } from 'pg';
import * as schema from '@/db/schema';
import { resetEnvCache } from '@/lib/config';
import { createThreadSnapshot } from '@/lib/db/shares';
import { createMessage, createThread, deleteThread, updateThread } from '@/lib/db/threads';
import { insertAppUserRow } from '@/lib/db/users';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { POST as postShare } from '../src/app/api/v2/share/[id]/route';
import { POST as postThreadShare } from '../src/app/api/v2/threads/[id]/share/route';

const POSTGRES_TEST_URL = process.env.POSTGRES_TEST_URL;
const DRIZZLE_DIR = fileURLToPath(new URL('../drizzle/', import.meta.url));

// As in terms-acceptances.postgres.integration.test.ts: skipped locally without
// the variable, but a skip in CI would hide an untested race.
if (process.env.CI === 'true' && !POSTGRES_TEST_URL) {
  throw new Error('POSTGRES_TEST_URL must be set in CI');
}

describe.skipIf(!POSTGRES_TEST_URL)('a thread snapshot while another connection writes', () => {
  // A database of its own: other integration files may run at the same time.
  const database = `thread_share_${randomUUID().replaceAll('-', '')}`;
  let server: Pool | undefined;
  let pool: Pool | undefined;

  beforeAll(async () => {
    server = new Pool({ connectionString: POSTGRES_TEST_URL, max: 1 });
    await server.query(`CREATE DATABASE ${database}`);
    const url = new URL(POSTGRES_TEST_URL!);
    url.pathname = `/${database}`;
    pool = new Pool({ connectionString: url.toString(), max: 5 });
    const { entries } = JSON.parse(readFileSync(`${DRIZZLE_DIR}meta/_journal.json`, 'utf8')) as {
      entries: { tag: string }[];
    };
    for (const { tag } of entries) {
      for (const statement of readFileSync(`${DRIZZLE_DIR}${tag}.sql`, 'utf8').split('--> statement-breakpoint')) {
        if (statement.trim()) await pool.query(statement);
      }
    }
    h.db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    h.db = null;
    if (pool) await pool.end();
    if (server) {
      await server.query(`DROP DATABASE IF EXISTS ${database}`);
      await server.end();
    }
  });

  async function startThread() {
    const userId = randomUUID();
    await insertAppUserRow({
      id: userId,
      email: `${userId}@share.test`,
      firstName: null,
      lastName: null,
      registeredVia: null,
    });
    const thread = await createThread({ userId, name: 'Before' });
    const say = (text: string) =>
      createMessage({ threadId: thread.id, role: 'user', content: [{ type: 'text', text }] });
    await say('first');
    return { userId, thread, say };
  }

  it('holds the thread as it was at the first read, and still commits', async () => {
    const { userId, thread, say } = await startThread();

    let interleaved = 0;
    h.afterThreadRead = async () => {
      interleaved++;
      await updateThread(thread.id, userId, { name: 'After' });
      await say('late');
    };
    const during = await createThreadSnapshot(thread.id, userId);
    h.afterThreadRead = async () => {};
    const after = await createThreadSnapshot(thread.id, userId);

    const texts = (share: typeof during) =>
      share?.content.messages.map((m) => m.content.map((b) => (b.type === 'text' ? b.text : b.type)).join());
    expect(interleaved).toBe(1);
    expect(during?.content.threadName).toBe('Before');
    expect(texts(during)).toEqual(['first']);
    expect(after?.content.threadName).toBe('After');
    expect(texts(after)).toEqual(['first', 'late']);
    const { rows } = await pool!.query('SELECT count(*)::int AS n FROM shares WHERE thread_id = $1', [thread.id]);
    expect(rows).toEqual([{ n: 2 }]);
  });

  // The insert's foreign key check meets a row its snapshot sees and another
  // connection has deleted: a serialization failure, 40001.
  it('rejects with 40001 and leaves no share when the thread is deleted between the reads', async () => {
    const { userId, thread } = await startThread();
    let deleted = false;
    h.afterThreadRead = async () => {
      deleted = await deleteThread(thread.id, userId);
    };
    const error = await createThreadSnapshot(thread.id, userId).then(
      () => undefined,
      (err: { cause?: { code?: string } }) => err
    );
    h.afterThreadRead = async () => {};
    expect(deleted).toBe(true);
    expect(error?.cause?.code).toBe('40001');
    const { rows } = await pool!.query('SELECT count(*)::int AS n FROM shares WHERE thread_id = $1', [thread.id]);
    expect(rows).toEqual([{ n: 0 }]);
  });

  it.each([
    ['POST /share/[id]', postShare],
    ['POST /threads/[id]/share', postThreadShare],
  ])('%s answers that deletion with its fixed 500, and 404 once the thread is gone', async (_name, post) => {
    vi.stubEnv('FRONTEND_URL', 'https://web.example.test');
    resetEnvCache();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { userId, thread } = await startThread();
    h.requireUser.mockResolvedValue({ user: { id: userId } });
    const share = () =>
      post(new NextRequest('http://localhost/share', { method: 'POST' }), {
        params: Promise.resolve({ id: thread.id }),
      });
    try {
      h.afterThreadRead = async () => {
        await deleteThread(thread.id, userId);
      };
      const during = await share();
      expect(during.status).toBe(500);
      expect(await during.json()).toEqual({ detail: FAILURE_TEXTS.createShareLink });
      h.afterThreadRead = async () => {};
      expect((await share()).status).toBe(404);
    } finally {
      h.afterThreadRead = async () => {};
      logged.mockRestore();
      vi.unstubAllEnvs();
      resetEnvCache();
    }
  });
});
