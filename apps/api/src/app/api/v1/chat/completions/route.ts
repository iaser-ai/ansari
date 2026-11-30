/**
 * OpenAI-compatible /v1/chat/completions adapter (Spec 19).
 *
 * Built so external evaluation harnesses — primarily the IslamicMMLU
 * leaderboard — can drive the real Ansari facilitator (Gemini 3.x +
 * Islamic tools) through a standard OpenAI request/response shape.
 *
 * Two model ids are served (issue #74): 'ansari-facilitator' (the default
 * pipeline — Gemini primary unless the server runs the experimentation-only
 * PRIMARY_BACKEND=inkling switch, issue #95) and 'ansari-facilitator-inkling'
 * (identical pipeline with the Inkling model as primary for the whole
 * request — never silently falling back to Gemini). Unknown ids are
 * rejected with 400.
 *
 * What is preserved: the request body matches the public OpenAI Chat
 * Completions schema (model/messages/temperature/max_tokens/seed), and
 * the response envelope matches `chat.completion` with a populated
 * `usage` object. What is NOT preserved: streaming, tool/function
 * calling on the OpenAI side, top_p/penalties (the facilitator hard-
 * codes its own generation settings).
 *
 * Authentication (#441): `Authorization: Bearer <key>`, where the key is a
 * `leaderboard` service key issued by apps/auth's service-keys script, one per
 * harness. Every POST is verified at apps/auth before the body is read; no
 * verdict that serves is ever remembered. GET is an unauthenticated health
 * check.
 */
import { NextRequest, NextResponse } from 'next/server';
import * as Sentry from '@sentry/nextjs';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import {
  runFacilitator,
  type Message,
  type FacilitatorStreamEvent,
} from '@/lib/facilitator/agent';
import { assessHistory, HISTORY_REQUEST_TOO_LONG_MESSAGE } from '@/lib/facilitator/history-limit';
import { db } from '@/lib/db/index';
import { createThread, createMessage } from '@/lib/db/threads';
import { getOrCreateSystemUser } from '@/lib/db/users';
import { CLIENT_HEADER } from '@/lib/attribution';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { AuthServiceUnavailableError, verifyServiceKey } from '@/lib/auth-service/client';
import { bearerOf, rateLimitedFor, rememberRateLimited } from '@/lib/auth-service/limited-keys';
import { shouldWarnMismatch } from '@/lib/auth-service/mismatch-warnings';
import { parseClientId } from '@ansari/types/attribution';
import { isInklingConfigured } from '@/lib/ai/inkling-client';
import type { ContentBlock } from '@/db/schema/messages';
import { config } from '@/lib/config';

const SOURCE_TAG = 'leaderboard';

// Served model ids (issue #74 scope amendment). Both run the identical full
// Ansari pipeline (facilitator + Islamic tools + prod prompt rules); they
// differ ONLY in the primary model for the whole request. Unknown ids fail
// fast with 400 — a typo must never silently fall back to Gemini, or the
// resulting leaderboard submission would misattribute the answers.
const GEMINI_MODEL_ID = 'ansari-facilitator';
const INKLING_MODEL_ID = 'ansari-facilitator-inkling';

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

// OpenAI request body — accept the fields the leaderboard form sets and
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

// Per-IP cap (#441, spec §4): twice a key's initial window (300 per minute),
// so a harness under its key's limit never meets it. Every request with a
// bearer costs a call to apps/auth and a lookup there; without the cap anyone
// could drive that load with garbage keys. The counter is this route's own
// (`chat-completions:<ip>`), separate from mcp-complete's (`<ip>`), so traffic
// on one never trips the other. The two share the limiter's one store, which is
// cleared whole past 10,000 entries: a flood of distinct IPs on either route
// also resets the other's counters. That can only forgive, never refuse.
const RATE_LIMIT_PER_MINUTE = 600;
const RATE_LIMIT_BUCKET = 'chat-completions:';

/** `Retry-After` in whole seconds, rounded up and never below 1: a zero would invite an immediate retry. */
function retryAfterSeconds(ms: number): string {
  return String(Math.max(1, Math.ceil(ms / 1000)));
}

