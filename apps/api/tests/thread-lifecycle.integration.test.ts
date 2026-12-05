import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

import * as schema from '@/db/schema';
import {
  createMessageIfThreadExists,
  getOrCreateThreadWithUserMessage,
} from '@/lib/db/threads';
import { insertAppUserRow } from '@/lib/db/users';

const DRIZZLE_DIR = fileURLToPath(new URL('../drizzle/', import.meta.url));
const journal = (
  JSON.parse(readFileSync(`${DRIZZLE_DIR}meta/_journal.json`, 'utf8')) as {
    entries: { idx: number; tag: string }[];
  }
).entries;
const USER_ID = '00000000-0000-4000-8000-000000000360';

let client: PGlite;

beforeEach(async () => {
  client = new PGlite();
  for (const { tag } of journal) {
    const sql = readFileSync(`${DRIZZLE_DIR}${tag}.sql`, 'utf8');
    for (const statement of sql.split('--> statement-breakpoint')) {
      if (statement.trim()) await client.exec(statement);
    }
  }
  h.db = drizzle(client, { schema });
  await insertAppUserRow({
    id: USER_ID,
    email: 'thread-lifecycle@example.com',
    firstName: 'Thread',
    lastName: 'Lifecycle',
    registeredVia: 'askansari-whatsapp',
  });
});

afterEach(async () => {
  await client.close();
  h.db = null;
});

describe('getOrCreateThreadWithUserMessage against PostgreSQL via PGlite', () => {
  it('creates a new thread and stores the first message in one transaction', async () => {
    const result = await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'first question' }],
      source: 'whatsapp',
    });

    expect(result.thread.id).toBeDefined();
    expect(result.message.threadId).toBe(result.thread.id);
    expect(result.history.some((message) => message.id === result.message.id)).toBe(true);
    const { rows } = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM messages WHERE thread_id = $1',
      [result.thread.id],
    );
    expect(rows[0]?.count).toBe('1');
  });

  it('does not save a completed answer after its thread has been replaced', async () => {
    const { thread } = await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'first question' }],
      source: 'whatsapp',
    });
    await client.query('DELETE FROM threads WHERE id = $1', [thread.id]);

    const answer = await createMessageIfThreadExists(
      {
        threadId: thread.id,
        role: 'assistant',
        content: [{ type: 'text', text: 'Completed answer' }],
        source: 'whatsapp',
      },
      USER_ID,
    );

    expect(answer).toBeUndefined();
    const { rows } = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM messages WHERE thread_id = $1',
      [thread.id],
    );
    expect(rows[0]?.count).toBe('0');
  });
});
