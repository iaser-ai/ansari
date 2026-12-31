import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * Frozen thread-GET contract (spec 73) — the regression test that protects the
 * mobile API contract, which cannot be updated in the field.
 *
 * `formatMessageContent` returns a bare STRING iff `content` is exactly one text
 * block; every assistant message today is exactly that. Tool records live in a
 * separate column precisely so this stays true. Asserted on the SERIALIZED JSON
 * (key enumeration + typeof), through the real GET handler against pglite, with
 * the tool_calls column populated — and on the share snapshot, the second
 * serializing surface.
 */

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

const mockAuthenticateRequest = vi.fn();
vi.mock('@/lib/error-response', () => ({
  createErrorResponse: (message: string, status: number) =>
    new Response(JSON.stringify({ error: message }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
}));
vi.mock('@/lib/auth/require-user', () => ({
  requireUser: (...a: unknown[]) => mockAuthenticateRequest(...a),
}));

vi.mock('@/lib/ai/thread-naming', () => ({ maybeGenerateThreadName: vi.fn() }));
vi.mock('@/lib/facilitator/agent', () => ({ runFacilitator: vi.fn() }));
vi.mock('@sentry/nextjs', () => ({ setTag: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn() }));

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '@/db/schema';
import type { ToolCallRecord } from '@/db/schema';
import { createMessage, createToolCallOrphan } from '@/lib/db/threads';
import { createThreadSnapshot } from '@/lib/db/shares';
import { GET as threadGet } from '../src/app/api/v2/threads/[id]/route';

let client: PGlite;

const USER_ID = '11111111-1111-1111-1111-111111111111';
const THREAD_ID = '22222222-2222-2222-2222-222222222222';
// Explicit, strictly increasing created_at for every multi-message seed (issue #292),
// so the thread order is stated here and does not rest on the clock. Separate pglite
// inserts no longer tie (#558); rows of one transaction do, and then the ORDER BY
// created_at, id tie-break is a random uuid — not insertion order.
const at = (s: number) => new Date(Date.UTC(2026, 8, 1, 12, 0, s));

const RECORDS: ToolCallRecord[] = [
  { type: 'tool_use', id: 'tool_1_1_aaaaa', name: 'search_quran', input: { query: 'الصبر' } },
  {
    type: 'tool_result',
    tool_use_id: 'tool_1_1_aaaaa',
    content: { results: [{ title: 'Quran 2:153', context: 'quran', content: 'يا أيها الذين آمنوا استعينوا بالصبر' }], summary: 'ok' },
    status: 'ok',
    duration_ms: 300,
  },
];

// Today's exact key sets (order included — JSON.stringify preserves insertion order).
const TOP_LEVEL_KEYS = ['thread_id', 'thread_name', 'source', 'created_at', 'updated_at', 'messages'];
const MESSAGE_KEYS = ['id', 'role', 'content', 'agent_name', 'source', 'created_at'];
// `citations` (spec 168): the per-result citability flag on tool records must
// never serialize either.
const TOOL_KEY_PATTERN = /tool_use|tool_result|tool_calls|toolCalls|rawPayload|raw_payload|duration_ms|citations/;
// Provenance columns (issue #99) must never serialize either — same structural
// exclusion (messageReadColumns / share projection), same live-scan discipline.
const PROVENANCE_KEY_PATTERN = /model_provider|modelProvider|model_id|modelId/;

beforeAll(async () => {
  client = new PGlite();
  h.db = drizzle(client, { schema });
  await client.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text UNIQUE NOT NULL,
      password_hash text NOT NULL,
      created_at timestamp with time zone DEFAULT now(),
      updated_at timestamp with time zone DEFAULT now()
    );
    CREATE TABLE threads (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name text,
      source text DEFAULT 'web',
      client text,
      created_at timestamp with time zone DEFAULT now(),
      updated_at timestamp with time zone DEFAULT now()
    );
    CREATE TABLE messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      role text NOT NULL,
      content jsonb NOT NULL,
      agent_name text,
      source text DEFAULT 'web',
      client text,
      input_tokens integer,
      output_tokens integer,
      thinking_tokens integer,
      total_tokens integer,
      raw_payload jsonb,
      tool_calls jsonb,
      model_provider text,
      model_id text,
      created_at timestamp with time zone DEFAULT now()
    );
    CREATE TABLE tool_call_orphans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      reason text NOT NULL,
      source text,
      client text,
      tool_calls jsonb NOT NULL,
      model_provider text,
      model_id text,
      created_at timestamp with time zone DEFAULT now()
    );
    CREATE TABLE shares (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      content jsonb NOT NULL,
      created_at timestamp with time zone DEFAULT now()
    );
  `);
  await client.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)`, [USER_ID, 'c@example.com', 'x']);
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  mockAuthenticateRequest.mockResolvedValue({ user: { id: USER_ID } });
  await client.exec('DELETE FROM threads');
  await client.query(`INSERT INTO threads (id, user_id, name) VALUES ($1, $2, $3)`, [THREAD_ID, USER_ID, 'Sabr']);
});

