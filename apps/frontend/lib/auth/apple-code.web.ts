/**
 * A fresh Apple authorization code on the web (S10): the same Apple JS popup
 * as sign-in, with the Services ID, and `redirectURI` = this page's origin +
 * `/auth/apple`. apps/auth sends the same URI when it exchanges the code, and
 * the request's Origin must be one of its CORS origins. No scope is asked
 * for, and no nonce (apps/auth checks the code's ID token without one). On a plain-http page, or with no Services ID, Apple JS cannot run, so
 * revocation is not offered and the account is deleted as today.
 * It never throws.
 */
import { APPLE_WEB_REDIRECT_PATH } from './apple-web';
import { isAppleCancel, prepareAppleSignIn, readyAppleAuth } from './providers/apple.web';
import type { ProviderIds } from './providers/config';

export type { AppleCodeResult } from './apple-code';
import type { AppleCodeResult } from './apple-code';

export const APPLE_REVOKE_CLIENT: 'ios' | 'web' | null = 'web';

/**
 * Loads Apple JS ahead of the tap. The delete page calls this once it knows
 * the account is Apple-linked, so the popup opens inside the tap's own user
 * activation. Loaded inside the tap instead, Safari in particular may block
 * it, and the attempt would end as `unavailable`.
 */
export function prepareAppleCode(): void {
  prepareAppleSignIn();
}

export function appleCodeOffered(ids: ProviderIds): boolean {
  return (
    ids.appleServicesId !== null &&
    typeof window !== 'undefined' &&
    window.location?.protocol === 'https:'
  );
}

export async function requestAppleCode(ids: ProviderIds): Promise<AppleCodeResult> {
  if (!appleCodeOffered(ids) || !ids.appleServicesId) return { kind: 'not-offered' };
  try {
    // Prepared when the page learned the account is linked; a tap never
    // waits for the script (readyAppleAuth), so the popup is not blocked.
    const auth = readyAppleAuth();
    if (!auth) return { kind: 'unavailable' };
    auth.init({
      clientId: ids.appleServicesId,
      redirectURI: `${window.location.origin}${APPLE_WEB_REDIRECT_PATH}`,
      usePopup: true,
    });
    const response = await auth.signIn();
    const code = response?.authorization?.code;
    if (typeof code !== 'string' || !code) return { kind: 'unavailable' };
    return { kind: 'code', code };
  } catch (error) {
    return isAppleCancel(error) ? { kind: 'canceled' } : { kind: 'unavailable' };
  }
}
