import { apiFetch } from '@/lib/api/http';
import { createdShareSchema } from '@/lib/api/wire-schemas';

/**
 * Creating a link to a conversation (`POST /api/v2/threads/{id}/share`, #319):
 * a frozen, public copy of the thread as it stands. The owner's request, so
 * it carries their bearer. Reading a link is `lib/api/share`, which never does.
 */

/** Long enough for a slow connection; past it the reader is told rather than left waiting. */
export const CREATE_SHARE_TIMEOUT_MS = 30_000;

type FetchLike = (path: string, init: RequestInit) => Promise<unknown>;

/** The full link. Throws rather than return one that would not open. */
export async function createShareLink(
  threadId: string,
  fetchImpl: FetchLike = (path, init) => apiFetch<unknown>(path, init),
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CREATE_SHARE_TIMEOUT_MS);
  try {
    const raw = await fetchImpl(`/api/v2/threads/${encodeURIComponent(threadId)}/share`, {
      method: 'POST',
      signal: controller.signal,
    });
    return createdShareSchema.parse(raw).share_url;
  } finally {
    clearTimeout(timer);
  }
}
