/**
 * Google on iOS and Android (#466). The system sheet arrives with native
 * sign-in (plan phase 6, `google.native.ts`); until then a native attempt is
 * `unavailable`. The web resolves `google.web.tsx` instead.
 *
 * This file is `.tsx` on purpose: Metro tries `google.web.ts`, then
 * `google.ts`, before `google.web.tsx`, so a `google.ts` here would win on
 * the web and drop Google's button from the web bundle
 * (tests/bundle-providers.test.ts).
 */
import { UNAVAILABLE, type GoogleSignIn } from './types';

export const googleSignIn: GoogleSignIn = {
  kind: 'promise',
  start: async () => UNAVAILABLE,
};

/** Nothing is remembered until native sign-in lands (`google.native.ts`). */
export async function clearGoogleAccount(): Promise<void> {}
