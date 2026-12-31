import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import { requireUser } from '@/lib/auth/require-user';
import { findThreadById } from '@/lib/db/threads';
import {
  findCitableDocumentsByMessage,
  findCitableDocumentsByThread,
  type MessageDocuments,
} from '@/lib/db/citable-documents';

type RouteContext = {
  params: Promise<{ id: string }>;
};

// Any hyphenated UUID, whatever its version; zod's uuid() takes only the RFC versions.
const MESSAGE_ID = z.guid();

// GET /api/v2/threads/[id]/documents - Citable sources behind a thread's answers (spec 168).
//
// Served separately from thread GET so that response stays byte-identical for
// released clients. `message_index` is the message's position in thread GET's
// `messages` array; only messages with at least one citable document appear.
//
// `?message_id=` returns that one answer's sources in the same shape (issue #185):
// `messages` is empty when it has none; 400 when it is not a UUID, 404 when it is
// not a message of this thread.
export const GET = withReporting(PLACES.threadDocumentsGet, async function GET(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { id } = await context.params;

    const messageId = request.nextUrl.searchParams.get('message_id');
    if (messageId !== null && !MESSAGE_ID.safeParse(messageId).success) {
      return createErrorResponse('Invalid message_id parameter', 400);
    }

    // Owner-scoped: a foreign thread is indistinguishable from a missing one.
    const thread = await findThreadById(id, user.id);
    if (!thread) {
      return createErrorResponse('Thread not found', 404);
    }

    let entries: MessageDocuments[];
    if (messageId === null) {
      entries = await findCitableDocumentsByThread(thread.id);
    } else {
      const entry = await findCitableDocumentsByMessage(thread.id, messageId);
      if (!entry) {
        return createErrorResponse('Message not found', 404);
      }
      entries = entry.documents.length > 0 ? [entry] : [];
    }

    return NextResponse.json({
      thread_id: thread.id,
      messages: entries.map((e) => ({
        message_id: e.messageId,
        message_index: e.messageIndex,
        documents: e.documents,
      })),
    });
  } catch (error) {
    // Reported as its name and code only: a raw driver error can embed query parameters.
    return failureAnswer(
      PLACES.threadDocumentsGet,
      { error, logAs: 'Get thread documents error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.getThreadDocuments
    );
  }
});
