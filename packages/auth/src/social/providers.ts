// The `socialProviders` block createAuth() passes to better-auth (#466): each
// provider configured from social/config.ts, with Ansari's verifier
// (verify.ts) in place of better-auth's and Ansari's profile step
// (profile.ts) in place of its `getUserInfo`. The route, the account lookup
// and the session stay better-auth's.
//
// No client secret is set: better-auth reads it only in the browser code flow,
// which is never started (S1, S2).
import type { AppleOptions, AppleProfile, GoogleOptions, GoogleProfile } from 'better-auth/social-providers';

import type { SocialConfig } from './config';
import { APPLE_JWKS_URL, GOOGLE_JWKS_URL, JwksCache, type KeyCacheDeps } from './jwks-cache';
import { profileFrom, VerifiedTokens, type ProviderTokens } from './profile';
import { verifyAppleIdToken, verifyGoogleIdToken } from './verify';

export type SocialDeps = KeyCacheDeps & {
  /** Where the Google role line goes; console.info by default. */
  logRole?: (message: string) => void;
};

/** The request context better-auth passes the verifier; only its headers are read. */
type VerifyContext = { headers?: Headers; request?: Request } | undefined;

export type SocialProviders = { google?: GoogleOptions; apple?: AppleOptions };

export type SocialSetup = {
  /** The `socialProviders` block for betterAuth(). */
  providers: SocialProviders;
  /**
   * Whether the named provider's signing keys can be had (JwksCache.available);
   * null for a provider that is not configured, which the route answers with
   * its own 404.
   */
  keysAvailable: (provider: string) => Promise<boolean | null>;
};

export function socialProviders(config: SocialConfig, deps: SocialDeps = {}): SocialSetup {
  const providers: SocialProviders = {};
  const caches = new Map<string, JwksCache>();

  if (config.google) {
    const google = config.google;
    const keys = new JwksCache(GOOGLE_JWKS_URL, deps, 'google');
    caches.set('google', keys);
    const verified = new VerifiedTokens(deps.now);
    providers.google = {
      clientId: google.audiences,
      verifyIdToken: async (token, nonce, ctx?: VerifyContext) => {
        const claims = await verifyGoogleIdToken(token, nonce, google, keys, {
          headers: ctx?.headers ?? ctx?.request?.headers,
          logRole: deps.logRole,
        });
        if (!claims) return false;
        verified.put(token, claims);
        return true;
      },
      getUserInfo: async (tokens) => {
        const claims = verified.take((tokens as ProviderTokens).idToken);
        const profile = claims ? profileFrom('google', claims, tokens as ProviderTokens) : null;
        return profile && { user: profile.user, data: profile.data as unknown as GoogleProfile };
      },
    };
  }

  if (config.apple) {
    const apple = config.apple;
    const keys = new JwksCache(APPLE_JWKS_URL, deps, 'apple');
    caches.set('apple', keys);
    const verified = new VerifiedTokens(deps.now);
    providers.apple = {
      // better-auth's own audience is `audience`, else `appBundleIdentifier`,
      // else `clientId` (core social-providers/apple.mjs:50). Its check is
      // replaced, but every one of them carries the same list, so no fallback
      // path can differ.
      clientId: apple.audiences,
      audience: apple.audiences,
      verifyIdToken: async (token, nonce) => {
        const claims = await verifyAppleIdToken(token, nonce, apple, keys);
        if (!claims) return false;
        verified.put(token, claims);
        return true;
      },
      getUserInfo: async (tokens) => {
        const claims = verified.take((tokens as ProviderTokens).idToken);
        const profile = claims ? profileFrom('apple', claims, tokens as ProviderTokens) : null;
        return profile && { user: profile.user, data: profile.data as unknown as AppleProfile };
      },
    };
  }

  return {
    providers,
    keysAvailable: async (provider) => {
      const cache = caches.get(provider);
      return cache ? cache.available() : null;
    },
  };
}
