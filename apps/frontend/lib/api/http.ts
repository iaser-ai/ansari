import { customFetch, ApiError, type CustomFetchOptions } from '@/vendor/api-client-react/custom-fetch';
import { accessTokenNow, handleUnauthorized } from '@/lib/api/auth-bridge';
import { AnotherHolderError } from '@/lib/auth/errors';
import { sameAccount, type Holder } from '@/lib/auth/jwt-sub';

/**
 * JSON transport for the adapter. Wraps the vendored `customFetch` (which
 * prepends the base URL) with the bearer token and one-shot refresh-on-401
 * recovery:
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
 * The token is read once and passed on by value, null included, so nothing that
 * happens before the request goes changes whose it is (#535). The retry carries
 * the token that was checked. A request made for somebody names them (`holder`):
 * with anybody else held, or nobody, it is not sent and this throws.
 *
 * A caller that has aborted gets neither the refresh nor the retry. So a 401 on an
 * aborted request does not lead to the sign-out either; the next request that is
 * not aborted does.
 *
 * Any other error (including a ZodError thrown by a caller's `.parse()`)
 * propagates unchanged so react-query surfaces it as an error state.
 */
export async function apiFetch<T>(
  input: string,
  { holder, ...options }: Omit<CustomFetchOptions, 'token'> & { holder?: Holder } = {},
): Promise<T> {
  // A session whose JWT was lost has one minted first (#535). With nobody signed in
  // there is none, and whoever signs in during that wait is not taken for them.
  const sent = accessTokenNow() ?? (await handleUnauthorized());
  if (holder && !holder.is(sent)) throw new AnotherHolderError();
  try {
    return await customFetch<T>(input, { ...options, token: sent });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && !options.signal?.aborted) {
      const refreshed = await handleUnauthorized();
      // Whoever is held NOW is checked too: after a log-out nobody is, and
      // nothing is sent for them any more.
      const same = sameAccount(sent, refreshed) && sameAccount(sent, accessTokenNow());
      if (same && !options.signal?.aborted) {
        return await customFetch<T>(input, { ...options, token: refreshed });
      }
    }
    throw error;
  }
}
