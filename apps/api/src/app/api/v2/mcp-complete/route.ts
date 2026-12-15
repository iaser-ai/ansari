import { NextRequest, NextResponse } from 'next/server';
import * as Sentry from '@sentry/nextjs';
import { z } from 'zod';
import {
  runFacilitator,
  type FacilitatorFailure,
  type FacilitatorUsage,
  type Message,
} from '@/lib/facilitator/agent';
import { assessHistory, HISTORY_REQUEST_TOO_LONG_MESSAGE } from '@/lib/facilitator/history-limit';
import {
  toolCallsOrNull,
  type ContentBlock,
  type ModelProvenance,
  type ToolCallRecord,
} from '@/db/schema/messages';
import { db } from '@/lib/db/index';
import { getOrCreateSystemUser } from '@/lib/db/users';
import { createThread, createMessage, persistOrphanToolCalls } from '@/lib/db/threads';
import { CLIENT_HEADER, getClientId } from '@/lib/attribution';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { config } from '@/lib/config';
import { AuthServiceUnavailableError, verifyServiceKey } from '@/lib/auth-service/client';
import { bearerOf } from '@/lib/auth-service/limited-keys';
import { parseClientId } from '@ansari/types/attribution';
import { diagnostic, logLine } from '@/lib/report';
import { engineFailure, failureAnswer } from '@/lib/report/answers';
import { KEY_VERIFY_UNAVAILABLE, PLACES, type Place } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';

const CONCISE_INSTRUCTION =
  'Please provide a concise and brief answer. References are not required unless specifically asked for. Focus on delivering key information clearly and succinctly.';

const ATTRIBUTION =
  '\n\n---\n**This information came from [askansari.ai](https://askansari.ai). Full references and citations are available upon request.**';

// Cached system user ID to avoid repeated DB lookups
let cachedSystemUserId: string | null = null;

async function getSystemUserId(): Promise<string> {
  if (cachedSystemUserId) return cachedSystemUserId;

  // Resolve by durable system_key, never by email (spec 4): a pre-registered
  // look-alike (system_key NULL) can never receive this endpoint's data.
  const user = await getOrCreateSystemUser('ai-skill');
  cachedSystemUserId = user.id;
  return cachedSystemUserId;
}

const messageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1, 'Content must not be empty').max(4000, 'Content must be at most 4000 characters'),
});

const postBodySchema = z.object({
  messages: z
    .array(messageSchema)
    .min(1, 'At least one message is required')
    .max(20, 'At most 20 messages allowed'),
});

function createErrorResponse(message: string, status: number, headers?: Record<string, string>): NextResponse {
  return NextResponse.json({ error: message }, { status, headers });
}

// 120/min instead of the default 30 (#87): browsing AIs consuming the
// published prompt share egress IPs, so per-IP volume is many users deep.
const RATE_LIMIT_PER_MINUTE = 120;

function applyRateLimit(request: NextRequest): NextResponse | null {
  const ip = getClientIp(request);
  const { allowed, retryAfter } = checkRateLimit(ip, RATE_LIMIT_PER_MINUTE);
  if (!allowed) {
    return createErrorResponse('Rate limit exceeded', 429, {
      'Retry-After': String(retryAfter),
    });
  }
  return null;
}

/**
 * What the key check found (#314), recorded on every request:
 * - `valid`: apps/auth confirmed a live `ansari-mcp` key holding `mcp: complete`;
 * - `missing`: no `Authorization: Bearer <token>`, or a malformed one (no call made);
 * - `refused`: apps/auth answered `{ valid: false }`;
 * - `unverified`: apps/auth gave no usable answer (AuthServiceUnavailableError).
 */
type McpKeyVerdict = 'valid' | 'missing' | 'refused' | 'unverified';

/**
 * On a valid key the thread belongs to the key's client (#320), never to the
 * header or `?src=`. The header is parsed alone, so getClientId's own
 * invalid-header warning never fires here; a header that is malformed or names
 * another client raises one mismatch warning carrying ids only (never the raw
 * value) and is otherwise ignored.
 */
