// The profile step for Google and Apple (#466, spec sections 1 and 2): the
// provider's `getUserInfo` override. better-auth calls it right after the
// verifier accepted the token (better-auth 1.7.29 api/routes/sign-in.mjs:161,
// :171), with `{ idToken, user }`, where `user` is the request's
// `idToken.user` (Apple's first-authorization name).
//
// It reads only claims the verifier itself verified, handed over through
// VerifiedTokens: a token string the verifier did not accept yields null
// (401), so no path can reach this step with a decoded, unverified token.
//
// In order:
// 1. a reserved address is refused with the exact error better-auth gives an
//    email that already has an account (sign-in.mjs:210-213), before any
//    account lookup, so no answer tells a caller which addresses are reserved;
// 2. no email, or one the provider does not vouch for, is refused (401);
// 3. the names: Google's given_name and family_name, or Apple's forwarded
//    firstName and lastName, trimmed and never split;
// 4. no picture is stored;
// 5. `name` is the two names joined, or `User`, never the email's local part;
// 6. the email is lower-cased.
//
// `data` is the verified claims: better-auth takes the account id from
// `data.sub` (`accountSubject`, core social-providers/google.mjs:57,
// apple.mjs:15).
import { APIError } from 'better-auth';

import { isReservedAddress, normalizeEmail } from '../reserved';
import type { VerifiedClaims } from './verify';

/** How long verified claims wait for the profile step before they are dropped. */
export const VERIFIED_CLAIMS_TTL_MS = 60_000;

/** Runs `fn` after `ms` without keeping the process alive. */
export type Scheduler = (fn: () => void, ms: number) => void;
const unrefTimeout: Scheduler = (fn, ms) => {
  setTimeout(fn, ms).unref();
};

/**
 * The verifier's verified claims, held for the profile step of the same
 * request and taken exactly once per verification. Keyed by the token string;
 * each verification is its own hand-over with its own expiry, so two
 * concurrent requests with one token each find theirs, and a later
 * verification never extends an earlier, orphaned one. Each put schedules a
 * prune, so an entry no profile step takes leaves memory within
 * VERIFIED_CLAIMS_TTL_MS even when no other request arrives.
 */
export class VerifiedTokens {
  /** Per token: the claims, and one put time per hand-over not yet taken, oldest first. */
  private readonly entries = new Map<string, { claims: VerifiedClaims; puts: number[] }>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly schedule: Scheduler = unrefTimeout
  ) {}

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      entry.puts = entry.puts.filter((at) => now - at < VERIFIED_CLAIMS_TTL_MS);
      if (entry.puts.length === 0) this.entries.delete(key);
    }
  }

  put(token: string, claims: VerifiedClaims): void {
    this.prune();
    const entry = this.entries.get(token);
    if (entry) entry.puts.push(this.now());
    else this.entries.set(token, { claims, puts: [this.now()] });
    this.schedule(() => this.prune(), VERIFIED_CLAIMS_TTL_MS);
  }

  take(token: string | undefined): VerifiedClaims | null {
    this.prune();
    if (!token) return null;
    const entry = this.entries.get(token);
    if (!entry) return null;
    entry.puts.shift();
    if (entry.puts.length === 0) this.entries.delete(token);
    return entry.claims;
  }

  /** Hand-overs waiting, across all tokens. */
  get size(): number {
    let n = 0;
    for (const entry of this.entries.values()) n += entry.puts.length;
    return n;
  }
}

/** better-auth's own answer for an email that already has an account, built from the same copy. */
export function accountNotLinked(): APIError {
  return APIError.from('UNAUTHORIZED', { message: 'account not linked', code: 'OAUTH_LINK_ERROR' });
}

export type ProviderTokens = {
  idToken?: string;
  user?: { name?: { firstName?: unknown; lastName?: unknown } };
};

export type ProfileUser = {
  name: string;
  email: string;
  emailVerified: true;
  /** Left unset, so the column stays null: the provider's picture is never stored. */
  image: undefined;
  first_name: string | null;
  last_name: string | null;
};

const trimmed = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

/** Google sends a boolean; Apple has sent both `true` and `"true"`. */
const vouched = (value: unknown) => value === true || value === 'true';

export function profileFrom(
  provider: 'google' | 'apple',
  claims: VerifiedClaims,
  tokens: ProviderTokens
): { user: ProfileUser; data: VerifiedClaims } | null {
  const email = typeof claims.email === 'string' ? claims.email : undefined;
  if (email && isReservedAddress(email)) throw accountNotLinked();
  if (!email || !vouched(claims.email_verified)) return null;

  const first = provider === 'google' ? trimmed(claims.given_name) : trimmed(tokens.user?.name?.firstName);
  const last = provider === 'google' ? trimmed(claims.family_name) : trimmed(tokens.user?.name?.lastName);

  return {
    user: {
      name: [first, last].filter(Boolean).join(' ') || 'User',
      email: normalizeEmail(email),
      emailVerified: true,
      image: undefined,
      first_name: first,
      last_name: last,
    },
    data: claims,
  };
}
