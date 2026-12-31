import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * `ansari-facilitator-mistral` on /v1/chat/completions, end to end (#605): the
 * real route, facilitator, tools, Mistral and Inkling clients, configuration and
 * reporting module, over pglite. Stand-ins: `fetch`, which answers by URL for
 * Mistral, Inkling, the search provider and the key check at apps/auth; Gemini,
 * which is counted and always fails; Sentry and the console, which are captured.
 * One test puts a real HTTP server in Mistral's place.
 *
 * Every failure of a call, on both sides of the soft deadline, is in
 * facilitator-mistral.test.ts. Here are those that differ for the route.
 */

const h = vi.hoisted(() => ({ db: null as unknown, geminiCalls: 0 }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

vi.mock('@/lib/ai/gemini-client', () => ({
  // eslint-disable-next-line require-yield
  streamGemini: async function* () {
    h.geminiCalls++;
    throw new Error('gemini failed');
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
import { FACILITATOR_SYSTEM_PROMPT, TOOL_CONTINUATION_DIRECTIVE } from '@/lib/ai/prompts/facilitator';
import { MISTRAL_SEARCH_RULES } from '@/lib/ai/prompts/facilitator-mistral';
import { resetLimitedKeys } from '@/lib/auth-service/limited-keys';
import { resetEnvCache } from '@/lib/config';
import { resetClientOwners } from '@/lib/db/client-owners';
import { HISTORY_REQUEST_TOO_LONG_MESSAGE } from '@/lib/facilitator/history-limit';
import { resetRateLimitStore } from '@/lib/rate-limit';
import { resetReportFloor } from '@/lib/report';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { POST } from '../src/app/api/v1/chat/completions/route';
import { API_TEST_CLIENT_ID, installApiKeyStub, withApiKey } from './helpers/api-key';
import {
  answer,
  chunk,
  cutStream,
  ECHO,
  FAILURES,
  RESPONSE_MODEL,
  stream,
  thinking,
  toolCall,
  usage,
  type Reply,
} from './helpers/mistral';

const MISTRAL_ID = 'ansari-facilitator-mistral';
const MISTRAL_URL = 'https://api.mistral.ai/v1/chat/completions';
const MISTRAL_KEY = 'test-mistral-key';
const INKLING_URL = 'https://inkling.example/v1/chat/completions';
const SEARCH_URL = 'https://api.kalimat.dev/api/v2/search';
/** Planted in Mistral's reasoning. It may go back to Mistral and nowhere else. */
const REASONING = 'reasoning-9c1d-of-the-model';

type SentMessage = { role: string; content: unknown; tool_call_id?: string; name?: string; tool_calls?: unknown };
type SentBody = { messages: SentMessage[]; tools?: Array<{ function: { name: string } }> } & Record<string, unknown>;

const realFetch = globalThis.fetch;
let client: PGlite;
/** What Mistral answers, in order. */
let replies: Reply[];
let mistralBodies: SentBody[];
let mistralHeaders: Headers[];
let inklingCalls: number;
let otherCalls: string[];
let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;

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
  h.geminiCalls = 0;
  replies = [];
  mistralBodies = [];
  mistralHeaders = [];
  inklingCalls = 0;
  otherCalls = [];
  // Mistral, Inkling and Gemini are all configured unless a test says otherwise.
  vi.stubEnv('PRIMARY_BACKEND', undefined);
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
  vi.stubEnv('TINKER_API_KEY', undefined);
  vi.stubEnv('INKLING_API_KEY', 'test-inkling-key');
  vi.stubEnv('INKLING_BASE_URL', INKLING_URL);
  vi.stubEnv('MISTRAL_API_KEY', MISTRAL_KEY);
  for (const name of ['MODEL', 'BASE_URL', 'MAX_TOKENS', 'TIMEOUT_MS', 'REASONING_EFFORT']) {
    vi.stubEnv(`MISTRAL_${name}`, undefined);
  }
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input === MISTRAL_URL) {
      mistralBodies.push(JSON.parse(init?.body as string));
      mistralHeaders.push(new Headers(init?.headers));
      const next = replies.shift();
      if (!next) throw new Error('no reply left for Mistral');
      return next(init);
    }
    if (input === INKLING_URL) {
      inklingCalls++;
      return new Response('inkling failed', { status: 500 });
    }
    if (input.startsWith(SEARCH_URL)) {
      const query = new URL(input).searchParams.get('query');
      return Response.json({ data: { results: [{ id: '2:153', text: 'آية الصبر', translatedText: `A verse found for ${query}` }] } });
    }
    if (input.startsWith('http://127.0.0.1:')) return realFetch(input, init);
    otherCalls.push(input);
    throw new Error(`unexpected fetch to ${input}`);
  });
  // Answers the key check, passes everything else to the stand-in above, and resets the env cache.
  await installApiKeyStub();
  resetRateLimitStore();
  resetLimitedKeys();
  resetClientOwners();
  // The reporter sends only the first event at a place in a window: each test has its own.
  resetReportFloor();
  consoleSpies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {})
  );
  await client.exec('DELETE FROM users');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetEnvCache();
});

