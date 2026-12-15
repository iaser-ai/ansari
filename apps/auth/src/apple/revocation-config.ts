// Disconnecting Apple at account deletion (#466, S10): is revocation on, and
// with what? Read once, at boot.
//
// - None of APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY present: off, silently
//   (self-hosting, local development).
// - Some present (a blank value included), any of them invalid, or Apple sign-in itself not configured: off,
//   with ONE warning that names the variables at fault and nothing else: never
//   a value, a fragment of one, or a parser's message (which can quote its
//   input). A bad key never fails boot.
// - The key: trimmed, a literal `\n` turned into a newline (dashboards keep
//   either form), a PKCS#8 PEM (`BEGIN PRIVATE KEY`) that Node reads as an EC
//   key on P-256, then one throwaway ES256 signature made and verified with it.
//   The KeyObject is kept in memory; the PEM and the key are never logged.
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

import type { AuthEnv } from '@ansari/auth';

export type AppleRevocation = {
  teamId: string;
  keyId: string;
  privateKey: KeyObject;
  /** iOS bundle ids; the first is the client id for `client: "ios"`. */
  bundleIds: readonly string[];
  /** The Services ID, the client id for `client: "web"`. */
  servicesId: string | undefined;
};

type RevocationEnv = Pick<
  AuthEnv,
  'APPLE_TEAM_ID' | 'APPLE_KEY_ID' | 'APPLE_PRIVATE_KEY' | 'APPLE_CLIENT_ID' | 'APPLE_APP_BUNDLE_IDENTIFIER'
>;

/** Apple's team and key ids: 10 upper-case letters or digits. */
const APPLE_ID = /^[A-Z0-9]{10}$/;

export const REVOCATION_WARNING_PREFIX = '[apple] revocation is off; check:';
/**
 * Revocation from the iPhone uses the FIRST bundle id only (Apple's token
 * endpoint takes the client id the code was issued to, and the request does
 * not say which app it came from). Sign-in accepts every listed id, so a second
 * id would make that app's revokes fail (502) and its deletions go ahead
 * without disconnecting Apple. Said once at boot, naming only the variable.
 */
export const REVOCATION_FIRST_BUNDLE_WARNING =
  '[apple] revocation from iOS uses only the first id in APPLE_APP_BUNDLE_IDENTIFIER; deleting from any other listed app will not disconnect Apple';

function readKey(raw: string): KeyObject | null {
  const pem = raw.trim().replace(/\\n/g, '\n');
  if (!pem.includes('-----BEGIN PRIVATE KEY-----')) return null;
  try {
    const key = createPrivateKey({ key: pem, format: 'pem' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    // The self-test: an ES256 signature (IEEE P1363, as JWS uses) made and verified.
    const probe = Buffer.from('ansari apple revocation self-test');
    const signature = sign('sha256', probe, { key, dsaEncoding: 'ieee-p1363' });
    const ok = verify('sha256', probe, { key: createPublicKey(key), dsaEncoding: 'ieee-p1363' }, signature);
    return ok ? key : null;
  } catch {
    return null;
  }
}

export function resolveAppleRevocation(
  env: RevocationEnv,
  warn: (message: string) => void = (message) => console.warn(message)
): AppleRevocation | null {
  // Set means present in the environment, even blank: a blank value is a
  // value at fault, never "unset", so it warns.
  if (env.APPLE_TEAM_ID === undefined && env.APPLE_KEY_ID === undefined && env.APPLE_PRIVATE_KEY === undefined) return null;
  const teamId = env.APPLE_TEAM_ID?.trim() || undefined;
  const keyId = env.APPLE_KEY_ID?.trim() || undefined;
  const rawKey = env.APPLE_PRIVATE_KEY?.trim() || undefined;

  const atFault: string[] = [];
  if (!teamId || !APPLE_ID.test(teamId)) atFault.push('APPLE_TEAM_ID');
  if (!keyId || !APPLE_ID.test(keyId)) atFault.push('APPLE_KEY_ID');
  const privateKey = rawKey ? readKey(rawKey) : null;
  if (!privateKey) atFault.push('APPLE_PRIVATE_KEY');
  const signInConfigured = !!env.APPLE_CLIENT_ID || env.APPLE_APP_BUNDLE_IDENTIFIER.length > 0;
  if (!signInConfigured) atFault.push('APPLE_CLIENT_ID or APPLE_APP_BUNDLE_IDENTIFIER');

  if (atFault.length > 0 || !teamId || !keyId || !privateKey) {
    warn(`${REVOCATION_WARNING_PREFIX} ${atFault.join(', ')}`);
    return null;
  }
  if (env.APPLE_APP_BUNDLE_IDENTIFIER.length > 1) warn(REVOCATION_FIRST_BUNDLE_WARNING);
  return {
    teamId,
    keyId,
    privateKey,
    bundleIds: env.APPLE_APP_BUNDLE_IDENTIFIER,
    servicesId: env.APPLE_CLIENT_ID,
  };
}
