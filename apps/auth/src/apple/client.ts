// Apple's token and revoke endpoints for S10 (#466). Facts read from Apple's
// documentation on 2026-12-08 (phase 4's stop rule, recorded in the review):
// both endpoints take `application/x-www-form-urlencoded`; the client secret
// is an ES256 JWT with `kid`, `iss` = team id, `iat`, `exp`, `aud` =
// https://appleid.apple.com and `sub` = the client id; the code is single-use
// and valid five minutes; `redirect_uri` is sent only when the authorization
// request had one; revoke takes the refresh or the access token, and answers
// 200 with no body.
//
// The order, and why: exchange the code; require an ID token and verify it
// (S3's Apple checks, no nonce), since it is the only proof of whose code this
// was; compare its `sub` with the caller's own Apple identity; only then
// revoke. Nothing is revoked on an unverified answer. Nothing is stored, and
// nothing here is logged: no code, token, client secret or `sub`.
import { SignJWT } from 'jose';

import { verifyAppleTokenResponse, type JwksCache } from '@ansari/auth';

import type { AppleRevocation } from './revocation-config';

export const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
export const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/revoke';
export const APPLE_AUDIENCE = 'https://appleid.apple.com';
/** The client secret lives for one request; Apple allows up to six months. */
export const CLIENT_SECRET_LIFETIME_SECONDS = 5 * 60;
/**
 * The path, under the web page's own origin, that the web app gives Apple JS
 * as `redirectURI` (apps/frontend/lib/auth/apple-web.ts holds the same string;
 * a test compares the two files). The web exchange must send the same URI.
 */
export const APPLE_WEB_REDIRECT_PATH = '/auth/apple';

/** One client secret, minted for one request and never cached. */
export async function clientSecret(config: AppleRevocation, clientId: string, nowSeconds: number): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
    .setIssuer(config.teamId)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + CLIENT_SECRET_LIFETIME_SECONDS)
    .setAudience(APPLE_AUDIENCE)
    .setSubject(clientId)
    .sign(config.privateKey);
}

export type RevokeOutcome =
  | { kind: 'revoked' }
  | { kind: 'mismatch' }
  /** A 502: Apple unreachable (status 0), refusing, or an answer that does not verify. */
  | { kind: 'failed'; stage: 'token' | 'revoke'; appleStatus: number };

export type RevokeRequest = {
  config: AppleRevocation;
  clientId: string;
  /** Only for a web code: the page origin plus APPLE_WEB_REDIRECT_PATH. */
  redirectUri?: string;
  code: string;
  /** The caller's own Apple identity: its account row's `account_id`. */
  expectedSub: string;
  fetch: typeof fetch;
  appleKeys: JwksCache;
  now?: () => number;
};

type TokenAnswer = { id_token?: unknown; refresh_token?: unknown; access_token?: unknown };

async function post(fetchImpl: typeof fetch, url: string, form: Record<string, string>): Promise<Response | null> {
  try {
    return await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return null;
  }
}

export async function revokeAppleIdentity(request: RevokeRequest): Promise<RevokeOutcome> {
  const { config, clientId, redirectUri, code, expectedSub, appleKeys } = request;
  const now = request.now ?? Date.now;
  const secret = await clientSecret(config, clientId, Math.floor(now() / 1000));

  const tokenRes = await post(request.fetch, APPLE_TOKEN_URL, {
    client_id: clientId,
    client_secret: secret,
    code,
    grant_type: 'authorization_code',
    ...(redirectUri ? { redirect_uri: redirectUri } : {}),
  });
  if (!tokenRes) return { kind: 'failed', stage: 'token', appleStatus: 0 };
  if (tokenRes.status !== 200) return { kind: 'failed', stage: 'token', appleStatus: tokenRes.status };
  let answer: TokenAnswer;
  try {
    answer = (await tokenRes.json()) as TokenAnswer;
  } catch {
    return { kind: 'failed', stage: 'token', appleStatus: 200 };
  }

  // Never revoke on an unverified answer.
  const idToken = typeof answer?.id_token === 'string' ? answer.id_token : null;
  const claims = idToken ? await verifyAppleTokenResponse(idToken, clientId, appleKeys) : null;
  if (!claims) return { kind: 'failed', stage: 'token', appleStatus: 200 };
  if (claims.sub !== expectedSub) return { kind: 'mismatch' };

  const target =
    typeof answer.refresh_token === 'string' && answer.refresh_token
      ? { token: answer.refresh_token, token_type_hint: 'refresh_token' }
      : typeof answer.access_token === 'string' && answer.access_token
        ? { token: answer.access_token, token_type_hint: 'access_token' }
        : null;
  if (!target) return { kind: 'failed', stage: 'token', appleStatus: 200 };

  const revokeRes = await post(request.fetch, APPLE_REVOKE_URL, { client_id: clientId, client_secret: secret, ...target });
  if (!revokeRes) return { kind: 'failed', stage: 'revoke', appleStatus: 0 };
  if (revokeRes.status !== 200) return { kind: 'failed', stage: 'revoke', appleStatus: revokeRes.status };
  return { kind: 'revoked' };
}
