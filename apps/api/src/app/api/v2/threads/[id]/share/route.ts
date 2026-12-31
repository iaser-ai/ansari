import { NextRequest, NextResponse } from 'next/server';
import { config } from '@/lib/config';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import { requireUser } from '@/lib/auth/require-user';
import { createThreadSnapshot } from '@/lib/db/shares';

type RouteContext = {
  params: Promise<{ id: string }>;
};

// POST /api/v2/threads/[id]/share - Create a shareable link for a thread
export const POST = withReporting(PLACES.threadSharePost, async function POST(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { id: threadId } = await context.params;

    // Read before the snapshot is taken: a server that cannot build the link
    // must not leave a share row nobody was given.
    const webOrigin = config.webOrigin;

    const share = await createThreadSnapshot(threadId, user.id);
    if (!share) {
      return createErrorResponse('Thread not found', 404);
    }

    return NextResponse.json({
      id: share.id,
      share_url: `${webOrigin}/share/${share.id}`,
      created_at: share.createdAt?.toISOString(),
    });
  } catch (error) {
    return failureAnswer(
      PLACES.threadSharePost,
      { error, logAs: 'Share error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.createShareLink
    );
  }
});
