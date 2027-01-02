import { eq, and, desc, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { db, type Executor } from './index';
import { INVALID_CLIENT } from '@ansari/types/attribution';
import { report } from '../report';
import { PLACES } from '../report/places';
import { encodeThreadCursor, type ThreadCursor } from './thread-cursor';
import {
  threads,
  messages,
  toolCallOrphans,
  type Thread,
  type NewThread,
  type Message,
  type NewMessage,
  type ToolCallOrphan,
  type NewToolCallOrphan,
  type ToolCallRecord,
  type ModelProvenance,
} from '@/db/schema';

/**
 * Message row as returned by the thread-listing read helpers
 * (findMessagesByThread / getThreadWithMessages): every column EXCEPT
 * `tool_calls` (spec 73) and the `model_provider`/`model_id` provenance pair
 * (issue #99). The projection is structural contract safety — thread GET and
 * history replay read through these helpers and never select the tool
 * records, so the frozen API shape cannot leak them — and avoids detoasting
 * ~7 KB median of jsonb per assistant row on every turn's history load just to
 * discard it. Citable sources are derived from `tool_calls` ONLY inside
 * lib/db/citable-documents.ts (spec 168), which returns derived blocks, never
 * the records, and is served by the separate `/documents` endpoints. The single-message lookups
 * (findMessageById / findMessageInOwnedThread) still return full rows; they
 * feed feedback ownership checks, not API serialization. Analytics reads
 * select from `messages` directly.
 */
export type MessageRow = Omit<Message, 'toolCalls' | 'modelProvider' | 'modelId'>;

// Explicit projection for the read helpers. Adding a column to the schema does
// NOT add it here — that is the point; extend deliberately.
const messageReadColumns = {
  id: messages.id,
  threadId: messages.threadId,
  role: messages.role,
  content: messages.content,
  agentName: messages.agentName,
  source: messages.source,
  client: messages.client,
  inputTokens: messages.inputTokens,
  outputTokens: messages.outputTokens,
  thinkingTokens: messages.thinkingTokens,
  totalTokens: messages.totalTokens,
  // raw_payload stays: turn-2+ history replay needs it (issue #70).
  rawPayload: messages.rawPayload,
  createdAt: messages.createdAt,
};

// Every helper takes a trailing `exec` (issue #20) so callers can compose
// multi-step writes — including reads that must see uncommitted writes — into
// one `db.transaction`. Default is the module-level `db` (standalone behavior).

// Thread operations

export async function findThreadsByUser(userId: string, exec: Executor = db): Promise<Thread[]> {
  return exec
    .select()
    .from(threads)
    .where(eq(threads.userId, userId))
    .orderBy(desc(threads.updatedAt));
}

/**
 * One page of the user's threads, newest first (issue #630). `id` breaks ties in
 * `updated_at`, so a page may end between two rows that share one. Served by
 * `idx_threads_user (user_id, updated_at)`.
 *
 * A thread written to while the client pages moves to the top of the list, so
 * the later pages do not carry it.
 */
export async function findThreadsPageByUser(
  userId: string,
  { limit, after }: { limit: number; after?: ThreadCursor },
  exec: Executor = db
): Promise<{ threads: Thread[]; nextCursor: string | null }> {
  // One row more than the page tells whether another page follows.
  const rows = await exec
    .select({
      thread: threads,
      cursorTime: sql<
        string | null
      >`to_char(${threads.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(threads)
    .where(and(eq(threads.userId, userId), after && isAfterCursor(after)))
    .orderBy(desc(threads.updatedAt), desc(threads.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    threads: page.map((row) => row.thread),
    nextCursor:
      rows.length > limit && last ? encodeThreadCursor({ updatedAt: last.cursorTime, id: last.thread.id }) : null,
  };
}

// PostgreSQL sorts NULL first in a descending order, so every dated row comes
// after a row without a date, and none of those comes after a dated one.
function isAfterCursor({ updatedAt, id }: ThreadCursor) {
  return updatedAt === null
    ? or(isNotNull(threads.updatedAt), and(isNull(threads.updatedAt), lt(threads.id, id)))
    : sql`(${threads.updatedAt}, ${threads.id}) < (${updatedAt}::timestamptz, ${id}::uuid)`;
}

export async function findThreadById(
  id: string,
  userId: string,
  exec: Executor = db
): Promise<Thread | undefined> {
  if (!userId) return undefined;

  const result = await exec
    .select()
    .from(threads)
    .where(and(eq(threads.id, id), eq(threads.userId, userId)))
    .limit(1);
  return result[0];
}

export async function createThread(
  data: {
    userId: string;
    name?: string;
    source?: string;
    client?: string | null;
  },
  exec: Executor = db
): Promise<Thread> {
  const result = await exec
    .insert(threads)
    .values({
      userId: data.userId,
      name: data.name,
      source: data.source || 'web',
      // Use ?? null (not || 'web'): an absent header must persist NULL, and the
      // helper already returns null/'invalid', so no empty-string fallthrough.
      client: data.client ?? null,
    })
    .returning();
  return result[0];
}

export async function updateThread(
  id: string,
  userId: string,
  data: { name?: string },
  exec: Executor = db
): Promise<Thread | undefined> {
  const result = await exec
    .update(threads)
    .set({
      ...data,
      updatedAt: new Date(),
    })
    .where(and(eq(threads.id, id), eq(threads.userId, userId)))
    .returning();
  return result[0];
}

export async function deleteThread(id: string, userId: string, exec: Executor = db): Promise<boolean> {
  const result = await exec
    .delete(threads)
    .where(and(eq(threads.id, id), eq(threads.userId, userId)))
    .returning();
  return result.length > 0;
}

// Message operations

export async function findMessagesByThread(threadId: string, exec: Executor = db): Promise<MessageRow[]> {
  return exec
    .select(messageReadColumns)
    .from(messages)
    .where(eq(messages.threadId, threadId))
    // created_at is the order; id only breaks ties, for rows stored before #303 and
    // callers that insert one message. Every thread-order query uses this SAME order
    // so message_index stays aligned (spec 168).
    .orderBy(messages.createdAt, messages.id);
}

// A caller that inserts more than one message in one transaction must pass createdAt
// from ./message-clock: the default, now(), is the same for all of them (#303).
export async function createMessage(data: NewMessage, exec: Executor = db): Promise<Message> {
  // Also update the thread's updatedAt
  await exec
    .update(threads)
    .set({ updatedAt: new Date() })
    .where(eq(threads.id, data.threadId));

  const result = await exec.insert(messages).values(data).returning();
  return result[0];
}

// Constant first key for the two-key advisory-lock form: namespaces apps/api's
// locks so a future single-bigint or other-namespace lock can never collide
// with these (Amr, PR #446). Any other lock in the repo must use a distinct
// first key.
const THREAD_LOCK_NAMESPACE = 4600;

async function lockUserThreads(exec: Executor, userId: string): Promise<void> {
  await exec.execute(
    sql`select pg_advisory_xact_lock(${THREAD_LOCK_NAMESPACE}::int, hashtext(${userId})::int)`,
  );
}

async function getOrCreateThreadInTransaction(
  tx: Executor,
  userId: string,
  source: string,
  expiryHours: number,
  client: string | null,
): Promise<Thread> {
  await lockUserThreads(tx, userId);

  const [existingThread] = await tx
    .select()
    .from(threads)
    .where(and(eq(threads.userId, userId), eq(threads.source, source)))
    .orderBy(desc(threads.updatedAt))
    .limit(1)
    .for('update');

  if (existingThread && !isThreadExpired(existingThread, expiryHours)) {
    // Self-heal a thread created before this route stored `client` (issue #361).
    // Only when it is NULL: a non-null client is never overwritten, and
    // `updatedAt` is deliberately NOT bumped — that would reorder the user's
    // thread list and change the thread GET response for a bookkeeping write.
    // The `invalid` sentinel is never healed: a malformed header is not a
    // client, and storing it would block the real id from ever landing on a
    // thread that is never overwritten after a non-null value (Amr, PR #524).
    if (existingThread.client === null && client !== null && client !== INVALID_CLIENT) {
      const [healed] = await tx
        .update(threads)
        .set({ client })
        .where(eq(threads.id, existingThread.id))
        .returning();
      return healed;
    }
    return existingThread;
  }

  if (existingThread) {
    await tx.delete(threads).where(eq(threads.id, existingThread.id));
  }

  const [newThread] = await tx
    .insert(threads)
    .values({ userId, source, client })
    .returning();

  return newThread;
}

/**
 * Select the user's thread and record their message under the same per-user
 * transaction lock, so expiry=0 cannot replace the thread between those writes.
 *
 * The thread takes the message's `client` (issue #361): both come from the same
 * request, so they carry the same attribution.
 */
export async function getOrCreateThreadWithUserMessage(
  userId: string,
  source: string,
  expiryHours: number,
  message: Omit<NewMessage, 'threadId'>,
): Promise<{ thread: Thread; message: Message; history: MessageRow[] }> {
  return db.transaction(async (tx) => {
    const thread = await getOrCreateThreadInTransaction(
      tx,
      userId,
      source,
      expiryHours,
      message.client ?? null,
    );
    const storedMessage = await createMessage({ ...message, threadId: thread.id }, tx);
    const history = await findMessagesByThread(thread.id, tx);
    return { thread, message: storedMessage, history };
  });
}

/**
 * Save an answer only while its original thread still exists. A concurrent
 * expiry=0 request may replace it during model generation; in that case the
 * answer is still returned to the user but is not added to a deleted thread.
 */
export async function createMessageIfThreadExists(data: NewMessage, userId: string): Promise<Message | undefined> {
  return db.transaction(async (tx) => {
    await lockUserThreads(tx, userId);
    const thread = await findThreadById(data.threadId, userId, tx);
    if (!thread) return undefined;
    return createMessage(data, tx);
  });
}

/**
 * Persist tool dispatch records for a turn that produced NO assistant message
 * row (spec 73): facilitator error, empty final, or mcp-complete's 502.
 *
 * Unlike createMessage, this must NOT touch threads.updatedAt: an orphan write
 * is bookkeeping for a failed turn, and a bumped updated_at would change the
 * thread GET response — the write must be invisible in thread metadata too.
 *
 * Deployment assumption: the streaming routes call this AFTER safeClose(), i.e.
 * as post-response work inside the ReadableStream body. That relies on the
 * long-lived Node runtime (Railway) not tearing the request down on close — the
 * same assumption the heartbeat teardown in those routes' `finally` already
 * makes. An edge/serverless runtime that freezes on response end would drop it.
 */
export async function createToolCallOrphan(
  data: NewToolCallOrphan,
  exec: Executor = db
): Promise<ToolCallOrphan> {
  const result = await exec.insert(toolCallOrphans).values(data).returning();
  return result[0];
}

/**
 * Route-facing wrapper for the error/empty-final paths (spec 73): persist the
 * turn's tool records as an orphan row, or nothing when the turn dispatched no
 * tools. Never throws — a bookkeeping failure must not mask or delay the
 * user-facing error already on the wire — and logs only {name, code} (a raw
 * driver error can embed user content).
 */
export async function persistOrphanToolCalls(data: {
  threadId: string;
  reason: NewToolCallOrphan['reason'];
  source: string;
  client: string | null;
  toolCalls: ToolCallRecord[] | undefined;
  // Required key (not optional) so no persist site can forget it (issue #99);
  // undefined — a terminal event that engaged no provider — persists NULL.
  provenance: ModelProvenance | undefined;
}): Promise<void> {
  if (!data.toolCalls || data.toolCalls.length === 0) return;
  try {
    await createToolCallOrphan({
      threadId: data.threadId,
      reason: data.reason,
      source: data.source,
      client: data.client,
      toolCalls: data.toolCalls,
      modelProvider: data.provenance?.provider ?? null,
      modelId: data.provenance?.modelId ?? null,
    });
  } catch (error) {
    // A lost orphan row is exactly the undercount this column exists to remove —
    // surface it, at a place of its own (the user-facing error already fired).
    report(PLACES.toolCallsOrphanPersist, error, {
      logAs: '[tool-calls] orphan persist failed',
      fields: { threadId: data.threadId, reason: data.reason, recordCount: data.toolCalls.length },
    });
  }
}

export async function findMessageById(
  id: string,
  threadId?: string,
  exec: Executor = db
): Promise<Message | undefined> {
  const conditions = threadId
    ? and(eq(messages.id, id), eq(messages.threadId, threadId))
    : eq(messages.id, id);

  const result = await exec.select().from(messages).where(conditions).limit(1);
  return result[0];
}

/**
 * Resolve a message ONLY when it belongs to `threadId` AND that thread is owned
 * by `userId` (spec 4). A single owner-scoped join closes the feedback IDOR: a
 * caller cannot attach feedback to — or probe the existence of — another user's
 * thread/message. Returns undefined for a nonexistent, foreign-owned, or
 * mismatched target alike, so the caller can return one uniform response and the
 * endpoint is not an existence oracle.
 */
export async function findMessageInOwnedThread(
  messageId: string,
  threadId: string,
  userId: string,
  exec: Executor = db
): Promise<Message | undefined> {
  const result = await exec
    .select({ message: messages })
    .from(messages)
    .innerJoin(threads, eq(messages.threadId, threads.id))
    .where(
      and(
        eq(messages.id, messageId),
        eq(messages.threadId, threadId),
        eq(threads.userId, userId)
      )
    )
    .limit(1);
  return result[0]?.message;
}

// Get thread with all messages
export async function getThreadWithMessages(
  threadId: string,
  userId: string,
  exec: Executor = db
): Promise<{ thread: Thread; messages: MessageRow[] } | undefined> {
  const thread = await findThreadById(threadId, userId, exec);
  if (!thread) return undefined;

  const threadMessages = await findMessagesByThread(threadId, exec);
  return { thread, messages: threadMessages };
}

// ============================================================================
// Thread Lifecycle Management (Spec 360)
// ============================================================================

/**
 * Check if a thread has expired based on the expiry hours.
 * expiryHours = 0 means always create a new thread.
 * Uses updatedAt (which is updated when messages are created).
 */
function isThreadExpired(thread: Thread, expiryHours: number): boolean {
  if (expiryHours === 0) return true; // Always create new thread
  if (!thread.updatedAt) return true; // No timestamp — treat as expired
  const expiryTime = new Date(thread.updatedAt);
  expiryTime.setHours(expiryTime.getHours() + expiryHours);
  return new Date() > expiryTime;
}
