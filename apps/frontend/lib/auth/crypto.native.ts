/**
 * The sign-in nonce and Apple's SHA-256 on iOS and Android (#466, spec
 * section 3): from `expo-crypto`'s native implementation, always, and never
 * from `Math.random` or whatever Web Crypto globals the JavaScript engine
 * happens to carry.
 *
 * `expo-crypto` is loaded lazily, on the first sign-in attempt, not at
 * launch: JavaScript delivered over the air to a binary built without it then
 * ends the attempt as `unavailable` instead of crashing. Neither function
 * throws. Both are async here (loading is async); only native sign-in files
 * import this file, by name.
 */
// Not `./crypto`: on iOS and Android that resolves to this file.
import { NONCE_BYTES, toHex, type DigestResult, type NonceResult } from './crypto-shared';

export type { DigestResult, NonceResult } from './crypto-shared';

type ExpoCrypto = typeof import('expo-crypto');

async function loadExpoCrypto(): Promise<ExpoCrypto | null> {
  try {
    return await import('expo-crypto');
  } catch {
    return null;
  }
}

export async function generateNonce(): Promise<NonceResult> {
  try {
    const crypto = await loadExpoCrypto();
    if (!crypto || typeof crypto.getRandomValues !== 'function') return { kind: 'unavailable' };
    const bytes = new Uint8Array(NONCE_BYTES);
    crypto.getRandomValues(bytes);
    return { kind: 'nonce', nonce: toHex(bytes) };
  } catch {
    return { kind: 'unavailable' };
  }
}

/** The lower-case hex SHA-256 of `value`'s UTF-8 bytes. */
export async function sha256Hex(value: string): Promise<DigestResult> {
  try {
    const crypto = await loadExpoCrypto();
    if (!crypto) return { kind: 'unavailable' };
    const hex = await crypto.digestStringAsync(crypto.CryptoDigestAlgorithm.SHA256, value, {
      encoding: crypto.CryptoEncoding.HEX,
    });
    const lower = typeof hex === 'string' ? hex.toLowerCase() : '';
    return /^[0-9a-f]{64}$/.test(lower) ? { kind: 'digest', hex: lower } : { kind: 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}
