import { NextRequest, NextResponse } from 'next/server';
import { findShareById, createThreadSnapshot } from '@/lib/db/shares';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import { requireUser } from '@/lib/auth/require-user';
import type { ContentBlock } from '@/db/schema/messages';

type RouteContext = {
  params: Promise<{ id: string }>;
};

// Format message content for API response
function formatMessageContent(content: ContentBlock[]): string | ContentBlock[] {
  if (content.length === 1 && content[0].type === 'text') {
    return content[0].text;
  }
  return content;
}

// GET /api/v2/share/[id] - Get shared thread content (public endpoint)
export const GET = withReporting(PLACES.shareGet, async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { id } = await context.params;

    const share = await findShareById(id);
    if (!share) {
      return createErrorResponse('Share not found', 404);
    }

    const snapshot = share.content;

    return NextResponse.json({
      id: share.id,
      thread_name: snapshot.threadName,
      messages: snapshot.messages.map((m) => ({
        role: m.role,
        content: formatMessageContent(m.content),
        created_at: m.createdAt,
      })),
      created_at: share.createdAt?.toISOString(),
    });
  } catch (error) {
    return failureAnswer(
      PLACES.shareGet,
      { error, logAs: 'Get share error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.getSharedContent
    );
  }
});

// POST /api/v2/share/[id] - Create a shareable link for a thread
// Note: [id] here is the thread ID, not the share ID
export const POST = withReporting(PLACES.sharePost, async function POST(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { id: threadId } = await context.params;

    const share = await createThreadSnapshot(threadId, user.id);
    if (!share) {
      return createErrorResponse('Thread not found', 404);
    }

    // Return share UUID (frontend expects share_uuid field)
    return NextResponse.json({
      share_uuid: share.id,
      created_at: share.createdAt?.toISOString(),
    });
  } catch (error) {
    return failureAnswer(
      PLACES.sharePost,
      { error, logAs: 'Create share error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.createShareLink
    );
  }
});
