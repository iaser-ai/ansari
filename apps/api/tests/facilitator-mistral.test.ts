import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A whole request on Mistral (#605): the real facilitator loop, the real Mistral
 * and Inkling clients and the real tools, against a `fetch` that answers by URL.
 * Gemini is a counted stand-in. Gemini and Inkling are both configured unless a
 * test says otherwise, so a call to either is possible and would be seen.
 *
 * Time: the request's deadlines read `Date`, which is faked where a test needs a
 * deadline to pass and moved by the stand-ins. The one real wait is the few
 * milliseconds of the timeout row, on a stream that never ends.
 */

const MISTRAL_URL = 'https://api.mistral.ai/v1/chat/completions';
const INKLING_URL = 'https://inkling.example/v1/chat/completions';
const SEARCH_URL = 'https://api.kalimat.dev/api/v2/search';

const h = vi.hoisted(() => ({
  primaryBackend: 'gemini' as string,
  mistral: {} as Record<string, unknown>,
  inkling: {} as Record<string, unknown>,
  /** What each Gemini call does, in order; with none left, it fails. */
  gemini: [] as Array<'empty' | 'fail' | 'answer'>,
  geminiCalls: 0,
  inklingBodies: [] as unknown[],
}));

vi.mock('@sentry/nextjs', () => ({
  addBreadcrumb: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  captureEvent: vi.fn(),
}));

vi.mock('@/lib/config', () => ({
  config: {
    get primaryBackend() {
      return h.primaryBackend;
    },
    get mistral() {
      return h.mistral;
    },
    get inkling() {
      return h.inkling;
    },
    get gemini() {
      return { model: 'gemini-primary', fallbackModel: 'gemini-fallback' };
    },
    get tools() {
      return {
        kalemat: { apiKey: 'kalemat-key' },
        usul: { apiToken: 'usul-token', baseUrl: 'https://api.usul.ai/v1/vector-search' },
      };
    },
  },
}));

vi.mock('@/lib/ai/gemini-client', () => ({
  streamGemini: vi.fn(async function* () {
    h.geminiCalls++;
    const script = h.gemini.shift() ?? 'fail';
    if (script === 'fail') throw new Error('gemini failed');
    const text = script === 'answer' ? 'An answer from Gemini.' : '';
    const parts = text ? [{ text }] : [];
    if (text) yield { type: 'text', data: text };
    yield {
      type: 'done',
      response: {
        text,
        toolCalls: [],
        rawPayload: { role: 'model', parts },
        allParts: parts,
        hasThinking: false,
        finishReason: 'STOP',
      },
    };
  }),
}));

// The real client, watched for the options it is given.
vi.mock('@/lib/ai/mistral-client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/ai/mistral-client')>();
  return { ...real, streamMistral: vi.fn(real.streamMistral) };
});

import * as Sentry from '@sentry/nextjs';
import type { ToolCallRecord } from '../db/schema/messages';
import { streamGemini } from '../lib/ai/gemini-client';
import { streamMistral } from '../lib/ai/mistral-client';
import { FACILITATOR_SYSTEM_PROMPT, TOOL_CONTINUATION_DIRECTIVE } from '../lib/ai/prompts/facilitator';
import { MISTRAL_SEARCH_RULES } from '../lib/ai/prompts/facilitator-mistral';
import {
  FACILITATOR_REQUEST_BUDGET_MS,
  FACILITATOR_SYNTHESIS_RESERVE_MS,
  runFacilitator,
  type FacilitatorStreamEvent,
  type Message,
} from '../lib/facilitator/agent';
import { FAILURE_TEXTS } from '../lib/report/failure-texts';
import {
  answer,
  chunk,
  cutStream,
  FAILURES,
  RESPONSE_MODEL,
  stream,
  thinking,
  toolCall,
  usage,
  type Failure,
  type Reply,
} from './helpers/mistral';

