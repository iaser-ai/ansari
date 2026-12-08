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
// - only a 200 whose body is a key set with at least one key usable for RS256
//   counts, and only its usable keys are kept; anything else (a redirect,
//   another status, a malformed body, a timeout) leaves the cache as it was and
//   does not renew its age;
// - a set is used for at most JWKS_MAX_AGE_MS + JWKS_GRACE_MS after its last
//   successful fetch, then every token is refused until a fetch succeeds.
//
// A restart starts empty. Fetch and clock are injected for tests.
import { createLocalJWKSet, type JSONWebKeySet, type JWK, type JWTHeaderParameters, type JWTVerifyGetKey } from 'jose';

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
  /** Where the key-outage warning goes; console.warn by default. */
  warn?: (message: string) => void;
  /**
   * apps/auth's 5xx reporter (#470's ReportServerError), called on each
   * unavailable answer under `social-sign-in-keys-<provider>`, so a key outage
   * is told apart from a database outage; the reporter floors the events. A
   * no-op by default.
   */
  report?: (where: string, err: unknown) => void;
};

/** Thrown when no usable key matches the token; the verifier turns it into a refusal. */
export class NoUsableKeyError extends Error {
  override name = 'NoUsableKeyError';
}

type CachedSet = { kids: ReadonlySet<string>; getKey: JWTVerifyGetKey; fetchedAt: number };

/**
 * The usable part of a fetched key set: each key with a non-empty string
 * `kid` that the verifier's own resolver (`createLocalJWKSet`, which applies
 * `kty`, `alg`, `use` and `key_ops`) accepts for RS256, its key material
 * imported now. Other keys are dropped silently: the verifier pins RS256, so
 * they could never verify a token anyway, and refusing the whole set would
 * turn a provider publishing one key of another type into a sign-in outage
 * (architect, 2026-12-08). Null when the body is not a key set or no key is
 * usable; then nothing is replaced and the age is not renewed. `jose` imports
 * keys lazily, so without the import here a broken key would be cached and
 * fail only at the first verification.
 */
async function usableKeySet(body: unknown): Promise<JSONWebKeySet | null> {
  if (!body || typeof body !== 'object') return null;
  const keys = (body as { keys?: unknown }).keys;
  if (!Array.isArray(keys)) return null;
  const kept: JWK[] = [];
  for (const key of keys) {
    if (!key || typeof key !== 'object') continue;
    const kid = (key as { kid?: unknown }).kid;
    if (typeof kid !== 'string' || kid.trim().length === 0) continue;
    if (kept.some((k) => k.kid === kid)) continue;
    try {
      await createLocalJWKSet({ keys: [key as JWK] })({ alg: 'RS256', kid }, { payload: '', signature: '' } as never);
      kept.push(key as JWK);
    } catch {
      // Not usable for RS256: dropped.
    }
  }
  return kept.length > 0 ? { keys: kept } : null;
}

export class JwksCache {
  private cached: CachedSet | null = null;
  private lastAttemptAt: number | null = null;
  private inFlight: Promise<void> | null = null;
  private lastWarnAt: number | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private readonly report: (where: string, err: unknown) => void;

  constructor(
    private readonly url: string,
    deps: KeyCacheDeps = {},
    /** The provider's name, the only thing the outage warning says. */
    private readonly provider = 'provider'
  ) {
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
    this.warn = deps.warn ?? ((message) => console.warn(message));
    this.report = deps.report ?? (() => {});
  }

  /**
   * Whether this provider's keys can be had right now: a set fetched within
   * JWKS_MAX_AGE_MS + JWKS_GRACE_MS, after refreshing through the one refresh
   * path when the cache wants it (empty, or older than JWKS_MAX_AGE_MS), so the
   * bound on outbound fetches holds for any mix of this and `getKey`. It reads
   * no token: whether a token's `kid` is in the set is the verifier's question,
   * so a garbage token cannot choose between "unavailable" and "refused".
   * False warns, at most once per JWKS_MIN_FETCH_INTERVAL_MS, naming only the
   * provider.
   */
  async available(): Promise<boolean> {
    if (!this.cached || this.now() - this.cached.fetchedAt > JWKS_MAX_AGE_MS) await this.refresh();
    const usable = !!this.cached && this.now() - this.cached.fetchedAt <= JWKS_MAX_AGE_MS + JWKS_GRACE_MS;
    if (!usable) {
      this.report(`social-sign-in-keys-${this.provider}`, Object.assign(new Error('signing keys unavailable'), { name: 'KeysUnavailable' }));
      const now = this.now();
      if (this.lastWarnAt === null || now - this.lastWarnAt >= JWKS_MIN_FETCH_INTERVAL_MS) {
        this.lastWarnAt = now;
        this.warn(`[social] ${this.provider} signing keys are unavailable`);
      }
    }
    return usable;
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
      const set = await usableKeySet(await res.json());
      if (!set) return;
      const kids = new Set<string>(set.keys.map((k) => k.kid as string));
      this.cached = { kids, getKey: createLocalJWKSet(set), fetchedAt: this.now() };
    } catch {
      // Unreachable, timed out or not JSON: the cache stays as it was.
    }
  }
}
