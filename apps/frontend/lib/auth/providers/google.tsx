/**
 * Google where no platform file applies. iOS and Android resolve
 * `google.native.ts` and the web `google.web.tsx`, so in the app this is only
 * the type-checker's and the test runner's default; an attempt here is
 * `unavailable`.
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

/** Nothing is remembered here. */
export async function clearGoogleAccount(): Promise<void> {}
