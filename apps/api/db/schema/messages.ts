import { pgTable, uuid, text, timestamp, jsonb, integer, index } from 'drizzle-orm/pg-core';
import type { Content } from '@google/genai';
import { threads } from './threads';

// Content block types matching Claude's format
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string }
  | { type: 'document'; source: { type: string; media_type: string; data: string }; title: string; context?: string };

// Tool dispatch records (spec 73). Persisted in the SEPARATE `tool_calls`
// column — NEVER in `content` — so no API-serialization path can leak them to
// the frozen mobile/web contract. Interleaved in dispatch order:
// tool_use then its tool_result, correlated by loop-minted ids (Gemini
// supplies none).
//
// The status values are also sent to clients, on the chat stream's `tool_result`
// frame (#109): renaming or adding one is a wire change, not only a storage one.
export const TOOL_RESULT_STATUSES = [
  // The tool executed and returned a normal result.
  'ok',
  // The tool executed but could not consult its source (ToolResult.isDegraded).
  'degraded',
  // Never executed: a T1 (degraded-count) or T2 (wall-clock) short-circuit
  // skipped it — see skip_trigger for which.
  'budget_skipped',
  // Never executed: the consecutive/total tool-usage limit refused it.
  'limit_refused',
  // The model requested a tool that does not exist.
  'unknown_tool',
] as const;
export type ToolResultStatus = (typeof TOOL_RESULT_STATUSES)[number];

/** The `document` ContentBlock — the element shape served by the `/documents` endpoints (spec 168). */
export type DocumentContentBlock = Extract<ContentBlock, { type: 'document' }>;

export type ToolCallRecord =
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | {
      type: 'tool_result';
      tool_use_id: string;
      /** Full formatToolResultForGemini output — the ground truth of what the model received. */
      content: Record<string, unknown>;
      status: ToolResultStatus;
      /** Wall-clock execution time; null for calls that never executed (skipped/refused). */
      duration_ms: number | null;
      /** ToolFetchErrorClass when the degrade carried one (#76); absent otherwise. */
      error_class?: string;
      /** Attempts before degrading: 2 on a retried timeout (#76); absent when unknown. */
      attempts?: number;
      /** HTTP status of the failed fetch, when the degrade carried one. */
      http_status?: number;
      /** Which short-circuit skipped this call; only on budget_skipped records. */
      skip_trigger?: 'T1' | 'T2';
      /**
       * Per-result citability (spec 168): the tool's own `citations.enabled`,
       * index-aligned with `content.results` (see `citabilityOf`). A SIBLING of
       * `content`, never inside it — `content` must stay exactly the Gemini
       * payload. Absent on records written before spec 168; derivation treats
       * absent or misaligned as not citable (fail closed).
       */
      citations?: Array<{ enabled: boolean }>;
    };

/**
 * How many citable results a call returned: a notice ("no results", "unavailable",
 * "limit reached") is not one. Sent to clients as the `tool_result` frame's
 * `resultCount` (#109), and the count apps/eval reports. A record without `citations`
 * counts 0 (fail closed, as above).
 */
export function citableResultCount(record: Extract<ToolCallRecord, { type: 'tool_result' }>): number {
  return (record.citations ?? []).filter((c) => c.enabled).length;
}

/**
 * Normalize a terminal event's records for the `tool_calls` column: a no-tool
 * turn must store NULL, never [] — absent AND empty both map to null, so no
 * persist site can write an empty array by accident.
 */
export function toolCallsOrNull(records: ToolCallRecord[] | null | undefined): ToolCallRecord[] | null {
  return records && records.length > 0 ? records : null;
}

/** Serving backends a turn can be produced by (issue #99); Mistral only for an evaluation request that names it (#605). */
export type ModelProvider = 'gemini' | 'inkling' | 'mistral';

/**
 * Provenance of the model that produced a turn (issue #99): carried on the
 * facilitator's terminal events and persisted on `messages` /
 * `tool_call_orphans`. With PRIMARY_BACKEND switching (#95), per-env Inkling
 * checkpoints (#90), and the #79 rescue, which model served a given answer is
 * runtime state — this makes it queryable per row instead of inferable from
 * usage fingerprints or Sentry events. On the gemini path `modelId` is the model
 * that answered the turn's final call (issue #402): GEMINI_FALLBACK_MODEL when
 * gemini-client failed over to it (#45), otherwise the configured or pinned model.
 * On the mistral path it is the model Mistral's response names (#605).
 * A call that failed without a response names the model it asked for. Rows written
 * before #402 name the configured primary even where the fallback answered.
 */
export interface ModelProvenance {
  provider: ModelProvider;
  modelId: string;
}

export const messages = pgTable('messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  threadId: uuid('thread_id').references(() => threads.id, { onDelete: 'cascade' }).notNull(),
  role: text('role').notNull(), // 'user', 'assistant', 'tool'
  content: jsonb('content').notNull().$type<ContentBlock[]>(), // Array of content blocks
  agentName: text('agent_name'), // 'facilitator', 'tool-quran', etc.
  source: text('source').default('web'),
  // Per-request client attribution from the X-Ansari-Client header (spec 56).
  // Nullable, no default: absent header => NULL; malformed => sentinel 'invalid'.
  // On the two keyed routes it is the verified key's client id instead, and on
  // /v1/chat/completions `source` is that same id (#314, #441).
  client: text('client'),
  // Per-message LLM token usage (summed across the tool-loop iterations
  // that produced this assistant turn). Null for user messages and any
  // message persisted before token tracking landed.
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  thinkingTokens: integer('thinking_tokens'),
  totalTokens: integer('total_tokens'),
  // Final model turn's Gemini Content — thought signatures included — so turn 2+
  // replays real history instead of a text-only fallback (issue #70). Only the
  // final turn is stored (never intermediate tool rounds), so tool args/results
  // are not duplicated here. Nullable: user messages, legacy rows, and
  // guard-rejected payloads legitimately have none.
  rawPayload: jsonb('raw_payload').$type<Content>(),
  // Tool dispatch records for this assistant turn (spec 73). NULL (never [])
  // when the turn invoked no tools. Excluded from the read-path projections in
  // lib/db/threads.ts / shares.ts, so no replay or serializing path receives
  // it. The ONE reader for serving is lib/db/citable-documents.ts (spec 168),
  // which returns only derived `document` blocks — the raw records never leave
  // it, so no API response can serialize them structurally.
  toolCalls: jsonb('tool_calls').$type<ToolCallRecord[]>(),
  // Per-turn model provenance (issue #99): which serving backend and model id
  // produced this assistant turn — including a #79-rescued turn (provider
  // 'inkling' while the primary was gemini). NULL (never '') for user
  // messages, historical rows, and turns with no provenance on the terminal
  // event. Excluded from messageReadColumns / the share projection, so the
  // frozen API contract cannot serialize it structurally.
  modelProvider: text('model_provider').$type<ModelProvider>(),
  modelId: text('model_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (table) => [
  index('idx_messages_thread').on(table.threadId, table.createdAt),
]);

export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
