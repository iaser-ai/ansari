/**
 * OpenAI-compatible /v1/chat/completions adapter (Spec 19).
 *
 * Lets an external client holding an API key (an evaluation harness, a
 * partner integration) drive the real Ansari facilitator (Gemini 3.x +
 * Islamic tools) through a standard OpenAI request/response shape.
 *
 * Three model ids are served (issues #74, #605): 'ansari-facilitator' (the
 * default pipeline — Gemini primary unless the server runs the
 * experimentation-only PRIMARY_BACKEND=inkling switch, issue #95),
 * 'ansari-facilitator-inkling' and 'ansari-facilitator-mistral' (the same
 * pipeline with that model for the whole request, and no other model ever
 * answering in its place; Mistral is also told when to search and how to read a search
 * that finds nothing, #611). Unknown
 * ids are rejected with 400.
 *
 * `reasoning_effort` ('low', 'high' or 'max') is honoured for the Mistral id
 * only; for the other two it is ignored, whatever it holds.
 *
 * What is preserved: the request body matches the public OpenAI Chat
 * Completions schema (model/messages/temperature/max_tokens/seed), and
 * the response envelope matches `chat.completion` with a populated
 * `usage` object. What is NOT preserved: streaming, tool/function
 * calling on the OpenAI side, top_p/penalties (the facilitator hard-
 * codes its own generation settings).
 *
 * Authentication (#441): `Authorization: Bearer <key>`, where the key is an
 * `api` service key issued by apps/auth's service-keys script, one per client.
 * Every POST is verified at apps/auth before the body is read
 * (`lib/auth-service/api-key-gate.ts`); no verdict that serves is ever
 * remembered. The thread's `source` and `client` are the key's client id, and
 * its owner is that client's system user. The
 * per-IP cap is the service-wide middleware's (`src/middleware.ts`). GET is an
 * unauthenticated health check.
 */
import { NextRequest, NextResponse } from 'next/server';
import * as Sentry from '@sentry/nextjs';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import {
  runFacilitator,
  type Message,
  type FacilitatorFailure,
  type FacilitatorUsage,
} from '@/lib/facilitator/agent';
import { assessHistory, HISTORY_REQUEST_TOO_LONG_MESSAGE } from '@/lib/facilitator/history-limit';
import { db } from '@/lib/db/index';
import { createThread, createMessage, persistOrphanToolCalls } from '@/lib/db/threads';
import { clientOwnerId } from '@/lib/db/client-owners';
import { messageClock } from '@/lib/db/message-clock';
import { checkApiKey, type ApiKeyCheck } from '@/lib/auth-service/api-key-gate';
import { keyAttribution } from '@/lib/auth-service/keyed-route';
import { isInklingConfigured } from '@/lib/ai/inkling-client';
import { isMistralConfigured } from '@/lib/ai/mistral-client';
import { logLine, report } from '@/lib/report';
import { engineFailure, failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS, type FailureText } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import {
  toolCallsOrNull,
  type ContentBlock,
  type ModelProvenance,
  type ModelProvider,
  type ToolCallRecord,
} from '@/db/schema/messages';
import { config, MISTRAL_REASONING_EFFORTS, type MistralReasoningEffort } from '@/lib/config';

/** This route's name in the key gate's log lines. */
const ROUTE = 'chat-completions';

// Served model ids (issue #74 scope amendment, issue #605). All run the same
// full Ansari pipeline (facilitator + Islamic tools + prod prompt rules); they
// differ in the primary model for the whole request, and Mistral's prompt also
// says when to search and how to read a search that finds nothing (#611). Unknown ids fail
// fast with 400 — a typo must never silently fall back to Gemini, or the
// caller's results would misattribute the answers.
const GEMINI_MODEL_ID = 'ansari-facilitator';
const INKLING_MODEL_ID = 'ansari-facilitator-inkling';
const MISTRAL_MODEL_ID = 'ansari-facilitator-mistral';
const MODEL_IDS: readonly string[] = [GEMINI_MODEL_ID, INKLING_MODEL_ID, MISTRAL_MODEL_ID];

// Triggers letter-answer mode: either the harness asked for a tiny
// completion, or the prompt looks like a multiple-choice question.
const LETTER_ANSWER_MAX_TOKENS = 16;
const MCQ_PATTERN = /\n\s*[ABCD][).]\s/;

