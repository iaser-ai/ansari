/**
 * Client for Mistral 5 Flash on Mistral's own chat-completions API (#605).
 *
 * For evaluation only: it serves requests that name `ansari-facilitator-mistral`
 * on /v1/chat/completions, whole, and no others. It is no fallback for another
 * model and has none itself.
 *
 * Like the Inkling client it yields streamGemini's events and returns the model
 * turn in Gemini's format, so the facilitator and its history do not know which
 * client answered. It differs from that client in what Mistral's API requires:
 *
 * - `temperature` and `top_p` are not sent (this model refuses any value but 1),
 *   nor is `stream_options` (unknown fields are refused).
 * - Reasoning arrives inside `delta.content`, as `thinking` chunks. It is in no
 *   event and no part of the returned turn. It must go back to Mistral with the
 *   turn that called the tools, so it is held here, beside that turn (`heldTurns`).
 * - Tool results name their call by Mistral's own id, held in the same place.
 *
 * And its text is yielded whole, once the answer is proven complete. A call that
 * fails after the soft deadline is followed by a closing call, whose answer would
 * otherwise begin with what the failed one had written. The endpoint does not
 * stream, so nobody waits for the first word.
 *
 * Every failure is a `MistralError`, whose `code` is all that is known of it:
 * Mistral's text can echo the input, so none of it is kept. The one exception is
 * a connection that fails before any answer, which keeps the runtime's own error.
 *
 * Imports nothing from `next`: apps/eval compiles the engine.
 */
import { z } from 'zod';
import { config, type MistralReasoningEffort } from '../config';
import type {
  Content,
  GeminiResponse,
  GeminiStreamEvent,
  GeminiToolCall,
  GeminiUsageMetadata,
} from './gemini-client';
import type { GeminiTool } from '../tools/types';
import { sseData, toOpenAiTools } from './openai-wire';

export interface MistralCallOptions {
  systemPrompt?: string;
  history?: Content[];
  tools?: GeminiTool[];
  /** What is left of the request's time; the configured timeout when absent. */
  timeoutMs?: number;
  /** The configured effort when absent. */
  reasoningEffort?: MistralReasoningEffort;
}

/** A failed call. `code` says which failure; the message is fixed and holds nothing of Mistral's. */
export class MistralError extends Error {
  constructor(readonly code: string) {
    super('Mistral call failed');
    this.name = 'MistralError';
  }
}

export function isMistralConfigured(): boolean {
  return !!config.mistral.apiKey;
}

// ── What is sent ──

type TextChunk = { type: 'text'; text: string };
type ThinkingChunk = { type: 'thinking'; thinking: TextChunk[]; signature?: string };

type MistralMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | Array<ThinkingChunk | TextChunk>;
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

/** What Mistral needs back with a turn that called tools and Gemini's format has no place for. */
interface HeldTurn {
  reasoning: string;
  signature: string | undefined;
  /** In the order of the turn's `functionCall` parts. */
  callIds: string[];
}

/**
 * Keyed by the `rawPayload` object itself: the facilitator puts that object into
 * the history it sends with the next call, and the entry goes when the request
 * does. A copy of the turn is not found, and fails as `mistral_history_unmatched`.
 */
const heldTurns = new WeakMap<Content, HeldTurn>();

function assistantContent(text: string, held: HeldTurn): string | Array<ThinkingChunk | TextChunk> {
  const chunks: Array<ThinkingChunk | TextChunk> = [];
  if (held.reasoning) {
    chunks.push({
      type: 'thinking',
      thinking: [{ type: 'text', text: held.reasoning }],
      ...(held.signature ? { signature: held.signature } : {}),
    });
  }
  if (text) chunks.push({ type: 'text', text });
  return chunks.length > 0 ? chunks : '';
}

