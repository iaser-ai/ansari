/**
 * The sign-in nonce on iOS and Android (#466). The spec draws these bytes and
 * Apple's SHA-256 from `expo-crypto`'s native implementation, always, and
 * never from `Math.random` or from whatever Web Crypto globals the JavaScript
 * engine happens to carry. `expo-crypto` arrives with native sign-in (plan
 * phase 6), which replaces these bodies. Until then a native attempt has no
 * nonce, so it ends as `unavailable` and nothing is posted.
 */
import type { DigestResult, NonceResult } from './crypto';

export type { DigestResult, NonceResult } from './crypto';
export { NONCE_BYTES, toHex } from './crypto';

export function generateNonce(): NonceResult {
  return { kind: 'unavailable' };
}

export async function sha256Hex(_value: string): Promise<DigestResult> {
  return { kind: 'unavailable' };
}
