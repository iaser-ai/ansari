import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Inkling final fallback rung + terminal-error rescue + forced-primary mode —
 * issues #74/#79.
 *
 * The empty-final retry ladder (#60/#66/#70, restructured by #79): after ONE
 * same-model retry, escalation goes straight to thinkingmachines/Inkling —
 * entirely separate, non-Vertex infrastructure — using the SAME facilitator
 * system prompt. The #70 second-Vertex-pool (fallbackModel) rung is GONE.
 * When TINKER_API_KEY is unset, the ladder is the single same-model retry.
 * Engagement emits a no-PII Sentry breadcrumb.
 *
 * NEW in #79: when a Gemini call fails terminally (hang cut, dual-pool 429
 * exhaustion, Vertex HTML ApiError) with no text delivered and ≥20s of
 * gathering budget left, ONE sticky Inkling rescue attempt runs before the
 * error surfaces — with a breadcrumb message DISTINCT from the ladder's.
 *
 * The #74 scope amendment adds provider:'inkling' — the leaderboard adapter's
 * forced-primary mode where EVERY call of the request runs on Inkling and
 * Gemini is never invoked (no silent fallback; benchmark integrity).
 *
 * Mock scaffolding mirrors tests/facilitator-empty-final.test.ts.
 */

type AnyEvent = { type: string; data?: unknown; response?: unknown };

const h = vi.hoisted(() => ({
  calls: [] as Array<{ message: string; options: Record<string, unknown> }>,
  scripts: [] as Array<() => AsyncGenerator<AnyEvent>>,
  inklingCalls: [] as Array<{ message: string; options: Record<string, unknown> }>,
  inklingScripts: [] as Array<() => AsyncGenerator<AnyEvent>>,
  inklingConfigured: true,
  gemini: { model: 'primary-model', fallbackModel: 'fallback-model' },
  inkling: { model: 'thinkingmachines/Inkling', timeoutMs: 180000 },
}));

function doneResponse(
  text: string,
  toolCalls: Array<{ name: string; args: unknown }> = [],
  finishReason?: string
) {
  return {
    text,
    toolCalls,
    rawPayload: { role: 'model', parts: text ? [{ text }] : [] },
    allParts: text ? [{ text }] : [],
    hasThinking: false,
    usage: { promptTokenCount: 1, candidatesTokenCount: 1, thoughtsTokenCount: 0, totalTokenCount: 2 },
    finishReason,
  };
}

function emptyRound(finishReason?: string): () => AsyncGenerator<AnyEvent> {
  return async function* () {
    yield { type: 'done', response: doneResponse('', [], finishReason) };
  };
}

function textRound(text: string): () => AsyncGenerator<AnyEvent> {
  return async function* () {
    if (text) yield { type: 'text', data: text };
    yield { type: 'done', response: doneResponse(text, [], 'STOP') };
  };
}

function toolRound(names: string[]): () => AsyncGenerator<AnyEvent> {
  return async function* () {
    for (const name of names) {
      yield { type: 'tool_call', data: { name, args: { query: 'q' } } };
    }
    yield {
      type: 'done',
      response: doneResponse('', names.map((name) => ({ name, args: { query: 'q' } })), 'STOP'),
    };
  };
}

// A terminal client failure — the #79 rescue trigger shape (hang cut, 429 exhaustion,
// Vertex HTML ApiError all surface as a thrown error from the stream).
function errorRound(message: string): () => AsyncGenerator<AnyEvent> {
  // eslint-disable-next-line require-yield
  return async function* () {
    throw new Error(message);
  };
}

// A call that streams real (gate-opening) text and THEN fails — delivered tokens
// mean the #79 rescue must NOT re-issue the call (#42 rule).
function textThenThrowRound(text: string, message: string): () => AsyncGenerator<AnyEvent> {
  return async function* () {
    yield { type: 'text', data: text };
    throw new Error(message);
  };
}

