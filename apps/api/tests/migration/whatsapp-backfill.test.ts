import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

/**
 * Issue #361: the WhatsApp source backfill, run from the real one-off script
 * (apps/api/scripts/backfill/361-whatsapp-source.sql) on a database built from
 * the real migration journal.
 *
 * The two gaps are disjoint, so each row shape below is a distinct case:
 *  - Python era: a message with source='web' and the WhatsApp client id;
 *  - TypeScript era: a thread with source='whatsapp' and a NULL client;
 *  - a legacy-sourced thread with a WhatsApp-client message;
 *  - genuine web traffic, which must NOT move;
 *  - a row that cannot be attributed, which must stay as it is.
 *
 * The script is idempotent, so it is applied twice and the second run must
 * change nothing.
 */

import { PGlite } from '@electric-sql/pglite';

const DRIZZLE_DIR = path.resolve(__dirname, '../../drizzle');
const BACKFILL = path.resolve(__dirname, '../../scripts/backfill/361-whatsapp-source.sql');

const journal: string[] = JSON.parse(
  readFileSync(path.join(DRIZZLE_DIR, 'meta/_journal.json'), 'utf8')
).entries.map((e: { tag: string }) => e.tag);

/** The backfill script is not a journal migration, so apply it by its path. */
async function applyBackfill(client: PGlite) {
  const sql = readFileSync(BACKFILL, 'utf8');
  for (const stmt of sql.split('--> statement-breakpoint')) {
    if (stmt.trim()) await client.exec(stmt);
  }
}

async function migrateAll(): Promise<PGlite> {
  const client = new PGlite();
  for (const tag of journal) {
    const sql = readFileSync(path.join(DRIZZLE_DIR, `${tag}.sql`), 'utf8');
    for (const stmt of sql.split('--> statement-breakpoint')) {
      if (stmt.trim()) await client.exec(stmt);
    }
  }
  return client;
}

const USER_ID = '00000000-0000-4000-8000-00000000b361';

async function seedUser(client: PGlite) {
  await client.query(
    `INSERT INTO users (id, email, first_name, last_name, registered_via)
     VALUES ($1, 'backfill@example.com', 'Backfill', NULL, 'whatsapp')`,
    [USER_ID],
  );
}

async function seedThread(client: PGlite, source: string, clientId: string | null): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO threads (user_id, source, client) VALUES ($1, $2, $3) RETURNING id`,
    [USER_ID, source, clientId],
  );
  return rows[0].id;
}

async function seedMessage(
  client: PGlite,
  threadId: string,
  source: string,
  clientId: string | null,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO messages (thread_id, role, content, source, client)
     VALUES ($1, 'user', '[{"type":"text","text":"q"}]'::jsonb, $2, $3) RETURNING id`,
    [threadId, source, clientId],
  );
  return rows[0].id;
}

async function seedOrphan(client: PGlite, threadId: string, source: string, clientId: string | null) {
  await client.query(
    `INSERT INTO tool_call_orphans (thread_id, reason, source, client, tool_calls)
     VALUES ($1, 'error', $2, $3, '[]'::jsonb)`,
    [threadId, source, clientId],
  );
}

async function readMessage(client: PGlite, id: string) {
  const { rows } = await client.query<{ source: string | null; client: string | null }>(
    'SELECT source, client FROM messages WHERE id = $1',
    [id],
  );
  return rows[0];
}

async function readThread(client: PGlite, id: string) {
  const { rows } = await client.query<{ source: string | null; client: string | null }>(
    'SELECT source, client FROM threads WHERE id = $1',
    [id],
  );
  return rows[0];
}

