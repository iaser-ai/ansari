/**
 * Sign in with Apple on iOS and Android (#466). Android never offers Apple
 * (`offeredProviders`). The iPhone adapter arrives with native sign-in (plan
 * phase 6, `apple.ios.ts`); until then a native attempt is `unavailable`.
 * The web resolves `apple.web.ts` instead.
 */
import type { ProviderIds } from './config';
import { UNAVAILABLE, type ProviderResult } from './types';

export function prepareAppleSignIn(): void {}

export async function startAppleSignIn(_ids: ProviderIds): Promise<ProviderResult> {
  return UNAVAILABLE;
}
