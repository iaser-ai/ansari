/**
 * The base64url decoding is done here, not with `atob`, which the native
 * JavaScript engine is not promised to have: without it every native Google
 * token would be dropped. The bytes are read one character each. That keeps
 * any ASCII claim (a nonce, an id) exact; a non-ASCII name elsewhere in
 * the payload is garbled but still valid JSON, and is never read.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function base64UrlToBinary(input: string): string | null {
  const text = input.replace(/=+$/, '');
  if (text.length % 4 === 1) return null;
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return out;
}

/** A text claim of a token's payload, NOT verified. Null when it cannot be read. */
export function stringClaim(token: string, name: string): string | null {
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const json = base64UrlToBinary(payload);
    if (json === null) return null;
    const claims = JSON.parse(json) as Record<string, unknown>;
    const claim = claims[name];
    return typeof claim === 'string' ? claim : null;
  } catch {
    return null;
  }
}

/**
 * The `nonce` claim of an ID token's payload, read WITHOUT verifying it.
 * The server verifies every token (S3). The client reads the claim only to
 * refuse a token that was not minted for this attempt: on the web, a
 * credential from an earlier initialisation; on iOS, a session the Google SDK
 * restored from an earlier sign-in. Null when it cannot be read.
 */
export function nonceClaim(token: string): string | null {
  return stringClaim(token, 'nonce');
}
