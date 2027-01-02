import { NextRequest, NextResponse } from 'next/server';
import { findShareById, findShareMessage } from '@/lib/db/shares';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import type { ThreadSnapshot } from '@/db/schema/shares';

type RouteContext = {
  params: Promise<{ id: string }>;
};

// A position in the snapshot, as a plain decimal that fits Postgres's int4.
const MESSAGE_INDEX = /^(0|[1-9]\d{0,8})$/;

// An entry for a message with citable documents, nothing for one without.
function documentEntries(message: ThreadSnapshot['messages'][number], index: number) {
  return Array.isArray(message.documents) && message.documents.length > 0
    ? [{ message_index: index, documents: message.documents }]
    : [];
}

// GET /api/v2/share/[id]/documents - Citable sources behind a shared thread's answers (spec 168).
// Public, like share GET. Reads ONLY the snapshot, where the documents were
// copied at share creation — never the stored tool records. `message_index` is the
// message's position in share GET's `messages` array.
//
// `?message_index=` returns that one answer's sources in the same shape (issue #185):
// `messages` is empty when it has none; 400 when it is not a position, 404 when the
// share has no message there. Message ids are not in the snapshot and mean nothing here.
export const GET = withReporting(PLACES.shareDocumentsGet, async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { id } = await context.params;

    const rawIndex = request.nextUrl.searchParams.get('message_index');
    if (rawIndex !== null) {
      if (!MESSAGE_INDEX.test(rawIndex)) {
        return createErrorResponse('Invalid message_index parameter', 400);
      }
      const index = Number(rawIndex);
      const found = await findShareMessage(id, index);
      if (!found) {
        return createErrorResponse('Share not found', 404);
      }
      if (!found.message) {
        return createErrorResponse('Message not found', 404);
      }
      return NextResponse.json({ id: found.id, messages: documentEntries(found.message, index) });
    }

    const share = await findShareById(id);
    if (!share) {
      return createErrorResponse('Share not found', 404);
    }

    const messages = share.content.messages.flatMap(documentEntries);

    return NextResponse.json({ id: share.id, messages });
  } catch (error) {
    return failureAnswer(
      PLACES.shareDocumentsGet,
      { error, logAs: 'Get share documents error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.getSharedDocuments
    );
  }
});