/** Gemini-format history as Mistral's messages. The facilitator appends results in the order of the calls. */
function toMistralMessages(
  history: Content[],
  systemPrompt: string | undefined,
  message: string
): MistralMessage[] {
  const messages: MistralMessage[] = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  let unansweredIds: string[] = [];
  for (const content of history) {
    const parts = content.parts ?? [];
    if (content.role === 'model') {
      const text = parts.map((p) => (p.text && !p.thought ? p.text : '')).join('');
      const calls = parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
      if (calls.length === 0) {
        unansweredIds = [];
        if (text) messages.push({ role: 'assistant', content: text });
        continue;
      }
      const held = heldTurns.get(content);
      if (!held) throw new MistralError('mistral_history_unmatched');
      unansweredIds = [...held.callIds];
      messages.push({
        role: 'assistant',
        content: assistantContent(text, held),
        tool_calls: calls.map((call, i) => ({
          id: held.callIds[i]!,
          type: 'function',
          function: { name: call.name!, arguments: JSON.stringify(call.args) },
        })),
      });
    } else {
      for (const { functionResponse } of parts) {
        if (!functionResponse) continue;
        const id = unansweredIds.shift();
        if (!id) throw new MistralError('mistral_history_unmatched');
        messages.push({
          role: 'tool',
          tool_call_id: id,
          name: functionResponse.name!,
          content: JSON.stringify(functionResponse.response ?? {}),
        });
      }
      const text = parts.flatMap((p) => (p.text ? [p.text] : [])).join('\n');
      if (text) messages.push({ role: 'user', content: text });
    }
  }
  if (message) messages.push({ role: 'user', content: message });
  return messages;
}

// ── What comes back ──

const textChunkSchema = z.object({ type: z.literal('text'), text: z.string() });

/** A chunk of a type this client does not know: dropped, as reasoning is, whatever it holds. */
const unknownChunkSchema = z
  .object({ type: z.string().refine((type) => type !== 'text' && type !== 'thinking') })
  .transform(() => ({ type: 'unknown' as const }));

const contentChunkSchema = z.union([
  textChunkSchema,
  z.object({
    type: z.literal('thinking'),
    thinking: z.array(z.union([textChunkSchema, unknownChunkSchema])),
    signature: z.string().nullish(),
  }),
  unknownChunkSchema,
]);

const streamChunkSchema = z.object({
  model: z.unknown().optional(),
  choices: z.array(
    z.object({
      delta: z
        .object({
          content: z.union([z.string(), z.array(contentChunkSchema)]).nullish(),
          tool_calls: z
            .array(
              z.object({
                id: z.string().nullish(),
                index: z.number().nullish(),
                function: z
                  .object({
                    name: z.string().nullish(),
                    arguments: z.union([z.string(), z.record(z.string(), z.unknown())]).nullish(),
                  })
                  .nullish(),
              })
            )
            .nullish(),
        })
        .nullish(),
      finish_reason: z.string().nullish(),
    })
  ),
  // Counts that cannot be read are reported as absent; they do not fail an answer.
  usage: z
    .object({
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      total_tokens: z.number(),
      // Not in Mistral's documentation, but sent. It is part of `completion_tokens`, as Inkling's is.
      completion_tokens_details: z.object({ reasoning_tokens: z.number().nullish() }).nullish(),
    })
    .nullish()
    .catch(undefined),
});

type StreamChunk = z.infer<typeof streamChunkSchema>;
type ToolCallPiece = NonNullable<
  NonNullable<StreamChunk['choices'][number]['delta']>['tool_calls']
>[number];

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `_<code>` for the code in an error body or frame, `''` without one. Only one to six digits are taken: other text could be the caller's. */
function codeSuffix(body: unknown): string {
  if (!isObject(body)) return '';
  for (const code of [body.code, isObject(body.error) ? body.error.code : undefined]) {
    if ((typeof code === 'string' || typeof code === 'number') && /^\d{1,6}$/.test(String(code))) {
      return `_${code}`;
    }
  }
  return '';
}