function invalidKeyResponse(): NextResponse {
  return openAIError('Invalid or missing API key.', 401, 'invalid_request_error', 'invalid_api_key');
}

function ipRateLimitResponse(retryAfter: number): NextResponse {
  return openAIError(
    'Rate limit reached for requests from this IP address. Retry after the time in the Retry-After header.',
    429,
    'rate_limit_error',
    'rate_limit_exceeded',
    { 'Retry-After': String(Math.max(1, retryAfter)) }
  );
}

/** The key's rate-limit window is full. Names the limit, never a number of the key's. */
function keyRateLimitResponse(retryAfterMs: number): NextResponse {
  return openAIError(
    'Rate limit reached for this API key. Retry after the time in the Retry-After header.',
    429,
    'rate_limit_error',
    'rate_limit_exceeded',
    { 'Retry-After': retryAfterSeconds(retryAfterMs) }
  );
}

/** The key's daily budget is spent. No `Retry-After`: the refill is daily. */
function keyBudgetResponse(): NextResponse {
  return openAIError(
    'The daily request budget of this API key is spent. It refills once a day.',
    429,
    'insufficient_quota',
    'insufficient_quota'
  );
}

function authUnavailableResponse(): NextResponse {
  return openAIError('Authentication service unavailable.', 503, 'server_error', 'auth_unavailable');
}

/**
 * What the key check found (#441), recorded on every request that reaches it:
 * - `valid`: apps/auth confirmed a live `leaderboard` key holding `leaderboard: complete`;
 * - `missing`: no `Authorization: Bearer <token>`, or a malformed one (no call made);
 * - `refused`: apps/auth answered `{ valid: false }`;
 * - `limited`: the key is at its rate-limit window (told by apps/auth, or
 *   remembered from its last answer with no call made) or its daily budget;
 * - `unverified`: apps/auth gave no usable answer, is not configured on this
 *   server, or the check failed in any other way.
 */
type LeaderboardKeyVerdict = 'valid' | 'missing' | 'refused' | 'limited' | 'unverified';

/** Whether this server has apps/auth's coordinates (`AUTH_URL` and its companions). */
function authServiceConfigured(): boolean {
  try {
    void config.authService;
    return true;
  } catch {
    return false;
  }
}

/**
 * On a valid key the thread belongs to the key's client (spec §5): it names the
 * harness, and the header never decides. The header is parsed alone; one that
 * is malformed or names another client raises a mismatch warning carrying ids
 * only (never the raw value), at most once per key per 5 minutes, and is
 * otherwise ignored.
 */
function keyAttribution(request: NextRequest, key: LeaderboardKey): string {
  Sentry.setTag('client', key.clientId);
  const header = parseClientId(request.headers.get(CLIENT_HEADER), null);
  if (header.kind !== 'absent' && header.clientId !== key.clientId && shouldWarnMismatch(key.keyId)) {
    Sentry.captureMessage('chat-completions client mismatch', {
      level: 'warning',
      tags: { client: key.clientId, header_client: header.clientId },
    });
  }
  return key.clientId;
}

type LeaderboardKey = { clientId: string; keyId: string };

type KeyCheck =
  | { verdict: 'valid'; key: LeaderboardKey }
  | { verdict: Exclude<LeaderboardKeyVerdict, 'valid'>; response: NextResponse };

/**
 * The check itself: bearer, then the memory of a rate-limit answer, then
 * apps/auth. A rate-limit answer is remembered before it is returned, and while
 * it is remembered the key is refused here with no call to apps/auth: there,
 * each refused verify spends one unit of the key's daily budget.
 */
