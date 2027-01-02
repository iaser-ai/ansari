import { NextRequest } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { logLine } from '@/lib/report';
import { engineFailure, failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import { requireUser } from '@/lib/auth/require-user';
import {
  createMessageIfThreadExists,
  getOrCreateThreadWithUserMessage,
  persistOrphanToolCalls,
} from '@/lib/db/threads';
import { getClientId } from '@/lib/attribution';
import { runFacilitator, type Message } from '@/lib/facilitator/agent';
import {
  WHATSAPP_FACILITATOR_SYSTEM_PROMPT,
  WHATSAPP_RESPONSE_SCHEMA,
} from '@/lib/ai/prompts/facilitator-whatsapp';
import {
  assessHistory,
  HISTORY_MESSAGE_TOO_LONG_MESSAGE,
  HISTORY_WARNING_MESSAGE,
  incomingMessageTooLong,
} from '@/lib/facilitator/history-limit';
import { toolCallsOrNull } from '@/db/schema/messages';

/**
 * The block notice on this route (issue #448). The shared notice says "start a new conversation", which is not something a
 * WhatsApp user can do: the ways to start one are `/expiry` with "New session each message", or waiting out the chat expiry.
 * The WhatsApp service sends `/expiry` as a list, so the notice names the command rather than the choice. It lives here, not in
 * `history-limit.ts`, because spec 329 keeps WhatsApp-specific text out of apps/api's shared code (see the source scan), and it
 * is not exported because a Next.js route file may export only its handlers.
 */
const HISTORY_BLOCK_MESSAGE_WHATSAPP =
  'This conversation has become too long for Ansari to continue. Send /expiry and choose "New session each message", or wait for the conversation to expire, then ask your question again.';

const chatCompleteSchema = z.object({
  message: z.string().min(1, 'Message is required'),
  expiryHours: z.number().int().min(0).max(24).optional().default(3),
});

// The shape only. The prompt asks for at most 10 messages, but how many are sent is decided
// once, by the WhatsApp service, which is where they are split to fit WhatsApp's length limit:
// a cap here would refuse, or cut the sources off, an answer the service can still send whole.
const whatsappResponseSchema = z.object({
  messages: z.array(z.string().min(1)).min(1),
});

function stripJsonFence(text: string): string {
  let cleaned = text.trim();
  if (cleaned.startsWith('```json')) cleaned = cleaned.substring(7);
  else if (cleaned.startsWith('```')) cleaned = cleaned.substring(3);
  if (cleaned.trimEnd().endsWith('```')) cleaned = cleaned.trimEnd().slice(0, -3);
  return cleaned.trim();
}

// POST /api/v2/chat/complete - Non-streaming endpoint for WhatsApp
export const POST = withReporting(PLACES.chatCompletePost, async function POST(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;

    // Parse request body. A body that is not JSON is the caller's mistake, not a
    // server fault: answer 4xx and report nothing (issue #490). Left unguarded,
    // the throw fell to the outer catch and answered 500.
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return createErrorResponse('The request body is not valid JSON.', 400);
    }
    const parseResult = chatCompleteSchema.safeParse(body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message);
      return createErrorResponse(errors.join(', '), 422);
    }

    const { message, expiryHours } = parseResult.data;

    // Refuse a single huge paste before creating or replacing any thread.
    if (incomingMessageTooLong(message)) {
      return Response.json({ messages: [HISTORY_MESSAGE_TOO_LONG_MESSAGE] });
    }

    // Per-client attribution
    const client = getClientId(request);

    // Select the thread and store the inbound message atomically under a per-user lock.
    const { thread, history: dbMessages } = await getOrCreateThreadWithUserMessage(user.id, 'whatsapp', expiryHours, {
      role: 'user',
      content: [{ type: 'text', text: message }],
      source: 'whatsapp',
      client,
    });
    const threadId = thread.id;

    const messageHistory: Message[] = dbMessages.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
      rawPayload: m.rawPayload ?? null,
    }));

    // Thread history limit (issue #400). A blocked thread gets the notice as its answer,
    // without a model call; the notice is stored, as the thread route stores its own.
    // On WhatsApp the notice names `/expiry`, since "start a new conversation" is not
    // something a WhatsApp user can do (issue #448).
    const history = assessHistory(messageHistory);
    if (history.verdict === 'block') {
      logLine('warn', '[chat-complete] thread history over block threshold', {
        threadId,
        estimatedTokens: history.estimatedTokens,
      });
      await createMessageIfThreadExists({
        threadId,
        role: 'assistant',
        content: [{ type: 'text', text: HISTORY_BLOCK_MESSAGE_WHATSAPP }],
        source: 'whatsapp',
        client,
      }, user.id);
      return Response.json({ messages: [HISTORY_BLOCK_MESSAGE_WHATSAPP] });
    }

    // Run facilitator with WhatsApp-specific prompt
    try {
      for await (const event of runFacilitator(messageHistory, undefined, {
        output: {
          systemPrompt: WHATSAPP_FACILITATOR_SYSTEM_PROMPT,
          responseMimeType: 'application/json',
          responseSchema: WHATSAPP_RESPONSE_SCHEMA,
        },
      })) {
        switch (event.type) {
          case 'text':
            // Not collected: a tool-call round, or a call cut at the soft deadline, can
            // stream text ahead of the answer. The 'done' event has the final turn's text.
            break;

          case 'tool_use':
            // Tool calls are handled internally by the facilitator
            // and included in the 'done' event
            break;

          case 'tool_result':
            // Tool results are handled internally by the facilitator
            break;

          case 'done': {
            const finalText = event.finalText ?? '';
            if (finalText.trim().length === 0) {
              const answer = failureAnswer(
                PLACES.chatCompletePost,
                { condition: 'EmptyAnswer', logAs: '[chat-complete] empty facilitator answer' },
                { shape: 'detail', status: 500 },
                FAILURE_TEXTS.emptyAnswer
              );
              await persistOrphanToolCalls({
                threadId,
                reason: 'empty_final',
                source: 'whatsapp',
                client,
                toolCalls: event.toolCalls,
                provenance: event.provenance,
              });
              return answer;
            }

            // A turn that fell back to Inkling has no response schema, so its answer can be
            // plain prose: text that does not look like JSON is the answer, as one message.
            // JSON that is cut off or of the wrong shape is refused whichever model wrote it,
            // or the user would be sent raw JSON.
            const answerText = stripJsonFence(finalText);
            let parsedResponse: unknown;
            try {
              parsedResponse = JSON.parse(answerText);
            } catch (parseError) {
              if (event.provenance?.provider !== 'inkling' || /^[{[]/.test(answerText)) {
                const answer = failureAnswer(
                  PLACES.chatCompletePost,
                  { error: parseError, logAs: '[chat-complete] failed to parse WhatsApp response' },
                  { shape: 'detail', status: 500 },
                  FAILURE_TEXTS.parseModelResponse
                );
                await persistOrphanToolCalls({
                  threadId,
                  reason: 'invalid_json',
                  source: 'whatsapp',
                  client,
                  toolCalls: event.toolCalls,
                  provenance: event.provenance,
                });
                return answer;
              }
              parsedResponse = { messages: [finalText.trim()] };
            }

            const validation = whatsappResponseSchema.safeParse(parsedResponse);
            if (!validation.success) {
              const answer = failureAnswer(
                PLACES.chatCompletePost,
                {
                  condition: 'InvalidResponseFormat',
                  logAs: '[chat-complete] invalid response format',
                  fields: { issueCount: validation.error.issues.length },
                },
                { shape: 'detail', status: 500 },
                FAILURE_TEXTS.invalidModelResponse
              );
              await persistOrphanToolCalls({
                threadId,
                reason: 'invalid_json',
                source: 'whatsapp',
                client,
                toolCalls: event.toolCalls,
                provenance: event.provenance,
              });
              return answer;
            }

            const modelMessages = validation.data.messages;
            const answer =
              history.verdict === 'warn' ? [HISTORY_WARNING_MESSAGE, ...modelMessages] : modelMessages;
            const storedText = answer.join('\n\n');
            await createMessageIfThreadExists({
              threadId,
              role: 'assistant',
              content: [{ type: 'text', text: storedText }],
              agentName: 'facilitator',
              source: 'whatsapp',
              client,
              inputTokens: event.usage?.promptTokenCount ?? null,
              outputTokens: event.usage?.candidatesTokenCount ?? null,
              thinkingTokens: event.usage?.thoughtsTokenCount ?? null,
              totalTokens: event.usage?.totalTokenCount ?? null,
              rawPayload: event.rawPayload ?? null,
              toolCalls: toolCallsOrNull(event.toolCalls),
              modelProvider: event.provenance?.provider ?? null,
              modelId: event.provenance?.modelId ?? null,
            }, user.id);

            return Response.json({ messages: answer });
          }

          case 'error': {
            // The engine's failure is reported here, where it is answered.
            const answer = failureAnswer(
              PLACES.chatCompletePost,
              { ...engineFailure(event.failure), logAs: '[chat-complete] facilitator error' },
              { shape: 'detail', status: 500 },
              event.data
            );

            // Persist orphan tool calls on error
            await persistOrphanToolCalls({
              threadId,
              reason: 'error',
              source: 'whatsapp',
              client,
              toolCalls: event.toolCalls,
              provenance: event.provenance,
            });

            return answer;
          }
        }
      }
    } catch (error) {
      return failureAnswer(
        PLACES.chatCompletePost,
        { error, logAs: '[chat-complete] stream error' },
        { shape: 'detail', status: 500 },
        FAILURE_TEXTS.processChatMessage
      );
    }

    // If we get here, something went wrong
    return failureAnswer(
      PLACES.chatCompletePost,
      { condition: 'StreamEndedWithoutTerminal', logAs: '[chat-complete] unexpected end of stream' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.unexpectedEndOfStream
    );
  } catch (error) {
    return failureAnswer(
      PLACES.chatCompletePost,
      { error, logAs: '[chat-complete] error' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.processChatMessage
    );
  }
});