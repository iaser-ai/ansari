// The profile step (#466): reserved refusal first, vouched email, names, no
// picture, `User`, lower-cased email; and the hand-over from the verifier.
import { APIError } from 'better-auth';
import { describe, expect, it, vi } from 'vitest';

import { accountNotLinked, profileFrom, VERIFIED_CLAIMS_TTL_MS, VerifiedTokens } from '../../src/social/profile';
import type { VerifiedClaims } from '../../src/social/verify';

const google = (overrides: Record<string, unknown> = {}) =>
  ({
    iss: 'https://accounts.google.com',
    sub: 'g-sub',
    email: 'Aisha.Rahman@Gmail.com',
    email_verified: true,
    given_name: '  Aisha ',
    family_name: 'Rahman',
    picture: 'https://lh3.googleusercontent.com/a/photo',
    ...overrides,
  }) as VerifiedClaims;

const apple = (overrides: Record<string, unknown> = {}) =>
  ({ iss: 'https://appleid.apple.com', sub: 'a-sub', email: 'x1@privaterelay.appleid.com', email_verified: 'true', ...overrides }) as VerifiedClaims;

function refusal(fn: () => unknown): { status: unknown; body: unknown } | null {
  try {
    fn();
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(APIError);
    const e = err as APIError;
    return { status: e.statusCode, body: e.body };
  }
}

describe('profileFrom', () => {
  it('Google: names from the claims, trimmed; no picture; lower-cased email; the claims as data', () => {
    const claims = google();
    expect(profileFrom('google', claims, {})).toEqual({
      user: {
        name: 'Aisha Rahman',
        email: 'aisha.rahman@gmail.com',
        emailVerified: true,
        image: undefined,
        first_name: 'Aisha',
        last_name: 'Rahman',
      },
      data: claims,
    });
  });

  it("Google ignores a name in the request; Apple takes only the request's two fields, never split", () => {
    const sent = { user: { name: { firstName: ' Mary Ann ', lastName: ' van der Berg ' } } };
    expect(profileFrom('google', google({ given_name: undefined, family_name: undefined }), sent)?.user).toMatchObject({
      first_name: null,
      last_name: null,
      name: 'User',
    });
    expect(profileFrom('apple', apple({ name: 'Joined Name' }), sent)?.user).toMatchObject({
      first_name: 'Mary Ann',
      last_name: 'van der Berg',
      name: 'Mary Ann van der Berg',
    });
  });

  it('no name gives null names and `User`, never the email local part', () => {
    for (const tokens of [{}, { user: {} }, { user: { name: { firstName: '  ', lastName: 42 } } }]) {
      const user = profileFrom('apple', apple(), tokens)?.user;
      expect(user).toMatchObject({ first_name: null, last_name: null, name: 'User' });
      expect(JSON.stringify(user)).not.toContain('"x1"');
    }
    expect(profileFrom('apple', apple(), { user: { name: { lastName: 'Ali' } } })?.user).toMatchObject({
      first_name: null,
      last_name: 'Ali',
      name: 'Ali',
    });
  });

  it.each([
    ['google', google({ email_verified: false })],
    ['google', google({ email_verified: 'false' })],
    ['google', google({ email_verified: undefined })],
    ['google', google({ email: undefined })],
    ['google', google({ email: 42 })],
    ['apple', apple({ email_verified: 'false' })],
    ['apple', apple({ email: undefined })],
  ] as const)('%s: an email that is missing or not vouched for is refused (null, so 401)', (provider, claims) => {
    expect(profileFrom(provider, claims, {})).toBeNull();
  });

  it.each(['someone@system.ansari.chat', 'Service-api@NoReply.AskAnsari.ai', 'whatsapp-1@noreply.askansari.ai'])(
    'a reserved address (%s) gets exactly the existing-email error, vouched or not',
    (email) => {
      const expected = { status: 401, body: accountNotLinked().body };
      expect(refusal(() => profileFrom('google', google({ email }), {}))).toEqual(expected);
      expect(refusal(() => profileFrom('apple', apple({ email, email_verified: 'false' }), {}))).toEqual(expected);
    }
  );

  it("the reserved refusal is better-auth's own answer for an existing email", () => {
    expect(accountNotLinked().statusCode).toBe(401);
    expect(accountNotLinked().body).toMatchObject({ message: 'account not linked', code: 'OAUTH_LINK_ERROR' });
  });
});

describe('VerifiedTokens', () => {
  const claims = google();

  it('hands claims over once per verification', () => {
    const store = new VerifiedTokens();
    store.put('t', claims);
    expect(store.take('t')).toBe(claims);
    expect(store.take('t')).toBeNull();
    expect(store.size).toBe(0);
  });

  it('two verifications of one token are two hand-overs', () => {
    const store = new VerifiedTokens();
    store.put('t', claims);
    store.put('t', claims);
    expect(store.take('t')).toBe(claims);
    expect(store.take('t')).toBe(claims);
    expect(store.take('t')).toBeNull();
  });

  it('a token the verifier never accepted yields nothing', () => {
    const store = new VerifiedTokens();
    store.put('t', claims);
    expect(store.take('other')).toBeNull();
    expect(store.take(undefined)).toBeNull();
  });

  it('an entry not taken leaves memory at its TTL with no other request (its own scheduled expiry)', () => {
    let clock = 0;
    const timers: { fn: () => void; ms: number }[] = [];
    const store = new VerifiedTokens(
      () => clock,
      (fn, ms) => timers.push({ fn, ms })
    );
    store.put('orphan', claims);
    expect(timers.map((t) => t.ms)).toEqual([VERIFIED_CLAIMS_TTL_MS]);
    clock += VERIFIED_CLAIMS_TTL_MS;
    timers[0]!.fn();
    expect(store.size).toBe(0);
  });

  it('a later verification of the same token never extends an earlier, orphaned hand-over', () => {
    let clock = 0;
    const timers: (() => void)[] = [];
    const store = new VerifiedTokens(
      () => clock,
      (fn) => timers.push(fn)
    );
    store.put('t', claims); // orphaned
    clock += VERIFIED_CLAIMS_TTL_MS / 2;
    store.put('t', claims); // a second verification, 30 s later
    expect(store.size).toBe(2);
    clock += VERIFIED_CLAIMS_TTL_MS / 2;
    timers[0]!();
    // The first hand-over expired on time; only the second remains.
    expect(store.size).toBe(1);
    expect(store.take('t')).toBe(claims);
    expect(store.take('t')).toBeNull();
    expect(store.size).toBe(0);
  });

  it('an expired entry is never handed over, and a take removes it', () => {
    let clock = 0;
    const store = new VerifiedTokens(
      () => clock,
      () => {}
    );
    store.put('old', claims);
    clock += VERIFIED_CLAIMS_TTL_MS;
    expect(store.take('old')).toBeNull();
    expect(store.size).toBe(0);
  });

  it('the default expiry timer never keeps the process alive', () => {
    const unref = vi.fn();
    const spy = vi.spyOn(globalThis, 'setTimeout').mockReturnValue({ unref } as never);
    try {
      new VerifiedTokens().put('t', claims);
      expect(spy).toHaveBeenCalledWith(expect.any(Function), VERIFIED_CLAIMS_TTL_MS);
      expect(unref).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
