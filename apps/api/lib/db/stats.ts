import { count, eq, gte, desc, sql } from 'drizzle-orm';
import { db } from '.';
import { users, threads, messages, feedback } from '../../db/schema';
import type { ContentBlock } from '../../db/schema';

// --- Pure helpers (exported for testing) ---

/**
 * Safely convert a date value (string or Date object) to YYYY-MM-DD string.
 * The pg driver may return Date objects even for DATE::text casts.
 */
function toDateString(value: unknown): string {
  if (value instanceof Date) return value.toISOString().split('T')[0];
  return String(value);
}

/**
 * Extract a text preview from a ContentBlock array.
 * - First text block: truncated to 200 chars with "..." if needed.
 * - No text block: returns "[type]" placeholder based on first block type.
 * - Empty array: returns "".
 */
export function extractContentPreview(content: ContentBlock[]): string {
  if (!content || content.length === 0) return '';

  const textBlock = content.find((b) => b.type === 'text');
  if (textBlock && textBlock.type === 'text') {
    const text = textBlock.text;
    if (text.length > 200) return text.slice(0, 200) + '...';
    return text;
  }

  return `[${content[0].type}]`;
}

/**
 * Generate a zero-filled date range array.
 * Fills every day from (today - days + 1) to today with default values,
 * merging actual data where available.
 */
export function fillDateRange<T extends { date: string }>(
  days: number,
  data: T[],
  defaults: Omit<T, 'date'>,
): T[] {
  const map = new Map(data.map((d) => [d.date, d]));
  const result: T[] = [];

  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    const existing = map.get(dateStr);
    if (existing) {
      result.push(existing);
    } else {
      result.push({ date: dateStr, ...defaults } as T);
    }
  }

  return result;
}

// --- Query functions ---

export async function getSummaryStats() {
  const now = new Date();
  const d24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const d7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const d30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const [totalUsers, newUsers24h, newUsers7d, newUsers30d, totalThreads, totalMessages, totalFeedback] =
    await Promise.all([
      db.select({ total: count() }).from(users),
      db.select({ total: count() }).from(users).where(gte(users.createdAt, d24h)),
      db.select({ total: count() }).from(users).where(gte(users.createdAt, d7d)),
      db.select({ total: count() }).from(users).where(gte(users.createdAt, d30d)),
      db.select({ total: count() }).from(threads),
      db.select({ total: count() }).from(messages),
      db.select({ total: count() }).from(feedback),
    ]);

  return {
    total_users: totalUsers[0].total,
    new_users_24h: newUsers24h[0].total,
    new_users_7d: newUsers7d[0].total,
    new_users_30d: newUsers30d[0].total,
    total_threads: totalThreads[0].total,
    total_messages: totalMessages[0].total,
    total_feedback: totalFeedback[0].total,
  };
}

export async function getUsersPerDay(days: number) {
  const startDate = new Date();
  startDate.setUTCDate(startDate.getUTCDate() - days + 1);
  startDate.setUTCHours(0, 0, 0, 0);

  const dateExpr = sql<string>`DATE(${users.createdAt} AT TIME ZONE 'UTC')::text`;

  const rows = await db
    .select({
      date: dateExpr,
      count: count(),
    })
    .from(users)
    .where(gte(users.createdAt, startDate))
    .groupBy(dateExpr)
    .orderBy(dateExpr);

  const data = rows.map((r) => ({
    date: toDateString(r.date),
    count: r.count,
  }));

  return fillDateRange(days, data, { count: 0 });
}

/**
 * Zero-fill a per-day series whose value is a map of counts keyed by an open
 * set of names (issue #361). Every date carries every key seen anywhere in the
 * window, so a chart's series set is stable across days instead of appearing
 * and disappearing with the data.
 */