type Options = NonNullable<Parameters<typeof runFacilitator>[2]>;
type SentMessage = { role: string; content: unknown; tool_call_id?: string; name?: string; tool_calls?: unknown };
type SentBody = { messages: SentMessage[]; tools?: unknown[]; reasoning_effort: string };

const SOFT_DEADLINE_MS = FACILITATOR_REQUEST_BUDGET_MS - FACILITATOR_SYNTHESIS_RESERVE_MS;
const NOW = new Date('2026-12-28T12:00:00Z').getTime();
/** The effective "no cap" value: longer than any request's budget. */
const LONG_TIMEOUT_MS = 180_000;

/** What Mistral answers, in order. */
let replies: Reply[];
let mistralBodies: SentBody[];
let inklingCalls: number;
let otherCalls: string[];
/** Runs while a search is being answered. */
let onSearch: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  h.primaryBackend = 'gemini';
  h.mistral = {
    apiKey: 'mistral-key',
    baseUrl: MISTRAL_URL,
    model: 'mistral-5-flash',
    maxTokens: 32768,
    timeoutMs: LONG_TIMEOUT_MS,
    reasoningEffort: 'high',
  };
  h.inkling = {
    apiKey: 'inkling-key',
    baseUrl: INKLING_URL,
    model: 'thinkingmachines/Inkling',
    maxTokens: 8192,
    timeoutMs: LONG_TIMEOUT_MS,
  };
  h.gemini = [];
  h.geminiCalls = 0;
  replies = [];
  mistralBodies = [];
  inklingCalls = 0;
  otherCalls = [];
  onSearch = () => {};
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === MISTRAL_URL) {
      mistralBodies.push(JSON.parse(init?.body as string));
      const next = replies.shift();
      if (!next) throw new Error('no reply left for Mistral');
      return next(init);
    }
    if (url === INKLING_URL) {
      inklingCalls++;
      h.inklingBodies.push(JSON.parse(init?.body as string));
      return new Response('inkling failed', { status: 500 });
    }
    if (url.startsWith(SEARCH_URL)) {
      onSearch();
      const query = new URL(url).searchParams.get('query');
      return Response.json({ data: { results: [{ id: '2:153', text: 'آية الصبر', translatedText: `A verse found for ${query}` }] } });
    }
    otherCalls.push(url);
    throw new Error(`unexpected fetch to ${url}`);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const question = (text: string): Message => ({ role: 'user', content: [{ type: 'text', text }] });

async function run(options: Options, persist?: (m: Message) => Promise<void>): Promise<FacilitatorStreamEvent[]> {
  const events: FacilitatorStreamEvent[] = [];
  for await (const event of runFacilitator([question('What is sabr?')], persist, options)) events.push(event);
  return events;
}

const onMistral = (options: Options = {}, persist?: (m: Message) => Promise<void>) =>
  run({ provider: 'mistral', ...options }, persist);

function doneOf(events: FacilitatorStreamEvent[]) {
  const last = events.at(-1);
  if (last?.type !== 'done') throw new Error(`the request ended in ${JSON.stringify(last)}`);
  return last;
}

function errorOf(events: FacilitatorStreamEvent[]) {
  const last = events.at(-1);
  if (last?.type !== 'error') throw new Error(`the request ended in ${JSON.stringify(last)}`);
  return last;
}

/** No other provider was asked, and nothing was fetched from an address this suite does not know. */
function expectOnlyMistral(calls: number) {
  expect({ mistral: mistralBodies.length, gemini: h.geminiCalls, inkling: inklingCalls, otherCalls }).toEqual({
    mistral: calls,
    gemini: 0,
    inkling: 0,
    otherCalls: [],
  });
}

/** Fakes `Date` only: the clients' own timers stay real and, at these lengths, never fire. */
function fakeClock() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
}

/** The same reply, sent once the time to gather sources is over. */
const afterSoftDeadline =
  (reply: Reply): Reply =>
  (init) => {
    vi.setSystemTime(NOW + SOFT_DEADLINE_MS);
    return reply(init);
  };