function saysPromptTooLong(body: unknown): boolean {
  if (!isObject(body)) return false;
  return [body.message, isObject(body.error) ? body.error.message : undefined].some(
    (message) =>
      typeof message === 'string' && message.toLowerCase().includes('maximum context length')
  );
}

/** The error of an answer with a failed status. The status decides, even if the body cannot be read. */
async function statusError(res: Response): Promise<MistralError> {
  const body = parseJson(await res.text().catch(() => ''));
  if (res.status === 400 && saysPromptTooLong(body)) {
    return new MistralError('mistral_prompt_too_long');
  }
  return new MistralError(`mistral_http_${res.status}${codeSuffix(body)}`);
}

function parseStreamChunk(payload: string): StreamChunk {
  const json = parseJson(payload);
  if (isObject(json) && ((json.error !== undefined && json.error !== null) || json.object === 'error')) {
    throw new MistralError(`mistral_stream_error${codeSuffix(json)}`);
  }
  const parsed = streamChunkSchema.safeParse(json);
  if (!parsed.success) throw new MistralError('mistral_malformed');
  return parsed.data;
}

/** Mistral's `finish_reason` in the words the facilitator's empty-answer code reads. */
function mapFinishReason(reason: string): string {
  switch (reason) {
    case 'stop':
    case 'tool_calls':
      return 'STOP';
    case 'length':
    case 'model_length':
      return 'MAX_TOKENS';
    case 'error':
      throw new MistralError('mistral_finish_error');
    default:
      throw new MistralError('mistral_finish_unknown');
  }
}

/** The payloads until the body ends or breaks. Which of the two is not told: only a `finish_reason` proves an answer complete. */
async function* payloadsUntilCut(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  try {
    yield* sseData(body, { sawDone: false });
  } catch {
    // The caller finds no `finish_reason`, or already has one.
  }
}

/** Joins the pieces of streamed tool calls, whole or in fragments. */
class ToolCallAssembler {
  private readonly calls: Array<{
    id: string | undefined;
    index: number;
    name: string;
    args: string | Record<string, unknown>;
  }> = [];

  /** A piece belongs to the call whose id it carries or, without an id, to the latest call at its index. */
  add(piece: ToolCallPiece): void {
    // Mistral's own client also reads the string `null` as no id.
    const id = piece.id && piece.id !== 'null' ? piece.id : undefined;
    const index = piece.index ?? 0;
    let call = this.calls.findLast((c) => (id === undefined ? c.index === index : c.id === id));
    if (!call) {
      call = { id, index, name: '', args: '' };
      this.calls.push(call);
    }
    if (piece.function?.name) call.name = piece.function.name;
    const args = piece.function?.arguments;
    if (!args) return;
    if (typeof args === 'string' && typeof call.args === 'string') {
      call.args += args;
    } else if (call.args === '') {
      call.args = args;
    } else {
      throw new MistralError('mistral_malformed');
    }
  }

  finish(): { toolCalls: GeminiToolCall[]; callIds: string[] } {
    const toolCalls: GeminiToolCall[] = [];
    const callIds: string[] = [];
    for (const { id, name, args: raw } of this.calls) {
      const args = typeof raw === 'string' ? parseJson(raw) : raw;
      if (!id || !name || !isObject(args)) throw new MistralError('mistral_malformed');
      toolCalls.push({ name, args });
      callIds.push(id);
    }
    return { toolCalls, callIds };
  }
}

/**
 * How long to read on once a `finish_reason` proves the answer complete. The usage
 * may still come, but a connection that stalls here would hold back a tool turn
 * until no time is left to run its tools.
 */
const TRAILING_FRAMES_MS = 3_000;

