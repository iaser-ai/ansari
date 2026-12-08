/**
 * Sign in with Apple where no Apple sheet exists: Android, which never offers
 * the button (`offeredProviders`), and any platform without a file of its
 * own. An attempt here is `unavailable`. iOS resolves `apple.ios.ts` and the
 * web `apple.web.ts`.
 */
import type { ProviderIds } from './config';
import { UNAVAILABLE, type ProviderResult } from './types';

export function prepareAppleSignIn(): void {}

export async function startAppleSignIn(_ids: ProviderIds): Promise<ProviderResult> {
  return UNAVAILABLE;
}