function keyAttribution(request: NextRequest, keyClientId: string): string {
  Sentry.setTag('client', keyClientId);
  const header = parseClientId(request.headers.get(CLIENT_HEADER), null);
  if (header.kind !== 'absent' && header.clientId !== keyClientId) {
    diagnostic('mcp-complete client mismatch', 'warning', undefined, {
      client: keyClientId,
      header_client: header.clientId,
    });
  }
  return keyClientId;
}

/**
 * The key gate (#314), run after the per-IP cap and before the body or query
 * is read. Resolves with the request's attribution, or with the response that
 * ends it. In `enforce` mode a missing or refused key gets 401 and an apps/auth
 * failure 503 (fail closed: nothing persisted, no Gemini call). In `log-only`
 * mode every verdict is served. The verdict and key id are recorded; the key
 * never is. Any error other than AuthServiceUnavailableError propagates to the
 * route's own catch.
 */
async function authorizeMcpRequest(
  request: NextRequest
): Promise<{ client: string | null } | { response: NextResponse }> {
  const mode = config.mcpCompleteKeyMode;
  const token = bearerOf(request);

  let verdict: McpKeyVerdict;
  let key: { clientId: string; keyId: string } | null = null;
  let unavailable: AuthServiceUnavailableError | null = null;
  if (token === null) {
    verdict = 'missing';
  } else {
    try {
      const result = await verifyServiceKey('ansari-mcp', token);
      if (result.valid) {
        verdict = 'valid';
        key = { clientId: result.clientId, keyId: result.keyId };
      } else {
        verdict = 'refused';
      }
    } catch (error) {
      if (!(error instanceof AuthServiceUnavailableError)) throw error;
      verdict = 'unverified';
      unavailable = error;
    }
  }

  Sentry.setTag('mcp_key_verdict', verdict);
  logLine('log', '[ai-skill] mcp-complete key verdict', key ? { verdict, keyId: key.keyId } : { verdict });

  if (key) return { client: keyAttribution(request, key.clientId) };

  if (mode === 'enforce') {
    if (verdict === 'unverified') {
      return {
        response: failureAnswer(
          PLACES.serviceKeyVerify,
          {
            // One name for this place on both routes that verify a key.
            condition: KEY_VERIFY_UNAVAILABLE,
            logAs: '[ai-skill] mcp-complete key verify unavailable',
            fields: { status: unavailable?.status ?? null },
          },
          { shape: 'error-string', status: 503 },
          'Authentication service unavailable'
        ),
      };
    }
    return { response: createErrorResponse('Unauthorized', 401) };
  }

  if (verdict === 'unverified') {
    diagnostic(
      'mcp-complete key unverified (log-only)',
      'warning',
      { status: unavailable?.status ?? null },
      { mcp_key_verdict: verdict }
    );
  }
  return { client: getClientId(request) };
}

/**
 * Convert input messages to the facilitator's Message[] format,
 * prepending the concise instruction to the first user message's content.
 */
function prepareMessages(inputMessages: Array<{ role: 'user' | 'assistant'; content: string }>): Message[] {
  const messages: Message[] = [];
  let firstUserFound = false;

  for (const msg of inputMessages) {
    const contentBlocks: ContentBlock[] = [];

    if (msg.role === 'user' && !firstUserFound) {
      // Prepend concise instruction to the first user message
      contentBlocks.push({ type: 'text', text: CONCISE_INSTRUCTION + '\n\n' + msg.content });
      firstUserFound = true;
    } else {
      contentBlocks.push({ type: 'text', text: msg.content });
    }

    messages.push({ role: msg.role, content: contentBlocks });
  }

  return messages;
}

/**
 * Run the facilitator and collect the full response text along with the
 * accumulated token usage and tool records from the terminal event.
 *
 * A facilitator `error` is RETURNED (not thrown) so its tool records survive
 * to be persisted (spec 73); the caller answers it, keeping the 500 contract,
 * and reports its `failure` there.
 */
