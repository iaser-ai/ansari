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
 */
export function kalematResults<T>(body: unknown): T[] {
  const results = (body as { data?: { results?: unknown } | null } | null)?.data?.results;
  if (Array.isArray(results)) return results as T[];
  throw new ToolFetchError(
    'Kalemat API error: unexpected response shape (expected { data: { results: [...] } })',
    { errorClass: 'invalid_body' },
  );
}