const emptyFinal = (extra: object = {}) => stream(chunk({ content: [thinking('Hm.')] }, 'stop', extra));

const everythingLogged = () =>
  JSON.stringify([
    vi.mocked(console.warn).mock.calls,
    vi.mocked(console.error).mock.calls,
    vi.mocked(Sentry.captureMessage).mock.calls,
    vi.mocked(Sentry.captureException).mock.calls,
    vi.mocked(Sentry.captureEvent).mock.calls,
  ]);

const TWO_SEARCHES = [
  toolCall('call-a', 'search_quran', '{"query":"patience"}'),
  toolCall('call-b', 'search_quran', '{"query":"gratitude"}', { index: 1 }),
];

/** The `tool` messages that must follow TWO_SEARCHES, from the records of what the tools returned. */
function toolMessages(records: ToolCallRecord[] | undefined): SentMessage[] {
  const results = (records ?? []).filter((r) => r.type === 'tool_result');
  expect(results).toHaveLength(2);
  return results.map((r, i) => ({
    role: 'tool',
    tool_call_id: ['call-a', 'call-b'][i],
    name: 'search_quran',
    content: JSON.stringify(r.content),
  }));
}

const SEARCH_TURN: SentMessage = {
  role: 'assistant',
  content: [
    { type: 'thinking', thinking: [{ type: 'text', text: 'REASONING-1: search twice.' }] },
    { type: 'text', text: 'Let me look. ' },
  ],
  tool_calls: [
    { id: 'call-a', type: 'function', function: { name: 'search_quran', arguments: '{"query":"patience"}' } },
    { id: 'call-b', type: 'function', function: { name: 'search_quran', arguments: '{"query":"gratitude"}' } },
  ],
};

const searchTurn = stream(
  chunk({ content: [thinking('REASONING-1: search twice.'), { type: 'text', text: 'Let me look. ' }] }),
  chunk({ tool_calls: TWO_SEARCHES }, 'tool_calls', usage(80, 10))
);