async function checkLeaderboardKey(request: NextRequest): Promise<KeyCheck> {
  const token = bearerOf(request);
  if (token === null) return { verdict: 'missing', response: invalidKeyResponse() };

  try {
    const rememberedMs = rateLimitedFor(token);
    if (rememberedMs !== null) return { verdict: 'limited', response: keyRateLimitResponse(rememberedMs) };

    const result = await verifyServiceKey('leaderboard', token);
    if (result.valid) return { verdict: 'valid', key: { clientId: result.clientId, keyId: result.keyId } };
    if (!('limited' in result)) return { verdict: 'refused', response: invalidKeyResponse() };
    if (result.limited === 'budget') return { verdict: 'limited', response: keyBudgetResponse() };
    rememberRateLimited(token, result.retryAfterMs);
    return { verdict: 'limited', response: keyRateLimitResponse(result.retryAfterMs) };
  } catch (error) {
    if (error instanceof AuthServiceUnavailableError) {
      console.warn('[leaderboard] chat-completions key verify unavailable', { status: error.status });
    } else {
      // Only the error's name on the log line: nothing there may carry the caller's key.
      console.error(
        authServiceConfigured()
          ? '[leaderboard] chat-completions key check failed'
          : '[leaderboard] chat-completions key check failed: apps/auth is not configured (AUTH_URL and its companions)',
        { name: error instanceof Error ? error.name : typeof error }
      );
      Sentry.captureException(error);
    }
    return { verdict: 'unverified', response: authUnavailableResponse() };
  }
}

/**
 * The key gate (#441, spec §4), run after the per-IP cap and before the body is
 * read. Resolves with the request's attribution, or with the response that ends
 * it: 401 for a missing or refused key, 429 for a key at a limit, 503 when
 * apps/auth gives no usable answer. It fails closed: nothing but a valid
 * verdict from apps/auth is served, and any failure of the check itself
 * (apps/auth not configured on this server included) is the same 503, never a
 * bare 500. The verdict and key id are recorded; the key never is.
 */
async function authorizeLeaderboardRequest(
  request: NextRequest
): Promise<{ client: string } | { response: NextResponse }> {
  const check = await checkLeaderboardKey(request);

  Sentry.setTag('leaderboard_key_verdict', check.verdict);
  console.log(
    '[leaderboard] chat-completions key verdict',
    check.verdict === 'valid' ? { verdict: check.verdict, keyId: check.key.keyId } : { verdict: check.verdict }
  );

  return check.verdict === 'valid'
    ? { client: keyAttribution(request, check.key) }
    : { response: check.response };
}

let cachedSystemUserId: string | null = null;

