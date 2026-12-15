/**
 * The four log lines `requestEvents` (lib/score.ts) counts, written by the code
 * that really writes them (#479).
 *
 * The harness has no other signal for a retried, cut or budget-bound request:
 * it replaces `console.warn` and `console.error` (lib/capture.ts) and counts
 * lines by a fixed phrase. A reworded line in apps/api, or one that no longer
 * reaches the live `console`, would leave a metric at zero with nothing
 * failing. So each case here runs apps/api's own facilitator and its own
 * Gemini client, over a scripted SDK, inside the harness's own capture, and
 * asserts what `requestEvents` counts. Nothing between the SDK and the count is
 * replaced except the search tools.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installLogCapture, withLogCapture } from '../lib/capture';
import { requestEvents } from '../lib/score';
import type { LogEvent, RequestEvents } from '../lib/types';

type Chunk = {
  candidates: Array<{ content: { role: 'model'; parts: unknown[] }; finishReason?: string }>;
  usageMetadata?: Record<string, number>;
};

const sdk = vi.hoisted(() => ({
  /** One entry per stream the client opens, taken in order. */
  scripts: [] as Array<() => AsyncGenerator<unknown>>,
  opened: 0,
  toolDelayMs: 0,
}));

// The SDK is apps/api's dependency, not this package's, so it is named by the
// path apps/api resolves it at.
vi.mock('../../api/node_modules/@google/genai', () => ({
  ThinkingLevel: { LOW: 'LOW', HIGH: 'HIGH' },
  GoogleGenAI: class {
    chats = {
      create: () => ({
        sendMessageStream: async () => {
          sdk.opened += 1;
          const script = sdk.scripts.shift();
          if (!script) throw new Error('the test scripted no further stream');
          return script();
        },
      }),
    };
  },
}));

vi.mock('@/lib/tools', () => ({
  getGeminiToolDescriptions: () => [{ name: 'search_quran' }],
  createToolMap: () =>
    new Map([
      [
        'search_quran',
        {
          run: async () => {
            if (sdk.toolDelayMs) await new Promise((resolve) => setTimeout(resolve, sdk.toolDelayMs));
            return { content: 'a result', documents: [] };
          },
        },
      ],
    ]),
}));

const USAGE = { promptTokenCount: 5, candidatesTokenCount: 7, totalTokenCount: 12 };

function text(value: string): () => AsyncGenerator<Chunk> {
  return async function* () {
    yield { candidates: [{ content: { role: 'model', parts: [{ text: value }] }, finishReason: 'STOP' }], usageMetadata: USAGE };
  };
}

function empty(): () => AsyncGenerator<Chunk> {
  return async function* () {
    yield { candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }], usageMetadata: USAGE };
  };
}

function toolCall(name: string): () => AsyncGenerator<Chunk> {
  return async function* () {
    yield {
      candidates: [
        { content: { role: 'model', parts: [{ functionCall: { name, args: { query: 'q' } } }] }, finishReason: 'STOP' },
      ],
      usageMetadata: USAGE,
    };
  };
}

/** A stream that fails before its first token the way an overloaded model does. */
function unavailable(): () => AsyncGenerator<Chunk> {
  return async function* () {
    throw Object.assign(new Error('The model is overloaded'), { status: 503 });
  };
}

/** One sentence repeated verbatim, far past the client's repetition floor. */
function loop(): () => AsyncGenerator<Chunk> {
  const sentence = 'Patience in hardship is rewarded, and gratitude in ease is rewarded as well. ';
  return async function* () {
    for (let i = 0; i < 400; i++) yield { candidates: [{ content: { role: 'model', parts: [{ text: sentence }] } }] };
    yield { candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }] };
  };
}

type Agent = typeof import('@/lib/facilitator/agent');
let runFacilitator: Agent['runFacilitator'];