describe('a request on Mistral', () => {
  it('runs two parallel searches, sends the turn back whole with its results, and answers', async () => {
    replies = [
      searchTurn,
      stream(
        chunk({ content: [thinking('REASONING-2'), { type: 'text', text: 'Sabr is ' }] }),
        chunk({ content: 'patience.' }, 'stop', usage(100, 20))
      ),
    ];
    const persisted: Message[] = [];
    const events = await onMistral({ reasoningEffort: 'low' }, async (m) => void persisted.push(m));

    expectOnlyMistral(2);
    const done = doneOf(events);
    const [first, second] = mistralBodies;
    const opening = [
      { role: 'system', content: `${FACILITATOR_SYSTEM_PROMPT}\n\n${MISTRAL_SEARCH_RULES}` },
      { role: 'user', content: 'What is sabr?' },
    ];
    expect(first!.messages).toEqual(opening);
    expect(second!.messages).toEqual([
      ...opening,
      SEARCH_TURN,
      ...toolMessages(done.toolCalls),
      { role: 'user', content: TOOL_CONTINUATION_DIRECTIVE },
    ]);
    // Each result is the one its own call asked for.
    expect(second!.messages[3]!.content).toContain('A verse found for patience');
    expect(second!.messages[4]!.content).toContain('A verse found for gratitude');
    // Tools and effort go with both calls.
    expect(first!.tools).toHaveLength(4);
    expect(second!.tools).toEqual(first!.tools);
    expect(mistralBodies.map((b) => b.reasoning_effort)).toEqual(['low', 'low']);

    expect(events.map((e) => e.type)).toEqual([
      'text', 'tool_use', 'tool_use', 'tool_result', 'tool_result', 'text', 'done',
    ]);
    expect(done).toMatchObject({
      finalText: 'Sabr is patience.',
      rawPayload: { role: 'model', parts: [{ text: 'Sabr is patience.' }] },
      usage: { promptTokenCount: 180, candidatesTokenCount: 30, totalTokenCount: 210 },
      provenance: { provider: 'mistral', modelId: RESPONSE_MODEL },
    });

    // The reasoning went back to Mistral and nowhere else.
    expect(JSON.stringify(second)).toContain('REASONING-1');
    expect(persisted).toHaveLength(1);
    for (const output of [JSON.stringify(events), JSON.stringify(persisted), everythingLogged()]) {
      expect(output).not.toContain('REASONING');
    }
  });

  it('uses the configured effort when the caller names none', async () => {
    replies = [answer('Sabr is patience.')];
    await onMistral();
    expect(mistralBodies[0]!.reasoning_effort).toBe('high');
  });

  it('retries an empty final once, on Mistral', async () => {
    replies = [emptyFinal(), answer('Sabr is patience.')];
    expect(doneOf(await onMistral()).finalText).toBe('Sabr is patience.');
    expectOnlyMistral(2);
    // The retry asks the same question again.
    expect(mistralBodies[1]).toEqual(mistralBodies[0]);
  });

  it.each([
    ['with Inkling configured', true],
    ['with Inkling not configured', false],
  ])('fails after two empty finals, %s', async (_name, inklingConfigured) => {
    if (!inklingConfigured) h.inkling.apiKey = undefined;
    replies = [emptyFinal(), emptyFinal(), answer('never asked for')];
    expect(errorOf(await onMistral())).toMatchObject({
      data: FAILURE_TEXTS.emptyAnswer,
      failure: { condition: 'EmptyFinalCompletion' },
      provenance: { provider: 'mistral', modelId: RESPONSE_MODEL },
    });
    expectOnlyMistral(2);
  });

  it('does not retry when the output cap left no text', async () => {
    replies = [stream(chunk({ content: [thinking('Long.')] }, 'length')), answer('never asked for')];
    expect(errorOf(await onMistral()).data).toBe(FAILURE_TEXTS.emptyAnswer);
    expectOnlyMistral(1);
  });

  it('runs a tool call that arrived whole before the output cap, as the other models do', async () => {
    const call = toolCall('call-a', 'search_quran', '{"query":"patience"}');
    replies = [stream(chunk({ tool_calls: [call] }, 'length')), answer('Sabr is patience.')];
    expect(doneOf(await onMistral()).finalText).toBe('Sabr is patience.');
    expectOnlyMistral(2);
  });

  it('fails when the output cap cut the tool call off', async () => {
    const call = toolCall('call-a', 'search_quran', '{"query":"pati');
    replies = [stream(chunk({ content: 'Let me look. ', tool_calls: [call] }, 'length')), answer('never asked for')];
    expect(errorOf(await onMistral())).toMatchObject({ failure: { error: { code: 'mistral_malformed' } } });
    expectOnlyMistral(1);
  });
});

describe('every failure of a call', () => {
  /** For the one row whose stream never ends: a short timeout, for that call alone. */
  const shortTimeoutFor = ({ timesOut, reply }: Failure): Reply => {
    if (!timesOut) return reply;
    h.mistral.timeoutMs = 5;
    return (init) => {
      h.mistral.timeoutMs = LONG_TIMEOUT_MS;
      return reply(init);
    };
  };

  it.each(FAILURES)('before the soft deadline fails the request: $name', async (row) => {
    replies = [shortTimeoutFor(row), answer('never asked for')];
    const error = errorOf(await onMistral());
    expectOnlyMistral(1);
    expect(error).toMatchObject({
      data: row.code === 'mistral_prompt_too_long' ? FAILURE_TEXTS.conversationTooLong : FAILURE_TEXTS.default,
      failure: { error: { name: 'MistralError', code: row.code } },
      // Nothing answered, so the model is the one asked for.
      provenance: { provider: 'mistral', modelId: 'mistral-5-flash' },
    });
  });

  it.each(FAILURES)('after it leads to one closing call, to Mistral: $name', async (row) => {
    fakeClock();
    replies = [afterSoftDeadline(shortTimeoutFor(row)), answer('Sabr is patience.')];
    const events = await onMistral();
    const done = doneOf(events);
    expectOnlyMistral(2);
    expect(done).toMatchObject({
      finalText: 'Sabr is patience.',
      provenance: { provider: 'mistral', modelId: RESPONSE_MODEL },
    });
    // The route's answer is every `text` event: the failed call left none.
    expect(events.flatMap((event) => (event.type === 'text' ? [event.data] : [])).join('')).toBe('Sabr is patience.');
    expect(mistralBodies[0]).toHaveProperty('tools');
    expect(mistralBodies[1]).not.toHaveProperty('tools');
  });
});

