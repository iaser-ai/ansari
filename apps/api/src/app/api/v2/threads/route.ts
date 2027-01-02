import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { withReporting } from '@/lib/report/route';
import { requireUser } from '@/lib/auth/require-user';
import type { Thread } from '@/db/schema';
import { findThreadsByUser, findThreadsPageByUser, createThread } from '@/lib/db/threads';
import { decodeThreadCursor } from '@/lib/db/thread-cursor';
import { getClientId } from '@/lib/attribution';

const MAX_PAGE_SIZE = 100;

const pageQuerySchema = z.object({
  limit: z
    .string()
    .regex(/^[1-9]\d{0,2}$/, `limit must be a whole number from 1 to ${MAX_PAGE_SIZE}`)
    .transform(Number)
    .refine((limit) => limit <= MAX_PAGE_SIZE, `limit must be a whole number from 1 to ${MAX_PAGE_SIZE}`),
  cursor: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      const cursor = decodeThreadCursor(value);
      if (!cursor) ctx.addIssue({ code: 'custom', message: 'cursor is not valid' });
      return cursor;
    }),
});

// Ansari's format (frontend expects thread_id and thread_name)
function toListItem(t: Thread) {
  return {
    thread_id: t.id,
    thread_name: t.name,
    source: t.source,
    created_at: t.createdAt?.toISOString(),
    updated_at: t.updatedAt?.toISOString(),
  };
}

// GET /api/v2/threads - List user's threads, newest first.
// Without `limit`: the whole list as a bare array, which released apps rely on
// (`cursor` alone changes nothing). With it: `{ threads, next_cursor }` (#630).
export const GET = withReporting(PLACES.threadsGet, async function GET(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;
    const { searchParams } = request.nextUrl;

    if (!searchParams.has('limit')) {
      const threads = await findThreadsByUser(user.id);
      return NextResponse.json(threads.map(toListItem));
    }

    const query = pageQuerySchema.safeParse({
      limit: searchParams.get('limit'),
      cursor: searchParams.get('cursor') ?? undefined,
    });
    if (!query.success) {
      return createErrorResponse(query.error.issues.map((i) => i.message).join(', '), 422);
    }

    const { limit, cursor } = query.data;
    const page = await findThreadsPageByUser(user.id, { limit, after: cursor });
    return NextResponse.json({ threads: page.threads.map(toListItem), next_cursor: page.nextCursor });
  } catch (error) {
    return failureAnswer(
      PLACES.threadsGet,
      { error, logAs: 'List threads error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.listThreads
    );
  }
});

const createThreadSchema = z.object({
  name: z.string().optional(),
  source: z.string().optional(),
});

// POST /api/v2/threads - Create a new thread
export const POST = withReporting(PLACES.threadsPost, async function POST(request: NextRequest) {
  try {
    const authResult = await requireUser(request);
    if ('error' in authResult) {
      return authResult.error;
    }

    const { user } = authResult;

    let body = {};
    try {
      body = await request.json();
    } catch {
      // Empty body is fine
    }

    const parseResult = createThreadSchema.safeParse(body);
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((i) => i.message);
      return createErrorResponse(errors.join(', '), 422);
    }

    const { name, source } = parseResult.data;

    // Per-client attribution from the X-Ansari-Client header (spec 56). `source`
    // (body) and `client` (header) are independent axes; leave `source` as-is.
    const client = getClientId(request);

    const thread = await createThread({
      userId: user.id,
      name,
      source,
      client,
    });

    // Return in Ansari's format (frontend expects thread_id)
    return NextResponse.json({
      thread_id: thread.id,
      thread_name: thread.name,
      source: thread.source,
      created_at: thread.createdAt?.toISOString(),
      updated_at: thread.updatedAt?.toISOString(),
    });
  } catch (error) {
    return failureAnswer(
      PLACES.threadsPost,
      { error, logAs: 'Create thread error:' },
      { shape: 'detail', status: 500 },
      FAILURE_TEXTS.createThread
    );
  }
});