/** One call to Mistral: one HTTP attempt, whatever it fails with. */
export async function* streamMistral(
  message: string,
  options: MistralCallOptions = {}
): AsyncGenerator<GeminiStreamEvent> {
  const settings = config.mistral;
  if (!settings.apiKey) throw new MistralError('mistral_not_configured');
  const timeoutMs = options.timeoutMs ?? settings.timeoutMs;
  if (timeoutMs <= 0) throw new MistralError('mistral_timeout');

  const body = JSON.stringify({
    model: settings.model,
    messages: toMistralMessages(options.history ?? [], options.systemPrompt, message),
    max_tokens: settings.maxTokens,
    // Always explicit: Mistral's sources disagree about what applies when it is left out.
    reasoning_effort: options.reasoningEffort ?? settings.reasoningEffort,
    stream: true,
    ...(options.tools && options.tools.length > 0 ? { tools: toOpenAiTools(options.tools) } : {}),
  });

  const startTime = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  let trailingTimer: ReturnType<typeof setTimeout> | undefined;

  try {
    let res: Response;
    try {
      res = await fetch(settings.baseUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${settings.apiKey}`, 'Content-Type': 'application/json' },
        body,
        // A redirect is a failed status, not a second attempt.
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      throw timedOut ? new MistralError('mistral_timeout') : error;
    }
    if (!res.ok) throw await statusError(res);

    let text = '';
    let reasoning = '';
    let signature: string | undefined;
    let modelId = settings.model;
    let finishReason: string | undefined;
    let saysToolCalls = false;
    let usage: GeminiUsageMetadata | undefined;
    const assembler = new ToolCallAssembler();

    for await (const payload of res.body ? payloadsUntilCut(res.body) : []) {
      const chunk = parseStreamChunk(payload);
      if (typeof chunk.model === 'string' && chunk.model) modelId = chunk.model;
      if (chunk.usage) {
        usage = {
          promptTokenCount: chunk.usage.prompt_tokens,
          candidatesTokenCount: chunk.usage.completion_tokens,
          thoughtsTokenCount: chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0,
          totalTokenCount: chunk.usage.total_tokens,
        };
      }
      const choice = chunk.choices[0];
      if (!choice) continue;

      const content = choice.delta?.content ?? '';
      for (const part of typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content) {
        if (part.type === 'text' && part.text) {
          text += part.text;
        } else if (part.type === 'thinking') {
          for (const thought of part.thinking) {
            if (thought.type === 'text') reasoning += thought.text;
          }
          if (part.signature) signature = part.signature;
        }
      }
      for (const piece of choice.delta?.tool_calls ?? []) assembler.add(piece);
      if (choice.finish_reason) {
        finishReason = mapFinishReason(choice.finish_reason);
        saysToolCalls = choice.finish_reason === 'tool_calls';
        trailingTimer ??= setTimeout(() => controller.abort(), TRAILING_FRAMES_MS);
      }
    }

    if (finishReason === undefined) {
      throw new MistralError(timedOut ? 'mistral_timeout' : 'mistral_stream_cut');
    }

    const { toolCalls, callIds } = assembler.finish();
    // The text beside a call that did not come announces a search. It is no answer.
    if (saysToolCalls && toolCalls.length === 0) throw new MistralError('mistral_malformed');
    // Nothing can fail from here on.
    if (text) yield { type: 'text', data: text };
    for (const data of toolCalls) yield { type: 'tool_call', data };

    const parts: NonNullable<Content['parts']> = [
      ...(text ? [{ text }] : []),
      ...toolCalls.map(({ name, args }) => ({ functionCall: { name, args } })),
    ];
    const rawPayload: Content = { role: 'model', parts };
    if (toolCalls.length > 0) heldTurns.set(rawPayload, { reasoning, signature, callIds });

    const response: GeminiResponse = {
      text,
      toolCalls,
      rawPayload,
      allParts: parts,
      hasThinking: false,
      modelId,
      usage,
      durationMs: Date.now() - startTime,
      finishReason,
    };
    yield { type: 'done', response };
  } finally {
    clearTimeout(timer);
    clearTimeout(trailingTimer);
    // For a stream given up on before its end: the connection is not left open.
    controller.abort();
  }
}