describe('the time budget', () => {
  it('is not spent on a connection that stalls after a complete tool turn: the tools still run', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW });
    const searchedAt: number[] = [];
    onSearch = () => searchedAt.push(Date.now() - NOW);
    replies = [
      cutStream(
        [
          chunk({ content: [thinking('Two searches.')] }),
          chunk({ tool_calls: TWO_SEARCHES }, 'tool_calls', usage(80, 10)),
        ],
        'hang'
      ),
      answer('Sabr is patience.'),
    ];
    let settled = false;
    const request = onMistral().finally(() => (settled = true));
    while (!settled) await vi.advanceTimersByTimeAsync(1_000);

    expect(doneOf(await request).finalText).toBe('Sabr is patience.');
    expectOnlyMistral(2);
    expect(searchedAt).toHaveLength(2);
    expect(Math.max(...searchedAt)).toBeLessThan(10_000);
    // An ordinary next call, not the closing one.
    expect(mistralBodies[1]).toHaveProperty('tools');
  });

  it('running out while tools run: the closing call carries the turn, its ids and its results', async () => {
    fakeClock();
    onSearch = () => vi.setSystemTime(NOW + SOFT_DEADLINE_MS);
    replies = [searchTurn, answer('Sabr is patience.')];
    const done = doneOf(await onMistral({ reasoningEffort: 'max' }));

    expectOnlyMistral(2);
    const closing = mistralBodies[1]!;
    expect(closing).not.toHaveProperty('tools');
    expect(closing.reasoning_effort).toBe('max');
    expect(closing.messages).toEqual([
      { role: 'system', content: expect.stringMatching(/^[\s\S]+You have run out of time to gather more sources\./) },
      { role: 'user', content: 'What is sabr?' },
      SEARCH_TURN,
      ...toolMessages(done.toolCalls),
      { role: 'user', content: expect.stringMatching(/^You have run out of time to gather more sources\. .*Do not call any tools\./) },
    ]);
    // The first search ran; the second was skipped, and still has its answer.
    expect(closing.messages[3]!.content).toContain('A verse found for patience');
    expect(closing.messages[4]!.content).toContain('Skipped');
  });

  it.each([
    ['fails', FAILURES.find((f) => f.code === 'mistral_http_429_1300')!],
    ['is refused as too long', FAILURES.find((f) => f.code === 'mistral_prompt_too_long')!],
  ])('a closing call that %s gives the sentence of that pass', async (_name, { reply, code }) => {
    fakeClock();
    replies = [afterSoftDeadline(FAILURES[0]!.reply), reply, answer('never asked for')];
    expect(errorOf(await onMistral())).toMatchObject({
      data: FAILURE_TEXTS.takingTooLong,
      failure: { error: { code } },
      provenance: { provider: 'mistral', modelId: 'mistral-5-flash' },
    });
    expectOnlyMistral(2);
  });

  it.each([
    ['is used where it is below the time left', 20_000, [20_000, 20_000]],
    ['never extends the time left', LONG_TIMEOUT_MS, [SOFT_DEADLINE_MS, FACILITATOR_SYNTHESIS_RESERVE_MS]],
  ])('the configured timeout %s', async (_name, configured, expected) => {
    fakeClock();
    h.mistral.timeoutMs = configured;
    replies = [afterSoftDeadline(FAILURES[0]!.reply), answer('Sabr is patience.')];
    doneOf(await onMistral());
    expect(vi.mocked(streamMistral).mock.calls.map(([, options]) => options?.timeoutMs)).toEqual(expected);
  });
});

