import { config } from '../config';
import type { UsulSearchResult } from './types';
import { fetchJsonWithTimeout, ToolFetchError } from './resilience';

/**
 * Shared client for the Usul.ai search API. Usul keeps two indexes of its books:
 * a semantic one (`usulSearch`, used by SearchTafsir) and a keyword one
 * (`usulKeywordSearch`, used by SearchMawsuah). A book can be in one and not in
 * the other, whatever Usul's catalogue says of it (issue #623).
 *
 * Resilience is delegated to `fetchJsonWithTimeout` (Spec 43): a flat
 * per-attempt timeout (issue #54) plus one immediate retry on timeout only
 * (issue #72). Without a timeout a hung request could stall a chat
 * indefinitely. `usulSearch` THROWS on failure — a `ToolFetchError` carrying
 * status/errorClass/attempts — and the calling tools convert that into a
 * graceful degraded result.
 */

export interface UsulSearchOptions {
  /** Number of results to request (Usul `limit` param). Default 5. */
  limit?: number;
  /** Timeout in ms (AbortController). Default 10000 (issue #54). */
  timeoutMs?: number;
}

/**
 * Query the Usul.ai vector-search API with a flat per-attempt timeout (#54)
 * and one immediate retry on timeout only (#72).
 * Throws a `ToolFetchError` on any non-2xx status, network error, or timeout, and on an
 * answer with no results — callers keep their own graceful fallback for that case.
 *
 * @param baseUrl Fully-qualified `{USUL_BASE_URL}/{bookId}/{versionId}` endpoint.
 * @param query  Search query string.
 */
export async function usulSearch(
  baseUrl: string,
  query: string,
  options: UsulSearchOptions = {},
): Promise<UsulSearchResponse> {
  const { limit = 5, timeoutMs } = options;

  const url = new URL(baseUrl);
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('page', '1');
  url.searchParams.set('include_chapters', 'false');

  const data = await fetchUsul(url, timeoutMs);

  // A semantic search ranks every passage of the book by closeness, so a book that is in the
  // index always has a closest passage. No results therefore never means "nothing found": the
  // book is missing from the index. It read as a normal empty answer until issue #623.
  if (data.results.length === 0) {
    throw new ToolFetchError('Usul API error: the semantic index returned nothing for this book', {
      errorClass: 'empty_index',
    });
  }

  return data;
}

/**
 * Search one book in Usul.ai's keyword index: passages holding any of the query's words, best
 * match first. Usul requires EVERY word by default, which leaves the long queries a model writes
 * with no results, so the words are joined with `OR`.
 *
 * Unlike {@link usulSearch}, an empty answer can be a true one: the book holds none of the words
 * (a query in English finds nothing in an Arabic book).
 */
export async function usulKeywordSearch(
  bookId: string,
  versionId: string,
  query: string,
  options: UsulSearchOptions = {},
): Promise<UsulSearchResponse> {
  const { limit = 5, timeoutMs } = options;

  // The index reads the query as Lucene syntax. Only letters, marks and digits are sent, in lower
  // case, so nothing in the query can act as an operator.
  const words = query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  if (words.length === 0) return { results: [] };

  // The configured base is `…/v1/vector-search`; this route is its sibling.
  const url = new URL('content-search', config.tools.usul.baseUrl.replace(/\/+$/, ''));
  url.searchParams.set('q', [...new Set(words)].join(' OR '));
  url.searchParams.set('type', 'text');
  url.searchParams.set('books', `${bookId}:${versionId}`);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('page', '1');
  url.searchParams.set('include_chapters', 'false');

  return fetchUsul(url, timeoutMs);
}

type UsulResult = NonNullable<UsulSearchResult['results']>[number];

/**
 * The text of a result: the passage or, from a keyword search, which sends none, the parts of it
 * that matched. Empty when the result carries no words.
 */
function passageOf({ node, text }: UsulResult): string {
  const passage = node ? node.text : text;
  if (passage?.trim()) return passage;
  return (node?.highlights ?? [])
    .map((part) => part.replace(/<\/?em>/g, ''))
    .filter((part) => part.trim() !== '')
    .join('\n[…]\n');
}

/** An Usul answer whose `results` array has been checked to exist, each result with a passage. */
type UsulSearchResponse = UsulSearchResult & { results: UsulResult[] };

async function fetchUsul(url: URL, timeoutMs?: number): Promise<UsulSearchResponse> {
  const data = await fetchJsonWithTimeout<UsulSearchResult>(
    url.toString(),
    {
      headers: {
        Authorization: `Bearer ${config.tools.usul.apiToken}`,
        Accept: 'application/json',
      },
    },
    {
      timeoutMs,
      errorPrefix: 'Usul API error',
    },
  );

  // Validate the top-level shape (issue #2). A 200 whose body is not `{ results: [...] }`
  // (an error object, an array, a shape change) previously left `data.results` undefined, so
  // the calling tools silently returned "No results found" — invisible to the degraded counter
  // and Sentry. A genuine empty response is `{ results: [] }`; anything without a `results`
  // array is a malformed/failed response and must degrade loudly through the callers' catch.
  if (typeof data !== 'object' || data === null || !Array.isArray(data.results)) {
    throw new ToolFetchError('Usul API error: unexpected response shape (expected { results: [...] })', {
      errorClass: 'invalid_body',
    });
  }

  // A result without words is dropped: it would be an empty source to cite. When no result has
  // any, the answer is unusable, which is not the same as nothing found (issue #623).
  const results = data.results.flatMap((result) => {
    const text = passageOf(result);
    if (text === '') return [];
    return [result.node ? { ...result, node: { ...result.node, text } } : { ...result, text }];
  });
  if (results.length === 0 && data.results.length > 0) {
    throw new ToolFetchError('Usul API error: no result carries a passage', { errorClass: 'invalid_body' });
  }

  return { ...data, results };
}
