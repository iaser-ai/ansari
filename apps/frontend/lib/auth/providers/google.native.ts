/**
 * Google on iOS and Android (#466, spec section 3): the system sheet through
 * `react-native-nitro-google-signin` (Credential Manager on Android, the
 * Google Sign-In SDK on iOS).
 *
 * - Configured before every attempt with the web client id, the iOS client
 *   id (iOS only) and a fresh nonce: this library takes the nonce at
 *   configure time.
 * - On iOS the sheet is never started without an iOS client id. The binary's
 *   URL scheme comes from the same trimmed variable (app.config.ts), and
 *   without the scheme the SDK raises an exception JavaScript cannot catch.
 * - On Android, Play Services are checked first.
 * - The cascade: `signIn()`, then `createAccount()`, then
 *   `presentExplicitSignIn()`. A token is used only if its `nonce` claim is
 *   this attempt's. On iOS a restored session returns an older token, which
 *   moves the cascade on and is never sent.
 * - A cancel is the library's `cancelled` response or its `SIGN_IN_CANCELLED`
 *   code, never matched text. Anything else before a token is `unavailable`.
 * - The module is loaded lazily, on the first attempt, so an older binary
 *   without it ends as `unavailable` and does not crash at launch.
 * - It never throws.
 */
import { Platform } from 'react-native';

import { generateNonce } from '../crypto.native';
import type { ProviderIds } from './config';
import { nonceClaim } from './jwt';
import { CANCELED, UNAVAILABLE, type GoogleSignIn, type ProviderResult } from './types';

type GoogleModule = typeof import('react-native-nitro-google-signin');

/** The cascade, in order (spec section 3). */
export const CASCADE = ['signIn', 'createAccount', 'presentExplicitSignIn'] as const;

async function loadGoogle(): Promise<GoogleModule | null> {
  try {
    return await import('react-native-nitro-google-signin');
  } catch {
    return null;
  }
}

function isCancelCode(google: GoogleModule, error: unknown): boolean {
  // Read defensively: a library whose shape changed must not make this throw,
  // and must not turn a missing code into a match.
  const cancel = (google as { statusCodes?: { SIGN_IN_CANCELLED?: unknown } } | null)?.statusCodes
    ?.SIGN_IN_CANCELLED;
  return (
    typeof cancel === 'string' &&
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === cancel
  );
}

/**
 * A sign-out's clearing of Google's remembered account, while it runs. The
 * next attempt waits for it, so a quick sign-out then sign-in cannot reuse
 * the account being forgotten, or have the clearing land mid-attempt. The
 * wait is bounded: an SDK that never answers does not block sign-in.
 */
let clearing: Promise<void> | null = null;
export const CLEAR_WAIT_MS = 3000;

async function afterClearing(): Promise<void> {
  const pending = clearing;
  if (!pending) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    pending,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLEAR_WAIT_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
}

async function startGoogleSignIn(ids: ProviderIds): Promise<ProviderResult> {
  const webClientId = ids.googleWebClientId;
  const ios = Platform.OS === 'ios';
  if (!webClientId) return UNAVAILABLE;
  if (ios && !ids.googleIosClientId) return UNAVAILABLE;
  await afterClearing();
  const google = await loadGoogle();
  if (!google) return UNAVAILABLE;
  try {
    const nonce = await generateNonce();
    if (nonce.kind !== 'nonce') return UNAVAILABLE;
    const client = google.GoogleOneTapSignIn;
    client.configure({
      webClientId,
      ...(ios ? { iosClientId: ids.googleIosClientId } : {}),
      nonce: nonce.nonce,
    });
    // No Google resolution dialog: a missing or outdated Play Services ends
    // as `unavailable`, with the app's own fixed line (spec section 3).
    if (Platform.OS === 'android') await client.checkPlayServices(false);
    for (const step of CASCADE) {
      const response = await client[step]();
      if (google.isCancelledResponse(response)) return CANCELED;
      if (!google.isSuccessResponse(response)) continue;
      const token = response.data.idToken;
      // A token minted for another nonce (a restored session) moves the
      // cascade on and is never sent.
      if (typeof token === 'string' && token && nonceClaim(token) === nonce.nonce) {
        return { kind: 'token', token, nonce: nonce.nonce };
      }
    }
    return UNAVAILABLE;
  } catch (error) {
    return isCancelCode(google, error) ? CANCELED : UNAVAILABLE;
  }
}

export const googleSignIn: GoogleSignIn = { kind: 'promise', start: startGoogleSignIn };

/**
 * Forgets Google's remembered account, so the next tap shows the account
 * chooser. Called on sign-out; it never throws and never waits on the server.
 */
export function clearGoogleAccount(): Promise<void> {
  const run = (async () => {
    try {
      const google = await loadGoogle();
      await google?.GoogleOneTapSignIn.signOut();
    } catch {
      // Nothing to report: the next sign-in still works, with the chooser or without.
    }
  })();
  const tracked = run.finally(() => {
    if (clearing === tracked) clearing = null;
  });
  clearing = tracked;
  return tracked;
}