const QUESTION = 'What is sabr?';

async function ask(fields: Record<string, unknown> = {}) {
  const res = await POST(
    new NextRequest('http://localhost/api/v1/chat/completions', {
      method: 'POST',
      headers: withApiKey({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ model: MISTRAL_ID, messages: [{ role: 'user', content: QUESTION }], ...fields }),
    })
  );
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
}

type Row = Record<string, unknown>;
const threadRows = async () => (await client.query<Row>('SELECT * FROM threads')).rows;
const messageRows = async () => (await client.query<Row>('SELECT * FROM messages ORDER BY created_at')).rows;
/** The searches of a turn that failed (#612): it has no assistant row to keep them. */
const orphanRows = async () => (await client.query<Row>('SELECT * FROM tool_call_orphans')).rows;

/** Who was asked, and that nothing was fetched from an address this suite does not know. */
function expectCalls(expected: { mistral: number; gemini?: number; inkling?: number }) {
  expect({ mistral: mistralBodies.length, gemini: h.geminiCalls, inkling: inklingCalls, otherCalls }).toEqual({
    gemini: 0,
    inkling: 0,
    otherCalls: [],
    ...expected,
  });
}

/** Everything written, with an error's message, stack, cause and own properties. */
const written = (value: unknown) => inspect(value, { depth: null, maxStringLength: null, maxArrayLength: null, showHidden: true });

/** Which of the places a marker may never reach hold it. */
async function placesHolding(marker: string, response: string): Promise<string[]> {
  const places = {
    response,
    rows: written([
      (await client.query('SELECT * FROM users')).rows,
      await threadRows(),
      await messageRows(),
    ]),
    'orphan rows': written(await orphanRows()),
    log: written(consoleSpies.map((spy) => spy.mock.calls)),
    Sentry: written(Object.values(Sentry).map((spy) => vi.mocked(spy as () => void).mock.calls)),
  };
  return Object.entries(places)
    .filter(([, text]) => text.includes(marker))
    .map(([name]) => name);
}

const TWO_SEARCHES = [
  toolCall('call-a', 'search_quran', '{"query":"patience"}'),
  toolCall('call-b', 'search_quran', '{"query":"gratitude"}', { index: 1 }),
];

const searchTurn = stream(
  chunk({ content: [thinking(REASONING), { type: 'text', text: 'Let me look. ' }] }),
  chunk({ tool_calls: TWO_SEARCHES }, 'tool_calls', usage(80, 10))
);

const finalTurn = stream(
  chunk({ content: [thinking(REASONING), { type: 'text', text: 'Sabr is ' }] }),
  chunk({ content: 'patience.' }, 'stop', usage(100, 20))
);

/** The messages of the call that follows two searches. */
function messagesAfterSearch(text: string) {
  const call = (id: string, query: string) => ({
    id,
    type: 'function',
    function: { name: 'search_quran', arguments: JSON.stringify({ query }) },
  });
  const result = (id: string, query: string) => ({
    role: 'tool',
    tool_call_id: id,
    name: 'search_quran',
    content: expect.stringContaining(`A verse found for ${query}`),
  });
  return [
    { role: 'system', content: `${FACILITATOR_SYSTEM_PROMPT}\n\n${MISTRAL_SEARCH_RULES}` },
    { role: 'user', content: QUESTION },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: [{ type: 'text', text: REASONING }] },
        { type: 'text', text },
      ],
      tool_calls: [call('call-a', 'patience'), call('call-b', 'gratitude')],
    },
    result('call-a', 'patience'),
    result('call-b', 'gratitude'),
    { role: 'user', content: TOOL_CONTINUATION_DIRECTIVE },
  ];
}

