import { ToolFetchError } from './resilience';

/** Version 2 of Kalimat's search, which both Kalimat tools call (issue #634). */
export const KALEMAT_SEARCH_URL = 'https://api.kalimat.dev/api/v2/search';

/**
 * The items of a Kalimat version 2 search 200 body: `{ data: { results: [...] }, meta }`.
 *
 * Any other body (an error object, `results` that is not an array, null, or either of version
 * 1's shapes, a bare array and `{ results: [...] }`) must NOT be waved through as "No results
 * found": that would tell the model the source had nothing to say, invisibly to the degraded
 * counter and Sentry (issue #2). It fails loudly as `invalid_body` through the tools' existing
 * degraded path instead. Version 1's shapes are refused because its items name their fields
 * differently, so reading them here would give documents with the text missing.
 *
 * The items are returned unchecked: a tool reads their fields only after {@link soundItems}.
 */
export function kalematResults(body: unknown): unknown[] {
  const results = (body as { data?: { results?: unknown } | null } | null)?.data?.results;
  if (Array.isArray(results)) return results;
  throw new ToolFetchError(
    'Kalemat API error: unexpected response shape (expected { data: { results: [...] } })',
    { errorClass: 'invalid_body' },
  );
}

/** The fields of one result item, or none when the item is not an object. */
export function itemFields(item: unknown): Record<string, unknown> {
  return typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {};
}

/** True for a string with something other than white space in it. */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The items that have every field the tool needs, and how many did not (issue #386). An item
 * with a field missing or renamed would otherwise be served as a source titled `undefined` or
 * with its text missing. The caller reports `dropped`; a call where no item is sound throws
 * `invalid_body`, because "no results" would be untrue.
 */
export function soundItems<T>(
  items: unknown[],
  isSound: (item: unknown) => item is T,
): { sound: T[]; dropped: number } {
  const sound = items.filter(isSound);
  const dropped = items.length - sound.length;
  if (dropped > 0 && sound.length === 0) {
    throw new ToolFetchError('Kalemat API error: no result item has the required fields', {
      errorClass: 'invalid_body',
      droppedItems: dropped,
    });
  }
  return { sound, dropped };
}
