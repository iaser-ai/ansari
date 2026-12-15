/**
 * A fresh Apple authorization code on iPhone (S10, spec section 3): Apple's
 * sheet through `expo-apple-authentication`, `signInAsync` with no scopes.
 * Offered only when this build has Sign in with Apple (EXPO_PUBLIC_APPLE_SIGN_IN,
 * which also decides the capability); otherwise the account is deleted as
 * today. A cancel is Apple's own code only. It never throws, and the module
 * is loaded lazily, as for sign-in.
 */
import type { AppleCodeResult } from './apple-code';
import { APPLE_CANCEL_CODES, loadAppleAuthentication } from './providers/apple.ios';
import type { ProviderIds } from './providers/config';

export type { AppleCodeResult } from './apple-code';

export const APPLE_REVOKE_CLIENT: 'ios' | 'web' | null = 'ios';

/** Nothing to load ahead: the native module is loaded on the tap. */
export function prepareAppleCode(): void {}

export function appleCodeOffered(ids: ProviderIds): boolean {
  return ids.appleSignIn;
}

export async function requestAppleCode(ids: ProviderIds): Promise<AppleCodeResult> {
  if (!appleCodeOffered(ids)) return { kind: 'not-offered' };
  try {
    const apple = await loadAppleAuthentication();
    if (!apple || !(await apple.isAvailableAsync())) return { kind: 'unavailable' };
    const credential = await apple.signInAsync({ requestedScopes: [] });
    const code = credential?.authorizationCode;
    if (typeof code !== 'string' || !code) return { kind: 'unavailable' };
    return { kind: 'code', code };
  } catch (error) {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    return APPLE_CANCEL_CODES.includes(code) ? { kind: 'canceled' } : { kind: 'unavailable' };
  }
}
