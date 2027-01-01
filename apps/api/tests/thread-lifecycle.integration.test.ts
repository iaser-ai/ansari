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

// Issue #361: the thread takes the message's client, so a WhatsApp thread is
// labelled like the messages inside it.
describe('thread client attribution (issue #361)', () => {
  async function readThread(id: string) {
    const { rows } = await client.query<{ client: string | null; updated_at: Date }>(
      'SELECT client, updated_at FROM threads WHERE id = $1',
      [id],
    );
    return rows[0];
  }

  it('stores the message client on a newly created thread', async () => {
    const { thread } = await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'hello' }],
      source: 'whatsapp',
      client: 'askansari-whatsapp',
    });

    expect((await readThread(thread.id)).client).toBe('askansari-whatsapp');
  });

  it('stores NULL when the request carried no client', async () => {
    const { thread } = await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'hello' }],
      source: 'whatsapp',
    });

    expect((await readThread(thread.id)).client).toBeNull();
  });

  it('heals a reused thread whose client is NULL', async () => {
    const { thread } = await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'first' }],
      source: 'whatsapp',
    });
    // The pre-#361 shape: a thread created with no client.
    await client.query('UPDATE threads SET client = NULL WHERE id = $1', [thread.id]);

    const { thread: reused } = await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'second' }],
      source: 'whatsapp',
      client: 'askansari-whatsapp',
    });

    expect(reused.id).toBe(thread.id);
    expect((await readThread(thread.id)).client).toBe('askansari-whatsapp');
    // The heal's own UPDATE names only `client`, so it does not bump
    // `updated_at` — a bookkeeping write must not reorder the user's thread
    // list. That is verified by construction rather than here: the message
    // write in the same transaction bumps `updated_at` regardless, so the
    // heal's omission has no observable effect on this path.
  });

  it('never overwrites a client that is already set', async () => {
    const { thread } = await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'first' }],
      source: 'whatsapp',
      client: 'askansari-whatsapp',
    });

    await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'second' }],
      source: 'whatsapp',
      client: 'askansari-web',
    });

    // `askansari-web` is deliberately DIFFERENT from what the heal would write,
    // so this fails if the code ever overwrites a set client (Amr, PR #524).
    expect((await readThread(thread.id)).client).toBe('askansari-whatsapp');
  });

  it('does not heal a NULL client with the invalid sentinel', async () => {
    const { thread } = await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'first' }],
      source: 'whatsapp',
    });
    await client.query('UPDATE threads SET client = NULL WHERE id = $1', [thread.id]);

    // A malformed header: getClientId returns the `invalid` sentinel.
    await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'second' }],
      source: 'whatsapp',
      client: 'invalid',
    });

    // The sentinel is never stored by the heal, so the real id can still land.
    expect((await readThread(thread.id)).client).toBeNull();

    await getOrCreateThreadWithUserMessage(USER_ID, 'whatsapp', 3, {
      role: 'user',
      content: [{ type: 'text', text: 'third' }],
      source: 'whatsapp',
      client: 'askansari-whatsapp',
    });
    expect((await readThread(thread.id)).client).toBe('askansari-whatsapp');
  });
});
