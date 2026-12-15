import { NextRequest, NextResponse } from 'next/server';
import { findShareById } from '@/lib/db/shares';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';

type RouteContext = {
  params: Promise<{ id: string }>;
};

// GET /api/v2/share/[id]/documents - Citable sources behind a shared thread's answers (spec 168).
// Public, like share GET. Reads ONLY the snapshot, where the documents were
// copied at share creation — never the stored tool records. `message_index` is the
// message's position in share GET's `messages` array.
export const GET = withReporting(PLACES.shareDocumentsGet, async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { id } = await context.params;

    const share = await findShareById(id);
    if (!share) {
      return createErrorResponse('Share not found', 404);
    }

    const messages = share.content.messages.flatMap((m, index) =>
      Array.isArray(m.documents) && m.documents.length > 0
        ? [{ message_index: index, documents: m.documents }]
        : []
    );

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
