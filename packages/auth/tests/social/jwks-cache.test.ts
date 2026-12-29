// The S6 key cache (#466): bounded outbound fetches, maximum age, failures
// that never renew the age. Real RS256 tokens, a fake clock and a counting
// fetch; nothing touches the network.
import { beforeEach, describe, expect, it } from 'vitest';

import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';

import {
  GOOGLE_JWKS_URL,
  JWKS_GRACE_MS,
  JWKS_MAX_AGE_MS,
  JWKS_MIN_FETCH_INTERVAL_MS,
  JwksCache,
} from '../../src/social/jwks-cache';
import { verifyGoogleIdToken } from '../../src/social/verify';
import { googleClaims, KeyEndpoints, NONCE, signToken, socialConfig, testKey, type TestKey } from './helpers';

let endpoints: KeyEndpoints;
let clock: number;
let cache: JwksCache;
let k1: TestKey;
let k2: TestKey;

const google = socialConfig().google!;
const silent = () => {};

/** A real EC P-256 public key, published as ES256. */
async function ecKey(kid: string): Promise<JWK> {
  const { publicKey } = await generateKeyPair('ES256', { extractable: true });
  return { ...(await exportJWK(publicKey)), kid, alg: 'ES256' };
}

beforeEach(async () => {
  endpoints = new KeyEndpoints();
  clock = Date.now();
  cache = new JwksCache(GOOGLE_JWKS_URL, { fetch: endpoints.fetch, now: () => clock });
  k1 = await testKey('k1');
  k2 = await testKey('k2');
  endpoints.sets.set(GOOGLE_JWKS_URL, [k1.jwk]);
});

/** A fresh token signed now (real time), so only the cache's fake clock moves. */
async function token(key: TestKey, kid?: string) {
  return signToken(googleClaims(), { key, kid });
}

const accepted = async (t: string) => (await verifyGoogleIdToken(t, NONCE, google, cache, { logRole: silent })) !== null;
const fetches = () => endpoints.count(GOOGLE_JWKS_URL);

