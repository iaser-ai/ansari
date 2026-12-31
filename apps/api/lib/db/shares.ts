import { eq, sql } from 'drizzle-orm';
import { db, type Executor } from './index';
import { shares, messages, type Share, type NewShare, type ThreadSnapshot } from '@/db/schema';
import { findCitableDocumentsByThread } from './citable-documents';
import { findThreadById } from './threads';

export async function createShare(data: NewShare, exec: Executor = db): Promise<Share> {
  const result = await exec.insert(shares).values(data).returning();
  return result[0];
}

export async function findShareById(id: string, exec: Executor = db): Promise<Share | undefined> {
  const result = await exec.select().from(shares).where(eq(shares.id, id)).limit(1);
  return result[0];
}

/**
 * One message of a share's snapshot, picked in the query so the rest of the
 * snapshot is never sent (issue #185). Undefined when there is no such share;
 * `message` is null when the snapshot has no message at that index.
 * `messageIndex` must be a non-negative int4: jsonb counts a negative one from the end.
 */
export async function findShareMessage(
  id: string,
  messageIndex: number,
  exec: Executor = db
): Promise<{ id: string; message: ThreadSnapshot['messages'][number] | null } | undefined> {
  const result = await exec
    .select({
      id: shares.id,
      message: sql<
        ThreadSnapshot['messages'][number] | null
      >`${shares.content} -> 'messages' -> ${messageIndex}::int`,
    })
    .from(shares)
    .where(eq(shares.id, id))
    .limit(1);
  return result[0];
}

/**
 * Copy the user's thread into a new share; undefined when the thread does not
 * exist or is not theirs. The reads and the insert are one transaction. It is
 * REPEATABLE READ because the default level gives each statement its own view:
 * a message or rename committed between the reads would then be mixed into a
 * share that matches no moment of the thread.
 *
 * Always opens its own transaction and takes no `exec`: never call it inside
 * another one, because a savepoint cannot be given an isolation level.
 */
export async function createThreadSnapshot(
  threadId: string,
  userId: string
): Promise<Share | undefined> {
  return db.transaction((tx) => copyThreadIntoShare(threadId, userId, tx), {
    isolationLevel: 'repeatable read',
  });
}

async function copyThreadIntoShare(
  threadId: string,
  userId: string,
  tx: Executor
): Promise<Share | undefined> {
  const thread = await findThreadById(threadId, userId, tx);
  // findThreadById requires its owner; compared here too, before anything is made public.
  if (!thread || thread.userId !== userId) return undefined;

  // Not findMessagesByThread, which selects raw_payload: explicit projection of ONLY the snapshot's fields.
  // tool_calls / raw_payload are internal columns that must never enter a
  // serialized snapshot (spec 73): not selecting them makes that structural.
  // Citable documents come from lib/db/citable-documents.ts below, which
  // returns derived blocks only (spec 168).
  const threadMessages = await tx
    .select({
      // Lookup key for the citable documents only — never written to the snapshot.
      id: messages.id,
      role: messages.role,
      content: messages.content,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(eq(messages.threadId, threadId))
    // Same thread order as findMessagesByThread, id breaking created_at ties (spec 168).
    // id is a random uuid, so a tie is broken deterministically but NOT in insertion
    // order (#292). Ties are real: one-transaction inserts that leave created_at to
    // now() share it, and rows stored before #303's fix keep their ties. The id
    // tie-break keeps every reader on one order. (In tests too, only rows of one
    // transaction tie: separate pglite inserts get distinct times, #558.)
    .orderBy(messages.createdAt, messages.id);

  // Citable sources are derived once, now, and copied into the snapshot
  // (spec 168), so the public share endpoints never read tool_calls. Only the
  // derived blocks come back from the helper — never the raw records.
  const documentsByMessage = new Map(
    (await findCitableDocumentsByThread(threadId, tx)).map((e) => [e.messageId, e.documents])
  );

  // Create snapshot
  const snapshot: ThreadSnapshot = {
    threadName: thread.name,
    messages: threadMessages.map((m) => {
      const documents = documentsByMessage.get(m.id);
      return {
        role: m.role,
        content: m.content,
        createdAt: m.createdAt?.toISOString() || new Date().toISOString(),
        ...(documents ? { documents } : {}),
      };
    }),
  };

  // Store share
  return createShare({ threadId, content: snapshot }, tx);
}
