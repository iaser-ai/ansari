import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * POST /api/v2/chat/complete answers from the final model turn only (spec 360, PR #446).
 *
 * The route runs on the REAL facilitator loop here, with only the model client and the
 * tools scripted: what matters is which text the loop streams ahead of the answer, so a
 * stubbed `runFacilitator` could not show it.
 */

type AnyEvent = { type: string; data?: unknown; response?: unknown };

const h = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  scripts: [] as Array<() => AsyncGenerator<AnyEvent>>,
}));

const mockCreateMessage = vi.fn();
const mockPersistOrphanToolCalls = vi.fn();

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn(), captureException: vi.fn(), addBreadcrumb: vi.fn() }));
vi.mock('@/lib/config', () => ({
  config: {
    gemini: { model: 'primary-model', fallbackModel: 'fallback-model' },
    inkling: { apiKey: undefined },
    threadHistory: { warnTokens: 150_000, blockTokens: 200_000 },
  },
}));
vi.mock('@/lib/ai/gemini-client', () => ({
  streamGemini: vi.fn((_message: string, options: Record<string, unknown>) => {
    h.calls.push(options);
    const script = h.scripts.shift();
    if (!script) throw new Error('unscripted model call');
    return script();
  }),
}));
vi.mock('@/lib/tools', () => ({
  getGeminiToolDescriptions: () => [{ name: 'search_quran' }],
  createToolMap: () =>
    new Map([['search_quran', { run: async () => ({ content: 'result', documents: [] }) }]]),
}));
vi.mock('@/lib/auth/require-user', () => ({ requireUser: async () => ({ user: { id: 'user-1' } }) }));
vi.mock('@/lib/attribution', () => ({ getClientId: () => 'test-client' }));
vi.mock('@/lib/facilitator/history-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/facilitator/history-limit')>()),
  assessHistory: () => ({ verdict: 'ok', estimatedTokens: 10 }),
  incomingMessageTooLong: () => false,
}));
vi.mock('@/lib/db/threads', () => ({
  getOrCreateThreadWithUserMessage: async () => ({
    thread: { id: 'thread-1' },
    history: [{ role: 'user', content: [{ type: 'text', text: 'What is patience?' }] }],
  }),
  createMessageIfThreadExists: (...a: unknown[]) => mockCreateMessage(...a),
  persistOrphanToolCalls: (...a: unknown[]) => mockPersistOrphanToolCalls(...a),
}));

import { POST } from '../src/app/api/v2/chat/complete/route';
import { FACILITATOR_REQUEST_BUDGET_MS, FACILITATOR_SYNTHESIS_RESERVE_MS } from '../lib/facilitator/agent';

const ANSWER = JSON.stringify({ messages: ['Patience is *sabr*.', '*Sources:*\n[1] Quran 2:153'] });

function done(text: string, toolCalls: Array<{ name: string; args: unknown }> = []): AnyEvent {
  return {
    type: 'done',
    response: {
      text,
      toolCalls,
      rawPayload: { role: 'model', parts: [{ text }] },
      allParts: [{ text }],
      usage: { promptTokenCount: 1, candidatesTokenCount: 1, thoughtsTokenCount: 0, totalTokenCount: 2 },
      finishReason: 'STOP',
    },
  };
}

/** Text, then a tool call, in one round. */
const textThenTool = (text: string) =>
  async function* (): AsyncGenerator<AnyEvent> {
    const call = { name: 'search_quran', args: { query: 'patience' } };
    yield { type: 'text', data: text };
    yield { type: 'tool_call', data: call };
    yield done(text, [call]);
  };

const finalRound = (text: string) =>
  async function* (): AsyncGenerator<AnyEvent> {
    yield { type: 'text', data: text.slice(0, 20) };
    yield { type: 'text', data: text.slice(20) };
    yield done(text);
  };

async function ask(): Promise<Response> {
  return POST(
    new NextRequest('http://localhost/api/v2/chat/complete', {
      method: 'POST',
      body: JSON.stringify({ message: 'What is patience?' }),
    }),
  );
}

beforeEach(() => {
  h.calls.length = 0;
  h.scripts.length = 0;
  vi.clearAllMocks();
  mockCreateMessage.mockResolvedValue({ id: 'msg-1' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  expect(h.scripts).toHaveLength(0); // every scripted call was made
});

async function expectTheAnswer(response: Response): Promise<void> {
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(JSON.parse(ANSWER));
  expect(mockCreateMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      content: [{ type: 'text', text: 'Patience is *sabr*.\n\n*Sources:*\n[1] Quran 2:153' }],
    }),
    'user-1',
  );
  expect(mockPersistOrphanToolCalls).not.toHaveBeenCalled();
}

describe('the answer is the final model turn', () => {
  it.each([
    ['prose', 'Let me search the Quran for that.'],
    ['a JSON document of its own', '{"messages":["Let me search the Quran for that."]}'],
  ])('%s streamed ahead of a tool call is not part of the answer', async (_name, text) => {
    h.scripts.push(textThenTool(text), finalRound(ANSWER));
    await expectTheAnswer(await ask());
  });

  it('an answer cut at the soft deadline is replaced by the synthesised one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    h.scripts.push(async function* () {
      yield { type: 'text', data: '{"messages":["Patience is' };
      vi.setSystemTime(Date.now() + FACILITATOR_REQUEST_BUDGET_MS - FACILITATOR_SYNTHESIS_RESERVE_MS + 1);
      throw new Error('deadline cut');
    }, finalRound(ANSWER));

    await expectTheAnswer(await ask());
    expect(h.calls[1]).not.toHaveProperty('tools'); // the second call was the synthesis pass
  });
});
