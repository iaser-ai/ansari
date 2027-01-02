import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { readJsonBody } from '@/lib/json-body';
import { engineFailure, failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import { requireUser } from '@/lib/auth/require-user';
import {
  findThreadById,
  updateThread,
  deleteThread,
  getThreadWithMessages,
  createMessage,
  findMessagesByThread,
  persistOrphanToolCalls,
} from '@/lib/db/threads';
import { getClientId } from '@/lib/attribution';
import { maybeGenerateThreadName } from '@/lib/ai/thread-naming';
import { toolCallsOrNull, type ContentBlock } from '@/db/schema/messages';
import { runFacilitator, type Message } from '@/lib/facilitator/agent';
import { HISTORY_MESSAGE_TOO_LONG_MESSAGE, incomingMessageTooLong, limitThreadTurn } from '@/lib/facilitator/history-limit';
import {
  startHeartbeat,
  RAW_TEXT_HEARTBEAT,
  RAW_TEXT_HEARTBEAT_INTERVAL_MS,
  RAW_TEXT_HEARTBEAT_INITIAL_DELAY_MS,
} from '@/lib/streaming/heartbeat';

type RouteContext = {
  params: Promise<{ id: string }>;
};

// Format message content for API response
function formatMessageContent(content: ContentBlock[]): string | ContentBlock[] {
  // If there's only one text block, return just the text
  if (content.length === 1 && content[0].type === 'text') {
    return content[0].text;
  }
  // Otherwise return the full array
  return content;
}

// GET /api/v2/threads/[id] - Get thread with messages
export const GET = withReporting(PLACES.threadGet, async function GET(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { id } = await context.params;

    const result = await getThreadWithMessages(id, user.id);
    if (!result) {
      return createErrorResponse('Thread not found', 404);
    }

    const { thread, messages } = result;

    // Return in Ansari's format (frontend expects thread_name)
    return NextResponse.json({
      thread_id: thread.id,
      thread_name: thread.name,
      source: thread.source,
      created_at: thread.createdAt?.toISOString(),
      updated_at: thread.updatedAt?.toISOString(),
      messages: messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: formatMessageContent(m.content),
        agent_name: m.agentName,
        source: m.source,
        created_at: m.createdAt?.toISOString(),
      })),
    });
  } catch (error) {
    return failureAnswer(
      PLACES.threadGet,
      { error, logAs: 'Get thread error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.getThread
    );
  }
});

const updateThreadSchema = z.object({
  name: z.string().optional(),
});

// PATCH /api/v2/threads/[id] - Update thread (rename)
export const PATCH = withReporting(PLACES.threadPatch, async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { id } = await context.params;

    const read = await readJsonBody(request, PLACES.threadPatch);
    if ('invalid' in read) return read.invalid;
    const parseResult = updateThreadSchema.safeParse(read.body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message);
      return createErrorResponse(errors.join(', '), 422);
    }

    const thread = await updateThread(id, user.id, parseResult.data);
    if (!thread) {
      return createErrorResponse('Thread not found', 404);
    }

    return NextResponse.json({
      id: thread.id,
      name: thread.name,
      source: thread.source,
      created_at: thread.createdAt?.toISOString(),
      updated_at: thread.updatedAt?.toISOString(),
    });
  } catch (error) {
    return failureAnswer(
      PLACES.threadPatch,
      { error, logAs: 'Update thread error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.updateThread
    );
  }
});

const chatSchema = z.object({
  content: z.string().min(1, 'Content is required'),
  role: z.string().optional(),
});

const STREAM_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
};

