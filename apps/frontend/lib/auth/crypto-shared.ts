/**
 * What the platform nonce helpers share (#466). A file of its own, with no
 * platform variants: on iOS and Android `./crypto` resolves to
 * `crypto.native.ts` itself, so the native file cannot import these from there.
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