describe('the key cache (S6)', () => {
  it('fetches once when empty, then verifies from the cache', async () => {
    expect(await accepted(await token(k1))).toBe(true);
    expect(await accepted(await token(k1))).toBe(true);
    expect(fetches()).toBe(1);
  });

  it('a burst of 100 concurrent tokens naming an unknown kid causes one outbound fetch', async () => {
    await accepted(await token(k1));
    clock += JWKS_MIN_FETCH_INTERVAL_MS;
    const forged = await Promise.all(Array.from({ length: 100 }, () => token(k2, 'unknown-kid')));
    const results = await Promise.all(forged.map(accepted));
    expect(results.every((r) => r === false)).toBe(true);
    expect(fetches()).toBe(2);
    // And not again inside the interval.
    expect(await accepted(await token(k2, 'other-unknown'))).toBe(false);
    expect(fetches()).toBe(2);
  });

  it('concurrent first verifications share one fetch', async () => {
    const tokens = await Promise.all(Array.from({ length: 20 }, () => token(k1)));
    expect((await Promise.all(tokens.map(accepted))).every(Boolean)).toBe(true);
    expect(fetches()).toBe(1);
  });

  it('a failed fetch is not retried inside 30 s, and is retried after', async () => {
    endpoints.mode = 'down';
    expect(await accepted(await token(k1))).toBe(false);
    endpoints.mode = 'ok';
    clock += JWKS_MIN_FETCH_INTERVAL_MS - 1;
    expect(await accepted(await token(k1))).toBe(false);
    expect(fetches()).toBe(1);
    clock += 1;
    expect(await accepted(await token(k1))).toBe(true);
    expect(fetches()).toBe(2);
  });

  it('a new key is fetched once and then accepted', async () => {
    expect(await accepted(await token(k1))).toBe(true);
    endpoints.sets.set(GOOGLE_JWKS_URL, [k1.jwk, k2.jwk]);
    clock += JWKS_MIN_FETCH_INTERVAL_MS;
    expect(await accepted(await token(k2))).toBe(true);
    expect(await accepted(await token(k2))).toBe(true);
    expect(fetches()).toBe(2);
  });

  it('a removed key stops being accepted once the cached set is 1 h old', async () => {
    expect(await accepted(await token(k1))).toBe(true);
    endpoints.sets.set(GOOGLE_JWKS_URL, [k2.jwk]);
    clock += JWKS_MAX_AGE_MS;
    expect(await accepted(await token(k1))).toBe(true);
    expect(fetches()).toBe(1);
    clock += 1;
    expect(await accepted(await token(k1))).toBe(false);
    expect(fetches()).toBe(2);
    expect(await accepted(await token(k2))).toBe(true);
  });

  it('with the endpoint down, a cached set works until it is 2 h old and is refused after', async () => {
    expect(await accepted(await token(k1))).toBe(true);
    endpoints.mode = 'down';
    clock += JWKS_MAX_AGE_MS + 1;
    expect(await accepted(await token(k1))).toBe(true);
    clock += JWKS_GRACE_MS - 1;
    expect(await accepted(await token(k1))).toBe(true);
    clock += 1;
    expect(await accepted(await token(k1))).toBe(false);
    // Each attempt was a real fetch, at most one per 30 s.
    expect(fetches()).toBe(3);
  });

  it.each(['malformed', 'error', 'redirect', 'broken-key', 'no-kid', 'no-rsa', 'rs512', 'enc', 'no-verify', 'extra-only'] as const)('a %s answer does not renew the age', async (mode) => {
    endpoints.extra = mode === 'extra-only' ? [await ecKey('ec1')] : [];
    expect(await accepted(await token(k1))).toBe(true);
    endpoints.mode = mode;
    // Refreshes are attempted at 1.5 h and 2 h; each answers, none counts.
    for (let step = 0; step < 4; step++) {
      clock += JWKS_MAX_AGE_MS / 2;
      expect(await accepted(await token(k1))).toBe(true);
    }
    expect(fetches()).toBe(3);
    // Past 2 h since the last good fetch: refused.
    clock += 1;
    expect(await accepted(await token(k1))).toBe(false);
  });

  it.each(['broken-key', 'no-kid', 'no-rsa', 'rs512', 'enc', 'no-verify', 'extra-only'] as const)('a %s answer never replaces a working set', async (mode) => {
    endpoints.extra = mode === 'extra-only' ? [await ecKey('ec1')] : [];
    expect(await accepted(await token(k1))).toBe(true);
    endpoints.mode = mode;
    // An unknown kid forces a refetch; the answer is near-valid and is refused.
    clock += JWKS_MIN_FETCH_INTERVAL_MS;
    expect(await accepted(await token(k2))).toBe(false);
    expect(fetches()).toBe(2);
    // The good key still verifies, from the set that was kept.
    expect(await accepted(await token(k1))).toBe(true);
  });

  describe('only the RS256-usable keys of a set are kept (architect, 2026-12-08)', () => {
    it('an RS256 set plus one EC key verifies RS256 tokens', async () => {
      endpoints.extra = [await ecKey('ec1')];
      expect(await accepted(await token(k1))).toBe(true);
    });

    it("a token naming the EC key's kid is refused, RS256-signed or ES256-signed", async () => {
      const ec = await generateKeyPair('ES256', { extractable: true });
      endpoints.extra = [{ ...(await exportJWK(ec.publicKey)), kid: 'ec1', alg: 'ES256' }];
      expect(await accepted(await token(k1))).toBe(true);
      expect(await accepted(await token(k1, 'ec1'))).toBe(false);
      const es = await new SignJWT(googleClaims()).setProtectedHeader({ alg: 'ES256', kid: 'ec1' }).setIssuedAt().setExpirationTime('1h').sign(ec.privateKey);
      expect(await accepted(es)).toBe(false);
    });

    it('a key with a blank kid is dropped, not fatal', async () => {
      endpoints.extra = [{ ...k2.jwk, kid: '' }, { ...k2.jwk, kid: '   ' }];
      expect(await accepted(await token(k1))).toBe(true);
      expect(fetches()).toBe(1);
      // Dropped, not merely unreachable: a token naming the blank kid finds no key.
      expect(await accepted(await token(k2, '   '))).toBe(false);
    });
  });

  it('a redirect is refused: the redirect target is never fetched, and the fetch asks for no following', async () => {
    const inits: (RequestInit | undefined)[] = [];
    const recording: typeof fetch = async (input, init) => {
      inits.push(init);
      return endpoints.fetch(input, init);
    };
    endpoints.mode = 'redirect';
    const c = new JwksCache(GOOGLE_JWKS_URL, { fetch: recording, now: () => clock });
    expect(await verifyGoogleIdToken(await token(k1), NONCE, google, c, { logRole: silent })).toBeNull();
    expect(endpoints.calls).toEqual([GOOGLE_JWKS_URL]);
    expect(inits[0]?.redirect).toBe('manual');
    // The fetch carries a timeout signal, so an endpoint that never answers fails.
    expect(inits[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('an unreachable endpoint with no usable key gives a refusal, never an exception', async () => {
    endpoints.mode = 'down';
    await expect(verifyGoogleIdToken(await token(k1), NONCE, google, cache, { logRole: silent })).resolves.toBeNull();
  });

  it('a token with no kid is refused without a fetch', async () => {
    const { SignJWT } = await import('jose');
    const noKid = await new SignJWT(googleClaims())
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(k1.privateKey);
    expect(await accepted(noKid)).toBe(false);
    expect(fetches()).toBe(0);
  });
});