// POST /api/v2/threads/[id] - Send a message and get streaming response
// (Frontend calls this endpoint, not /threads/[id]/chat)
export const POST = withReporting(PLACES.threadPost, async function POST(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { id: threadId } = await context.params;

    // Verify thread exists and belongs to user
    const thread = await findThreadById(threadId, user.id);
    if (!thread) {
      return createErrorResponse('Thread not found', 404);
    }

    // Parse request body
    const read = await readJsonBody(request, PLACES.threadPost);
    if ('invalid' in read) return read.invalid;
    const parseResult = chatSchema.safeParse(read.body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message);
      return createErrorResponse(errors.join(', '), 422);
    }

    const { content } = parseResult.data;

    // A message over the block threshold on its own is answered at once and NOT
    // stored (issue #400): stored, it would block this thread for good.
    if (incomingMessageTooLong(content, threadId)) {
      return new Response(HISTORY_MESSAGE_TOO_LONG_MESSAGE, { headers: STREAM_HEADERS });
    }

    // Per-client attribution (spec 56). Capture the header value BEFORE the
    // stream starts — the assistant message is written inside the async stream
    // closure (seconds later), so we close over `client` here.
    const client = getClientId(request);

    // Store user message
    const userContent: ContentBlock[] = [{ type: 'text', text: content }];
    await createMessage({
      threadId,
      role: 'user',
      content: userContent,
      source: 'web',
      client,
    });

    // Auto-name thread on first message (fire-and-forget)
    void maybeGenerateThreadName(threadId, user.id, content);

    // Load message history. rawPayload rides along so the facilitator replays the
    // real model turn — tool history and thought signatures — on turn 2+ (issue #70).
    const dbMessages = await findMessagesByThread(threadId);
    const messageHistory: Message[] = dbMessages.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
      rawPayload: m.rawPayload ?? null,
    }));

    // Create SSE stream
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let fullText = '';
        const assistantContent: ContentBlock[] = [];
        let isClosed = false;

        const safeEnqueue = (data: Uint8Array) => {
          if (!isClosed) {
            try {
              controller.enqueue(data);
            } catch {
              // Controller might be closed due to client disconnect
              isClosed = true;
            }
          }
        };

        const safeClose = () => {
          if (!isClosed) {
            isClosed = true;
            try {
              controller.close();
            } catch {
              // Already closed
            }
          }
        };

        // Pre-first-byte heartbeat (#59): this stream is raw text the client
        // renders verbatim, so the only invisible heartbeat is a leading
        // zero-width space. Cloudflare drops the proxied connection after
        // ~100s without origin bytes, and the silent window lives before the
        // first content byte (thinking + tool rounds) — so heartbeat until
        // the first real text chunk, then stop for good: a ZWSP mid-stream
        // could break ligature joining inside Arabic/Quran text. Heartbeats
        // never touch fullText, so nothing is persisted.
        //
        // The first heartbeat waits 60s (#64): the deployed frontend hides
        // its thinking indicator on the first received byte, so an early
        // ZWSP replaces the indicator with an empty bubble on ordinary
        // turns. Most first tokens arrive well before 60s; longer silences
        // still get bytes flowing with margin under the ~100s edge cutoff.
        const heartbeat = startHeartbeat(
          () => safeEnqueue(encoder.encode(RAW_TEXT_HEARTBEAT)),
          RAW_TEXT_HEARTBEAT_INTERVAL_MS,
          RAW_TEXT_HEARTBEAT_INITIAL_DELAY_MS
        );

        try {
          // Thread history limits (issue #400): a long thread's answer opens with a
          // notice, and a too-long thread gets the notice instead of a model call.
          const turn = limitThreadTurn(messageHistory, threadId, () => runFacilitator(messageHistory));
          for await (const event of turn) {
            switch (event.type) {
              case 'text':
                heartbeat.stop();
                fullText += event.data;
                safeEnqueue(encoder.encode(event.data));
                break;

              case 'tool_use':
                break;

              case 'tool_result':
                break;

              case 'done':
                if (fullText.trim().length === 0) {
                  safeEnqueue(
                    failureAnswer(
                      PLACES.threadPostStream,
                      { condition: 'EmptyAnswer', logAs: '[chat] empty facilitator answer', fields: { threadId } },
                      { shape: 'appended-text' },
                      FAILURE_TEXTS.emptyAnswer
                    )
                  );
                  safeClose();
                  // No assistant row for an empty final — the turn's tool records go to
                  // the orphan table (spec 73), after the client is closed out.
                  await persistOrphanToolCalls({
                    threadId,
                    reason: 'empty_final',
                    source: 'web',
                    client,
                    toolCalls: event.toolCalls,
                    provenance: event.provenance,
                  });
                  break;
                }
                if (fullText) {
                  assistantContent.push({ type: 'text', text: fullText });
                }
                if (assistantContent.length > 0) {
                  await createMessage({
                    threadId,
                    role: 'assistant',
                    content: assistantContent,
                    agentName: 'facilitator',
                    source: 'web',
                    client,
                    inputTokens: event.usage?.promptTokenCount ?? null,
                    outputTokens: event.usage?.candidatesTokenCount ?? null,
                    thinkingTokens: event.usage?.thoughtsTokenCount ?? null,
                    totalTokens: event.usage?.totalTokenCount ?? null,
                    // Final model turn for turn-2+ history replay (issue #70).
                    rawPayload: event.rawPayload ?? null,
                    // Tool dispatch records (spec 73); NULL, never [], when no tool ran.
                    toolCalls: toolCallsOrNull(event.toolCalls),
                    // Per-turn model provenance (issue #99); NULL, never '', when absent.
                    modelProvider: event.provenance?.provider ?? null,
                    modelId: event.provenance?.modelId ?? null,
                  });
                }
                safeClose();
                break;

              case 'error':
                // The engine's failure is reported here, where the client is told.
                safeEnqueue(
                  failureAnswer(
                    PLACES.threadPost,
                    { ...engineFailure(event.failure), logAs: '[chat] facilitator error:', fields: { threadId } },
                    { shape: 'appended-text' },
                    event.data
                  )
                );
                safeClose();
                // Tool records from a failed turn (spec 73) — after the client is closed out.
                await persistOrphanToolCalls({
                  threadId,
                  reason: 'error',
                  source: 'web',
                  client,
                  toolCalls: event.toolCalls,
                  provenance: event.provenance,
                });
                break;
            }
          }

          safeClose();
        } catch (error) {
          safeEnqueue(
            failureAnswer(
              PLACES.threadPostStream,
              { error, logAs: 'Stream error:' },
              { shape: 'appended-text' }
            )
          );
          safeClose();
        } finally {
          heartbeat.stop();
        }
      },
    });

    return new Response(stream, { headers: STREAM_HEADERS });
  } catch (error) {
    return failureAnswer(
      PLACES.threadPost,
      { error, logAs: 'Chat error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.processChatMessage
    );
  }
});

// DELETE /api/v2/threads/[id] - Delete thread
export const DELETE = withReporting(PLACES.threadDelete, async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { id } = await context.params;

    const deleted = await deleteThread(id, user.id);
    if (!deleted) {
      return createErrorResponse('Thread not found', 404);
    }

    return NextResponse.json({ message: 'Thread deleted successfully' });
  } catch (error) {
    return failureAnswer(
      PLACES.threadDelete,
      { error, logAs: 'Delete thread error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.deleteThread
    );
  }
});