const LETTER_ANSWER_DIRECTIVE =
  '\n\nReply with only the single letter (A, B, C, or D) of the correct answer — no explanation, no markdown, no citations.';

// Length caps per message, in characters (issue #403). An assistant message
// is one of Ansari's own answers sent back as history, and those run past
// 8,000, so it gets the larger cap; what the caller writes keeps 8,000.
// The message is written here because the 400 must name the message and the
// limit, whatever error text the validation library would produce.
const MAX_MESSAGE_CHARS = { system: 8000, user: 8000, assistant: 32000 } as const;

// OpenAI request body — accept the fields OpenAI clients commonly set and
// ignore the rest. `messages` is the only required field that affects
// behavior; everything else is metadata or a hint for letter-answer mode.
const messageSchema = z
  .object({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().min(1, 'must not be empty'),
  })
  .superRefine((m, ctx) => {
    const limit = MAX_MESSAGE_CHARS[m.role];
    if (m.content.length > limit) {
      ctx.addIssue({
        code: 'custom',
        path: ['content'],
        message: `this ${m.role} message is ${m.content.length} characters long; the limit for ${m.role} messages is ${limit}`,
      });
    }
  });

const requestSchema = z.object({
  model: z.string().optional(),
  messages: z.array(messageSchema).min(1).max(40),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  max_tokens: z.number().int().min(1).max(32768).optional(),
  seed: z.number().int().optional(),
  stream: z.boolean().optional(),
  // Any value passes here: only the Mistral id reads it (`mistralEffort`).
  reasoning_effort: z.unknown().optional(),
});

type OpenAIRequest = z.infer<typeof requestSchema>;

// The validation library's English messages, passed to the parse explicitly
// (issue #403). The library installs them as a default when it is imported,
// and the production bundle drops that step, so on a deployed server every
// message without wording of its own came out as "Invalid input".
const VALIDATION_MESSAGES = z.locales.en().localeError;

function openAIError(
  message: string,
  status: number,
  type: string,
  code: string,
  headers?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    { error: { message, type, code } },
    { status, headers }
  );
}

/** `Retry-After` in whole seconds, rounded up and never below 1: a zero would invite an immediate retry. */
function retryAfterSeconds(ms: number): string {
  return String(Math.max(1, Math.ceil(ms / 1000)));
}

/**
 * The answer for every key verdict but `valid`, in the OpenAI error shape:
 * 401 for a missing or refused key, 429 for a key at a limit (naming the
 * limit, never a number of the key's; no `Retry-After` on the daily budget),
 * 503 when apps/auth gave no usable answer.
 */
function keyRefusal(check: Exclude<ApiKeyCheck, { verdict: 'valid' }>): NextResponse {
  switch (check.verdict) {
    case 'missing':
    case 'refused':
      return openAIError('Invalid or missing API key.', 401, 'invalid_request_error', 'invalid_api_key');
    case 'unverified':
      return failureAnswer(
        PLACES.serviceKeyVerify,
        check.failure,
        { shape: 'openai-error', status: 503, type: 'server_error', code: 'auth_unavailable' },
        FAILURE_TEXTS.authUnavailableSentence
      );
    case 'limited':
      return check.limit === 'budget'
        ? openAIError(
            'The daily request budget of this API key is spent. It refills once a day.',
            429,
            'insufficient_quota',
            'insufficient_quota'
          )
        : openAIError(
            'Rate limit reached for this API key. Retry after the time in the Retry-After header.',
            429,
            'rate_limit_error',
            'rate_limit_exceeded',
            { 'Retry-After': retryAfterSeconds(check.retryAfterMs) }
          );
  }
}

/**
 * Decide whether to switch into letter-answer mode and rewrite the
 * messages accordingly. The directive is appended to the *last* user
 * message so it overrides anything from earlier system messages.
 */