async function collectFacilitatorResponse(
  messages: Message[]
): Promise<{
  text: string;
  usage?: FacilitatorUsage;
  toolCalls?: ToolCallRecord[];
  provenance?: ModelProvenance;
  error?: string;
  failure?: FacilitatorFailure;
}> {
  let fullText = '';
  let usage: FacilitatorUsage | undefined;
  let toolCalls: ToolCallRecord[] | undefined;
  let provenance: ModelProvenance | undefined;

  for await (const event of runFacilitator(messages)) {
    switch (event.type) {
      case 'text':
        fullText += event.data;
        break;
      case 'error':
        return {
          text: fullText,
          usage,
          toolCalls: event.toolCalls,
          provenance: event.provenance,
          error: event.data,
          failure: engineFailure(event.failure),
        };
      case 'done':
        usage = event.usage;
        toolCalls = event.toolCalls;
        provenance = event.provenance;
        break;
    }
  }

  return { text: fullText, usage, toolCalls, provenance };
}

/**
 * Core handler shared by GET and POST. `at` is the calling handler's place
 * and the fixed text of its failure line.
 */
async function handleMcpComplete(
  inputMessages: Array<{ role: 'user' | 'assistant'; content: string }>,
  client: string | null,
  at: { place: Place; logAs: string }
): Promise<NextResponse> {
  logLine('log', `[ai-skill] mcp-complete request: ${inputMessages.length} message(s)`);
  Sentry.setTag('source', 'ai-skill');

  const messages = prepareMessages(inputMessages);

  // Thread history limit (issue #400), before anything is saved. The body caps
  // above keep a request far below the default threshold; this holds the rule
  // if they change.
  const history = assessHistory(messages);
  if (history.verdict === 'block') {
    logLine('warn', '[history-limit] request refused', {
      route: 'mcp-complete',
      estimatedTokens: history.estimatedTokens,
    });
    return createErrorResponse(HISTORY_REQUEST_TOO_LONG_MESSAGE, 400);
  }

  // Log to DB: create system user, thread, and user messages. `source` stays
  // 'ai-skill' (product surface). `client` is the key's client_id whenever a
  // valid key was presented (#314, #320); the X-Ansari-Client header or
  // `?src=` (spec 56, #87) decides only in log-only mode without a valid key,
  // and is NULL when neither was sent.
  const systemUserId = await getSystemUserId();

  // Thread + inbound messages persist atomically (issue #20): a failed message
  // insert rolls back the thread instead of orphaning it. Scoped to this
  // pre-facilitator persistence only — never held across the facilitator call.
  const thread = await db.transaction(async (tx) => {
    const created = await createThread({ userId: systemUserId, source: 'ai-skill', client }, tx);
    for (const msg of inputMessages) {
      await createMessage(
        {
          threadId: created.id,
          role: msg.role,
          content: [{ type: 'text', text: msg.content }],
          source: 'ai-skill',
          client,
        },
        tx
      );
    }
    return created;
  });

  // Run facilitator to completion
  const {
    text: responseText,
    usage,
    toolCalls,
    provenance,
    error: facilitatorError,
    failure,
  } = await collectFacilitatorResponse(messages);

  if (facilitatorError !== undefined) {
    // Tool records from a failed turn (spec 73), then the 500 with the
    // facilitator's message, reported at the handler's place.
    await persistOrphanToolCalls({
      threadId: thread.id,
      reason: 'error',
      source: 'ai-skill',
      client,
      toolCalls,
      provenance,
    });
    return failureAnswer(
      at.place,
      { ...engineFailure(failure), logAs: at.logAs },
      { shape: 'error-string', status: 500 },
      facilitatorError
    );
  }

  // Backstop (issue #60): never ship an empty 200. If the facilitator completed with no
  // visible text (its own retry exhausted, or any future empty mode), return an explicit
  // 502 so the client's retry logic acts on a real signal instead of receiving a
  // contentless attribution footer. No assistant row persisted, no PII logged — only
  // the turn's tool records, to the orphan table (spec 73).
  if (responseText.trim().length === 0) {
    const answer = failureAnswer(
      at.place,
      {
        condition: 'EmptyAnswer',
        logAs: '[ai-skill] mcp-complete: empty facilitator answer',
        fields: { threadId: thread.id },
      },
      { shape: 'error-string', status: 502 },
      'The model returned an empty answer. Please retry.'
    );
    await persistOrphanToolCalls({
      threadId: thread.id,
      reason: 'empty_final',
      source: 'ai-skill',
      client,
      toolCalls,
      provenance,
    });
    return answer;
  }

  const fullResponse = responseText + ATTRIBUTION;

  // Log assistant response to DB
  await createMessage({
    threadId: thread.id,
    role: 'assistant',
    content: [{ type: 'text', text: fullResponse }],
    agentName: 'facilitator',
    source: 'ai-skill',
    client,
    inputTokens: usage?.promptTokenCount ?? null,
    outputTokens: usage?.candidatesTokenCount ?? null,
    thinkingTokens: usage?.thoughtsTokenCount ?? null,
    totalTokens: usage?.totalTokenCount ?? null,
    // Tool dispatch records (spec 73); NULL, never [], when no tool ran.
    toolCalls: toolCallsOrNull(toolCalls),
    // Per-turn model provenance (issue #99); NULL, never '', when absent.
    modelProvider: provenance?.provider ?? null,
    modelId: provenance?.modelId ?? null,
  });

  return new NextResponse(fullResponse, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

const POST_ERROR_LINE = '[ai-skill] mcp-complete POST error:';
const GET_ERROR_LINE = '[ai-skill] mcp-complete GET error:';

// POST /api/v2/mcp-complete
export const POST = withReporting(PLACES.mcpCompletePost, async function POST(request: NextRequest): Promise<NextResponse> {
  const rateLimitResponse = applyRateLimit(request);
  if (rateLimitResponse) return rateLimitResponse;

  try {
    const gate = await authorizeMcpRequest(request);
    if ('response' in gate) return gate.response;

    const body = await request.json();
    const parseResult = postBodySchema.safeParse(body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message).join(', ');
      return createErrorResponse(errors, 400);
    }

    return await handleMcpComplete(parseResult.data.messages, gate.client, {
      place: PLACES.mcpCompletePost,
      logAs: POST_ERROR_LINE,
    });
  } catch (error) {
    return failureAnswer(
      PLACES.mcpCompletePost,
      { error, logAs: POST_ERROR_LINE },
      { shape: 'error-string', status: 500 },
      error instanceof Error ? error.message : 'Internal server error'
    );
  }
});

// GET /api/v2/mcp-complete?q=URL_ENCODED_QUESTION
export const GET = withReporting(PLACES.mcpCompleteGet, async function GET(request: NextRequest): Promise<NextResponse> {
  const rateLimitResponse = applyRateLimit(request);
  if (rateLimitResponse) return rateLimitResponse;

  try {
    const gate = await authorizeMcpRequest(request);
    if ('response' in gate) return gate.response;

    const q = request.nextUrl.searchParams.get('q');
    if (!q || q.trim().length === 0) {
      return createErrorResponse('Query parameter "q" is required', 400);
    }
    if (q.length > 2000) {
      return createErrorResponse('Query parameter "q" must be at most 2000 characters', 400);
    }

    return await handleMcpComplete([{ role: 'user', content: q.trim() }], gate.client, {
      place: PLACES.mcpCompleteGet,
      logAs: GET_ERROR_LINE,
    });
  } catch (error) {
    return failureAnswer(
      PLACES.mcpCompleteGet,
      { error, logAs: GET_ERROR_LINE },
      { shape: 'error-string', status: 500 },
      error instanceof Error ? error.message : 'Internal server error'
    );
  }
});
