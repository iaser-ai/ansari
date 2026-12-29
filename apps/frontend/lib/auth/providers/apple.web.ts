/**
 * Sign in with Apple on the web (#466, spec section 4): Apple JS in popup
 * mode, with the Services ID as the client id and a fresh nonce per attempt.
 *
 * - The script loads when the sheet opens (`prepareAppleSignIn`), from
 *   Apple's own origin, and never before.
 * - Apple JS accepts only registered https origins, so the sheet does not
 *   offer Apple on a plain-http page (`offeredProviders`).
 * - The one cancel is Apple JS's `popup_closed_by_user` error value. No
 *   error text is ever matched, and every other failure, a blocked popup
 *   included, is `unavailable`.
 * - Apple gets the raw nonce; the server accepts it exactly (S3).
 * - It never throws.
 */
import { generateNonce } from '../crypto';
import { APPLE_WEB_REDIRECT_PATH } from '../apple-web';
import { loadScript } from './load-script';
import type { ProviderIds } from './config';
import { CANCELED, cleanName, UNAVAILABLE, type ProviderResult } from './types';

export const APPLE_JS_URL =
  'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';

/** Apple JS's own value for a popup the person closed. */
export const APPLE_POPUP_CLOSED = 'popup_closed_by_user';

interface AppleSignInResponse {
  authorization?: { id_token?: unknown; code?: unknown };
  user?: { name?: { firstName?: unknown; lastName?: unknown } };
}

export interface AppleIdAuth {
  init(config: {
    clientId: string;
    /** Sign-in asks for name and email; the deletion code asks for nothing. */
    scope?: string;
    redirectURI: string;
    usePopup: boolean;
    /** Sign-in only: the deletion code's ID token is checked without one (S10). */
    nonce?: string;
  }): void;
  signIn(): Promise<AppleSignInResponse>;
}

export function appleAuth(): AppleIdAuth | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { AppleID?: { auth?: AppleIdAuth } }).AppleID?.auth;
}

export function isAppleCancel(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { error?: unknown }).error === APPLE_POPUP_CLOSED
  );
}

/**
 * Apple JS if it is loaded now; otherwise starts loading it and gives null.
 * A tap never waits for the script: Apple's popup must open inside the tap's
 * own user activation, and a load in between lets a popup blocker (Safari's
 * in particular) stop it. So a tap before the script is ready ends as
 * `unavailable`, and the next one works.
 */
export function readyAppleAuth(): AppleIdAuth | null {
  const auth = appleAuth();
  if (auth) return auth;
  prepareAppleSignIn();
  return null;
}

/** Starts loading Apple JS. Called when the sign-in sheet opens. */
export function prepareAppleSignIn(): void {
  loadScript(APPLE_JS_URL).catch(() => {
    // Reported when the person taps the button: the attempt is `unavailable`.
  });
}

export async function startAppleSignIn(ids: ProviderIds): Promise<ProviderResult> {
  try {
    const servicesId = ids.appleServicesId;
    if (!servicesId) return UNAVAILABLE;
    const nonce = generateNonce();
    if (nonce.kind !== 'nonce') return UNAVAILABLE;
    // Loaded at sheet open; a tap never waits for it (readyAppleAuth).
    const auth = readyAppleAuth();
    if (!auth) return UNAVAILABLE;
    auth.init({
      clientId: servicesId,
      scope: 'name email',
      redirectURI: `${window.location.origin}${APPLE_WEB_REDIRECT_PATH}`,
      usePopup: true,
      nonce: nonce.nonce,
    });
    const response = await auth.signIn();
    const token = response?.authorization?.id_token;
    if (typeof token !== 'string' || !token) return UNAVAILABLE;
    const user = cleanName(response.user?.name);
    return { kind: 'token', token, nonce: nonce.nonce, ...(user ? { user } : {}) };
  } catch (error) {
    return isAppleCancel(error) ? CANCELED : UNAVAILABLE;
  }
}