const ctx = { params: Promise.resolve({ id: THREAD_ID }) };
const getReq = () => new NextRequest(`http://localhost/api/v2/threads/${THREAD_ID}`, { method: 'GET' });

async function seedConversation() {
  await createMessage({ threadId: THREAD_ID, role: 'user', content: [{ type: 'text', text: 'What is sabr?' }], createdAt: at(1) });
  await createMessage({
    threadId: THREAD_ID,
    role: 'assistant',
    createdAt: at(2),
    content: [{ type: 'text', text: 'Sabr is patience.' }],
    agentName: 'facilitator',
    rawPayload: { role: 'model', parts: [{ text: 'Sabr is patience.' }] },
    toolCalls: RECORDS,
    // Populated so the no-serialize assertions below are live (issue #99).
    modelProvider: 'inkling',
    modelId: 'tinker://sft-dpo-bf16',
  });
}

describe('TOOL_KEY_PATTERN is a live scan (negative-tested per lessons-critical)', () => {
  it('matches each known-bad key and not a near-miss', () => {
    for (const bad of ['tool_use', 'tool_result', 'tool_calls', 'toolCalls', 'rawPayload', 'raw_payload', 'duration_ms', 'citations']) {
      expect(JSON.stringify({ [bad]: 1 })).toMatch(TOOL_KEY_PATTERN);
    }
    // Near-misses that legitimately appear in responses must NOT trip the scan.
    expect(JSON.stringify({ thread_name: 'tools of the trade', agent_name: 'facilitator' })).not.toMatch(TOOL_KEY_PATTERN);
    expect(JSON.stringify({ title: 'Quran 2:153', context: 'Retrieved from the Holy Quran' })).not.toMatch(TOOL_KEY_PATTERN);
  });
});

describe('PROVENANCE_KEY_PATTERN is a live scan (negative-tested per lessons-critical)', () => {
  it('matches each known-bad key and not a near-miss', () => {
    for (const bad of ['model_provider', 'modelProvider', 'model_id', 'modelId']) {
      expect(JSON.stringify({ [bad]: 'gemini' })).toMatch(PROVENANCE_KEY_PATTERN);
    }
    // Near-misses: a bare `model`/`id`/`provider` key, or provider VALUES in
    // ordinary content, must not trip the scan.
    expect(JSON.stringify({ model: 'x', id: 1, provider: 'y', content: 'the gemini model id' })).not.toMatch(
      PROVENANCE_KEY_PATTERN
    );
  });
});