function applyLetterAnswerMode(
  messages: OpenAIRequest['messages'],
  maxTokens: number | undefined
): { messages: OpenAIRequest['messages']; letterAnswerMode: boolean } {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  if (!lastUser) {
    return { messages, letterAnswerMode: false };
  }

  const looksLikeMCQ = MCQ_PATTERN.test(lastUser.content);
  const tinyOutput = maxTokens !== undefined && maxTokens <= LETTER_ANSWER_MAX_TOKENS;
  if (!looksLikeMCQ && !tinyOutput) {
    return { messages, letterAnswerMode: false };
  }

  const rewritten = messages.map((m) =>
    m === lastUser ? { ...m, content: m.content + LETTER_ANSWER_DIRECTIVE } : m
  );
  return { messages: rewritten, letterAnswerMode: true };
}

/**
 * Convert the OpenAI message array into the facilitator's Message[].
 *
 * System messages are concatenated into a prepend on the first user
 * message. We deliberately don't replace the facilitator's own system
 * prompt — Ansari's Islamic-Q&A guardrails are not optional.
 */
function toFacilitatorMessages(messages: OpenAIRequest['messages']): Message[] {
  const systemPrepend = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const result: Message[] = [];
  let firstUserSeen = false;

  for (const m of messages) {
    if (m.role === 'system') continue;
    let text = m.content;
    if (m.role === 'user' && !firstUserSeen && systemPrepend) {
      text = systemPrepend + '\n\n' + text;
      firstUserSeen = true;
    } else if (m.role === 'user') {
      firstUserSeen = true;
    }
    const content: ContentBlock[] = [{ type: 'text', text }];
    result.push({ role: m.role as 'user' | 'assistant', content });
  }
  return result;
}

/**
 * The effort a request for the Mistral id asks for (#605): `undefined` when it
 * names none (`null` counts as none), `'invalid'` for anything but one of the
 * three values.
 */
function mistralEffort(value: unknown): MistralReasoningEffort | undefined | 'invalid' {
  if (value === undefined || value === null) return undefined;
  return MISTRAL_REASONING_EFFORTS.find((effort) => effort === value) ?? 'invalid';
}

/** What the turn leaves to store: its tool records (never part of the response) and the model that served it. */
type TurnRecords = { toolCalls?: ToolCallRecord[]; provenance?: ModelProvenance };
type Collected = { text: string; usage?: FacilitatorUsage } & TurnRecords;
/** The engine's `error` event: its text for the caller and what failed, for the route to report. */
type EngineFailed = { failed: { text: FailureText; failure: FacilitatorFailure } & TurnRecords };

/**
 * Run the facilitator to completion and aggregate text, usage, tool records and
 * the model that served the answer. A facilitator `error` is returned, not
 * thrown, so the route reports what failed and stores the turn's tool records.
 */
async function collectResponse(
  messages: Message[],
  provider: ModelProvider,
  reasoningEffort: MistralReasoningEffort | undefined
): Promise<Collected | EngineFailed> {
  let fullText = '';
  let usage: FacilitatorUsage | undefined;
  let toolCalls: ToolCallRecord[] | undefined;
  let provenance: ModelProvenance | undefined;

  for await (const event of runFacilitator(messages, undefined, { provider, reasoningEffort })) {
    if (event.type === 'text') {
      fullText += event.data;
    } else if (event.type === 'error') {
      return {
        failed: {
          text: event.data,
          failure: engineFailure(event.failure),
          toolCalls: event.toolCalls,
          provenance: event.provenance,
        },
      };
    } else if (event.type === 'done') {
      usage = event.usage;
      toolCalls = event.toolCalls;
      provenance = event.provenance;
    }
  }

  return { text: fullText, usage, toolCalls, provenance };
}

/**
 * Pull out the model's intended letter answer. Models often ignore the
 * "no preamble" instruction and emit `Answer: B` or `The answer is C.`,
 * so we look for the first STANDALONE letter A/B/C/D (word boundaries
 * on both sides), which skips the "A" in "Answer" but catches the real
 * choice. Falls back to the trimmed original if nothing matches.
 */
function extractLetter(text: string): string {
  const match = /\b([ABCD])\b/.exec(text.toUpperCase());
  return match ? match[1] : text.trim();
}

