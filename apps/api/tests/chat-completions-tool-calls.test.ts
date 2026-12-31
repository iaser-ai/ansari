import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * The search history of a /v1/chat/completions answer (#612): stored on the
 * assistant message, or in `tool_call_orphans` for a failed turn, and never in
 * the response. The real route, facilitator, search tool and Mistral client run
 * over pglite, once per provider. Stand-ins: Gemini's stream, `fetch` (Mistral,
 * the search provider and the key check at apps/auth), Sentry and the console.
 */

type GeminiRound = () => AsyncGenerator<unknown>;
const h = vi.hoisted(() => ({ db: null as unknown, geminiRounds: [] as GeminiRound[] }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

vi.mock('@/lib/ai/gemini-client', () => ({
  streamGemini: () => {
    const round = h.geminiRounds.shift();
    if (!round) throw new Error('no round left for Gemini');
    return round();
  },
}));

vi.mock('@sentry/nextjs', () => ({
  setTag: vi.fn(),
  addBreadcrumb: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  captureEvent: vi.fn(),
}));

import * as Sentry from '@sentry/nextjs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '@/db/schema';
import { resetLimitedKeys } from '@/lib/auth-service/limited-keys';
import { resetEnvCache } from '@/lib/config';
import { resetClientOwners } from '@/lib/db/client-owners';
import { resetRateLimitStore } from '@/lib/rate-limit';
import { resetReportFloor } from '@/lib/report';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { POST } from '../src/app/api/v1/chat/completions/route';
import { API_TEST_CLIENT_ID, installApiKeyStub, withApiKey } from './helpers/api-key';
import { answer, failed, RESPONSE_MODEL, toolCall, toolTurn, type Reply } from './helpers/mistral';

const MISTRAL_URL = 'https://api.mistral.ai/v1/chat/completions';
const SEARCH_URL = 'https://api.kalimat.dev/api/v2/search';
const GEMINI_MODEL = 'gemini-that-answered';
/** The model's search, and a word only the search provider's answer holds. */
const QUERY = 'patience-in-hardship';
const FOUND = 'verse-found-by-the-search';
/** Mistral's reasoning, which is stored nowhere (#605). */
const REASONING = 'reasoning-of-the-model';
const ANSWER = 'Sabr is patience.';

const geminiRound = (text: string, calls: Array<{ name: string; args: object }> = []): GeminiRound =>
  async function* () {
    if (text) yield { type: 'text', data: text };
    for (const data of calls) yield { type: 'tool_call', data };
    const parts = [...(text ? [{ text }] : []), ...calls.map((functionCall) => ({ functionCall }))];
    const response = {
      text,
      toolCalls: calls,
      rawPayload: { role: 'model', parts },
      allParts: parts,
      hasThinking: false,
      modelId: GEMINI_MODEL,
      usage: { promptTokenCount: 90, candidatesTokenCount: 15, thoughtsTokenCount: 0, totalTokenCount: 105 },
      finishReason: 'STOP',
    };
    yield { type: 'done', response };
  };

type Turn = 'search' | 'answer' | 'failure';
let mistralReplies: Reply[];

const PROVIDERS = [
  {
    provider: 'gemini',
    model: 'ansari-facilitator',
    modelId: GEMINI_MODEL,
    script: (turns: Turn[]) => {
      const rounds: Record<Turn, GeminiRound> = {
        search: geminiRound('', [{ name: 'search_quran', args: { query: QUERY } }]),
        answer: geminiRound(ANSWER),
        // eslint-disable-next-line require-yield
        failure: async function* () {
          throw new Error('gemini failed');
        },
      };
      h.geminiRounds = turns.map((turn) => rounds[turn]);
    },
  },
  {
    provider: 'mistral',
    model: 'ansari-facilitator-mistral',
    modelId: RESPONSE_MODEL,
    script: (turns: Turn[]) => {
      const replies: Record<Turn, Reply> = {
        search: toolTurn(REASONING, toolCall('call-a', 'search_quran', JSON.stringify({ query: QUERY }))),
        answer: answer(ANSWER),
        failure: failed(500, 'mistral failed'),
      };
      mistralReplies = turns.map((turn) => replies[turn]);
    },
  },
];

const RECORDS = [
  { type: 'tool_use', id: expect.any(String), name: 'search_quran', input: { query: QUERY } },
  {
    type: 'tool_result',
    tool_use_id: expect.any(String),
    content: {
      results: [{ title: 'Quran 2:153', context: expect.any(String), content: expect.stringContaining(FOUND) }],
      summary: expect.any(String),
    },
    status: 'ok',
    duration_ms: expect.any(Number),
    citations: [{ enabled: true }],
  },
];

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  h.db = drizzle(client, { schema });
  await client.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text UNIQUE NOT NULL,
      first_name text,
      last_name text,
      source text DEFAULT 'web',
      registered_via text,
      system_key text UNIQUE,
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
  `);
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  h.geminiRounds = [];
  mistralReplies = [];
  vi.stubEnv('PRIMARY_BACKEND', undefined);
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
  vi.stubEnv('MISTRAL_API_KEY', 'test-mistral-key');
  vi.stubEnv('MISTRAL_BASE_URL', undefined);
  // No rescue on another model: a failure ends the turn.
  vi.stubEnv('TINKER_API_KEY', undefined);
  vi.stubEnv('INKLING_API_KEY', undefined);
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input === MISTRAL_URL) {
      const reply = mistralReplies.shift();
      if (!reply) throw new Error('no reply left for Mistral');
      return reply(init);
    }
    if (input.startsWith(SEARCH_URL)) {
      return Response.json({ data: { results: [{ id: '2:153', text: 'آية الصبر', translatedText: FOUND }] } });
    }
    throw new Error(`unexpected fetch to ${input}`);
  });
  await installApiKeyStub();
  resetRateLimitStore();
  resetLimitedKeys();
  resetClientOwners();
  resetReportFloor();
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  await client.exec('DELETE FROM users');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetEnvCache();
});

async function ask(model: string) {
  const res = await POST(
    new NextRequest('http://localhost/api/v1/chat/completions', {
      method: 'POST',
      headers: withApiKey({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'What is sabr?' }] }),
    })
  );
  return { status: res.status, text: await res.text() };
}

type Row = Record<string, unknown>;
const assistantRows = async () => (await client.query<Row>(`SELECT * FROM messages WHERE role = 'assistant'`)).rows;
const orphanRows = async () => (await client.query<Row>('SELECT * FROM tool_call_orphans')).rows;

/** The 200 body, byte for byte: its keys, their order and their values; only the id and the time are read back. */
function expectAnswerBody(text: string, model: string, usage: { prompt: number; completion: number }) {
  const { id, created } = JSON.parse(text) as { id: string; created: number };
  expect(id).toMatch(/^chatcmpl-[0-9a-f-]{36}$/);
  expect(created).toEqual(expect.any(Number));
  expect(text).toBe(
    `{"id":"${id}","object":"chat.completion","created":${created},"model":"${model}",` +
      `"choices":[{"index":0,"message":{"role":"assistant","content":"${ANSWER}"},"finish_reason":"stop"}],` +
      `"usage":{"prompt_tokens":${usage.prompt},"completion_tokens":${usage.completion},` +
      `"total_tokens":${usage.prompt + usage.completion},"completion_tokens_details":{"reasoning_tokens":0}}}`
  );
}

const FAILED_BODY = JSON.stringify({
  error: { message: FAILURE_TEXTS.default, type: 'server_error', code: 'facilitator_failed' },
});

/** The places an event was sent from. */
const reportedPlaces = () =>
  vi.mocked(Sentry.captureException).mock.calls.map(
    ([, hint]) => (hint as { tags: Record<string, unknown> }).tags['server-error']
  );

/** Runs `run` while the database refuses a row that holds tool records. */
async function withRecordsRefused(table: 'messages' | 'tool_call_orphans', run: () => Promise<void>) {
  await client.exec(`ALTER TABLE ${table} ADD CONSTRAINT records_refused CHECK (tool_calls IS NULL)`);
  try {
    await run();
  } finally {
    await client.exec(`ALTER TABLE ${table} DROP CONSTRAINT records_refused`);
  }
}

describe.each(PROVIDERS)('the search history of an answer from $provider', ({ provider, model, modelId, script }) => {
  const searched = { prompt: 180, completion: 30 };
  const unsearched = provider === 'gemini' ? { prompt: 90, completion: 15 } : { prompt: 100, completion: 20 };

  it('a search is stored on the assistant message, and the response does not show it', async () => {
    script(['search', 'answer']);
    const { status, text } = await ask(model);

    expect(status).toBe(200);
    expectAnswerBody(text, model, searched);

    const rows = await assistantRows();
    expect(rows).toEqual([
      expect.objectContaining({
        content: [{ type: 'text', text: ANSWER }],
        tool_calls: RECORDS,
        raw_payload: null,
        model_provider: provider,
        model_id: modelId,
      }),
    ]);
    const [use, result] = rows[0]!.tool_calls as Array<Record<string, unknown>>;
    expect(result!.tool_use_id).toBe(use!.id);
    expect(JSON.stringify(rows)).not.toContain(REASONING);
    expect(await orphanRows()).toEqual([]);
    expect(reportedPlaces()).toEqual([]);
  });

  it('an answer without a search leaves the column NULL', async () => {
    script(['answer']);
    const { status, text } = await ask(model);

    expect(status).toBe(200);
    expectAnswerBody(text, model, unsearched);
    expect(await assistantRows()).toEqual([expect.objectContaining({ tool_calls: null })]);
    expect(await orphanRows()).toEqual([]);
  });

  it('a turn that searched and then failed: the same 500, no assistant message, one orphan row', async () => {
    script(['search', 'failure']);
    const { status, text } = await ask(model);

    expect(status).toBe(500);
    expect(text).toBe(FAILED_BODY);
    expect(await assistantRows()).toEqual([]);
    const [thread] = (await client.query<Row>('SELECT id FROM threads')).rows;
    const orphans = await orphanRows();
    expect(orphans).toEqual([
      expect.objectContaining({
        thread_id: thread!.id,
        reason: 'error',
        source: API_TEST_CLIENT_ID,
        client: API_TEST_CLIENT_ID,
        tool_calls: RECORDS,
        model_provider: provider,
      }),
    ]);
    expect(JSON.stringify(orphans)).not.toContain(REASONING);
    expect(reportedPlaces()).toEqual([PLACES.chatCompletionsPost]);
  });

  it('a turn that failed without a search leaves no orphan row', async () => {
    script(['failure']);
    const { status, text } = await ask(model);
    expect(status).toBe(500);
    expect(text).toBe(FAILED_BODY);
    expect(await orphanRows()).toEqual([]);
  });

  it('a failed write of the records on an answer: the caller still gets it, the row is lost and reported', async () => {
    await withRecordsRefused('messages', async () => {
      script(['search', 'answer']);
      const { status, text } = await ask(model);
      expect(status).toBe(200);
      expectAnswerBody(text, model, searched);
    });
    expect(await assistantRows()).toEqual([]);
    expect(reportedPlaces()).toEqual([PLACES.chatCompletionsAssistantLog]);
  });

  it('a failed write of the orphan row: the caller still gets the same 500, and both failures are reported', async () => {
    await withRecordsRefused('tool_call_orphans', async () => {
      script(['search', 'failure']);
      const { status, text } = await ask(model);
      expect(status).toBe(500);
      expect(text).toBe(FAILED_BODY);
    });
    expect(await orphanRows()).toEqual([]);
    expect(reportedPlaces()).toEqual([PLACES.toolCallsOrphanPersist, PLACES.chatCompletionsPost]);
  });
});