describe('GET /api/v2/threads/[id] — frozen contract with tool_calls populated', () => {
  it('a single-text-block assistant message still returns a bare STRING content', async () => {
    await seedConversation();

    const res = await threadGet(getReq(), ctx);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw);

    expect(Object.keys(body)).toEqual(TOP_LEVEL_KEYS);
    expect(body.messages).toHaveLength(2);
    for (const m of body.messages) {
      expect(Object.keys(m)).toEqual(MESSAGE_KEYS);
      expect(typeof m.content).toBe('string');
    }
    expect(body.messages[1].content).toBe('Sabr is patience.');
    // No tool, payload, or provenance key anywhere in the serialized bytes.
    expect(raw).not.toMatch(TOOL_KEY_PATTERN);
    expect(raw).not.toMatch(PROVENANCE_KEY_PATTERN);
  });

  it('a multi-block content still returns the block ARRAY (unchanged branch)', async () => {
    await createMessage({
      threadId: THREAD_ID,
      role: 'assistant',
      content: [
        { type: 'text', text: 'Two' },
        { type: 'text', text: 'blocks' },
      ],
      toolCalls: RECORDS,
    });

    const body = JSON.parse(await (await threadGet(getReq(), ctx)).text());
    expect(Array.isArray(body.messages[0].content)).toBe(true);
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'Two' },
      { type: 'text', text: 'blocks' },
    ]);
  });

  it('orphan rows for the thread are invisible: same messages, same keys', async () => {
    await seedConversation();
    const before = await (await threadGet(getReq(), ctx)).text();

    await createToolCallOrphan({ threadId: THREAD_ID, reason: 'error', toolCalls: RECORDS });

    const after = await (await threadGet(getReq(), ctx)).text();
    expect(after).toBe(before);
  });
});

describe('with records that DO derive documents (spec 168)', () => {
  // Same seed, but the assistant's records carry the spec-168 citability flag,
  // so documents are derivable — the scans run where a leak is actually possible.
  const CITABLE: ToolCallRecord[] = [
    RECORDS[0],
    { ...(RECORDS[1] as Extract<ToolCallRecord, { type: 'tool_result' }>), citations: [{ enabled: true }] },
  ];

  it('thread GET keeps today\'s exact keys and no tool/provenance/citations key; the snapshot too', async () => {
    await createMessage({ threadId: THREAD_ID, role: 'user', content: [{ type: 'text', text: 'What is sabr?' }], createdAt: at(1) });
    await createMessage({
      threadId: THREAD_ID,
      role: 'assistant',
      createdAt: at(2),
      content: [{ type: 'text', text: 'Sabr is patience.' }],
      agentName: 'facilitator',
      toolCalls: CITABLE,
      modelProvider: 'gemini',
      modelId: 'm',
    });

    const raw = await (await threadGet(getReq(), ctx)).text();
    const body = JSON.parse(raw);
    for (const m of body.messages) expect(Object.keys(m)).toEqual(MESSAGE_KEYS);
    expect(raw).not.toMatch(TOOL_KEY_PATTERN);
    expect(raw).not.toMatch(PROVENANCE_KEY_PATTERN);
    expect(raw).not.toContain('documents');

    const share = await createThreadSnapshot(THREAD_ID, USER_ID);
    const snap = JSON.stringify(share!.content);
    // Not vacuous: the snapshot really does carry the derived document…
    expect(share!.content.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(share!.content.messages[1].documents).toHaveLength(1);
    // …on the assistant message only, never the user message.
    expect(share!.content.messages[0]).not.toHaveProperty('documents');
    // …and still no record key.
    expect(snap).not.toMatch(TOOL_KEY_PATTERN);
    expect(snap).not.toMatch(PROVENANCE_KEY_PATTERN);
  });
});

describe('share snapshot — second serializing surface', () => {
  it('serializes no tool, payload, or provenance keys with the columns populated', async () => {
    await seedConversation();
    const share = await createThreadSnapshot(THREAD_ID, USER_ID);
    expect(share).toBeDefined();
    const raw = JSON.stringify(share!.content);
    expect(raw).not.toMatch(TOOL_KEY_PATTERN);
    expect(raw).not.toMatch(PROVENANCE_KEY_PATTERN);
    expect(share!.content.messages.map((m) => Object.keys(m))).toEqual([
      ['role', 'content', 'createdAt'],
      ['role', 'content', 'createdAt'],
    ]);
  });
});