describe('a closing call that calls a tool all the same, as Mistral does live', () => {
  const calls = { tool_calls: [toolCall('call-c', 'search_quran', '{"query":"trials"}')] };
  it.each([
    ['alone', stream(chunk(calls, 'tool_calls'))],
    ['after announcing it', stream(chunk({ content: "I'll check other passages. " }), chunk(calls, 'tool_calls'))],
  ])('fails the request: %s', async (_name, closing) => {
    fakeClock();
    onSearch = () => vi.setSystemTime(NOW + SOFT_DEADLINE_MS);
    replies = [searchTurn, closing, answer('never asked for')];
    expect(errorOf(await onMistral())).toMatchObject({
      data: FAILURE_TEXTS.takingTooLong,
      failure: { condition: 'SynthesisIncomplete' },
    });
    expectOnlyMistral(2);
  });

  it('fails the request when it says so and sends no call', async () => {
    fakeClock();
    onSearch = () => vi.setSystemTime(NOW + SOFT_DEADLINE_MS);
    const announced = stream(chunk({ content: "I'll check other passages." }), chunk({}, 'tool_calls'));
    replies = [searchTurn, announced, answer('never asked for')];
    expect(errorOf(await onMistral())).toMatchObject({
      data: FAILURE_TEXTS.takingTooLong,
      failure: { error: { name: 'MistralError', code: 'mistral_malformed' } },
    });
    expectOnlyMistral(2);
  });
});

it("the other models' closing calls get no message of their own", async () => {
  fakeClock();
  h.gemini = ['answer'];
  // Deadlines already behind: the first call is the closing one.
  await run({ provider: 'gemini', budgetMs: 1_000, reserveMs: 1_000 });
  h.inklingBodies = [];
  await run({ provider: 'inkling', budgetMs: 1_000, reserveMs: 1_000 });
  const [message, options] = vi.mocked(streamGemini).mock.calls[0]!;
  expect(message).toBe('');
  expect(options!.tools).toBeUndefined();
  expect(options!.history).toHaveLength(1);
  expect(h.inklingBodies).toHaveLength(1);
  expect((h.inklingBodies[0] as SentBody).messages.map((m) => m.role)).toEqual(['system', 'user']);
});

