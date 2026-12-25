import { customFetch, ApiError } from '@/vendor/api-client-react/custom-fetch';
import { accessTokenNow, handleUnauthorized } from '@/lib/api/auth-bridge';
import { sameAccount } from '@/lib/auth/jwt-sub';

/**
 * JSON transport for the adapter. Wraps the vendored `customFetch` (which
 * prepends the base URL and attaches the bearer token) with one-shot
 * refresh-on-401 recovery:
 *
 *   1. Make the request.
 *   2. On HTTP 401, ask the auth session to refresh (single-flight, owned by the
 *      AuthProvider). If it yields a fresh token for the account the request was
 *      sent from, retry the request exactly once.
 *   3. If refresh fails (session gone) or the retry still 401s, rethrow — the
 *      AuthProvider has already signed the user out.
 *
 * Only for that account: somebody else may have signed in while the request was
 * in the air, and a retry would do its work, a question included, as them (#484).
 * Then, and when either token cannot be read, the 401 is thrown as it came.
 *
 * A caller that has aborted gets neither the refresh nor the retry. The token is
 * read when a request is sent, so a retry for someone who has since logged out
 * would carry the NEXT account's token (#484). So a 401 on an aborted request does
 * not lead to the sign-out either; the next request that is not aborted does.
 *
 * Any other error (including a ZodError thrown by a caller's `.parse()`)
 * propagates unchanged so react-query surfaces it as an error state.
 */
export async function apiFetch<T>(
  input: string,
  options?: Parameters<typeof customFetch>[1],
): Promise<T> {
  // A session whose JWT was lost has one minted first (#535); nobody signed in has none.
  if (accessTokenNow() === null) await handleUnauthorized();
  // `customFetch` takes its token before it first waits, so this is the one it sends.
  const sent = accessTokenNow();
  try {
    return await customFetch<T>(input, options);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && !options?.signal?.aborted) {
      const refreshed = await handleUnauthorized();
      // customFetch re-invokes the token getter, so a plain retry carries the
      // token held NOW: that one is checked too, not only the refreshed one.
      const same = sameAccount(sent, refreshed) && sameAccount(sent, accessTokenNow());
      if (same && !options?.signal?.aborted) {
        return await customFetch<T>(input, options);
      }
    }
    throw error;
  }
}