vi.mock('@sentry/nextjs', () => ({
  captureMessage: vi.fn(),
  captureException: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

vi.mock('@/lib/config', () => ({
  config: {
    get gemini() {
      return h.gemini;
    },
    // Model id and per-call timeout cap live in config since issue #90; the
    // agent reads the model for ladder log/breadcrumb labels and applies
    // min(remaining budget, timeoutMs) to Inkling calls.
    get inkling() {
      return h.inkling;
    },
  },
}));

vi.mock('@/lib/ai/gemini-client', () => ({
  streamGemini: vi.fn((message: string, options: Record<string, unknown>) => {
    h.calls.push({ message, options });
    const script = h.scripts.shift();
    if (script) return script();
    return textRound('default gemini answer')();
  }),
}));

vi.mock('@/lib/ai/inkling-client', () => ({
  isInklingConfigured: vi.fn(() => h.inklingConfigured),
  streamInkling: vi.fn((message: string, options: Record<string, unknown>) => {
    h.inklingCalls.push({ message, options });
    const script = h.inklingScripts.shift();
    if (script) return script();
    return textRound('default inkling answer')();
  }),
}));

vi.mock('@/lib/ai/prompts/facilitator', () => ({
  FACILITATOR_SYSTEM_PROMPT: 'BASE_PROMPT\nCITATION FORMAT (VERY IMPORTANT):',
  TOOL_CONTINUATION_DIRECTIVE: 'CONTINUATION_DIRECTIVE',
}));

vi.mock('@/lib/tools', () => ({
  getGeminiToolDescriptions: () => [{ name: 'search_quran' }],
  createToolMap: () => {
    const make = (name: string) => ({
      run: async () => ({
        content: `result for ${name}`,
        documents: [
          {
            type: 'document',
            source: { type: 'text', media_type: 'text/plain', data: 'doc' },
            title: name,
            context: 'src',
            citations: { enabled: false },
          },
        ],
      }),
    });
    return new Map(
      ['search_quran', 'search_hadith', 'search_mawsuah', 'search_tafsir_encyclopedia'].map((n) => [n, make(n)]),
    );
  },
}));

// Import AFTER mocks.
import { runFacilitator, type Message } from '../lib/facilitator/agent';

type Event = { type: string; data?: string };

async function collect(gen: AsyncGenerator<Event>): Promise<Event[]> {
  const events: Event[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

// Runs a budgeted request on a virtual clock (issue #292): runFacilitator's deadlines
// read Date.now() and the scripted delays wait on setTimeout, so faking both puts them
// on one clock — the ordering a test scripts can't be reordered by machine load.
// `ms` must cover the whole scripted request: one still running after `ms` of virtual
// time fails here, loudly, instead of hanging to the test timeout. `elapsedMs` is the
// virtual time the request took, measured here — independent of what the agent reports.
async function collectOnVirtualClock(
  gen: AsyncGenerator<Event>,
  ms: number
): Promise<{ events: Event[]; elapsedMs: number }> {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    const startedAt = Date.now();
    let elapsedMs: number | undefined;
    const events = collect(gen).finally(() => {
      elapsedMs = Date.now() - startedAt;
    });
    events.catch(() => {}); // surfaced by the await below, not as an unhandled rejection
    await vi.advanceTimersByTimeAsync(ms);
    if (elapsedMs === undefined) throw new Error(`request still running after ${ms} ms of virtual time`);
    return { events: await events, elapsedMs };
  } finally {
    vi.useRealTimers();
  }
}

// A request that never settles fails at the test timeout before the finally above
// runs; restore real timers here so it can't leak into the next test's real sleeps.
afterEach(() => {
  vi.useRealTimers();
});

function userMessage(text: string): Message {
  return { role: 'user', content: [{ type: 'text', text }] };
}

function textOf(events: Event[]): string {
  return events.filter((e) => e.type === 'text').map((e) => e.data).join('');
}

beforeEach(() => {
  vi.clearAllMocks();
  h.calls = [];
  h.scripts = [];
  h.inklingCalls = [];
  h.inklingScripts = [];
  h.inklingConfigured = true;
  h.gemini = { model: 'primary-model', fallbackModel: 'fallback-model' };
  h.inkling = { model: 'thinkingmachines/Inkling', timeoutMs: 180000 };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('Inkling final fallback rung (issues #74/#79)', () => {
  it('same-model retry also empty → Inkling engages directly (no 3.1-pro rung) with the SAME system prompt and recovers', async () => {
    const Sentry = await import('@sentry/nextjs');
    // Primary and its single same-model retry both come back empty.
    h.scripts = [emptyRound('STOP'), emptyRound('STOP'), textRound('should never be reached')];
    h.inklingScripts = [textRound('Answer from Inkling.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(2); // attempt + same-model retry — NO fallback-pool call (#79)
    expect(h.calls[0].options.model).toBeUndefined();
    expect(h.calls[1].options.model).toBeUndefined();
    expect(h.inklingCalls).toHaveLength(1);
    // Load-bearing (#74): the fallback call reuses the same tool-budget prompt.
    expect(h.inklingCalls[0].options.systemPrompt).toBe('BASE_PROMPT\nCITATION FORMAT (VERY IMPORTANT):');
    expect(types).toContain('done');
    expect(types).not.toContain('error');
    expect(textOf(events)).toBe('Answer from Inkling.');
    // The engagement is the retry telemetry that names Inkling as the next model.
    // No PII: counters and finishReason only.
    expect(Sentry.captureMessage).toHaveBeenCalledWith(
      'facilitator empty final completion (retrying)',
      expect.objectContaining({
        extra: expect.objectContaining({
          nextModel: 'thinkingmachines/Inkling',
          finishReason: 'STOP',
          // The count before this retry: the same-model retry was the first.
          emptyFinalRetries: 1,
        }),
      })
    );
  });

  it('TINKER_API_KEY unset → ladder is the single same-model retry, then explicit error', async () => {
    const Sentry = await import('@sentry/nextjs');
    h.inklingConfigured = false;
    h.scripts = [emptyRound('STOP'), emptyRound('STOP'), textRound('should never be reached')];
    h.inklingScripts = [textRound('should never be reached')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(2);
    expect(h.inklingCalls).toHaveLength(0);
    expect(types).toContain('error');
    expect(types).not.toContain('done');
    expect(Sentry.addBreadcrumb).not.toHaveBeenCalled();
  });

  it('Inkling also returns an empty final → explicit error, strictly bounded', async () => {
    h.scripts = [emptyRound('STOP'), emptyRound('STOP')];
    h.inklingScripts = [emptyRound('STOP'), textRound('should never be reached')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(2);
    expect(h.inklingCalls).toHaveLength(1); // no second Inkling attempt
    expect(types).toContain('error');
    expect(types).not.toContain('done');
    expect(events.find((e) => e.type === 'error')?.data).toMatch(/empty answer/i);
  });

  it('MALFORMED_RESPONSE climbs the same ladder as STOP: same-model retry, then Inkling (#444)', async () => {
    const Sentry = await import('@sentry/nextjs');
    h.scripts = [
      emptyRound('MALFORMED_RESPONSE'),
      emptyRound('MALFORMED_RESPONSE'),
      textRound('should never be reached'),
    ];
    h.inklingScripts = [textRound('Answer from Inkling.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(2); // attempt + same-model retry
    expect(h.calls[1].options.model).toBeUndefined();
    expect(h.inklingCalls).toHaveLength(1);
    expect(types).toContain('done');
    expect(types).not.toContain('error');
    expect(textOf(events)).toBe('Answer from Inkling.');
    expect(Sentry.captureMessage).toHaveBeenCalledWith(
      'facilitator empty final completion (retrying)',
      expect.objectContaining({
        extra: expect.objectContaining({
          nextModel: 'thinkingmachines/Inkling',
          finishReason: 'MALFORMED_RESPONSE',
          // The count before this retry: the same-model retry was the first.
          emptyFinalRetries: 1,
        }),
      })
    );
  });

  it('MALFORMED_RESPONSE on every rung → explicit error after MAX_EMPTY_FINAL_RETRIES retries (#444)', async () => {
    h.scripts = [
      emptyRound('MALFORMED_RESPONSE'),
      emptyRound('MALFORMED_RESPONSE'),
      textRound('should never be reached'),
    ];
    h.inklingScripts = [emptyRound('MALFORMED_RESPONSE'), textRound('should never be reached')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    // The first call plus exactly two retries (same model, then Inkling) — never a fourth.
    expect(h.calls).toHaveLength(2);
    expect(h.inklingCalls).toHaveLength(1);
    expect(types).toContain('error');
    expect(types).not.toContain('done');
    expect(events.find((e) => e.type === 'error')?.data).toMatch(/empty answer/i);
  });

  it('fallbackModel config (distinct or not) is irrelevant to the ladder (#79)', async () => {
    h.gemini = { model: 'primary-model', fallbackModel: 'primary-model' };
    h.scripts = [emptyRound('STOP'), emptyRound('STOP')];
    h.inklingScripts = [textRound('Recovered on Inkling.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(2); // attempt + single same-model retry
    expect(h.inklingCalls).toHaveLength(1);
    expect(types).toContain('done');
    expect(textOf(events)).toBe('Recovered on Inkling.');
  });

  it('rung is sticky: after engagement the tool loop continues on Inkling, never back to Gemini', async () => {
    h.scripts = [emptyRound('STOP'), emptyRound('STOP')];
    h.inklingScripts = [toolRound(['search_quran']), textRound('Final from Inkling.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(2); // Gemini never called again after escalation
    expect(h.inklingCalls).toHaveLength(2); // tool round + continuation, both on Inkling
    // The post-tool continuation carries the #73 directive, not an empty message.
    expect(h.inklingCalls[1].message).toBe('CONTINUATION_DIRECTIVE');
    expect(types).toContain('tool_result');
    expect(types).toContain('done');
    expect(textOf(events)).toBe('Final from Inkling.');
  });

  it('SAFETY still fails immediately — the Inkling rung does not widen retryable reasons', async () => {
    h.scripts = [emptyRound('SAFETY')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(1);
    expect(h.inklingCalls).toHaveLength(0);
    expect(types).toContain('error');
    expect(types).not.toContain('done');
  });

  it('healthy Gemini answer → Inkling never involved (no primary-path change)', async () => {
    h.scripts = [textRound('Normal Gemini answer.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);

    expect(h.calls).toHaveLength(1);
    expect(h.inklingCalls).toHaveLength(0);
    expect(textOf(events)).toBe('Normal Gemini answer.');
  });
});

describe('Inkling rescue on terminal Gemini errors (issue #79)', () => {
  it('terminal Gemini error with budget left → one sticky Inkling rescue, answer delivered', async () => {
    const Sentry = await import('@sentry/nextjs');
    h.scripts = [errorRound('ApiError: 429 dual-pool exhausted')];
    h.inklingScripts = [toolRound(['search_quran']), textRound('Rescued answer.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(1); // Gemini is never re-asked after the rescue (sticky)
    expect(h.inklingCalls).toHaveLength(2); // rescue call + post-tool continuation
    expect(h.inklingCalls[0].options.systemPrompt).toBe('BASE_PROMPT\nCITATION FORMAT (VERY IMPORTANT):');
    expect(types).toContain('tool_result');
    expect(types).toContain('done');
    expect(types).not.toContain('error');
    expect(textOf(events)).toBe('Rescued answer.');
    // The rescue's event has a message DISTINCT from the ladder's, so error-rescues and
    // ladder-engagements are separable in Sentry. It and its log line carry counters and
    // the error's name, never its text.
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect(Sentry.captureMessage).toHaveBeenCalledWith('facilitator terminal Gemini error rescued on Inkling', {
      level: 'warning',
      extra: { elapsedMs: expect.any(Number), iterations: 1, toolCallCount: 0, error: { name: 'Error' } },
    });
    expect(console.warn).toHaveBeenCalledWith('[facilitator] terminal Gemini error — rescuing on Inkling', {
      elapsedMs: expect.any(Number),
      iterations: 1,
      toolCallCount: 0,
      error: { name: 'Error' },
    });
    expect(JSON.stringify([vi.mocked(Sentry.captureMessage).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain(
      '429'
    );
  });

  it('budget nearly exhausted (<20s to the soft deadline) → rescue skipped, error surfaces', async () => {
    // 300ms budget / 150ms reserve → the soft window is far below the 20s rescue floor.
    h.scripts = [errorRound('genuine LLM failure')];
    h.inklingScripts = [textRound('should never be reached')];

    const { events } = await collectOnVirtualClock(
      runFacilitator([userMessage('q')], undefined, { budgetMs: 300, reserveMs: 150 }) as AsyncGenerator<Event>,
      300
    );
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(1);
    expect(h.inklingCalls).toHaveLength(0);
    expect(types).toContain('error');
    expect(types).not.toContain('done');
    expect(events.find((e) => e.type === 'error')?.data).toBe('Something went wrong. Please try again.');
    expect((events.find((e) => e.type === 'error') as { failure?: { error?: Error } } | undefined)?.failure?.error?.message).toBe('genuine LLM failure');
  });

  it('TINKER_API_KEY unset → rescue skipped, error surfaces as before', async () => {
    h.inklingConfigured = false;
    h.scripts = [errorRound('Vertex returned HTML instead of JSON')];
    h.inklingScripts = [textRound('should never be reached')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(1);
    expect(h.inklingCalls).toHaveLength(0);
    expect(types).toContain('error');
    expect(types).not.toContain('done');
  });

  it('visible text already delivered by the failed call → no rescue (#42: never duplicate delivered tokens)', async () => {
    h.scripts = [textThenThrowRound('This partial answer opened the gate ', 'mid-stream cut')];
    h.inklingScripts = [textRound('should never be reached')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(1);
    expect(h.inklingCalls).toHaveLength(0);
    expect(types).toContain('error');
    expect(types).not.toContain('done');
  });

  it('rescue is bounded to ONE attempt: if Inkling then fails, the error surfaces loudly', async () => {
    h.scripts = [errorRound('Gemini stream exceeded 60s overall deadline')];
    h.inklingScripts = [errorRound('[inkling] HTTP 503: upstream unavailable')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(1); // never back to Gemini
    expect(h.inklingCalls).toHaveLength(1); // and no second rescue
    expect(types).toContain('error');
    expect(types).not.toContain('done');
    // The text is the default; which model failed is in the error handed on for the report.
    expect(events.find((e) => e.type === 'error')?.data).toBe('Something went wrong. Please try again.');
    expect((events.find((e) => e.type === 'error') as { failure?: { error?: Error } } | undefined)?.failure?.error?.message).toMatch(/inkling/i);
  });

  it('rescue engages mid-request too: a continuation failure after healthy tool rounds', async () => {
    h.scripts = [toolRound(['search_quran']), errorRound('ApiError: 429 exhausted')];
    h.inklingScripts = [textRound('Rescued continuation.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(2); // tool round + failing continuation
    expect(h.inklingCalls).toHaveLength(1);
    // The rescued continuation re-issues the #73 directive, not an empty message.
    expect(h.inklingCalls[0].message).toBe('CONTINUATION_DIRECTIVE');
    expect(types).toContain('tool_result');
    expect(types).toContain('done');
    expect(types).not.toContain('error');
    expect(textOf(events)).toBe('Rescued continuation.');
  });
});

describe('an escalated request logs which model answered (issue #399)', () => {
  const answeredLogs = () =>
    vi.mocked(console.warn).mock.calls.filter(([label]) => label === '[facilitator] escalated request answered');

  it('terminal-error rescue answered on Inkling → one line naming provider and model', async () => {
    h.scripts = [errorRound('No response from Gemini for 60s - possible hang')];
    h.inklingScripts = [toolRound(['search_quran']), textRound('Rescued answer.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);

    expect(events.map((e) => e.type)).toContain('done');
    expect(answeredLogs()).toEqual([
      [
        '[facilitator] escalated request answered',
        {
          provider: 'inkling',
          modelId: 'thinkingmachines/Inkling',
          escalation: 'terminal-error rescue',
          elapsedMs: expect.any(Number),
          iterations: 3, // failed Gemini call, Inkling tool round, Inkling answer
        },
      ],
    ]);
  });

  it('empty-final ladder answered on Inkling → the line names the ladder', async () => {
    h.scripts = [emptyRound('STOP'), emptyRound('STOP')];
    h.inklingScripts = [textRound('Ladder answer.')];

    await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);

    expect(answeredLogs()).toHaveLength(1);
    expect(answeredLogs()[0][1]).toMatchObject({
      provider: 'inkling',
      modelId: 'thinkingmachines/Inkling',
      escalation: 'empty-final ladder',
    });
  });

  it('an escalated request that ends in the synthesis pass logs the line too', async () => {
    // The rescued Inkling tool round returns after the soft deadline (95 s of the default
    // 120 s budget), so the answer comes from the tools-disabled synthesis pass, on Inkling.
    h.scripts = [errorRound('No response from Gemini for 60s - possible hang')];
    h.inklingScripts = [
      async function* () {
        await new Promise((resolve) => setTimeout(resolve, 96_000));
        yield* toolRound(['search_quran'])();
      },
      textRound('Synthesized answer.'),
    ];

    const { events } = await collectOnVirtualClock(
      runFacilitator([userMessage('q')]) as AsyncGenerator<Event>,
      120_000
    );

    expect(h.inklingCalls).toHaveLength(2);
    expect(h.inklingCalls[1].options.tools).toBeUndefined(); // the synthesis call
    expect(textOf(events)).toBe('Synthesized answer.');
    expect(events.map((e) => e.type)).toContain('done');
    expect(answeredLogs()).toHaveLength(1);
    expect(answeredLogs()[0][1]).toMatchObject({
      provider: 'inkling',
      modelId: 'thinkingmachines/Inkling',
      escalation: 'terminal-error rescue',
    });
  });

  it('a rescue that fails logs no answer: the error handed on for the report names Inkling instead', async () => {
    h.scripts = [errorRound('No response from Gemini for 60s - possible hang')];
    h.inklingScripts = [errorRound('[inkling] provider error in stream — invalid_request_error: too long')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);

    expect(events.find((e) => e.type === 'error')?.data).toBe('Something went wrong. Please try again.');
    expect((events.find((e) => e.type === 'error') as { failure?: { error?: Error } } | undefined)?.failure?.error?.message).toBe(
      '[inkling] provider error in stream — invalid_request_error: too long'
    );
    expect(answeredLogs()).toHaveLength(0);
  });

  it('no escalation, no line: a healthy Gemini answer and an inkling-primary request', async () => {
    h.scripts = [textRound('Gemini answer.')];
    await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);

    h.inklingScripts = [textRound('Primary Inkling answer.')];
    await collect(runFacilitator([userMessage('q')], undefined, { provider: 'inkling' }) as AsyncGenerator<Event>);

    expect(h.inklingCalls).toHaveLength(1);
    expect(answeredLogs()).toHaveLength(0);
  });
});

describe('Inkling per-call timeout cap — min(remaining budget, INKLING_TIMEOUT_MS) (issue #90)', () => {
  it('caps the Inkling call at config.inkling.timeoutMs when the budget has more remaining', async () => {
    // Remaining-to-soft at rescue time is ~95s (default budget 120s − reserve
    // 25s, instant mock rounds), far above this cap — min() must pick the cap.
    h.inkling = { model: 'thinkingmachines/Inkling', timeoutMs: 60000 };
    h.scripts = [emptyRound('STOP'), emptyRound('STOP')];
    h.inklingScripts = [textRound('Answer from Inkling.')];

    const events = await collect(runFacilitator([userMessage('q')]) as AsyncGenerator<Event>);

    expect(h.inklingCalls).toHaveLength(1);
    expect(h.inklingCalls[0].options.timeoutMs).toBe(60000);
    // Gemini calls are NOT capped by the Inkling knob: they keep the full
    // budget-derived timeout.
    expect(h.calls[0].options.timeoutMs as number).toBeGreaterThan(60000);
    expect(events.map((e) => e.type)).toContain('done');
  });

  it('at the default 180s the cap is a no-op: the budget-derived timeout wins the min()', async () => {
    h.scripts = [emptyRound('STOP'), emptyRound('STOP')];
    h.inklingScripts = [textRound('Answer from Inkling.')];

    await collect(
      runFacilitator([userMessage('q')], undefined, { budgetMs: 5000, reserveMs: 1000 }) as AsyncGenerator<Event>
    );

    expect(h.inklingCalls).toHaveLength(1);
    const timeoutMs = h.inklingCalls[0].options.timeoutMs as number;
    // Bounded by remaining-to-soft (≤ budget − reserve = 4s), never the 180s cap.
    expect(timeoutMs).toBeGreaterThan(0);
    expect(timeoutMs).toBeLessThanOrEqual(4000);
  });
});

describe('forced Inkling primary — provider option (issue #74 amendment)', () => {
  it('provider inkling: every call including the tool loop runs on Inkling, Gemini never called', async () => {
    h.inklingScripts = [toolRound(['search_quran']), textRound('Inkling-primary answer.')];

    const events = await collect(
      runFacilitator([userMessage('q')], undefined, { provider: 'inkling' }) as AsyncGenerator<Event>
    );
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(0); // no silent Gemini anywhere
    expect(h.inklingCalls).toHaveLength(2);
    expect(h.inklingCalls[0].options.systemPrompt).toBe('BASE_PROMPT\nCITATION FORMAT (VERY IMPORTANT):');
    // The post-tool continuation carries the #73 directive, not an empty message.
    expect(h.inklingCalls[1].message).toBe('CONTINUATION_DIRECTIVE');
    expect(types).toContain('tool_result');
    expect(types).toContain('done');
    expect(textOf(events)).toBe('Inkling-primary answer.');
  });

  it('provider inkling: empty finals retry on Inkling only — never a Gemini fallback', async () => {
    h.inklingScripts = [emptyRound('STOP'), emptyRound('STOP'), emptyRound('STOP'), emptyRound('STOP')];

    const events = await collect(
      runFacilitator([userMessage('q')], undefined, { provider: 'inkling' }) as AsyncGenerator<Event>
    );
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(0);
    // Bounded: initial + retries, all on Inkling, then an explicit error.
    expect(h.inklingCalls.length).toBeGreaterThanOrEqual(2);
    expect(h.inklingCalls.length).toBeLessThanOrEqual(4);
    expect(types).toContain('error');
    expect(types).not.toContain('done');
  });

  it('provider inkling: an Inkling error surfaces loudly as an error event', async () => {
    h.inklingScripts = [
      // eslint-disable-next-line require-yield
      async function* (): AsyncGenerator<AnyEvent> {
        throw new Error('[inkling] HTTP 503: upstream unavailable');
      },
    ];

    const events = await collect(
      runFacilitator([userMessage('q')], undefined, { provider: 'inkling' }) as AsyncGenerator<Event>
    );
    const types = events.map((e) => e.type);

    expect(h.calls).toHaveLength(0);
    expect(types).toContain('error');
    expect(types).not.toContain('done');
    // The text is the default; which model failed is in the error handed on for the report.
    expect(events.find((e) => e.type === 'error')?.data).toBe('Something went wrong. Please try again.');
    expect((events.find((e) => e.type === 'error') as { failure?: { error?: Error } } | undefined)?.failure?.error?.message).toMatch(/inkling/i);
  });
});