describe('the search rules (#611)', () => {
  const CLOSING = 'You have run out of time to gather more sources.';
  /** Read from the rules' own text, so that a reworded rule still has to be found here. */
  const RULE_LINES = MISTRAL_SEARCH_RULES.split('\n').filter((line) => line !== '');
  const systemOf = (body: unknown) => (body as SentBody).messages[0]!.content as string;
  const systemPrompts = () => mistralBodies.map(systemOf);
  const holdsARule = (prompt: string) => RULE_LINES.some((line) => prompt.includes(line));

  it('are in every Mistral call that offers tools, after the shared prompt as it stands', async () => {
    replies = [searchTurn, emptyFinal(), answer('Sabr is patience.')];
    doneOf(await onMistral());
    // The first call, the one after the searches, and the retry of an empty answer.
    const told = `${FACILITATOR_SYSTEM_PROMPT}\n\n${MISTRAL_SEARCH_RULES}`;
    expect(systemPrompts()).toEqual([told, told, told]);
    expect(mistralBodies.every((body) => body.tools?.length === 4)).toBe(true);
  });

  it.each([
    ['when time runs out while the tools run', () => {
      onSearch = () => vi.setSystemTime(NOW + SOFT_DEADLINE_MS);
      replies = [searchTurn, answer('Sabr is patience.')];
    }],
    ['when a call is cut at the soft deadline', () => {
      replies = [afterSoftDeadline(FAILURES[0]!.reply), answer('Sabr is patience.')];
    }],
  ])('are not in the closing call, %s', async (_name, arrange) => {
    fakeClock();
    arrange();
    doneOf(await onMistral());
    const [gathering, closing] = systemPrompts();
    expect(holdsARule(gathering!)).toBe(true);
    expect(mistralBodies[1]).not.toHaveProperty('tools');
    expect(closing!.startsWith(`${FACILITATOR_SYSTEM_PROMPT}\n\n${CLOSING}`)).toBe(true);
    expect(holdsARule(closing!)).toBe(false);
  });

  it('are not added to a prompt that a route brought', async () => {
    replies = [answer('Sabr is patience.')];
    await onMistral({ output: { systemPrompt: 'A prompt of its own.' } });
    expect(systemPrompts()).toEqual(['A prompt of its own.']);
  });

  it.each(['gemini', 'inkling'] as const)('never reach %s, whose calls carry the shared prompt alone', async (provider) => {
    fakeClock();
    h.gemini = ['answer', 'answer'];
    h.inklingBodies = [];
    await run({ provider });
    // Deadlines already behind: this request is its closing call.
    await run({ provider, budgetMs: 1_000, reserveMs: 1_000 });
    const sent =
      provider === 'gemini'
        ? vi.mocked(streamGemini).mock.calls.map(([, options]) => options!.systemPrompt!)
        : h.inklingBodies.map(systemOf);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(FACILITATOR_SYSTEM_PROMPT);
    expect(sent[1]!.startsWith(`${FACILITATOR_SYSTEM_PROMPT}\n\n${CLOSING}`)).toBe(true);
    expect(sent.some(holdsARule)).toBe(false);
  });

  it('never reach Inkling after a Gemini request has moved there', async () => {
    h.gemini = ['empty', 'empty'];
    h.inklingBodies = [];
    await run({ provider: 'gemini' });
    const sent = [...vi.mocked(streamGemini).mock.calls.map(([, o]) => o!.systemPrompt!), ...h.inklingBodies.map(systemOf)];
    expect(sent).toEqual([FACILITATOR_SYSTEM_PROMPT, FACILITATOR_SYSTEM_PROMPT, FACILITATOR_SYSTEM_PROMPT]);
  });
});

describe('the model that is named', () => {
  it('is the configured one where the response names none', async () => {
    replies = [stream(chunk({ content: 'Sabr is patience.' }, 'stop', { model: undefined }))];
    expect(doneOf(await onMistral()).provenance).toEqual({ provider: 'mistral', modelId: 'mistral-5-flash' });
  });

  it.each([
    ['the next call', () => {}, FAILURE_TEXTS.default],
    ['the closing call', () => vi.setSystemTime(NOW + SOFT_DEADLINE_MS), FAILURE_TEXTS.takingTooLong],
  ])('is the one asked for where %s fails after a turn that answered', async (_name, whileSearching, data) => {
    fakeClock();
    onSearch = whileSearching;
    replies = [searchTurn, FAILURES[0]!.reply];
    const error = errorOf(await onMistral());
    expectOnlyMistral(2);
    expect(error).toMatchObject({ data, provenance: { provider: 'mistral', modelId: 'mistral-5-flash' } });
    // What the tools did is still handed on, to be counted.
    expect(error.toolCalls).toHaveLength(4);
  });

  it("is never logged as Mistral's response gave it", async () => {
    const model = 'MODEL-MARKER';
    replies = [emptyFinal({ model }), emptyFinal({ model })];
    expect(errorOf(await onMistral()).provenance).toEqual({ provider: 'mistral', modelId: model });
    const logged = everythingLogged();
    // Both the retry and the failure were logged, under the configured id.
    expect(logged).toContain('retrying');
    expect(logged).toContain('failing');
    expect(logged).toContain('"model":"mistral-5-flash"');
    expect(logged).toContain('"nextModel":"mistral-5-flash"');
    expect(logged).not.toContain(model);
  });
});

