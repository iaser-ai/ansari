// Test keys, signed ID tokens and a stubbed key endpoint for the #466 suites.
// Every token is a real RS256 JWT signed by a key generated here; only the
// providers' key endpoints are stubbed, through the injected fetch.
import { createHash } from 'node:crypto';

import { exportJWK, generateKeyPair, SignJWT, type JWK, type JWTPayload } from 'jose';

import { resolveSocialConfig, type SocialConfig } from '../../src/social/config';
import { APPLE_JWKS_URL, GOOGLE_JWKS_URL } from '../../src/social/jwks-cache';

export const GOOGLE_WEB = 'web-client.apps.googleusercontent.com';
export const GOOGLE_IOS = 'ios-client.apps.googleusercontent.com';
export const GOOGLE_ANDROID = 'android-client.apps.googleusercontent.com';
export const APPLE_SERVICES_ID = 'chat.ansari.web';
export const APPLE_BUNDLE = 'chat.ansari.app';

export const NONCE = 'n'.repeat(43);
export const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

/** The env both providers are configured from in these suites. */
export const SOCIAL_ENV = {
  GOOGLE_CLIENT_ID: GOOGLE_WEB,
  GOOGLE_IOS_CLIENT_ID: GOOGLE_IOS,
  GOOGLE_ANDROID_CLIENT_ID: GOOGLE_ANDROID,
  APPLE_CLIENT_ID: APPLE_SERVICES_ID,
  APPLE_APP_BUNDLE_IDENTIFIER: APPLE_BUNDLE,
} as const;

export const socialConfig = (): SocialConfig =>
  resolveSocialConfig({
    GOOGLE_CLIENT_ID: GOOGLE_WEB,
    GOOGLE_IOS_CLIENT_ID: [GOOGLE_IOS],
    GOOGLE_ANDROID_CLIENT_ID: [GOOGLE_ANDROID],
    APPLE_CLIENT_ID: APPLE_SERVICES_ID,
    APPLE_APP_BUNDLE_IDENTIFIER: [APPLE_BUNDLE],
  });

export function setSocialEnv(): void {
  Object.assign(process.env, SOCIAL_ENV);
}

export function clearSocialEnv(): void {
  for (const name of Object.keys(SOCIAL_ENV)) delete process.env[name];
}

export type TestKey = { kid: string; privateKey: CryptoKey; jwk: JWK };

export async function testKey(kid: string): Promise<TestKey> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  return { kid, privateKey, jwk };
}

export type SignOptions = {
  key: TestKey;
  /** Overrides the header's kid (the signature still uses `key`). */
  kid?: string;
  issuedAt?: number;
  expiresAt?: number;
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function signToken(claims: JWTPayload, { key, kid, issuedAt, expiresAt }: SignOptions): Promise<string> {
  const iat = issuedAt ?? nowSeconds();
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: kid ?? key.kid, typ: 'JWT' })
    .setIssuedAt(iat)
    .setExpirationTime(expiresAt ?? iat + 3600)
    .sign(key.privateKey);
}

let subCounter = 0;
export const nextSub = (prefix = 'sub') => `${prefix}-${++subCounter}-${Date.now()}`;

export function googleClaims(overrides: JWTPayload = {}): JWTPayload {
  return {
    iss: 'https://accounts.google.com',
    aud: GOOGLE_WEB,
    azp: GOOGLE_WEB,
    sub: nextSub('google'),
    email: `person-${subCounter}@gmail.com`,
    email_verified: true,
    given_name: 'Aisha',
    family_name: 'Rahman',
    picture: 'https://lh3.googleusercontent.com/a/photo',
    nonce: NONCE,
    ...overrides,
  };
}

export function appleClaims(overrides: JWTPayload = {}): JWTPayload {
  return {
    iss: 'https://appleid.apple.com',
    aud: APPLE_BUNDLE,
    sub: nextSub('apple'),
    email: `relay-${subCounter}@privaterelay.appleid.com`,
    email_verified: 'true',
    nonce: sha256Hex(NONCE),
    ...overrides,
  };
}

/**
 * A key endpoint per provider: answers each URL with its current set, counts
 * calls, and can be switched to fail, redirect or answer garbage.
 */
export class KeyEndpoints {
  readonly calls: string[] = [];
  readonly sets = new Map<string, JWK[]>([
    [GOOGLE_JWKS_URL, []],
    [APPLE_JWKS_URL, []],
  ]);
  mode: 'ok' | 'down' | 'error' | 'redirect' | 'malformed' | 'broken-key' | 'no-kid' | 'no-rsa' | 'rs512' | 'enc' | 'no-verify' | 'extra-only' = 'ok';
  /** Keys served after the current set ('ok') or alone ('extra-only'). */
  extra: JWK[] = [];

  readonly fetch: typeof fetch = async (input) => {
    const url = String(input);
    this.calls.push(url);
    if (this.mode === 'down') throw new TypeError('fetch failed');
    if (this.mode === 'extra-only') return Response.json({ keys: this.extra });
    if (this.mode === 'error') return new Response('nope', { status: 503 });
    if (this.mode === 'redirect') return new Response(null, { status: 302, headers: { location: 'https://evil.example/keys' } });
    if (this.mode === 'malformed') return Response.json({ nokeys: true });
    const keys = this.sets.get(url);
    if (!keys) return new Response('not found', { status: 404 });
    // Near-valid sets: each has a kty and passes a shape check alone.
    if (this.mode === 'broken-key') return Response.json({ keys: [{ kty: 'RSA', kid: keys[0]?.kid ?? 'g1', alg: 'RS256' }] });
    if (this.mode === 'no-kid') return Response.json({ keys: keys.map((k) => ({ ...k, kid: undefined })) });
    if (this.mode === 'no-rsa') return Response.json({ keys: [{ kty: 'oct', kid: 'sym', k: 'c2VjcmV0' }] });
    // Real RSA key material, marked for something other than RS256 verification.
    if (this.mode === 'rs512') return Response.json({ keys: keys.map((k) => ({ ...k, alg: 'RS512' })) });
    if (this.mode === 'enc') return Response.json({ keys: keys.map((k) => ({ ...k, use: 'enc' })) });
    if (this.mode === 'no-verify') return Response.json({ keys: keys.map((k) => ({ ...k, key_ops: ['encrypt'] })) });
    return Response.json({ keys: [...keys, ...this.extra] });
  };

  count(url: string): number {
    return this.calls.filter((u) => u === url).length;
  }
}