export function fillDateRangeByKey(
  days: number,
  data: { date: string; counts: Record<string, number> }[],
): { date: string; sources: Record<string, number> }[] {
  const keys = new Set<string>();
  for (const entry of data) for (const key of Object.keys(entry.counts)) keys.add(key);
  const zeroed = Object.fromEntries([...keys].map((key) => [key, 0]));

  return fillDateRange(days, data, { counts: {} }).map(({ date, counts }) => ({
    date,
    sources: { ...zeroed, ...counts },
  }));
}

export async function getThreadsPerDay(days: number) {
  const startDate = new Date();
  startDate.setUTCDate(startDate.getUTCDate() - days + 1);
  startDate.setUTCHours(0, 0, 0, 0);

  const dateExpr = sql<string>`DATE(${threads.createdAt} AT TIME ZONE 'UTC')::text`;

  const rows = await db
    .select({
      date: dateExpr,
      source: threads.source,
      count: count(),
    })
    .from(threads)
    .where(gte(threads.createdAt, startDate))
    .groupBy(dateExpr, threads.source)
    .orderBy(dateExpr);

  // Pivot by date, keeping EVERY source. The previous version named only two
  // channels and silently discarded anything else, so threads from a third
  // channel were queried and then dropped (issue #361). An open map means a new
  // channel needs no change here — and no channel name appears in this file,
  // which keeps apps/api source-agnostic (spec 329, source-scan).
  const dateMap = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const dateStr = toDateString(row.date);
    const counts = dateMap.get(dateStr) ?? {};
    // A NULL source is a row written before the column had a default; it is
    // still traffic, so it is counted under its own key rather than dropped.
    const key = row.source ?? 'unknown';
    counts[key] = (counts[key] ?? 0) + row.count;
    dateMap.set(dateStr, counts);
  }

  return fillDateRangeByKey(
    days,
    Array.from(dateMap, ([date, counts]) => ({ date, counts })),
  );
}

export async function getMessagesPerDay(days: number) {
  const startDate = new Date();
  startDate.setUTCDate(startDate.getUTCDate() - days + 1);
  startDate.setUTCHours(0, 0, 0, 0);

  const dateExpr = sql<string>`DATE(${messages.createdAt} AT TIME ZONE 'UTC')::text`;

  const rows = await db
    .select({
      date: dateExpr,
      role: messages.role,
      count: count(),
    })
    .from(messages)
    .where(gte(messages.createdAt, startDate))
    .groupBy(dateExpr, messages.role)
    .orderBy(dateExpr);

  // Pivot: group by date, split by role
  const dateMap = new Map<string, { date: string; user: number; assistant: number }>();
  for (const row of rows) {
    const dateStr = toDateString(row.date);
    const entry = dateMap.get(dateStr) || { date: dateStr, user: 0, assistant: 0 };
    const role = row.role as 'user' | 'assistant';
    if (role === 'user' || role === 'assistant') {
      entry[role] = row.count;
    }
    dateMap.set(dateStr, entry);
  }

  return fillDateRange(days, Array.from(dateMap.values()), { user: 0, assistant: 0 });
}

export async function getRecentMessages(limit: number) {
  const rows = await db
    .select({
      id: messages.id,
      threadId: messages.threadId,
      threadName: threads.name,
      role: messages.role,
      content: messages.content,
      agentName: messages.agentName,
      source: messages.source,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .leftJoin(threads, eq(messages.threadId, threads.id))
    .orderBy(desc(messages.createdAt))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    thread_id: r.threadId,
    thread_name: r.threadName,
    role: r.role,
    content_preview: extractContentPreview(r.content as ContentBlock[]),
    agent_name: r.agentName,
    source: r.source,
    created_at: r.createdAt?.toISOString() ?? null,
  }));
}

export async function getFeedbackSummary() {
  const rows = await db
    .select({
      feedbackClass: feedback.feedbackClass,
      count: count(),
    })
    .from(feedback)
    .groupBy(feedback.feedbackClass);

  const result: Record<string, number> = {
    thumbs_up: 0,
    thumbs_down: 0,
    report: 0,
  };

  for (const row of rows) {
    result[row.feedbackClass] = row.count;
  }

  return result;
}