async function getSystemUserId(): Promise<string> {
  if (cachedSystemUserId) return cachedSystemUserId;

  // Resolve by durable system_key, never by email (spec 4).
  const user = await getOrCreateSystemUser('leaderboard');
  cachedSystemUserId = user.id;
  return cachedSystemUserId;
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
 * Run the facilitator to completion and aggregate text + usage.
 */
async function collectResponse(
  messages: Message[],
  provider: 'gemini' | 'inkling'
): Promise<{ text: string; usage?: NonNullable<FacilitatorStreamEvent['usage']> }> {
  let fullText = '';
  let usage: FacilitatorStreamEvent['usage'];

  for await (const event of runFacilitator(messages, undefined, { provider })) {
    if (event.type === 'text') {
      fullText += event.data;
    } else if (event.type === 'error') {
      throw new Error(event.data);
    } else if (event.type === 'done') {
      usage = event.usage;
    }
  }

  return { text: fullText, usage };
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

export async function POST(request: NextRequest): Promise<NextResponse> {
  const ip = getClientIp(request);
  const { allowed, retryAfter } = checkRateLimit(RATE_LIMIT_BUCKET + ip, RATE_LIMIT_PER_MINUTE);
  if (!allowed) return ipRateLimitResponse(retryAfter);

  const gate = await authorizeLeaderboardRequest(request);
  if ('response' in gate) return gate.response;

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
  // pipeline; the two served ids select the primary provider for the whole
  // request; anything else is an explicit 400 (see MODEL_ID comment above).
  const requestedModel = req.model ?? GEMINI_MODEL_ID;
  if (requestedModel !== GEMINI_MODEL_ID && requestedModel !== INKLING_MODEL_ID) {
    return openAIError(
      `Unknown model '${requestedModel}'. Available models: ${GEMINI_MODEL_ID}, ${INKLING_MODEL_ID}.`,
      400,
      'invalid_request_error',
      'model_not_found'
    );
  }
  // 'ansari-facilitator-inkling' forces Inkling; the default id follows the
  // env-gated PRIMARY_BACKEND switch (issue #95) — under PRIMARY_BACKEND=inkling
  // no request on this server touches Gemini at all.
  const provider =
    requestedModel === INKLING_MODEL_ID ? ('inkling' as const) : config.primaryBackend;
  if (provider === 'inkling' && !isInklingConfigured()) {
    return openAIError(
      `Model '${INKLING_MODEL_ID}' is not configured on this server (INKLING_API_KEY/TINKER_API_KEY unset).`,
      503,
      'server_error',
      'inkling_not_configured'
    );
  }

  const { messages: rewritten, letterAnswerMode } = applyLetterAnswerMode(
    req.messages,
    req.max_tokens
  );

  Sentry.setTag('source', SOURCE_TAG);
  Sentry.setTag('letter_answer_mode', String(letterAnswerMode));
  Sentry.setTag('leaderboard_model', requestedModel);

  // `source` stays SOURCE_TAG ('leaderboard'); `client` is the key's client id
  // (#441), which names the harness. X-Ansari-Client never decides it.
  const client = gate.client;

  const facilitatorMessages = toFacilitatorMessages(rewritten);

  // Thread history limit (issue #400), before anything is saved: a request this
  // long is refused as invalid input rather than sent to a model.
  const history = assessHistory(facilitatorMessages);
  if (history.verdict === 'block') {
    console.warn('[history-limit] request refused', {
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

  // Log to DB so we can observe leaderboard traffic in admin stats.
  // Failure to log is non-fatal — the caller still gets their answer.
  let threadId: string | undefined;
  try {
    const systemUserId = await getSystemUserId();
    // Thread + inbound messages persist atomically (issue #20): a failed message
    // insert rolls back the thread instead of orphaning it, and threadId stays
    // undefined so the assistant reply isn't attached to a partial log. Scoped
    // to this pre-stream persistence only — never held across the facilitator.
    threadId = await db.transaction(async (tx) => {
      const thread = await createThread({ userId: systemUserId, source: SOURCE_TAG, client }, tx);
      for (const m of req.messages) {
        if (m.role === 'system') continue;
        await createMessage(
          {
            threadId: thread.id,
            role: m.role,
            content: [{ type: 'text', text: m.content }],
            source: SOURCE_TAG,
            client,
          },
          tx
        );
      }
      return thread.id;
    });
  } catch (err) {
    console.error('[leaderboard] failed to log inbound messages:', err);
    Sentry.captureException(err);
  }

  let result: { text: string; usage?: NonNullable<FacilitatorStreamEvent['usage']> };
  try {
    result = await collectResponse(facilitatorMessages, provider);
  } catch (err) {
    console.error('[leaderboard] facilitator error:', err);
    Sentry.captureException(err);
    return openAIError(
      err instanceof Error ? err.message : 'Internal facilitator error.',
      500,
      'server_error',
      'facilitator_failed'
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
        source: SOURCE_TAG,
        client,
        inputTokens: result.usage?.promptTokenCount ?? null,
        outputTokens: result.usage?.candidatesTokenCount ?? null,
        thinkingTokens: result.usage?.thoughtsTokenCount ?? null,
        totalTokens: result.usage?.totalTokenCount ?? null,
      });
    } catch (err) {
      console.error('[leaderboard] failed to log assistant message:', err);
      Sentry.captureException(err);
    }
  }

  const usage = result.usage;
  const responseBody = {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion' as const,
    created: Math.floor(Date.now() / 1000),
    // Per OpenAI spec, `model` in the response is the id of the model
    // that actually served the request. With strict id validation above,
    // the validated requested id IS the serving id (issue #74).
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
}

// Health check: GET responds with a tiny JSON body so the leaderboard
// can verify the route exists before doing any auth-sensitive call. It takes
// no key and makes no call to apps/auth.
export async function GET(): Promise<NextResponse> {
  return NextResponse.json(
    {
      object: 'endpoint',
      name: 'ansari-facilitator',
      models: [GEMINI_MODEL_ID, INKLING_MODEL_ID],
      healthy: true,
    },
    { status: 200 }
  );
}