export const POST = withReporting(PLACES.chatCompletionsPost, async function POST(request: NextRequest): Promise<NextResponse> {
  // The per-IP cap has already run, in the service-wide middleware
  // (`src/middleware.ts`), before this call to apps/auth can be made.
  const check = await checkApiKey(request, ROUTE);
  if (check.verdict !== 'valid') return keyRefusal(check);

  // The stored `source` and `client` are both the key's client id (#441,
  // Amendment A2): the name of the client the key was issued to, as apps/auth
  // returned it. Nothing in the request decides either.
  const client = keyAttribution(request, check.key, ROUTE);
  const source = client;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return openAIError(
      'Request body must be valid JSON.',
      400,
      'invalid_request_error',
      'invalid_json'
    );
  }

  const parsed = requestSchema.safeParse(body, { error: VALIDATION_MESSAGES });
  if (!parsed.success) {
    return openAIError(
      parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      400,
      'invalid_request_error',
      'invalid_body'
    );
  }

  const req = parsed.data;

  if (req.stream) {
    return openAIError(
      'Streaming is not supported on this endpoint.',
      400,
      'invalid_request_error',
      'streaming_unsupported'
    );
  }

  // Model routing (issue #74): omitted model → the original Gemini-backed
  // pipeline; a served id selects the primary provider for the whole
  // request; anything else is an explicit 400 (see MODEL_ID comment above).
  const requestedModel = req.model ?? GEMINI_MODEL_ID;
  if (!MODEL_IDS.includes(requestedModel)) {
    return openAIError(
      `Unknown model '${requestedModel}'. Available models: ${MODEL_IDS.join(', ')}.`,
      400,
      'invalid_request_error',
      'model_not_found'
    );
  }
  const onMistral = requestedModel === MISTRAL_MODEL_ID;
  const reasoningEffort = onMistral ? mistralEffort(req.reasoning_effort) : undefined;
  if (reasoningEffort === 'invalid') {
    return openAIError(
      `reasoning_effort: must be one of ${MISTRAL_REASONING_EFFORTS.join(', ')}`,
      400,
      'invalid_request_error',
      'invalid_body'
    );
  }
  // The Inkling and Mistral ids force their model; the default id follows the
  // env-gated PRIMARY_BACKEND switch (issue #95) — under PRIMARY_BACKEND=inkling
  // no request on this server touches Gemini at all.
  const provider: ModelProvider = onMistral
    ? 'mistral'
    : requestedModel === INKLING_MODEL_ID
      ? 'inkling'
      : config.primaryBackend;
  if (provider === 'inkling' && !isInklingConfigured()) {
    return failureAnswer(
      PLACES.chatCompletionsPost,
      { condition: 'ModelNotConfigured' },
      { shape: 'openai-error', status: 503, type: 'server_error', code: 'inkling_not_configured' },
      FAILURE_TEXTS.modelNotConfigured
    );
  }
  if (provider === 'mistral' && !isMistralConfigured()) {
    return failureAnswer(
      PLACES.chatCompletionsPost,
      { condition: 'ModelNotConfigured' },
      { shape: 'openai-error', status: 503, type: 'server_error', code: 'mistral_not_configured' },
      FAILURE_TEXTS.mistralNotConfigured
    );
  }

  const { messages: rewritten, letterAnswerMode } = applyLetterAnswerMode(
    req.messages,
    req.max_tokens
  );

  Sentry.setTag('source', source);
  Sentry.setTag('letter_answer_mode', String(letterAnswerMode));
  Sentry.setTag('model', requestedModel);

  const facilitatorMessages = toFacilitatorMessages(rewritten);

  // Thread history limit (issue #400), before anything is saved: a request this
  // long is refused as invalid input rather than sent to a model.
  const history = assessHistory(facilitatorMessages);
  if (history.verdict === 'block') {
    logLine('warn', '[history-limit] request refused', {
      route: 'chat-completions',
      estimatedTokens: history.estimatedTokens,
    });
    return openAIError(
      HISTORY_REQUEST_TOO_LONG_MESSAGE,
      400,
      'invalid_request_error',
      'context_length_exceeded'
    );
  }

  // Log to DB so API-key traffic is observable in admin stats.
  // Failure to log is non-fatal — the caller still gets their answer.
  let threadId: string | undefined;
  const nextCreatedAt = messageClock();
  try {
    // The client's own system user (one per client id); the key's client id picks it.
    const systemUserId = await clientOwnerId(client);
    // Thread + inbound messages persist atomically (issue #20): a failed message
    // insert rolls back the thread instead of orphaning it, and threadId stays
    // undefined so the assistant reply isn't attached to a partial log. Scoped
    // to this pre-stream persistence only — never held across the facilitator.
    threadId = await db.transaction(async (tx) => {
      const thread = await createThread({ userId: systemUserId, source, client }, tx);
      for (const m of req.messages) {
        if (m.role === 'system') continue;
        await createMessage(
          {
            threadId: thread.id,
            role: m.role,
            content: [{ type: 'text', text: m.content }],
            source,
            client,
            createdAt: nextCreatedAt(),
          },
          tx
        );
      }
      return thread.id;
    });
  } catch (err) {
    report(PLACES.chatCompletionsInboundLog, err, { logAs: '[chat-completions] failed to log inbound messages:' });
  }

  const facilitatorFailed = { shape: 'openai-error', status: 500, type: 'server_error', code: 'facilitator_failed' } as const;
  let result: Collected;
  try {
    const collected = await collectResponse(facilitatorMessages, provider, reasoningEffort);
    if ('failed' in collected) {
      if (threadId) {
        // Tool records of a failed turn (#612). Never throws: a failed write is
        // reported and the caller gets the same 500.
        await persistOrphanToolCalls({
          threadId,
          reason: 'error',
          source,
          client,
          toolCalls: collected.failed.toolCalls,
          provenance: collected.failed.provenance,
        });
      }
      return failureAnswer(
        PLACES.chatCompletionsPost,
        { ...collected.failed.failure, logAs: '[chat-completions] facilitator error:' },
        facilitatorFailed,
        collected.failed.text
      );
    }
    result = collected;
  } catch (err) {
    return failureAnswer(
      PLACES.chatCompletionsPost,
      { error: err, logAs: '[chat-completions] facilitator error:' },
      facilitatorFailed
    );
  }

  const responseText = letterAnswerMode ? extractLetter(result.text) : result.text;

  if (threadId) {
    try {
      await createMessage({
        threadId,
        role: 'assistant',
        content: [{ type: 'text', text: responseText }],
        agentName: 'facilitator',
        source,
        client,
        inputTokens: result.usage?.promptTokenCount ?? null,
        outputTokens: result.usage?.candidatesTokenCount ?? null,
        thinkingTokens: result.usage?.thoughtsTokenCount ?? null,
        totalTokens: result.usage?.totalTokenCount ?? null,
        // Tool dispatch records (#612); NULL, never [], when no tool ran.
        toolCalls: toolCallsOrNull(result.toolCalls),
        // Per-turn model provenance (issue #104); NULL, never '', when absent.
        modelProvider: result.provenance?.provider ?? null,
        modelId: result.provenance?.modelId ?? null,
        createdAt: nextCreatedAt(),
      });
    } catch (err) {
      report(PLACES.chatCompletionsAssistantLog, err, {
        logAs: '[chat-completions] failed to log assistant message:',
      });
    }
  }

  const usage = result.usage;
  const responseBody = {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion' as const,
    created: Math.floor(Date.now() / 1000),
    // The validated id the caller asked for (issue #74): it names one of this
    // endpoint's pipelines, not the model that wrote the answer. PRIMARY_BACKEND
    // or a rescue can serve `ansari-facilitator` on Inkling; the model that did
    // is on the stored assistant row (`model_provider`, `model_id`; issue #104).
    model: requestedModel,
    choices: [
      {
        index: 0,
        message: { role: 'assistant' as const, content: responseText },
        finish_reason: 'stop' as const,
      },
    ],
    usage: usage
      ? {
          prompt_tokens: usage.promptTokenCount,
          completion_tokens: usage.candidatesTokenCount,
          total_tokens: usage.totalTokenCount,
          completion_tokens_details: {
            reasoning_tokens: usage.thoughtsTokenCount,
          },
        }
      : undefined,
  };

  return NextResponse.json(responseBody, { status: 200 });
});

// Health check: GET responds with a tiny JSON body so a client
// can verify the route exists before doing any auth-sensitive call. It takes
// no key and makes no call to apps/auth.
export const GET = withReporting(PLACES.chatCompletionsGet, async function GET(): Promise<NextResponse> {
  return NextResponse.json(
    {
      object: 'endpoint',
      name: 'ansari-facilitator',
      models: MODEL_IDS,
      healthy: true,
    },
    { status: 200 }
  );
});
