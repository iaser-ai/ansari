import { randomUUID } from 'node:crypto';
import { afterAll, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * What the copied citable documents cost public share GET (issue #185, part 1).
 *
 * Share GET reads the whole snapshot and emits no documents. This times the
 * real handler on two shares of one thread: the snapshot createThreadSnapshot
 * writes, and the same snapshot without its `documents` keys. The two bodies
 * must be equal, so the difference is read cost only.
 *
 *   pnpm vitest run --reporter=default --config scripts/vitest.bench.config.ts bench-share-get
 *
 * Runs on pglite, or on a real server when POSTGRES_TEST_URL is set, in a
 * database of its own that is dropped at the end.
 */

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));
vi.mock('@/lib/auth/require-user', () => ({ requireUser: vi.fn() }));
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));

import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { Pool } from 'pg';
import * as schema from '@/db/schema';
import { createShare, createThreadSnapshot, findShareById } from '@/lib/db/shares';
import { quantile, seedBenchThread } from './bench-fixture';
import { GET as shareGet } from '../src/app/api/v2/share/[id]/route';

const USER_ID = '11111111-1111-1111-1111-111111111111';
const THREAD_ID = '22222222-2222-2222-2222-222222222222';

const SETUP = [
  `CREATE TABLE users (id uuid PRIMARY KEY, email text UNIQUE NOT NULL)`,
  `CREATE TABLE threads (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), name text,
    source text DEFAULT 'web', client text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now())`,
  `CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), thread_id uuid NOT NULL REFERENCES threads(id),
    role text NOT NULL, content jsonb NOT NULL, agent_name text, source text DEFAULT 'web', client text,
    input_tokens integer, output_tokens integer, thinking_tokens integer, total_tokens integer,
    raw_payload jsonb, tool_calls jsonb, model_provider text, model_id text, created_at timestamptz DEFAULT now())`,
  `CREATE TABLE shares (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), thread_id uuid NOT NULL REFERENCES threads(id),
    content jsonb NOT NULL, created_at timestamptz DEFAULT now())`,
  `INSERT INTO users (id, email) VALUES ('${USER_ID}', 'b@example.com')`,
  `INSERT INTO threads (id, user_id, name) VALUES ('${THREAD_ID}', '${USER_ID}', 'bench')`,
];

async function connect() {
  const serverUrl = process.env.POSTGRES_TEST_URL;
  if (serverUrl) {
    const database = `bench_share_get_${randomUUID().replaceAll('-', '')}`;
    const server = new Pool({ connectionString: serverUrl, max: 1 });
    await server.query(`CREATE DATABASE ${database}`);
    const url = new URL(serverUrl);
    url.pathname = `/${database}`;
    const pool = new Pool({ connectionString: url.toString() });
    return {
      engine: 'postgres',
      db: drizzlePg(pool, { schema }),
      query: async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows,
      close: async () => {
        await pool.end();
        await server.query(`DROP DATABASE IF EXISTS ${database}`);
        await server.end();
      },
    };
  }
  const client = new PGlite();
  return {
    engine: 'pglite',
    db: drizzlePglite(client, { schema }),
    query: async (sql: string, params: unknown[] = []) =>
      (await client.query<Record<string, unknown>>(sql, params)).rows,
    close: () => client.close(),
  };
}

let connection: Awaited<ReturnType<typeof connect>> | undefined;
// Also after a failed run, so no database is left on the server.
afterAll(async () => {
  await connection?.close();
});

it('share GET with and without the documents copied into its snapshot', async () => {
  connection = await connect();
  const { engine, db, query } = connection;
  h.db = db;
  for (const statement of SETUP) await query(statement);
  await seedBenchThread(THREAD_ID);

  const full = await createThreadSnapshot(THREAD_ID, USER_ID);
  if (!full) throw new Error('no snapshot');
  const bare = await createShare({
    threadId: THREAD_ID,
    content: {
      threadName: full.content.threadName,
      messages: full.content.messages.map(({ role, content, createdAt }) => ({ role, content, createdAt })),
    },
  });
  const ids = { with_documents: full.id, without_documents: bare.id };
  type Variant = keyof typeof ids;
  const variants = Object.keys(ids) as Variant[];

  const get = async (id: string) => {
    const res = await shareGet(new NextRequest(`http://localhost/api/v2/share/${id}`), {
      params: Promise.resolve({ id }),
    });
    expect(res.status).toBe(200);
    return res.text();
  };

  // Guards: the documents are there, and the two shares answer alike.
  const documents = full.content.messages.reduce((n, m) => n + (m.documents?.length ?? 0), 0);
  expect(documents).toBeGreaterThan(300);
  const messagesOf = async (id: string) => JSON.parse(await get(id)).messages;
  expect(await messagesOf(full.id)).toEqual(await messagesOf(bare.id));
  expect(await messagesOf(full.id)).toHaveLength(50);

  const size = async (id: string) => {
    const [row] = await query(
      'SELECT pg_column_size(content) AS stored, octet_length(content::text) AS text FROM shares WHERE id = $1',
      [id]
    );
    return { stored_bytes: Number(row.stored), text_bytes: Number(row.text) };
  };

  // `read` is findShareById alone; `handler` is the whole answer.
  const measured = { read: findShareById, handler: get };
  const kinds = ['read', 'handler'] as const;
  const times = { read: { with_documents: [], without_documents: [] }, handler: { with_documents: [], without_documents: [] } } as Record<
    (typeof kinds)[number],
    Record<Variant, number[]>
  >;
  const WARMUP = 50;
  const N = 500;
  for (let i = -WARMUP; i < N; i++) {
    for (const kind of kinds) {
      // Alternate the order each iteration to cancel drift.
      for (const v of i % 2 === 0 ? variants : [...variants].reverse()) {
        const t0 = performance.now();
        await measured[kind](ids[v]);
        const ms = performance.now() - t0;
        if (i >= 0) times[kind][v].push(ms);
      }
    }
  }

  const stats = (xs: number[]) => ({
    median_ms: +quantile(xs, 0.5).toFixed(3),
    p95_ms: +quantile(xs, 0.95).toFixed(3),
  });
  const report = {
    engine,
    documents,
    response_bytes: Buffer.byteLength(await get(full.id)),
    ...Object.fromEntries(
      await Promise.all(
        variants.map(async (v) => [
          v,
          { ...(await size(ids[v])), read: stats(times.read[v]), handler: stats(times.handler[v]) },
        ])
      )
    ),
    handler_median_delta_ms: +(
      quantile(times.handler.with_documents, 0.5) - quantile(times.handler.without_documents, 0.5)
    ).toFixed(3),
  };
  console.log(`BENCH ${JSON.stringify(report, null, 2)}`);
});
