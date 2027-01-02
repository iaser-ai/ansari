import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { requireUser } from '@/lib/auth/require-user';
import { upsertFeedback } from '@/lib/db/feedback';
import { findMessageInOwnedThread } from '@/lib/db/threads';
import { readJsonBody } from '@/lib/json-body';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';

const feedbackSchema = z.object({
  thread_id: z.string().uuid('Invalid thread ID'),
  message_id: z.string().uuid('Invalid message ID'),
  feedback_class: z.preprocess(
    (val) => {
      if (val === 'thumbsup') return 'thumbs_up';
      if (val === 'thumbsdown') return 'thumbs_down';
      return val;
    },
    z.enum(['thumbs_up', 'thumbs_down', 'report']),
  ),
  comment: z.string().optional(),
});

// POST /api/v2/feedback - Submit feedback on a message
export const POST = withReporting(PLACES.feedbackPost, async function POST(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;

    const read = await readJsonBody(request, PLACES.feedbackPost);
    if ('invalid' in read) return read.invalid;
    const parseResult = feedbackSchema.safeParse(read.body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message);
      return createErrorResponse(errors.join(', '), 422);
    }

    const { thread_id, message_id, feedback_class, comment } = parseResult.data;

    // Verify the message exists AND its thread belongs to the caller (spec 4).
    // A nonexistent, foreign-owned, or mismatched target all return this same
    // 404 — so feedback is neither a cross-user write nor an existence oracle.
    const message = await findMessageInOwnedThread(message_id, thread_id, user.id);
    if (!message) {
      return createErrorResponse('Message not found', 404);
    }

    // Upsert: idempotent per (user, message, class) — a repeat POST returns
    // the same row (same id) with the possibly-updated comment (issue #87).
    const feedback = await upsertFeedback({
      userId: user.id,
      threadId: thread_id,
      messageId: message_id,
      feedbackClass: feedback_class,
      comment,
    });

    return NextResponse.json({
      id: feedback.id,
      thread_id: feedback.threadId,
      message_id: feedback.messageId,
      feedback_class: feedback.feedbackClass,
      comment: feedback.comment,
      created_at: feedback.createdAt?.toISOString(),
    });
  } catch (error) {
    // Reported as its name and code only: a raw driver error can embed user
    // content (the feedback comment, query params). See @/lib/report (issue #19).
    return failureAnswer(
      PLACES.feedbackPost,
      { error, logAs: 'Feedback error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.submitFeedback
    );
  }
});
