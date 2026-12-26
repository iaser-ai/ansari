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

/** The identical token, readable or not, or the same readable account. */
export function sameHolder(one: string | null, other: string | null): boolean {
  return (one !== null && one === other) || sameAccount(one, other);
}

/**
 * Who was signed in when a person acted (#535). A request made for them names
 * them with this, and is not sent once somebody else is held. It can only
 * compare: the token stays inside, so it is in no query key and no mutation.
 */
export interface Holder {
  is: (token: string | null) => boolean;
}

/** With no token it is nobody, which matches no token at all. */
export const holderOf = (token: string | null): Holder => ({ is: (now) => sameHolder(token, now) });
