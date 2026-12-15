/**
 * A fresh Apple authorization code for disconnecting Apple at deletion (S10,
 * spec section 5). Where there is no Apple sheet (Android, and any platform
 * without a file of its own), revocation is not offered, and the account is
 * deleted as today. iOS resolves `apple-code.ios.ts`; the web
 * `apple-code.web.ts`.
 */
import type { ProviderIds } from './providers/config';

export type AppleCodeResult =
  | { kind: 'code'; code: string }
  | { kind: 'canceled' }
  | { kind: 'unavailable' }
  | { kind: 'not-offered' };

/** The `client` the revoke request names for this platform, or null. */
export const APPLE_REVOKE_CLIENT: 'ios' | 'web' | null = null;

/** Nothing to load ahead here. */
export function prepareAppleCode(): void {}

export function appleCodeOffered(_ids: ProviderIds): boolean {
  return false;
}

export async function requestAppleCode(_ids: ProviderIds): Promise<AppleCodeResult> {
  return { kind: 'not-offered' };
}
