import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { readJsonBody } from '@/lib/json-body';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import { requireUser } from '@/lib/auth/require-user';
import { updateThread } from '@/lib/db/threads';

type RouteContext = {
  params: Promise<{ id: string }>;
};

const renameSchema = z.object({
  name: z.string().min(1, 'Name is required'),
});

// POST /api/v2/threads/[id]/name - Rename a thread
export const POST = withReporting(PLACES.threadNamePost, async function POST(request: NextRequest, context: RouteContext) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { id: threadId } = await context.params;

    const read = await readJsonBody(request, PLACES.threadNamePost);
    if ('invalid' in read) return read.invalid;
    const parseResult = renameSchema.safeParse(read.body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message);
      return createErrorResponse(errors.join(', '), 422);
    }

    const { name } = parseResult.data;

    const thread = await updateThread(threadId, user.id, { name });
    if (!thread) {
      return createErrorResponse('Thread not found', 404);
    }

    return NextResponse.json({
      status: 'success',
      thread_id: thread.id,
      thread_name: thread.name,
    });
  } catch (error) {
    return failureAnswer(
      PLACES.threadNamePost,
      { error, logAs: 'Rename thread error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.renameThread
    );
  }
});