describe('361-whatsapp-source.sql (one-off backfill script)', () => {
  it('corrects the Python-era message source and leaves genuine web traffic alone', async () => {
    const client = await migrateAll();
    try {
      await seedUser(client);
      const waThread = await seedThread(client, 'whatsapp', 'askansari-whatsapp');
      const webThread = await seedThread(client, 'web', 'askansari-web');

      const pythonEra = await seedMessage(client, waThread, 'web', 'askansari-whatsapp');
      const genuineWeb = await seedMessage(client, webThread, 'web', 'askansari-web');
      const unattributable = await seedMessage(client, waThread, 'web', null);

      await applyBackfill(client);

      expect(await readMessage(client, pythonEra)).toEqual({
        source: 'whatsapp',
        client: 'askansari-whatsapp',
      });
      // Genuine web traffic must not move.
      expect(await readMessage(client, genuineWeb)).toEqual({ source: 'web', client: 'askansari-web' });
      // No client id: cannot be attributed, so it stays as it is.
      expect(await readMessage(client, unattributable)).toEqual({ source: 'web', client: null });
    } finally {
      await client.close();
    }
  });

  it('fills a NULL thread client for WhatsApp threads only', async () => {
    const client = await migrateAll();
    try {
      await seedUser(client);
      const tsEra = await seedThread(client, 'whatsapp', null);
      const alreadySet = await seedThread(client, 'whatsapp', 'askansari-web');
      const webThread = await seedThread(client, 'web', null);

      await applyBackfill(client);

      expect(await readThread(client, tsEra)).toEqual({
        source: 'whatsapp',
        client: 'askansari-whatsapp',
      });
      // A non-null client is never overwritten. Seed a DIFFERENT id, so the
      // expectation is not what the UPDATE would write anyway.
      expect(await readThread(client, alreadySet)).toEqual({
        source: 'whatsapp',
        client: 'askansari-web',
      });
      // A web thread with no client is not WhatsApp and must not be labelled.
      expect(await readThread(client, webThread)).toEqual({ source: 'web', client: null });
    } finally {
      await client.close();
    }
  });

  it('corrects tool_call_orphans too, so reliability metrics stay per-channel', async () => {
    const client = await migrateAll();
    try {
      await seedUser(client);
      const threadId = await seedThread(client, 'whatsapp', 'askansari-whatsapp');
      await seedOrphan(client, threadId, 'web', 'askansari-whatsapp');
      await seedOrphan(client, threadId, 'web', 'askansari-web');

      await applyBackfill(client);

      const { rows } = await client.query<{ source: string; client: string }>(
        'SELECT source, client FROM tool_call_orphans ORDER BY client',
      );
      expect(rows).toEqual([
        { source: 'web', client: 'askansari-web' },
        { source: 'whatsapp', client: 'askansari-whatsapp' },
      ]);
    } finally {
      await client.close();
    }
  });

  it('rewrites a legacy thread that holds a WhatsApp-client message, and only that one', async () => {
    const client = await migrateAll();
    try {
      await seedUser(client);
      const legacyWa = await seedThread(client, 'legacy', null);
      await seedMessage(client, legacyWa, 'web', 'askansari-whatsapp');

      const legacyGenuine = await seedThread(client, 'legacy', null);
      await seedMessage(client, legacyGenuine, 'web', 'askansari-web');

      const legacyEmpty = await seedThread(client, 'legacy', null);

      await applyBackfill(client);

      expect(await readThread(client, legacyWa)).toEqual({
        source: 'whatsapp',
        client: 'askansari-whatsapp',
      });
      // A legacy thread with no WhatsApp-client message is not rewritten.
      expect(await readThread(client, legacyGenuine)).toEqual({ source: 'legacy', client: null });
      // Nor is an empty legacy thread.
      expect(await readThread(client, legacyEmpty)).toEqual({ source: 'legacy', client: null });
    } finally {
      await client.close();
    }
  });

  it('is idempotent: a second run changes nothing', async () => {
    const client = await migrateAll();
    try {
      await seedUser(client);
      const threadId = await seedThread(client, 'whatsapp', null);
      await seedMessage(client, threadId, 'web', 'askansari-whatsapp');
      await seedOrphan(client, threadId, 'web', 'askansari-whatsapp');

      await applyBackfill(client);
      const snapshot = async () => ({
        threads: (await client.query('SELECT source, client FROM threads ORDER BY id')).rows,
        messages: (await client.query('SELECT source, client FROM messages ORDER BY id')).rows,
        orphans: (await client.query('SELECT source, client FROM tool_call_orphans ORDER BY id')).rows,
      });
      const first = await snapshot();

      await applyBackfill(client);

      expect(await snapshot()).toEqual(first);
    } finally {
      await client.close();
    }
  });
});