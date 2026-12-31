/**
 * Tests for the OpenAI-compatible /v1/chat/completions adapter (Spec 19).
 *
 * Behavior under test:
 *  - Auth: the caller presents an `api` service key (#441), verified at
 *    apps/auth per request. Here that one call is stubbed with a valid answer
 *    (helpers/api-key.ts); the gate's own cases are in
 *    chat-completions-key.test.ts.
 *  - Body validation: stream:true → 400, invalid JSON → 400.
 *  - Letter-answer mode kicks in when max_tokens <= 16 or the prompt
 *    contains an MCQ pattern; the response content is reduced to the
 *    single letter the model emitted.
 *  - Response envelope matches OpenAI chat.completion shape and surfaces
 *    token usage from the facilitator.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  installApiKeyStub,
  withApiKey,
  API_TEST_CLIENT_ID,
  type ApiKeyStub,
} from './helpers/api-key';

let keyStub: ApiKeyStub;

beforeEach(async () => {
  vi.resetModules();
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.KALEMAT_API_KEY = 'test-kalemat-key';
  process.env.USUL_API_TOKEN = 'test-usul-token';
  process.env.ENVIRONMENT = 'development';
  // Inkling (issue #74) is opt-in per test; default = unset.
  delete process.env.TINKER_API_KEY;
  // Mistral (issue #605) too.
  delete process.env.MISTRAL_API_KEY;
  keyStub = await installApiKeyStub();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// Default-allow mocks for DB and facilitator. Individual tests override.
const mockGetOrCreateSystemUser = vi.fn();
const mockCreateThread = vi.fn();
const mockCreateMessage = vi.fn();
const mockRunFacilitator = vi.fn();

vi.mock('@/lib/db/users', () => ({
  getOrCreateSystemUser: (...args: unknown[]) => mockGetOrCreateSystemUser(...args),
}));
vi.mock('@/lib/db/threads', () => ({
  createThread: (...args: unknown[]) => mockCreateThread(...args),
  createMessage: (...args: unknown[]) => mockCreateMessage(...args),
}));

// The route wraps pre-stream persistence in db.transaction (issue #20);
// pass the callback straight through so the mocked helpers above still run.
vi.mock('@/lib/db/index', () => ({
  db: { transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) },
}));
vi.mock('@/lib/facilitator/agent', () => ({
  runFacilitator: (...args: unknown[]) => mockRunFacilitator(...args),
}));
vi.mock('@sentry/nextjs', () => ({
  setTag: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

const SYSTEM_USER = {
  id: 'leaderboard-system-user-id',
  email: 'leaderboard@system.ansari.chat',
  passwordHash: 'nologin',
  firstName: 'Leaderboard',
  lastName: 'System User',
  source: 'leaderboard',
  createdAt: new Date(),
  updatedAt: new Date(),
};

const MOCK_THREAD = {
  id: 'leaderboard-thread-id-1',
  userId: SYSTEM_USER.id,
  name: null,
  source: 'leaderboard',
  createdAt: new Date(),
  updatedAt: new Date(),
};

function makeRequest(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function* facilitatorEmits(text: string, usage?: Record<string, number>) {
  yield { type: 'text' as const, data: text };
  yield {
    type: 'done' as const,
    data: '',
    usage: usage
      ? {
          promptTokenCount: usage.prompt ?? 0,
          candidatesTokenCount: usage.candidates ?? 0,
          thoughtsTokenCount: usage.thoughts ?? 0,
          totalTokenCount: usage.total ?? 0,
        }
      : undefined,
  };
}

function setupSuccessfulMocks(text = 'Sample answer', usage?: Record<string, number>) {
  mockGetOrCreateSystemUser.mockResolvedValue(SYSTEM_USER);
  mockCreateThread.mockResolvedValue(MOCK_THREAD);
  mockCreateMessage.mockResolvedValue({ id: 'msg-1' });
  mockRunFacilitator.mockReturnValue(facilitatorEmits(text, usage));
}

const AUTH = withApiKey();
const MCQ_PROMPT =
  'Which of the following is a pillar of Islam?\nA) Salah\nB) Yoga\nC) Meditation\nD) Tai chi';

describe('POST /v1/chat/completions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupSuccessfulMocks();
  });

  it('rejects requests without a bearer token (401)', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest({ model: 'ansari-facilitator', messages: [{ role: 'user', content: 'hi' }] })
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe('invalid_api_key');
  });

  it('a request without a key is refused before the body is read, with no call to apps/auth', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(makeRequest('{not valid json'));
    expect(res.status).toBe(401);
    expect(keyStub.verifyCalls()).toBe(0);
    expect(mockRunFacilitator).not.toHaveBeenCalled();
  });

  it('a request with a key is verified at apps/auth once', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest({ model: 'ansari-facilitator', messages: [{ role: 'user', content: 'hi' }] }, AUTH)
    );
    expect(res.status).toBe(200);
    expect(keyStub.verifyCalls()).toBe(1);
  });

  it('rejects stream:true requests (400)', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        { model: 'ansari-facilitator', messages: [{ role: 'user', content: 'hi' }], stream: true },
        AUTH
      )
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('streaming_unsupported');
  });

  it('rejects invalid JSON bodies (400)', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(makeRequest('{not valid json', AUTH));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('invalid_json');
  });

  it('returns OpenAI-shaped envelope with usage when present', async () => {
    setupSuccessfulMocks('The answer is patience.', {
      prompt: 100, candidates: 5, thoughts: 12, total: 117,
    });
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        { model: 'ansari-facilitator', messages: [{ role: 'user', content: 'Tell me about patience.' }] },
        AUTH
      )
    );
    expect(res.status).toBe(200);
    // Endpoint→identity mapping (#441, Amendment A2): the owner is the system
    // account of the key's client, resolved by its derived system key.
    expect(mockGetOrCreateSystemUser).toHaveBeenCalledWith(
      expect.objectContaining({ systemKey: `client:${API_TEST_CLIENT_ID}`, source: API_TEST_CLIENT_ID })
    );
    const body = await res.json();
    expect(body.object).toBe('chat.completion');
    // Response.model is the backend's id, not the caller's input, per OpenAI spec.
    expect(body.model).toBe('ansari-facilitator');
    expect(body.choices[0].message.role).toBe('assistant');
    expect(body.choices[0].message.content).toBe('The answer is patience.');
    expect(body.choices[0].finish_reason).toBe('stop');
    expect(body.usage).toEqual({
      prompt_tokens: 100,
      completion_tokens: 5,
      total_tokens: 117,
      completion_tokens_details: { reasoning_tokens: 12 },
    });
  });

  it('letter-answer mode: reduces content to a single letter when max_tokens<=16', async () => {
    setupSuccessfulMocks('Answer: B');
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        {
          model: 'ansari-facilitator',
          messages: [{ role: 'user', content: 'Which letter? A B C D' }],
          max_tokens: 8,
        },
        AUTH
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.choices[0].message.content).toBe('B');
  });

  it('letter-answer mode: triggers on MCQ prompt shape even at default max_tokens', async () => {
    setupSuccessfulMocks('A');
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest({ model: 'ansari-facilitator', messages: [{ role: 'user', content: MCQ_PROMPT }] }, AUTH)
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.choices[0].message.content).toBe('A');
  });

  it('non-letter mode: leaves full prose intact', async () => {
    setupSuccessfulMocks('Patience is mentioned many times.');
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        {
          model: 'ansari-facilitator',
          messages: [{ role: 'user', content: 'What does the Quran say about patience?' }],
        },
        AUTH
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.choices[0].message.content).toBe('Patience is mentioned many times.');
  });

  it('logs the assistant message with token counts when usage is present', async () => {
    setupSuccessfulMocks('Some answer', { prompt: 10, candidates: 2, thoughts: 3, total: 15 });
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    await POST(
      makeRequest(
        { model: 'ansari-facilitator', messages: [{ role: 'user', content: 'What about sabr?' }] },
        AUTH
      )
    );
    // Last createMessage call is the assistant row
    const assistantCalls = mockCreateMessage.mock.calls.filter(
      ([arg]) => (arg as { role: string }).role === 'assistant'
    );
    expect(assistantCalls.length).toBe(1);
    expect(assistantCalls[0][0]).toMatchObject({
      role: 'assistant',
      source: API_TEST_CLIENT_ID,
      inputTokens: 10,
      outputTokens: 2,
      thinkingTokens: 3,
      totalTokens: 15,
    });
  });

  it("attributes the thread + messages to the key's client, never to X-Ansari-Client (source is the key's client too) — #441", async () => {
    setupSuccessfulMocks('Some answer');
    const { POST } = await import('../src/app/api/v1/chat/completions/route');

    await POST(
      makeRequest(
        { model: 'ansari-facilitator', messages: [{ role: 'user', content: 'What about sabr?' }] },
        { ...AUTH, 'X-Ansari-Client': 'muslimpedia' }
      )
    );

    // Thread carries client (not just messages), and source is the same id.
    expect(mockCreateThread).toHaveBeenCalledWith(
      expect.objectContaining({ source: API_TEST_CLIENT_ID, client: API_TEST_CLIENT_ID }),
      expect.anything()
    );
    expect(mockCreateMessage.mock.calls.length).toBeGreaterThan(0);
    for (const [arg] of mockCreateMessage.mock.calls) {
      expect(arg).toEqual(
        expect.objectContaining({ source: API_TEST_CLIENT_ID, client: API_TEST_CLIENT_ID })
      );
    }
  });

  it("client is the key's client when the header is absent — #441", async () => {
    setupSuccessfulMocks('Some answer');
    const { POST } = await import('../src/app/api/v1/chat/completions/route');

    await POST(
      makeRequest({ model: 'ansari-facilitator', messages: [{ role: 'user', content: 'Q' }] }, AUTH)
    );

    expect(mockCreateThread).toHaveBeenCalledWith(
      expect.objectContaining({ source: API_TEST_CLIENT_ID, client: API_TEST_CLIENT_ID }),
      expect.anything()
    );
  });
});

// Issue #403: the length cap is per role. An assistant message is one of Ansari's
// own answers replayed as history, and those run past 8,000 characters (taqwabench's
// JaleesBench run lost two conversations to the old flat cap), so it may be up to
// 32,000; user and system messages keep 8,000. The 400 names the message and the limit.
describe('message length caps (issue #403)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupSuccessfulMocks();
  });

  const history = (assistantChars: number) => [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'a'.repeat(assistantChars) },
    { role: 'user', content: 'Follow-up' },
  ];

  it.each([8001, 32000])('accepts an assistant message of %i characters and replays it whole', async (chars) => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(makeRequest({ messages: history(chars) }, AUTH));

    expect(res.status).toBe(200);
    const sent = mockRunFacilitator.mock.calls[0][0];
    expect(sent[1]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'a'.repeat(chars) }] });
  });

  it('refuses an assistant message of 32,001 characters, naming the message and the limit', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(makeRequest({ messages: history(32001) }, AUTH));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: {
        message:
          'messages.1.content: this assistant message is 32001 characters long; the limit for assistant messages is 32000',
        type: 'invalid_request_error',
        code: 'invalid_body',
      },
    });
    expect(mockRunFacilitator).not.toHaveBeenCalled();
    expect(mockCreateThread).not.toHaveBeenCalled();
    expect(mockCreateMessage).not.toHaveBeenCalled();
  });

  it.each(['user', 'system'])('a %s message keeps the 8,000 cap: 8,000 passes, 8,001 is refused', async (role) => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const messages = (chars: number) => [
      { role, content: 'a'.repeat(chars) },
      { role: 'user', content: 'Question' },
    ];

    expect((await POST(makeRequest({ messages: messages(8000) }, AUTH))).status).toBe(200);

    const res = await POST(makeRequest({ messages: messages(8001) }, AUTH));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe(
      `messages.0.content: this ${role} message is 8001 characters long; the limit for ${role} messages is 8000`
    );
  });

  it('reports every over-long message, each with its own index and limit', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        {
          messages: [
            { role: 'user', content: 'a'.repeat(9000) },
            { role: 'assistant', content: 'a'.repeat(40000) },
            { role: 'user', content: 'Follow-up' },
          ],
        },
        AUTH
      )
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe(
      'messages.0.content: this user message is 9000 characters long; the limit for user messages is 8000; ' +
        'messages.1.content: this assistant message is 40000 characters long; the limit for assistant messages is 32000'
    );
  });

  // The production bundle drops the step that installs the library's default
  // messages, and every 400 without wording of its own then read "Invalid input"
  // (seen on staging). The route passes the messages to the parse itself, so the
  // text does not depend on that default. Removed here to stand in for the bundle.
  it('says what is wrong with a field even when the library has no default messages', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const { z } = await import('zod');
    const installed = z.config().localeError;
    z.config({ localeError: () => undefined });
    try {
      const bare = z.string().safeParse(1);
      expect(bare.error?.issues[0].message).toBe('Invalid input');

      const res = await POST(makeRequest({ messages: [{ role: 'tool', content: 'x' }] }, AUTH));
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toBe(
        'messages.0.role: Invalid option: expected one of "system"|"user"|"assistant"'
      );
    } finally {
      z.config({ localeError: installed });
    }
  });

  it('refuses an empty message in plain words', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(makeRequest({ messages: [{ role: 'user', content: '' }] }, AUTH));

    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('messages.0.content: must not be empty');
  });
});

describe('model routing (issue #74)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupSuccessfulMocks();
  });

  it('unknown model id → 400 model_not_found, facilitator never invoked', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        { model: 'ansari-facilitator-inklng', messages: [{ role: 'user', content: 'Q' }] },
        AUTH
      )
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('model_not_found');
    expect(mockRunFacilitator).not.toHaveBeenCalled();
  });

  it('omitted model → Gemini pipeline, response model is ansari-facilitator', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest({ messages: [{ role: 'user', content: 'Q' }] }, AUTH)
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model).toBe('ansari-facilitator');
    expect(mockRunFacilitator).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      expect.objectContaining({ provider: 'gemini' })
    );
  });

  it('ansari-facilitator-inkling → provider inkling threads to the facilitator, model echoed', async () => {
    process.env.TINKER_API_KEY = 'test-tinker-key';
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        { model: 'ansari-facilitator-inkling', messages: [{ role: 'user', content: 'Q' }] },
        AUTH
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model).toBe('ansari-facilitator-inkling');
    expect(mockRunFacilitator).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      expect.objectContaining({ provider: 'inkling' })
    );
  });

  it('ansari-facilitator-inkling without TINKER_API_KEY → 503, facilitator never invoked', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        { model: 'ansari-facilitator-inkling', messages: [{ role: 'user', content: 'Q' }] },
        AUTH
      )
    );
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error.code).toBe('inkling_not_configured');
    expect(mockRunFacilitator).not.toHaveBeenCalled();
  });

  it('ansari-facilitator works with TINKER_API_KEY unset (unaffected)', async () => {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        { model: 'ansari-facilitator', messages: [{ role: 'user', content: 'Q' }] },
        AUTH
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model).toBe('ansari-facilitator');
  });
});

// Issue #605: the Mistral id. What it does below the facilitator is in
// mistral-endpoint.test.ts; here the facilitator is mocked, and what counts is
// what reaches it.
describe('the Mistral model id (issue #605)', () => {
  const MISTRAL_ID = 'ansari-facilitator-mistral';
  const OTHER_IDS = ['ansari-facilitator', 'ansari-facilitator-inkling'];
  const BAD_EFFORTS = ['medium', 'none', 'HIGH', ' high', '', 'invalid', 0, 1, true, false, [], ['high'], {}, { effort: 'high' }];

  beforeEach(() => {
    vi.clearAllMocks();
    setupSuccessfulMocks();
  });

  async function ask(fields: Record<string, unknown>) {
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(makeRequest({ messages: [{ role: 'user', content: 'Q' }], ...fields }, AUTH));
    return { status: res.status, body: await res.json() };
  }

  function expectNothingDone() {
    expect(mockRunFacilitator).not.toHaveBeenCalled();
    expect(mockGetOrCreateSystemUser).not.toHaveBeenCalled();
    expect(mockCreateThread).not.toHaveBeenCalled();
    expect(mockCreateMessage).not.toHaveBeenCalled();
  }

  it.each([
    ['low', 'low'],
    ['high', 'high'],
    ['max', 'max'],
    ['null', null],
    ['absent', undefined],
  ])('reaches the facilitator as provider mistral, with the effort asked for: %s', async (_name, effort) => {
    process.env.MISTRAL_API_KEY = 'test-mistral-key';
    const { status, body } = await ask({ model: MISTRAL_ID, reasoning_effort: effort });
    expect(status).toBe(200);
    expect(body.model).toBe(MISTRAL_ID);
    expect(mockRunFacilitator).toHaveBeenCalledTimes(1);
    expect(mockRunFacilitator.mock.calls[0][2]).toEqual({
      provider: 'mistral',
      reasoningEffort: effort ?? undefined,
    });
  });

  describe.each([
    ['with a key', 'test-mistral-key'],
    ['without a key', undefined],
  ])('%s', (_name, key) => {
    it.each(BAD_EFFORTS.map((effort) => [JSON.stringify(effort), effort]))(
      'refuses the effort %s, naming the field and the values',
      async (_json, effort) => {
        if (key) process.env.MISTRAL_API_KEY = key;
        const { status, body } = await ask({ model: MISTRAL_ID, reasoning_effort: effort });
        expect(status).toBe(400);
        expect(body).toEqual({
          error: {
            message: 'reasoning_effort: must be one of low, high, max',
            type: 'invalid_request_error',
            code: 'invalid_body',
          },
        });
        expectNothingDone();
      }
    );
  });

  it.each(OTHER_IDS.flatMap((id) => ['low', null, ...BAD_EFFORTS].map((effort) => [id, JSON.stringify(effort), effort])))(
    '%s ignores the effort %s',
    async (model, _json, effort) => {
      process.env.TINKER_API_KEY = 'test-tinker-key';
      process.env.MISTRAL_API_KEY = 'test-mistral-key';
      const { status } = await ask({ model, reasoning_effort: effort });
      expect(status).toBe(200);
      expect(mockRunFacilitator.mock.calls[0][2]).toEqual({
        provider: model === 'ansari-facilitator' ? 'gemini' : 'inkling',
        reasoningEffort: undefined,
      });
    }
  );

  it('without a key → 503 mistral_not_configured, whatever else is configured; nothing stored, no model called', async () => {
    process.env.TINKER_API_KEY = 'test-tinker-key';
    const { status, body } = await ask({ model: MISTRAL_ID, reasoning_effort: 'low' });
    expect(status).toBe(503);
    expect(body).toEqual({
      error: {
        message: "Model 'ansari-facilitator-mistral' is not configured on this server (MISTRAL_API_KEY unset).",
        type: 'server_error',
        code: 'mistral_not_configured',
      },
    });
    expectNothingDone();
  });

  it("a Mistral key does not configure Inkling: its 503 is what it was", async () => {
    process.env.MISTRAL_API_KEY = 'test-mistral-key';
    const { status, body } = await ask({ model: 'ansari-facilitator-inkling' });
    expect(status).toBe(503);
    expect(body).toEqual({
      error: {
        message:
          "Model 'ansari-facilitator-inkling' is not configured on this server (INKLING_API_KEY/TINKER_API_KEY unset).",
        type: 'server_error',
        code: 'inkling_not_configured',
      },
    });
    expectNothingDone();
  });

  it('streaming is refused for it as for the others, before its effort is read', async () => {
    const { status, body } = await ask({ model: MISTRAL_ID, stream: true, reasoning_effort: 'medium' });
    expect(status).toBe(400);
    expect(body.error.code).toBe('streaming_unsupported');
  });

  it('an unknown id is told the three served ids, in order', async () => {
    const { status, body } = await ask({ model: 'mistral-5-flash', reasoning_effort: 'medium' });
    expect(status).toBe(400);
    expect(body).toEqual({
      error: {
        message:
          "Unknown model 'mistral-5-flash'. Available models: ansari-facilitator, ansari-facilitator-inkling, ansari-facilitator-mistral.",
        type: 'invalid_request_error',
        code: 'model_not_found',
      },
    });
    expectNothingDone();
  });

  it('the listing holds the three ids, the new one last, with or without a key', async () => {
    const { GET } = await import('../src/app/api/v1/chat/completions/route');
    expect(await (await GET()).json()).toEqual({
      object: 'endpoint',
      name: 'ansari-facilitator',
      models: ['ansari-facilitator', 'ansari-facilitator-inkling', MISTRAL_ID],
      healthy: true,
    });
  });
});

describe('GET /v1/chat/completions (health check)', () => {
  it('returns 200 with a small JSON body', async () => {
    const { GET } = await import('../src/app/api/v1/chat/completions/route');
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.healthy).toBe(true);
    expect(body.name).toBe('ansari-facilitator');
  });
});

// Issue #400: a request whose history is at or over the block threshold is refused
// as invalid input, in the OpenAI error shape, before anything is saved and with no
// model call. No warning is ever appended: it would corrupt a benchmark answer.
describe('thread history limit (issue #400)', () => {
  async function withThresholds(warn: number, block: number) {
    vi.stubEnv('THREAD_HISTORY_WARN_TOKENS', String(warn));
    vi.stubEnv('THREAD_HISTORY_BLOCK_TOKENS', String(block));
    (await import('@/lib/config')).resetEnvCache();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setupSuccessfulMocks('B');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    (await import('@/lib/config')).resetEnvCache();
  });

  it('at the block threshold: 400 context_length_exceeded, nothing saved, no model call', async () => {
    await withThresholds(100, 200);
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const { HISTORY_REQUEST_TOO_LONG_MESSAGE } = await import('@/lib/facilitator/history-limit');
    const res = await POST(makeRequest({ messages: [{ role: 'user', content: 'a'.repeat(800) }] }, AUTH));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: {
        message: HISTORY_REQUEST_TOO_LONG_MESSAGE,
        type: 'invalid_request_error',
        code: 'context_length_exceeded',
      },
    });
    expect(mockRunFacilitator).not.toHaveBeenCalled();
    expect(mockCreateThread).not.toHaveBeenCalled();
    expect(mockCreateMessage).not.toHaveBeenCalled();
  });

  it('system messages count: they are sent to the model with the first user message', async () => {
    await withThresholds(100, 200);
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(
      makeRequest(
        {
          messages: [
            { role: 'system', content: 'a'.repeat(800) },
            { role: 'user', content: 'Q' },
          ],
        },
        AUTH
      )
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('context_length_exceeded');
  });

  it('between the warn and block thresholds: the answer is returned exactly, with no notice', async () => {
    await withThresholds(100, 2000);
    const { POST } = await import('../src/app/api/v1/chat/completions/route');
    const res = await POST(makeRequest({ messages: [{ role: 'user', content: 'a'.repeat(800) }] }, AUTH));

    expect(res.status).toBe(200);
    expect((await res.json()).choices[0].message.content).toBe('B');
    expect(mockRunFacilitator).toHaveBeenCalledTimes(1);
  });
});
