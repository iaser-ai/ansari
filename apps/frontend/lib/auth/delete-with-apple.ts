/**
 * Account deletion with Apple (#466, S10, spec section 5). When the caller's
 * own account has an Apple identity and this platform has an Apple sheet,
 * the order is:
 * 1. ask Apple for a fresh authorization code;
 * 2. `POST {auth}/api/account/apple/revoke`;
 * 3. the existing, unchanged deletion (`deleteAccount`, which sends
 *    `DELETE /api/v2/users/me`).
 *
 * Every answer has a rule, decided here from the status and `code` alone:
 *
 * | Apple / revoke answer                    | What happens                                    |
 * |------------------------------------------|-------------------------------------------------|
 * | the person cancels Apple's sheet         | nothing is revoked or deleted                   |
 * | Apple's sheet fails (`unavailable`)      | choose: try again, or delete without disconnecting |
 * | 204 (only)                               | delete                                          |
 * | 400 (web origin, or iOS)                 | delete as today                                 |
 * | 401                                      | the session-ended path; nothing deleted         |
 * | 404 (revocation turned off)              | delete as today                                 |
 * | 409 APPLE_ID_MISMATCH                    | nothing deleted; choose: try again, or delete without disconnecting |
 * | 429                                      | the same choice; no "try again" past 60 s of X-Retry-After |
 * | 502, another 5xx, any other status, none | delete anyway (apps/auth raises its alert)      |
 *
 * `apple_linked` false, or unreadable, or no Apple sheet on this platform
 * (Android, a plain-http page): deletion exactly as today. A deletion is
 * never held hostage to a provider outage.
 */
import type { AppleLinked, AppleRevokeAnswer } from './api';
import type { AppleCodeResult } from './apple-code';
import { AccountSessionEndedError } from './errors';

/** apps/auth's code for a code from another Apple ID (S10). */
export const APPLE_ID_MISMATCH = 'APPLE_ID_MISMATCH';

/** The longest X-Retry-After for which "try again" is still offered. */
export const RETRY_OFFER_MAX_SECONDS = 60;

export type ChoiceReason = 'mismatch' | 'unavailable' | 'rate-limited';

export type DeleteWithAppleResult =
  | { kind: 'deleted' }
  | { kind: 'canceled' }
  | { kind: 'choose'; reason: ChoiceReason; canRetry: boolean };

export interface DeleteWithAppleDeps {
  /** `apple_linked`, read when the delete screen opened. */
  appleLinked: AppleLinked;
  /** The `client` this platform names, or null where there is no Apple sheet. */
  client: 'ios' | 'web' | null;
  requestCode(): Promise<AppleCodeResult>;
  /** A fresh apps/auth JWT; throws the deletion's own errors when none can be had. */
  freshJwt(): Promise<string>;
  revoke(jwt: string, code: string, client: 'ios' | 'web'): Promise<AppleRevokeAnswer>;
  /** The unchanged deletion; its errors are the caller's, as today. */
  deleteAccount(): Promise<void>;
  /** Checks the session after a 401, so a dead one ends locally, as today. */
  checkSession(): Promise<void>;
  /** Apple was disconnected: a retry of a failed delete needs no new code. */
  onRevoked(): void;
}

export interface DeleteWithAppleOptions {
  /** The person chose to delete without disconnecting from Apple, or Apple is already disconnected. */
  skipApple?: boolean;
}

async function deleted(deps: DeleteWithAppleDeps): Promise<DeleteWithAppleResult> {
  await deps.deleteAccount();
  return { kind: 'deleted' };
}

export async function deleteWithApple(
  deps: DeleteWithAppleDeps,
  options: DeleteWithAppleOptions = {},
): Promise<DeleteWithAppleResult> {
  const client = deps.client;
  if (options.skipApple || deps.appleLinked !== 'linked' || client === null) return deleted(deps);

  const apple = await deps.requestCode();
  switch (apple.kind) {
    case 'canceled':
      return { kind: 'canceled' };
    case 'unavailable':
      return { kind: 'choose', reason: 'unavailable', canRetry: true };
    case 'not-offered':
      return deleted(deps);
    case 'code':
      break;
  }

  const answer = await deps.revoke(await deps.freshJwt(), apple.code, client);
  if (answer.kind === 'revoked') {
    deps.onRevoked();
    return deleted(deps);
  }
  if (answer.kind === 'no-answer') return deleted(deps);

  switch (answer.status) {
    case 400:
    case 404:
      return deleted(deps);
    case 401:
      // Ends a dead session locally, as today; its own failure changes nothing here.
      await deps.checkSession().catch(() => {});
      throw new AccountSessionEndedError();
    case 409:
      // Only Apple's mismatch stops the deletion. Any other 409 is a status
      // with no rule of its own, and deletes.
      if (answer.code === APPLE_ID_MISMATCH) return { kind: 'choose', reason: 'mismatch', canRetry: true };
      return deleted(deps);
    case 429:
      return {
        kind: 'choose',
        reason: 'rate-limited',
        canRetry:
          answer.retryAfterSeconds === undefined || answer.retryAfterSeconds <= RETRY_OFFER_MAX_SECONDS,
      };
    default:
      // 502, another 5xx, or a status with no rule of its own.
      return deleted(deps);
  }
}
