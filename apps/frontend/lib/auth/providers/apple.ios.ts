/**
 * Sign in with Apple on iPhone (#466, spec section 3): Apple's system sheet
 * through `expo-apple-authentication`. Carried over from PR #406's
 * `nativeApple.ts`, with the spec's section 7 changes:
 * - no test switch;
 * - one of the three results, and it never throws. A failed lazy import,
 *   `isAvailableAsync()` false, a failed nonce or hash, no `identityToken`,
 *   and any error that is not Apple's cancel code are all `unavailable`;
 * - a cancel is Apple's own code only (`ERR_REQUEST_CANCELED`, or `1001`,
 *   `ASAuthorizationError.canceled`), never matched text;
 * - the name, each part trimmed, a blank or over-100-character part dropped,
 *   and forwarded only when Apple returns it.
 * Apple is given the SHA-256 hex of the nonce and the server the raw nonce;
 * the server accepts either form (S3).
 *
 * The module is loaded lazily, on the first attempt: JavaScript delivered
 * over the air to a binary without it ends as `unavailable` and does not
 * crash at launch. The iOS build carries the capability only when
 * EXPO_PUBLIC_APPLE_SIGN_IN is `true` (app.config.ts), which is also the
 * only case in which the sheet offers this button.
 */
import { generateNonce, sha256Hex } from '../crypto.native';
import type { ProviderIds } from './config';
import { CANCELED, cleanName, UNAVAILABLE, type ProviderResult } from './types';

/** Apple's cancel: the module's error code, or ASAuthorizationError.canceled. */
export const APPLE_CANCEL_CODES: readonly unknown[] = ['ERR_REQUEST_CANCELED', 1001, '1001'];

type AppleAuthentication = typeof import('expo-apple-authentication');

/** Apple's module, loaded on first use; null when it cannot be (an older binary). */
export async function loadAppleAuthentication(): Promise<AppleAuthentication | null> {
  try {
    return await import('expo-apple-authentication');
  } catch {
    return null;
  }
}

function isAppleCancel(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return APPLE_CANCEL_CODES.includes((error as { code?: unknown }).code);
}

export function prepareAppleSignIn(): void {}

export async function startAppleSignIn(_ids: ProviderIds): Promise<ProviderResult> {
  try {
    const apple = await loadAppleAuthentication();
    if (!apple || !(await apple.isAvailableAsync())) return UNAVAILABLE;
    const nonce = await generateNonce();
    if (nonce.kind !== 'nonce') return UNAVAILABLE;
    const hashed = await sha256Hex(nonce.nonce);
    if (hashed.kind !== 'digest') return UNAVAILABLE;
    const credential = await apple.signInAsync({
      requestedScopes: [
        apple.AppleAuthenticationScope.FULL_NAME,
        apple.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashed.hex,
    });
    const token = credential?.identityToken;
    if (typeof token !== 'string' || !token) return UNAVAILABLE;
    const user = cleanName({
      firstName: credential.fullName?.givenName,
      lastName: credential.fullName?.familyName,
    });
    return { kind: 'token', token, nonce: nonce.nonce, ...(user ? { user } : {}) };
  } catch (error) {
    return isAppleCancel(error) ? CANCELED : UNAVAILABLE;
  }
}
