/**
 * The sign-in nonce and its SHA-256, on the web (#466; carried over from
 * PR #406 with the spec's section 7 changes). The browser's Web Crypto is
 * the only source here. iOS and Android resolve `crypto.native.ts` instead,
 * so this file never runs on Hermes, whatever globals it may have.
 *
 * Neither function throws and neither uses `Math.random`: with no usable
 * generator or digest, the caller gets `unavailable`, and the sign-in
 * attempt ends there. The app never signs in without a nonce.
 */

export type NonceResult = { kind: 'nonce'; nonce: string } | { kind: 'unavailable' };
export type DigestResult = { kind: 'digest'; hex: string } | { kind: 'unavailable' };

/** 32 bytes: 64 hex characters, inside the server's 32 to 128 (S2). */
export const NONCE_BYTES = 32;

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** A fresh nonce for one sign-in attempt, from the browser's generator. */
export function generateNonce(): NonceResult {
  try {
    const source = globalThis.crypto;
    if (typeof source?.getRandomValues !== 'function') return { kind: 'unavailable' };
    const bytes = new Uint8Array(NONCE_BYTES);
    source.getRandomValues(bytes);
    return { kind: 'nonce', nonce: toHex(bytes) };
  } catch {
    return { kind: 'unavailable' };
  }
}

/** The lower-case hex SHA-256 of `value`'s UTF-8 bytes. */
export async function sha256Hex(value: string): Promise<DigestResult> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (typeof subtle?.digest !== 'function') return { kind: 'unavailable' };
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(value));
    return { kind: 'digest', hex: toHex(new Uint8Array(digest)) };
  } catch {
    return { kind: 'unavailable' };
  }
}