beforeAll(async () => {
  Object.assign(process.env, {
    DATABASE_URL: 'postgresql://placeholder:placeholder@localhost:5432/placeholder',
    GEMINI_API_KEY: 'placeholder-not-a-real-key',
    KALEMAT_API_KEY: 'placeholder-not-a-real-key',
    USUL_API_TOKEN: 'placeholder-not-a-real-token',
    ENVIRONMENT: 'development',
    GEMINI_MODEL: 'primary-model',
    GEMINI_FALLBACK_MODEL: 'fallback-model',
  });
  delete process.env.GOOGLE_CLOUD_PROJECT;
  installLogCapture();
  ({ runFacilitator } = await import('@/lib/facilitator/agent'));
});

beforeEach(() => {
  sdk.scripts = [];
  sdk.opened = 0;
  sdk.toolDelayMs = 0;
});

interface Outcome {
  events: RequestEvents;
  log: LogEvent[];
  answer: string;
  ended: string | undefined;
}

/** One request through the real facilitator, inside the harness's capture. */
async function request(options?: Parameters<Agent['runFacilitator']>[2]): Promise<Outcome> {
  const { result, log } = await withLogCapture(async () => {
    let answer = '';
    let ended: string | undefined;
    const question = { role: 'user' as const, content: [{ type: 'text' as const, text: 'What is patience?' }] };
    for await (const event of runFacilitator([question], undefined, options)) {
      if (event.type === 'text') answer += event.data;
      if (event.type === 'done' || event.type === 'error') ended = event.type;
    }
    return { answer, ended };
  });
  return { ...result, log, events: requestEvents(log) };
}

const NONE: RequestEvents = { emptyFinalRetries: 0, transientRetries: 0, repetitionCuts: 0, budgetSynthesis: false };

describe('the log lines the harness counts are written by the real code paths', () => {
  it('a request with nothing to report counts nothing', async () => {
    sdk.scripts = [text('Patience is steadfastness.')];

    const outcome = await request();

    expect(outcome.ended).toBe('done');
    expect(outcome.answer).toBe('Patience is steadfastness.');
    expect(outcome.events).toEqual(NONE);
    expect(sdk.opened).toBe(1);
  });

  it('an empty final answer that is retried is one empty-final retry', async () => {
    sdk.scripts = [empty(), text('Patience is steadfastness.')];

    const outcome = await request();

    expect(outcome.ended).toBe('done');
    expect(outcome.answer).toBe('Patience is steadfastness.');
    expect(outcome.events).toEqual({ ...NONE, emptyFinalRetries: 1 });
    expect(sdk.opened).toBe(2);
  });

  it('a stream that fails before its first token and is retried is one transient retry', async () => {
    sdk.scripts = [unavailable(), text('Patience is steadfastness.')];

    const outcome = await request();

    expect(outcome.ended).toBe('done');
    expect(outcome.answer).toBe('Patience is steadfastness.');
    expect(outcome.events).toEqual({ ...NONE, transientRetries: 1 });
    expect(sdk.opened).toBe(2);
    // The line names the failure by its type, never by its message.
    expect(JSON.stringify(outcome.log)).not.toContain('overloaded');
  });

  it('a stream cut for repeating itself is one repetition cut', async () => {
    sdk.scripts = [loop()];

    const outcome = await request();

    expect(outcome.ended).toBe('done');
    expect(outcome.answer.length).toBeGreaterThan(8000);
    expect(outcome.events).toEqual({ ...NONE, repetitionCuts: 1 });
    expect(sdk.opened).toBe(1);
  });

  it('an answer written after the request budget ran out is a budget synthesis', async () => {
    // The tool outlasts the soft deadline (budget less reserve), so the next
    // pass is the synthesis without tools.
    sdk.toolDelayMs = 250;
    sdk.scripts = [toolCall('search_quran'), text('A best-effort answer.')];

    const outcome = await request({ budgetMs: 300, reserveMs: 150 });

    expect(outcome.ended).toBe('done');
    expect(outcome.answer).toBe('A best-effort answer.');
    expect(outcome.events).toEqual({ ...NONE, budgetSynthesis: true });
    expect(sdk.opened).toBe(2);
  });
});