describe('no other request reaches Mistral', () => {
  const inklingConfigured = { 'with Inkling configured': true, 'with Inkling not configured': false };

  describe.each(Object.entries(inklingConfigured))('%s', (_name, configured) => {
    beforeEach(() => {
      if (!configured) h.inkling.apiKey = undefined;
    });

    it.each([
      ['a Gemini request that fails', {}, ['fail'], configured ? 1 : 0],
      ['a Gemini request that ends empty twice', {}, ['empty', 'empty'], configured ? 1 : 0],
      ['an Inkling request that fails', { provider: 'inkling' }, [], configured ? 1 : 0],
      ['a pinned Gemini request that fails', { model: 'gemini-pinned' }, ['fail'], 0],
    ] as Array<[string, Options, typeof h.gemini, number]>)('%s', async (_case, options, gemini, expectedInkling) => {
      const expectedGemini = gemini.length;
      h.gemini = [...gemini];
      errorOf(await run(options));
      expect(mistralBodies).toEqual([]);
      expect(streamMistral).not.toHaveBeenCalled();
      expect({ gemini: h.geminiCalls, inkling: inklingCalls }).toEqual({
        gemini: expectedGemini,
        inkling: expectedInkling,
      });
    });
  });

  it('not even if the primary backend read "mistral", which its validation refuses', async () => {
    h.primaryBackend = 'mistral';
    h.gemini = ['answer'];
    expect(doneOf(await run({})).provenance).toEqual({ provider: 'gemini', modelId: 'gemini-primary' });
    expect(mistralBodies).toEqual([]);
  });
});

describe('options that do not go together', () => {
  it.each([
    ['a pinned Gemini model on Mistral', { model: 'gemini-pinned', provider: 'mistral' }, /pins a Gemini model/],
    ['a pinned Gemini model on Inkling', { model: 'gemini-pinned', provider: 'inkling' }, /pins a Gemini model/],
    ['an effort without a provider', { reasoningEffort: 'low' }, /reasoningEffort/],
    ['an effort on Gemini', { provider: 'gemini', reasoningEffort: 'low' }, /reasoningEffort/],
    ['an effort on Inkling', { provider: 'inkling', reasoningEffort: 'low' }, /reasoningEffort/],
    ['an effort with a pinned model', { model: 'gemini-pinned', reasoningEffort: 'low' }, /reasoningEffort/],
  ] as Array<[string, Options, RegExp]>)('throws, and calls nobody: %s', async (_name, options, message) => {
    await expect(run(options)).rejects.toThrow(message);
    expectOnlyMistral(0);
  });

  it.each([
    ['a pinned model alone', { model: 'gemini-pinned' }, 'gemini'],
    ['a pinned model on Gemini', { model: 'gemini-pinned', provider: 'gemini' }, 'gemini'],
    ['an undefined effort without a provider', { reasoningEffort: undefined }, 'gemini'],
    ['an undefined effort on Gemini', { provider: 'gemini', reasoningEffort: undefined }, 'gemini'],
    ['an undefined effort on Inkling', { provider: 'inkling', reasoningEffort: undefined }, 'inkling'],
    ['an undefined effort on Mistral', { provider: 'mistral', reasoningEffort: undefined }, 'mistral'],
  ] as Array<[string, Options, string]>)('runs: %s', async (_name, options, provider) => {
    h.gemini = ['answer'];
    replies = [answer('Sabr is patience.')];
    // The stand-in for Inkling always fails; what matters is who was asked.
    const last = (await run(options)).at(-1);
    expect(last).toHaveProperty('provenance.provider', provider);
  });
});
