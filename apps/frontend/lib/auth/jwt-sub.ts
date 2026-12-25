import { stringClaim } from '@/lib/auth/providers/jwt';

/**
 * The account a JWT belongs to, read WITHOUT verifying it: apps/api verifies
 * every token. The app only compares two of its own tokens, which a refresh
 * renews but never gives another `sub`. Null when it cannot be read, and null
 * is never the same account as anything, another null included.
 */
export function jwtSub(token: string | null): string | null {
  return (token && stringClaim(token, 'sub')) || null;
}

/** Whether two tokens are readable and belong to one account. */
export function sameAccount(one: string | null, other: string | null): boolean {
  const account = one && jwtSub(one);
  return !!account && !!other && jwtSub(other) === account;
}
