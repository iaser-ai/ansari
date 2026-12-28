/**
 * A stand-in for Mistral's chat-completions endpoint (#605): builders for its
 * streams, and the table of every failure the client names (spec, R9). The
 * client, the facilitator and the route are each run against the same table.
 *
 * A `Reply` answers one `fetch`. Like the real thing it honours the request's
 * abort signal, so a call that is given up ends instead of hanging the test.
 */

export type Reply = (init?: RequestInit) => Response | Promise<Response>;

/** Planted wherever Mistral could echo the input. It may be in no error, log line or event. */
export const ECHO = 'echo-7f3a-of-the-input';

/** The model id the stand-in's chunks carry: not the configured one. */
export const RESPONSE_MODEL = 'mistral-5-flash-2612';

/** One chunk of a stream. */
export function chunk(delta: object, finishReason: string | null = null, extra: object = {}): object {
  return {
    id: 'cmpl-1',
    object: 'chat.completion.chunk',
    created: 1766900000,
    model: RESPONSE_MODEL,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...extra,
  };
}

export const thinking = (text: string, extra: object = {}): object => ({
  type: 'thinking',
  thinking: [{ type: 'text', text }],
  ...extra,
});

export const toolCall = (id: string | undefined, name: string, args: unknown, extra: object = {}): object => ({
  ...(id === undefined ? {} : { id }),
  function: { name, arguments: args },
  ...extra,
});

export const usage = (prompt: number, completion: number): object => ({
  usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
});

/**
 * How a body ends once its text is read: `close` normally, `break` as a dropped
 * connection does, `hang` never (until the request is aborted).
 */
type End = 'close' | 'break' | 'hang';

export function rawStream(text: string, end: End = 'close'): Reply {
  return (init) => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init?.signal?.addEventListener('abort', () => {
          try {
            controller.error(new DOMException('This operation was aborted', 'AbortError'));
          } catch {
            // Already closed.
          }
        });
      },
      pull(controller) {
        if (!sent && text) {
          sent = true;
          controller.enqueue(new TextEncoder().encode(text));
        } else if (end === 'close') {
          controller.close();
        } else if (end === 'break') {
          controller.error(new TypeError('terminated'));
        } else {
          return new Promise(() => {});
        }
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };
}