describe('a request for the Mistral id', () => {
  it('searches, answers in the unchanged shape, and is stored under the model that answered', async () => {
    replies = [searchTurn, finalTurn];
    const { status, text, json } = await ask({ reasoning_effort: 'low', temperature: 0.3, top_p: 0.5, seed: 7, max_tokens: 500 });

    expect(status).toBe(200);
    expect(json).toEqual({
      id: expect.stringMatching(/^chatcmpl-[0-9a-f-]{36}$/),
      object: 'chat.completion',
      created: expect.any(Number),
      model: MISTRAL_ID,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Let me look. Sabr is patience.' },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: 180,
        completion_tokens: 30,
        total_tokens: 210,
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    });
    expectCalls({ mistral: 2 });

    // What Mistral was sent: these fields and no others, the caller's sampling fields among the absent.
    for (const [i, body] of mistralBodies.entries()) {
      expect(body).toEqual({
        model: 'mistral-5-flash',
        messages: i === 0 ? messagesAfterSearch('').slice(0, 2) : messagesAfterSearch('Let me look. '),
        max_tokens: 32768,
        reasoning_effort: 'low',
        stream: true,
        tools: expect.any(Array),
      });
      expect(body.tools!.map((tool) => tool.function.name)).toEqual([
        'search_quran', 'search_hadith', 'search_mawsuah', 'search_tafsir_encyclopedia',
      ]);
      expect(mistralHeaders[i]!.get('authorization')).toBe(`Bearer ${MISTRAL_KEY}`);
    }

    const [thread, ...otherThreads] = await threadRows();
    expect(otherThreads).toEqual([]);
    expect(thread).toMatchObject({ source: API_TEST_CLIENT_ID, client: API_TEST_CLIENT_ID });
    const stored = { thread_id: thread!.id, source: API_TEST_CLIENT_ID, client: API_TEST_CLIENT_ID, raw_payload: null };
    expect(await messageRows()).toEqual([
      expect.objectContaining({
        ...stored,
        role: 'user',
        content: [{ type: 'text', text: QUESTION }],
        tool_calls: null,
        model_provider: null,
        model_id: null,
      }),
      expect.objectContaining({
        ...stored,
        role: 'assistant',
        content: [{ type: 'text', text: 'Let me look. Sabr is patience.' }],
        // The two searches (#612); chat-completions-tool-calls.test.ts pins what a record holds.
        tool_calls: ['patience', 'gratitude'].flatMap((query) => [
          expect.objectContaining({ type: 'tool_use', name: 'search_quran', input: { query } }),
          expect.objectContaining({ type: 'tool_result', status: 'ok' }),
        ]),
        input_tokens: 180,
        output_tokens: 30,
        thinking_tokens: 0,
        total_tokens: 210,
        model_provider: 'mistral',
        model_id: RESPONSE_MODEL,
      }),
    ]);

    // The reasoning went back to Mistral (above) and nowhere else.
    expect(await placesHolding(REASONING, text)).toEqual([]);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('uses the configured effort when the caller names none', async () => {
    vi.stubEnv('MISTRAL_REASONING_EFFORT', 'max');
    resetEnvCache();
    replies = [answer('Sabr is patience.')];
    expect((await ask()).status).toBe(200);
    expect(mistralBodies.map((body) => body.reasoning_effort)).toEqual(['max']);
  });

  it('letter-answer mode: the caller\'s small max_tokens never reaches Mistral', async () => {
    replies = [answer('The answer is B.')];
    const { json } = await ask({ max_tokens: 16 });
    expect(json.choices[0].message.content).toBe('B');
    expect(mistralBodies.map((body) => body.max_tokens)).toEqual([32768]);
    expect(mistralBodies[0]!.messages.at(-1)!.content).toContain('Reply with only the single letter');
  });

  it('without a key: 503, nothing stored, nobody asked', async () => {
    vi.stubEnv('MISTRAL_API_KEY', undefined);
    resetEnvCache();
    const { status, json } = await ask();
    expect(status).toBe(503);
    expect(json.error).toEqual({
      message: FAILURE_TEXTS.mistralNotConfigured,
      type: 'server_error',
      code: 'mistral_not_configured',
    });
    expectCalls({ mistral: 0 });
    expect(await threadRows()).toEqual([]);
  });

  it.each([
    { name: 'the whole answer', fields: {}, partial: 'Prayer is', closing: 'Sabr is patience.', expected: 'Let me look. Sabr is patience.' },
    // The first letter that stands alone is the answer, so a leftover "A" would win.
    { name: 'a letter', fields: { max_tokens: 16 }, partial: 'A is wrong', closing: 'B', expected: 'B' },
  ])('a call that fails after the soft deadline leaves nothing in the closing answer: $name', async ({ fields, partial, closing, expected }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cut = cutStream([chunk({ content: partial })]);
    replies = [
      searchTurn,
      (init) => {
        vi.setSystemTime(Date.now() + 100_000);
        return cut(init);
      },
      answer(closing),
    ];
    const { status, json } = await ask(fields);

    expect(status).toBe(200);
    expectCalls({ mistral: 3 });
    expect(json.choices[0].message.content).toBe(expected);
    expect((await messageRows()).filter((row) => row.role === 'assistant').map((row) => row.content)).toEqual([
      [{ type: 'text', text: expected }],
    ]);
  });

  it('the thread history limit answers first', async () => {
    vi.stubEnv('THREAD_HISTORY_WARN_TOKENS', '100');
    vi.stubEnv('THREAD_HISTORY_BLOCK_TOKENS', '200');
    resetEnvCache();
    const { status, json } = await ask({ messages: [{ role: 'user', content: 'a'.repeat(800) }] });
    expect(status).toBe(400);
    expect(json.error).toEqual({
      message: HISTORY_REQUEST_TOO_LONG_MESSAGE,
      type: 'invalid_request_error',
      code: 'context_length_exceeded',
    });
    expectCalls({ mistral: 0 });
    expect(await threadRows()).toEqual([]);
  });
});

describe('a request for the Mistral id that fails', () => {
  it.each(
    [
      'HTTP 422 that echoes the input',
      'an echo in the code of a failed status',
      'an error frame with a code',
      'a stream that ends early',
      'a prompt refused as too long, wording 1',
      'a prompt refused as too long, wording 2',
    ].map((name) => FAILURES.find((failure) => failure.name === name)!)
  )('$name: 500 after one call, with the code in the log and in Sentry only', async ({ reply, code }) => {
    replies = [reply, answer('never asked for')];
    const { status, text, json } = await ask();

    expect(status).toBe(500);
    expect(json).toEqual({
      error: {
        message: code === 'mistral_prompt_too_long' ? FAILURE_TEXTS.conversationTooLong : FAILURE_TEXTS.default,
        type: 'server_error',
        code: 'facilitator_failed',
      },
    });
    expectCalls({ mistral: 1 });

    expect(console.error).toHaveBeenCalledWith('[chat-completions] facilitator error:', { name: 'MistralError', code });
    expect(vi.mocked(Sentry.captureException).mock.calls).toEqual([
      [
        expect.objectContaining({ name: 'MistralError', message: `${PLACES.chatCompletionsPost} (code ${code})` }),
        expect.objectContaining({ tags: { 'server-error': PLACES.chatCompletionsPost } }),
      ],
    ]);
    expect(text).not.toContain(code);

    // The question is kept; no answer is.
    expect((await messageRows()).map((row) => row.role)).toEqual(['user']);
    expect(await placesHolding(ECHO, text)).toEqual([]);
  });

  it('after a search: the reasoning is in no answer, row, log line or event', async () => {
    replies = [searchTurn, FAILURES[0]!.reply];
    const { status, text } = await ask();
    expect(status).toBe(500);
    expectCalls({ mistral: 2 });
    expect(JSON.stringify(mistralBodies[1])).toContain(REASONING);
    // The searches were kept: without this row the check below would have nothing to look at.
    expect(await orphanRows()).toEqual([
      expect.objectContaining({
        reason: 'error',
        model_provider: 'mistral',
        tool_calls: ['patience', 'gratitude'].flatMap((query) => [
          expect.objectContaining({ type: 'tool_use', name: 'search_quran', input: { query } }),
          expect.objectContaining({ type: 'tool_result', status: 'ok' }),
        ]),
      }),
    ]);
    expect(await placesHolding(REASONING, text)).toEqual([]);
    expect(await placesHolding(ECHO, text)).toEqual([]);
  });

  it('the search for a marker finds one planted in each place', async () => {
    const marker = 'planted-marker';
    expect(await placesHolding(marker, 'no marker')).toEqual([]);
    expect(await placesHolding(marker, `an answer with ${marker}`)).toEqual(['response']);

    await client.query('INSERT INTO users (email) VALUES ($1)', [`${marker}@example.com`]);
    expect(await placesHolding(marker, '')).toEqual(['rows']);
    await client.exec('DELETE FROM users');

    await client.query(
      `WITH u AS (INSERT INTO users (email) VALUES ('someone@example.com') RETURNING id),
            t AS (INSERT INTO threads (user_id) SELECT id FROM u RETURNING id)
       INSERT INTO tool_call_orphans (thread_id, reason, tool_calls) SELECT id, 'error', $1::jsonb FROM t`,
      [JSON.stringify([{ type: 'tool_use', id: 'a', name: 'search_quran', input: { query: marker } }])]
    );
    expect(await placesHolding(marker, '')).toEqual(['orphan rows']);
    await client.exec('DELETE FROM users');

    console.warn('a line', { error: new Error('outer', { cause: new Error(marker) }) });
    expect(await placesHolding(marker, '')).toEqual(['log']);
    vi.mocked(console.warn).mockClear();

    Sentry.captureException(Object.assign(new Error('x'), { detail: { deep: [marker] } }));
    expect(await placesHolding(marker, '')).toEqual(['Sentry']);
  });
});

describe('a request for another id, with Mistral configured', () => {
  it.each([
    ['the default id, Gemini failing and Inkling not configured', 'ansari-facilitator', false, { gemini: 1, inkling: 0 }],
    ['the default id, Gemini and Inkling both failing', 'ansari-facilitator', true, { gemini: 1, inkling: 1 }],
    ['the Inkling id, Inkling failing', 'ansari-facilitator-inkling', true, { gemini: 0, inkling: 1 }],
  ])('never reaches Mistral: %s', async (_name, model, inklingConfigured, others) => {
    if (!inklingConfigured) vi.stubEnv('INKLING_API_KEY', undefined);
    resetEnvCache();
    const { status, json } = await ask({ model, reasoning_effort: 'low' });
    expect(status).toBe(500);
    expect(json.error.code).toBe('facilitator_failed');
    expectCalls({ mistral: 0, ...others });
  });
});

describe('over a real connection', () => {
  let server: Server;
  /** The streams the server answers with, in order. */
  let streams: string[];

  beforeEach(async () => {
    streams = [];
    server = createServer((req, res) => {
      const received: Buffer[] = [];
      req.on('data', (piece: Buffer) => received.push(piece));
      req.on('end', async () => {
        mistralBodies.push(JSON.parse(Buffer.concat(received).toString('utf8')));
        const next = streams.shift();
        if (next === undefined) {
          res.writeHead(500).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        // Pieces of a size that falls inside lines and inside Arabic letters.
        const bytes = Buffer.from(next, 'utf8');
        for (let at = 0; at < bytes.length; at += 61) {
          res.write(bytes.subarray(at, at + 61));
          await new Promise((resolve) => setImmediate(resolve));
        }
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    vi.stubEnv('MISTRAL_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`);
    resetEnvCache();
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const sse = (...chunks: object[]) => `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`;

  it('two parallel calls in interleaved fragments: each result goes back under its own call', async () => {
    const piece = (index: number, args: string, start: object = {}) =>
      chunk({ tool_calls: [{ index, ...start, function: { arguments: args, ...('id' in start ? { name: 'search_quran' } : {}) } }] });
    streams = [
      sse(
        chunk({ content: [thinking(REASONING.slice(0, 9))] }),
        chunk({ content: [thinking(REASONING.slice(9)), { type: 'text', text: 'سأبحث' }] }),
        chunk({ content: ' الآن. ' }),
        piece(0, '{"que', { id: 'call-a' }),
        piece(1, '{"query":"gra', { id: 'call-b' }),
        piece(0, 'ry":"patience"}'),
        piece(1, 'titude"}'),
        chunk({}, 'tool_calls', usage(80, 10))
      ),
      sse(chunk({ content: 'الصبر ' }), chunk({ content: 'ضياء.' }, 'stop', usage(100, 20))),
    ];
    const { status, text, json } = await ask();

    expect(status).toBe(200);
    expect(json.choices[0].message.content).toBe('سأبحث الآن. الصبر ضياء.');
    expectCalls({ mistral: 2 });
    expect(mistralBodies[1]!.messages).toEqual(messagesAfterSearch('سأبحث الآن. '));
    expect((await messageRows()).at(-1)).toMatchObject({ model_provider: 'mistral', model_id: RESPONSE_MODEL });
    expect(await placesHolding(REASONING, text)).toEqual([]);
  });
});
