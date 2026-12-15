// Ansari's ID-token verifier for Google and Apple (#466, S3). better-auth calls
// it in place of its own check (`options.verifyIdToken`, @better-auth/core
// 1.7.29 oauth2/verify-id-token.mjs:89). A token is accepted only when all of
// these hold:
//
// - a signed JWT whose signature verifies against the provider's published
//   keys (jwks-cache.ts), with the algorithm RS256 and nothing else;
// - the provider's issuer, and an audience in the configured list;
// - `iss`, `sub`, `aud`, `exp` and `iat` present, not expired, issued at most
//   one hour ago, each with a 30 s clock tolerance (better-auth's values);
// - the request's nonce: for Apple an exact match or its SHA-256 hex;
// - for Google, `azp` present and one of Ansari's client ids.
//
// Anything else is null, never an exception, so better-auth answers 401.
import { createHash } from 'node:crypto';

import { jwtVerify, type JWTPayload } from 'jose';

import type { AppleConfig, GoogleConfig } from './config';
import type { JwksCache } from './jwks-cache';
import { logRoleLine, roleLine } from './role-log';

export const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
export const APPLE_ISSUER = 'https://appleid.apple.com';
export const ID_TOKEN_ALGORITHMS = ['RS256'];
export const ID_TOKEN_MAX_AGE = '1h';
export const ID_TOKEN_CLOCK_TOLERANCE_SECONDS = 30;
const REQUIRED_CLAIMS = ['iss', 'sub', 'aud', 'exp', 'iat'];

/** The claims of a token that passed every check; `sub` is a non-empty string. */
export type VerifiedClaims = JWTPayload & { sub: string };

async function verifySigned(
  token: string,
  keys: JwksCache,
  issuer: string | string[],
  audience: string[]
): Promise<VerifiedClaims | null> {
  try {
    const { payload } = await jwtVerify(token, keys.getKey, {
      algorithms: ID_TOKEN_ALGORITHMS,
      issuer,
      audience,
      requiredClaims: REQUIRED_CLAIMS,
      maxTokenAge: ID_TOKEN_MAX_AGE,
      clockTolerance: ID_TOKEN_CLOCK_TOLERANCE_SECONDS,
    });
    if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0) return null;
    return payload as VerifiedClaims;
  } catch {
    return null;
  }
}

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

export type GoogleVerifyOptions = {
  /** The request's headers, for the role line's client value only. */
  headers?: Headers;
  /** Where the role line goes; console.info by default. */
  logRole?: (message: string) => void;
};

export async function verifyGoogleIdToken(
  token: string,
  nonce: string | undefined,
  google: GoogleConfig,
  keys: JwksCache,
  options: GoogleVerifyOptions = {}
): Promise<VerifiedClaims | null> {
  if (!nonce) return null;
  const claims = await verifySigned(token, keys, GOOGLE_ISSUERS, google.audiences);
  if (!claims) return null;
  // Only an authentic Google token for one of Ansari's audiences gets here, so
  // garbage never writes a line.
  logRoleLine(roleLine(options.headers, claims, google), options.logRole);
  if (claims.nonce !== nonce) return null;
  if (typeof claims.azp !== 'string' || !google.roles.has(claims.azp)) return null;
  return claims;
}

/**
 * An ID token from Apple's token endpoint (S10): signature, issuer, the one
 * audience the exchange used, the required claims and age. No nonce: the
 * token answers our own server-to-server exchange, not a sign-in request.
 */
export async function verifyAppleTokenResponse(token: string, audience: string, keys: JwksCache): Promise<VerifiedClaims | null> {
  return verifySigned(token, keys, APPLE_ISSUER, [audience]);
}

export async function verifyAppleIdToken(
  token: string,
  nonce: string | undefined,
  apple: AppleConfig,
  keys: JwksCache
): Promise<VerifiedClaims | null> {
  if (!nonce) return null;
  const claims = await verifySigned(token, keys, APPLE_ISSUER, apple.audiences);
  if (!claims) return null;
  if (claims.nonce !== nonce && claims.nonce !== sha256Hex(nonce)) return null;
  return claims;
}
