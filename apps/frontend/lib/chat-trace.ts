import type { ChatStreamEvent } from '@/lib/api';
import { t } from '@/lib/i18n';

/**
 * The transient retrieval trace shown while the assistant is still working,
 * driven live by the stream's `tool_call` / `tool_result` events (see the chat
 * screen's `onEvent` wiring).
 *
 * Two layers: `traceReducer` records one entry per tool CALL (the hard part —
 * out-of-order results, name mismatches, orphan results), and `sourceProgress`
 * folds those entries into the fixed row of source categories the waiting line
 * shows (issue #204). The row is derived, never stored, so it inherits the
 * reducer's "never strand a spinner" guarantee.
 *
 * It is deliberately transient — shown ONLY while awaiting the answer, never
 * persisted or replayed on reload — and it is NOT citation UI: it shows what the
 * answer is being built FROM, not the sources the finished answer cites.
 */

/** A search that ran and found something, one that ran and found nothing, one that could not be made. */
export type SearchOutcome = 'found' | 'empty' | 'unavailable';

export interface TraceEntry {
  /** The tool being queried, e.g. "hadith" / "quran"; a generic stand-in when omitted. */
  tool: string;
  /** The search query, once the result arrives. */
  query?: string;
  /** How many results the tool returned. */
  resultCount?: number;
  /** How the call went, once the result arrives; absent when the server did not say. */
  outcome?: SearchOutcome;
  /** True between the `tool_call` and its matching `tool_result`. */
  pending: boolean;
}

// Used when the backend omits a tool name. Such an entry belongs to no source
// category (see `sourceProgress`), so it is never shown: an internal key,
// not interface text.
const GENERIC_TOOL = 'the sources';

/**
 * Turn a backend tool id into the bare label a trace entry is keyed by. The
 * facilitator's tools are named `search_quran` / `search_hadith` /
 * `search_mawsuah` / `search_tafsir_encyclopedia`; stripping the `search_`
 * prefix (and underscores) yields "quran", "hadith", "tafsir encyclopedia" —
 * the keys `SOURCE_CATALOGUE` maps to the row's labels.
 * An unknown or unprefixed id passes through (underscores flattened); an absent
 * or empty id falls back to the GENERIC_TOOL path, unchanged.
 */
export function displayTool(raw: string | undefined): string {
  if (!raw) return GENERIC_TOOL;
  const label = raw.replace(/^search_/, '').replace(/_/g, ' ').trim();
  return label.length > 0 ? label : GENERIC_TOOL;
}

/** The statuses of a call that failed or never ran, so its count of 0 is not a finding. */
const NOT_SEARCHED = new Set(['degraded', 'budget_skipped', 'limit_refused', 'unknown_tool']);

/**
 * Read a result's outcome off its `status` and count. A status this app does
 * not know is taken as `ok`, so a newer server never breaks it. With no status
 * at all (a server older than #109) a count of 0 may be a skipped call, so
 * nothing is claimed.
 */
function searchOutcome({
  status,
  resultCount,
}: {
  status?: string;
  resultCount?: number;
}): SearchOutcome | undefined {
  if (typeof status !== 'string' || typeof resultCount !== 'number') return undefined;
  if (resultCount > 0) return 'found';
  return NOT_SEARCHED.has(status) ? 'unavailable' : 'empty';
}

/**
 * Fold one stream event into the trace. `tool_call` opens a pending entry;
 * `tool_result` completes the earliest still-pending entry FOR THAT TOOL with the
 * result's authoritative query / count — matching by tool so that parallel tool
 * calls resolving out of order land on the right line. If no pending entry has a
 * matching tool (a call/result name mismatch), it falls back to the earliest
 * pending entry of any tool so a spinner is never stranded; with nothing pending
 * it appends an already-complete line. Non-tool events pass through untouched.
 */
export function traceReducer(
  entries: TraceEntry[],
  event: ChatStreamEvent,
): TraceEntry[] {
  if (event.type === 'tool_call') {
    return [...entries, { tool: displayTool(event.name), pending: true }];
  }
  if (event.type === 'tool_result') {
    const tool = displayTool(event.tool);
    const completed: TraceEntry = {
      tool,
      query: event.query,
      resultCount: event.resultCount,
      outcome: searchOutcome(event),
      pending: false,
    };
    let idx = entries.findIndex((e) => e.pending && e.tool === tool);
    if (idx === -1) idx = entries.findIndex((e) => e.pending);
    if (idx === -1) return [...entries, completed];
    const next = entries.slice();
    next[idx] = completed;
    return next;
  }
  return entries;
}

export type SourceState = 'idle' | 'searching' | 'done' | 'empty' | 'unavailable';

export interface SourceProgress {
  /** The `displayTool` label the category's entries carry, e.g. "quran". */
  key: string;
  /** What the row reads, e.g. "Qur'an". */
  label: string;
  state: SourceState;
}

/**
 * The sources Ansari can consult, in the order the row shows them — the
 * order the facilitator's prompt lists its tools in
 * (apps/api/lib/ai/prompts/facilitator.ts), and so the order the model
 * usually reaches for them: the row tends to light left to right rather
 * than jumping about. Keys are the `displayTool` labels of the four tools
 * (`TOOL_LABELS`, apps/api/lib/tools/resilience.ts); the Mawsuah is the
 * encyclopedia of fiqh. A label is a function, so the row reads in the
 * interface's language at the moment it is drawn.
 */
export const SOURCE_CATALOGUE: readonly { key: string; label: () => string }[] = [
  { key: 'quran', label: () => t('answer:kindQuran') },
  { key: 'hadith', label: () => t('answer:kindHadith') },
  { key: 'mawsuah', label: () => t('answer:kindFiqh') },
  { key: 'tafsir encyclopedia', label: () => t('answer:kindTafsir') },
];

/**
 * Fold per-call trace entries into one state per source category:
 *  - `searching` while any of its calls is pending (a category searched again
 *    in a later round goes back to searching),
 *  - once all its calls have resolved, what they came to: `unavailable` if none
 *    of them could be made, `empty` if those that ran found nothing, else `done`.
 *    One refused or failed search never hides what the others found,
 *  - `idle` if it has not been searched.
 * All four known sources are always present, in catalogue order, so the row
 * never changes shape; a tool outside the catalogue is appended rather than
 * dropped. Nameless entries belong to no category.
 */
export function sourceProgress(entries: TraceEntry[]): SourceProgress[] {
  const categories = SOURCE_CATALOGUE.map(({ key, label }) => ({ key, label: label() }));
  for (const { tool } of entries) {
    if (tool === GENERIC_TOOL) continue;
    if (!categories.some((c) => c.key === tool)) {
      categories.push({ key: tool, label: titleCase(tool) });
    }
  }
  return categories.map(({ key, label }) => {
    const own = entries.filter((e) => e.tool === key);
    return { key, label, state: stateOf(own) };
  });
}

function stateOf(entries: TraceEntry[]): SourceState {
  if (entries.length === 0) return 'idle';
  if (entries.some((e) => e.pending)) return 'searching';
  const ran = entries.filter((e) => e.outcome !== 'unavailable');
  if (ran.length === 0) return 'unavailable';
  return ran.every((e) => e.outcome === 'empty') ? 'empty' : 'done';
}

function titleCase(label: string): string {
  return label.replace(/\b\w/g, (c) => c.toUpperCase());
}
