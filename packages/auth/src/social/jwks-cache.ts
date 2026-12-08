// The providers' signing keys, held in memory per process (#466, S6).
//
// better-auth's own Google verifier fetches Google's key set on every
// verification, so a flood of garbage tokens would become a flood of outbound
// requests. This cache bounds that:
//
// - a fetch is attempted at most once per JWKS_MIN_FETCH_INTERVAL_MS per
//   provider, whether the last attempt succeeded or failed, and concurrent
//   callers share one in-flight fetch;
// - a fetch is wanted when the cache is empty, when a token names a key the
//   cached set does not hold, or when the set is older than JWKS_MAX_AGE_MS;
// - only a 200 whose body is a valid key set counts (every key importable,
//   checked before it replaces anything); anything else (a redirect,
//   another status, a malformed body, a timeout) leaves the cache as it was and
//   does not renew its age;
// - a set is used for at most JWKS_MAX_AGE_MS + JWKS_GRACE_MS after its last
//   successful fetch, then every token is refused until a fetch succeeds.
//
// A restart starts empty. Fetch and clock are injected for tests.
import { createLocalJWKSet, importJWK, type JSONWebKeySet, type JWK, type JWTHeaderParameters, type JWTVerifyGetKey } from 'jose';

export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';

/** At most one outbound fetch per provider per this interval, succeeded or failed. */
export const JWKS_MIN_FETCH_INTERVAL_MS = 30_000;
/** A set older than this is refreshed before use. */
export const JWKS_MAX_AGE_MS = 3_600_000;
/** When refreshing fails, an old set stays usable this much longer (one ID-token lifetime). */
export const JWKS_GRACE_MS = 3_600_000;
/** An outbound fetch that has not answered by then has failed. */
export const JWKS_FETCH_TIMEOUT_MS = 5_000;

export type KeyCacheDeps = {
  fetch?: typeof fetch;
  now?: () => number;
};

/** Thrown when no usable key matches the token; the verifier turns it into a refusal. */
export class NoUsableKeyError extends Error {
  override name = 'NoUsableKeyError';
}

type CachedSet = { kids: ReadonlySet<string>; getKey: JWTVerifyGetKey; fetchedAt: number };

/**
 * A key set worth caching: a non-empty `keys` array in which every key has a
 * `kty` and a string `kid`, and every RSA key imports as an RS256 public key.
 * `jose` imports keys lazily, at the first verification, so a set whose key
 * material is broken would otherwise replace a working cache and renew its
 * age. A set with no RSA key at all would verify nothing, so it is refused
 * too.
 */
async function validKeySet(body: unknown): Promise<JSONWebKeySet | null> {
  if (!body || typeof body !== 'object') return null;
  const keys = (body as { keys?: unknown }).keys;
  if (!Array.isArray(keys) || keys.length === 0) return null;
  for (const key of keys) {
    if (!key || typeof key !== 'object') return null;
    const { kty, kid } = key as { kty?: unknown; kid?: unknown };
    if (typeof kty !== 'string' || typeof kid !== 'string' || kid.length === 0) return null;
  }
  const rsa = (keys as JWK[]).filter((k) => k.kty === 'RSA');
  if (rsa.length === 0) return null;
  try {
    await Promise.all(rsa.map((k) => importJWK({ ...k, alg: 'RS256' }, 'RS256')));
  } catch {
    return null;
  }
  return { keys: keys as JWK[] };
}

export class JwksCache {
  private cached: CachedSet | null = null;
  private lastAttemptAt: number | null = null;
  private inFlight: Promise<void> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly url: string,
    deps: KeyCacheDeps = {}
  ) {
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
  }

  /** The `jose` key resolver for one token: a usable key for its `kid`, or NoUsableKeyError. */
  readonly getKey = async (header: JWTHeaderParameters, token: Parameters<JWTVerifyGetKey>[1]) => {
    const kid = header.kid;
    if (typeof kid !== 'string' || kid.length === 0) throw new NoUsableKeyError('no kid');
    if (this.wantsFetch(kid)) await this.refresh();
    const set = this.cached;
    if (!set || this.now() - set.fetchedAt > JWKS_MAX_AGE_MS + JWKS_GRACE_MS || !set.kids.has(kid)) {
      throw new NoUsableKeyError('no usable key');
    }
    return set.getKey(header, token);
  };

  private wantsFetch(kid: string): boolean {
    const set = this.cached;
    return !set || !set.kids.has(kid) || this.now() - set.fetchedAt > JWKS_MAX_AGE_MS;
  }

  /** Join the fetch in flight, or start one if the last attempt is old enough; never throws. */
  private refresh(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    const now = this.now();
    if (this.lastAttemptAt !== null && now - this.lastAttemptAt < JWKS_MIN_FETCH_INTERVAL_MS) {
      return Promise.resolve();
    }
    this.lastAttemptAt = now;
    this.inFlight = this.fetchSet().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async fetchSet(): Promise<void> {
    try {
      const res = await this.fetchImpl(this.url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
      if (res.status !== 200) return;
      const set = await validKeySet(await res.json());
      if (!set) return;
      const kids = new Set<string>(set.keys.map((k) => k.kid as string));
      this.cached = { kids, getKey: createLocalJWKSet(set), fetchedAt: this.now() };
    } catch {
      // Unreachable, timed out or not JSON: the cache stays as it was.
    }
  }
}
