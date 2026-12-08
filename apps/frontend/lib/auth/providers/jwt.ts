/**
 * The `nonce` claim of an ID token's payload, read WITHOUT verifying it.
 * The server verifies every token (S3). The client reads the claim only to
 * refuse a token that was not minted for this attempt: on the web, a
 * credential from an earlier initialisation; on iOS, a session the Google SDK
 * restored from an earlier sign-in. Null when it cannot be read.
 */
export function nonceClaim(token: string): string | null {
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const claims = JSON.parse(atob(padded)) as { nonce?: unknown };
    return typeof claims.nonce === 'string' ? claims.nonce : null;
  } catch {
    return null;
  }
}