const lines = (chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('');

/** A stream of these chunks, closed by `[DONE]`. */
export const stream = (...chunks: object[]): Reply => rawStream(`${lines(chunks)}data: [DONE]\n\n`);

/** A stream of these chunks that ends without `[DONE]`. */
export const cutStream = (chunks: object[], end: End = 'close'): Reply => rawStream(lines(chunks), end);

/** A whole answer in one chunk. */
export const answer = (text: string): Reply =>
  stream(chunk({ role: 'assistant', content: text }, 'stop', usage(100, 20)));

/** A turn that calls tools, after reasoning. */
export const toolTurn = (reasoning: string, ...calls: object[]): Reply =>
  stream(chunk({ content: [thinking(reasoning)] }), chunk({ tool_calls: calls }, 'tool_calls', usage(80, 10)));

/** An answer with a failed status. An object is sent as JSON, a string as it is. */
export const failed = (status: number, body: object | string, headers: Record<string, string> = {}): Reply =>
  () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

const error = (message: string, code?: unknown) => ({
  object: 'error',
  message,
  type: 'invalid_request_error',
  ...(code === undefined ? {} : { code }),
});

const badCall = (call: object) => stream(chunk({ tool_calls: [call] }, 'tool_calls'));

export const TOO_LONG_WORDINGS = [
  'Prompt 1048999 > 1048576 maximum context length',
  'Prompt contains 1048999 tokens and 0 draft tokens, too large for model with 1048576 maximum context length',
];

export interface Failure {
  name: string;
  reply: Reply;
  code: string;
  /** Set on the one row that needs a short timeout: its stream never ends. */
  timesOut?: true;
}

/** Every row of the spec's R9. */
export const FAILURES: Failure[] = [
  { name: 'HTTP 400 with a code', reply: failed(400, error(`Invalid model: ${ECHO}`, '1500')), code: 'mistral_http_400_1500' },
  { name: 'HTTP 401 without a code', reply: failed(401, { detail: 'Invalid API Key' }), code: 'mistral_http_401' },
  {
    name: 'HTTP 422 that echoes the input',
    reply: failed(422, { detail: [{ type: 'extra_forbidden', loc: ['body', 'x'], msg: 'Extra inputs', input: ECHO }] }),
    code: 'mistral_http_422',
  },
  { name: 'HTTP 429', reply: failed(429, error('Rate limit exceeded', '1300')), code: 'mistral_http_429_1300' },
  { name: 'HTTP 429 with the code nested, as a number', reply: failed(429, { error: { message: ECHO, code: 3505 } }), code: 'mistral_http_429_3505' },
  { name: 'HTTP 500 that is not JSON', reply: failed(500, `<html>${ECHO}</html>`), code: 'mistral_http_500' },
  { name: 'an echo in the code of a failed status', reply: failed(400, error('bad', ECHO)), code: 'mistral_http_400' },
  { name: 'a code of seven digits', reply: failed(400, error('bad', '1234567')), code: 'mistral_http_400' },
  { name: 'a redirect', reply: failed(307, '', { Location: 'https://elsewhere.example/' }), code: 'mistral_http_307' },
  { name: 'an error frame with a code', reply: stream(error(ECHO, '3505')), code: 'mistral_stream_error_3505' },
  { name: 'an error frame without a code', reply: stream({ error: { message: ECHO } }), code: 'mistral_stream_error' },
  { name: 'an echo in the code of an error frame', reply: stream({ error: { message: 'x', code: ECHO } }), code: 'mistral_stream_error' },
  { name: 'an error frame after visible text', reply: stream(chunk({ content: 'Prayer is' }), { error: ECHO }), code: 'mistral_stream_error' },
  { name: 'an error frame after the finish_reason', reply: stream(chunk({ content: 'Prayer is' }, 'stop'), error(ECHO, 3505)), code: 'mistral_stream_error_3505' },
  { name: 'finish_reason error', reply: stream(chunk({ content: 'Prayer is' }, 'error')), code: 'mistral_finish_error' },
  { name: 'an unknown finish_reason after visible text', reply: stream(chunk({ content: 'Prayer is' }), chunk({}, ECHO)), code: 'mistral_finish_unknown' },
  { name: 'an unknown finish_reason, then a broken body', reply: cutStream([chunk({ content: 'Prayer is' }, 'content_filter')], 'break'), code: 'mistral_finish_unknown' },
  { name: 'a stream that ends early', reply: cutStream([chunk({ content: 'Prayer is' })]), code: 'mistral_stream_cut' },
  { name: 'a stream that ends early with [DONE]', reply: stream(chunk({ content: 'Prayer is' })), code: 'mistral_stream_cut' },
  { name: 'a stream that breaks', reply: cutStream([chunk({ content: 'Prayer is' })], 'break'), code: 'mistral_stream_cut' },
  { name: 'an empty stream', reply: rawStream(''), code: 'mistral_stream_cut' },
  { name: 'a success without a body', reply: () => new Response(null, { status: 200 }), code: 'mistral_stream_cut' },
  { name: 'a chunk that is not JSON', reply: rawStream(`data: {"choices": [${ECHO}\n\n`), code: 'mistral_malformed' },
  { name: 'a chunk that is not an object', reply: rawStream('data: null\n\n'), code: 'mistral_malformed' },
  { name: 'a chunk without choices', reply: stream({ id: 'cmpl-1', model: RESPONSE_MODEL }), code: 'mistral_malformed' },
  { name: 'a malformed chunk after the finish_reason', reply: stream(chunk({ content: 'Prayer is' }, 'stop'), { id: 'cmpl-1' }), code: 'mistral_malformed' },
  { name: 'content that is a number', reply: stream(chunk({ content: 5 }, 'stop')), code: 'mistral_malformed' },
  { name: 'a text chunk without text', reply: stream(chunk({ content: [{ type: 'text' }] }, 'stop')), code: 'mistral_malformed' },
  { name: 'a thinking value that is not a list', reply: stream(chunk({ content: [{ type: 'thinking', thinking: ECHO }] }, 'stop')), code: 'mistral_malformed' },
  { name: 'finish_reason tool_calls with text and no call', reply: stream(chunk({ content: "I'll check other passages." }), chunk({}, 'tool_calls')), code: 'mistral_malformed' },
  { name: 'a tool call without a name', reply: badCall({ id: 'a', function: { arguments: '{}' } }), code: 'mistral_malformed' },
  { name: 'a tool call without an id', reply: badCall(toolCall(undefined, 'search_quran', '{"query":"q"}')), code: 'mistral_malformed' },
  { name: 'a tool call whose id is empty', reply: badCall(toolCall('', 'search_quran', '{"query":"q"}')), code: 'mistral_malformed' },
  { name: 'a tool call whose id is the string null', reply: badCall(toolCall('null', 'search_quran', '{"query":"q"}')), code: 'mistral_malformed' },
  { name: 'arguments that are not JSON', reply: badCall(toolCall('a', 'search_quran', `{"query": ${ECHO}`)), code: 'mistral_malformed' },
  { name: 'arguments that are empty', reply: badCall(toolCall('a', 'search_quran', '')), code: 'mistral_malformed' },
  { name: 'arguments that are null', reply: badCall(toolCall('a', 'search_quran', null)), code: 'mistral_malformed' },
  { name: 'arguments that are a list', reply: badCall(toolCall('a', 'search_quran', [ECHO])), code: 'mistral_malformed' },
  { name: 'arguments that are a number', reply: badCall(toolCall('a', 'search_quran', 5)), code: 'mistral_malformed' },
  { name: 'arguments that are a list as text', reply: badCall(toolCall('a', 'search_quran', '["q"]')), code: 'mistral_malformed' },
  { name: 'arguments that are null as text', reply: badCall(toolCall('a', 'search_quran', 'null')), code: 'mistral_malformed' },
  { name: 'a stream that never ends', reply: cutStream([chunk({ content: 'Prayer is' })], 'hang'), code: 'mistral_timeout', timesOut: true },
  ...TOO_LONG_WORDINGS.map((wording, i): Failure => ({
    name: `a prompt refused as too long, wording ${i + 1}`,
    reply: failed(400, error(wording, '3059')),
    code: 'mistral_prompt_too_long',
  })),
];
