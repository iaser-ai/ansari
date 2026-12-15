// Ansari's ID-token verifier (#466, S3), with real RS256 tokens signed by test
// keys and the key endpoints stubbed through the injected fetch.
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { APPLE_JWKS_URL, GOOGLE_JWKS_URL, JwksCache } from '../../src/social/jwks-cache';
import { ROLE_LINE_PREFIX } from '../../src/social/role-log';
import { verifyAppleIdToken, verifyGoogleIdToken } from '../../src/social/verify';
import {
  APPLE_BUNDLE,
  APPLE_SERVICES_ID,
  appleClaims,
  GOOGLE_ANDROID,
  GOOGLE_IOS,
  GOOGLE_WEB,
  googleClaims,
  KeyEndpoints,
  NONCE,
  sha256Hex,
  signToken,
  socialConfig,
  testKey,
  type TestKey,
} from './helpers';

const config = socialConfig();
const google = config.google!;
const apple = config.apple!;

let endpoints: KeyEndpoints;
let googleKeys: JwksCache;
let appleKeys: JwksCache;
let gKey: TestKey;
let aKey: TestKey;
let otherKey: TestKey;
let lines: string[];

beforeAll(async () => {
  gKey = await testKey('g1');
  aKey = await testKey('a1');
  otherKey = await testKey('g1'); // same kid, a key the provider never published
});

beforeEach(() => {
  endpoints = new KeyEndpoints();
  endpoints.sets.set(GOOGLE_JWKS_URL, [gKey.jwk]);
  endpoints.sets.set(APPLE_JWKS_URL, [aKey.jwk]);
  googleKeys = new JwksCache(GOOGLE_JWKS_URL, { fetch: endpoints.fetch });
  appleKeys = new JwksCache(APPLE_JWKS_URL, { fetch: endpoints.fetch });
  lines = [];
});

const logRole = (message: string) => lines.push(message);
const verifyGoogle = (token: string, ...rest: [nonce?: string | undefined, headers?: Headers]) =>
  verifyGoogleIdToken(token, rest.length > 0 ? rest[0] : NONCE, google, googleKeys, { logRole, headers: rest[1] });
const verifyApple = (token: string, ...rest: [nonce?: string | undefined]) =>
  verifyAppleIdToken(token, rest.length > 0 ? rest[0] : NONCE, apple, appleKeys);

const now = () => Math.floor(Date.now() / 1000);

describe('Google tokens', () => {
  it.each([
    ['web', GOOGLE_WEB, GOOGLE_WEB],
    ['iOS', GOOGLE_IOS, GOOGLE_IOS],
    ['Android (aud is the web client, azp the Android client)', GOOGLE_WEB, GOOGLE_ANDROID],
  ])('accepts a %s token', async (_label, aud, azp) => {
    const claims = googleClaims({ aud, azp });
    const verified = await verifyGoogle(await signToken(claims, { key: gKey }));
    expect(verified?.sub).toBe(claims.sub);
  });

  it('accepts the short issuer form Google also uses', async () => {
    expect(await verifyGoogle(await signToken(googleClaims({ iss: 'accounts.google.com' }), { key: gKey }))).not.toBeNull();
  });

  const refused: [string, () => Promise<string>][] = [
    ['a foreign aud', () => signToken(googleClaims({ aud: 'someone-else.apps.googleusercontent.com' }), { key: gKey })],
    ['an azp outside the list', () => signToken(googleClaims({ azp: 'other-client-same-project.apps.googleusercontent.com' }), { key: gKey })],
    ['no azp', () => signToken(googleClaims({ azp: undefined }), { key: gKey })],
    ['a wrong issuer', () => signToken(googleClaims({ iss: 'https://evil.example' }), { key: gKey })],
    ['an expired token', () => signToken(googleClaims(), { key: gKey, issuedAt: now() - 600, expiresAt: now() - 120 })],
    ['a token older than 1 h', () => signToken(googleClaims(), { key: gKey, issuedAt: now() - 3700, expiresAt: now() + 3600 })],
    ['a bad signature', () => signToken(googleClaims(), { key: otherKey })],
    ['a nonce mismatch', () => signToken(googleClaims({ nonce: 'm'.repeat(43) }), { key: gKey })],
    ['no nonce claim', () => signToken(googleClaims({ nonce: undefined }), { key: gKey })],
    ['an empty sub', () => signToken(googleClaims({ sub: '  ' }), { key: gKey })],
    ['a token with no sub', () => signToken(googleClaims({ sub: undefined }), { key: gKey })],
    ['a token with no exp', () => new SignJWT(googleClaims()).setProtectedHeader({ alg: 'RS256', kid: 'g1' }).setIssuedAt().sign(gKey.privateKey)],
    ['a token with no iat', () => new SignJWT(googleClaims()).setProtectedHeader({ alg: 'RS256', kid: 'g1' }).setExpirationTime('1h').sign(gKey.privateKey)],
    ['not a JWT', async () => 'not-a-jwt'],
    ['an opaque access token', async () => 'ya29.a0AfH6SMBopaqueaccesstoken'],
    ['HS256', async () => {
      const secret = new TextEncoder().encode('a'.repeat(32));
      return new SignJWT(googleClaims()).setProtectedHeader({ alg: 'HS256', kid: 'g1' }).setIssuedAt().setExpirationTime('1h').sign(secret);
    }],
    ['alg none', async () => {
      const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
      return `${enc({ alg: 'none', kid: 'g1' })}.${enc({ ...googleClaims(), iat: now(), exp: now() + 3600 })}.`;
    }],
    ['RS512, with its key published', async () => {
      const { privateKey, publicKey } = await generateKeyPair('RS512', { extractable: true });
      endpoints.sets.set(GOOGLE_JWKS_URL, [gKey.jwk, { ...(await exportJWK(publicKey)), kid: 'r5', alg: 'RS512' }]);
      return new SignJWT(googleClaims()).setProtectedHeader({ alg: 'RS512', kid: 'r5' }).setIssuedAt().setExpirationTime('1h').sign(privateKey);
    }],
  ];

  it.each(refused)('refuses %s', async (_label, make) => {
    expect(await verifyGoogle(await make())).toBeNull();
  });

  it('refuses a token whose claims are each fine when the request carries no nonce', async () => {
    expect(await verifyGoogle(await signToken(googleClaims(), { key: gKey }), undefined)).toBeNull();
    expect(await verifyGoogle(await signToken(googleClaims(), { key: gKey }), '')).toBeNull();
  });

  it('accepts no SHA-256 form of the nonce for Google', async () => {
    expect(await verifyGoogle(await signToken(googleClaims({ nonce: sha256Hex(NONCE) }), { key: gKey }))).toBeNull();
  });
});

describe('Apple tokens', () => {
  it.each([
    ['the bundle id (iPhone)', APPLE_BUNDLE],
    ['the Services ID (web)', APPLE_SERVICES_ID],
  ])('accepts a token for %s', async (_label, aud) => {
    const claims = appleClaims({ aud });
    expect((await verifyApple(await signToken(claims, { key: aKey })))?.sub).toBe(claims.sub);
  });

  it("accepts Apple's SHA-256-hex nonce and an exact one", async () => {
    expect(await verifyApple(await signToken(appleClaims({ nonce: sha256Hex(NONCE) }), { key: aKey }))).not.toBeNull();
    expect(await verifyApple(await signToken(appleClaims({ nonce: NONCE }), { key: aKey }))).not.toBeNull();
  });

  it.each<[string, JWTPayload]>([
    ['a foreign audience', { aud: 'com.example.other' }],
    ['a wrong issuer', { iss: 'https://accounts.google.com' }],
    ['a nonce mismatch', { nonce: sha256Hex('another nonce entirely, 32+ chars long') }],
    ['no nonce claim', { nonce: undefined }],
    ['the hash of the hash', { nonce: sha256Hex(sha256Hex(NONCE)) }],
  ])('refuses %s', async (_label, overrides) => {
    expect(await verifyApple(await signToken(appleClaims(overrides), { key: aKey }))).toBeNull();
  });

  it('refuses an Apple token signed with a key Apple never published', async () => {
    const forger = await testKey('a1');
    expect(await verifyApple(await signToken(appleClaims(), { key: forger }))).toBeNull();
  });

  it('refuses when the request carries no nonce', async () => {
    expect(await verifyApple(await signToken(appleClaims(), { key: aKey }), undefined)).toBeNull();
  });
});

describe('the Google role line (section 6)', () => {
  const headers = (client?: string) => new Headers(client === undefined ? {} : { 'X-Ansari-Client': client });

  it.each([
    ['askansari-web', GOOGLE_WEB, GOOGLE_WEB, { client: 'askansari-web', aud: 'web', azp: 'web' }],
    ['askansari-ios', GOOGLE_IOS, GOOGLE_IOS, { client: 'askansari-ios', aud: 'ios', azp: 'ios' }],
    ['askansari-android', GOOGLE_WEB, GOOGLE_ANDROID, { client: 'askansari-android', aud: 'web', azp: 'android' }],
  ])('%s: one line with the client and the roles', async (client, aud, azp, expected) => {
    await verifyGoogle(await signToken(googleClaims({ aud, azp }), { key: gKey }), NONCE, headers(client));
    expect(lines).toEqual([`${ROLE_LINE_PREFIX} ${JSON.stringify(expected)}`]);
  });

  it('is written for a token refused for its azp, with the role that explains it', async () => {
    await verifyGoogle(await signToken(googleClaims({ azp: undefined }), { key: gKey }), NONCE, headers());
    await verifyGoogle(await signToken(googleClaims({ azp: 'x.apps.googleusercontent.com' }), { key: gKey }), NONCE, headers('Bad Value!'));
    expect(lines.map((l) => JSON.parse(l.slice(ROLE_LINE_PREFIX.length)))).toEqual([
      { client: 'absent', aud: 'web', azp: 'absent' },
      { client: 'invalid', aud: 'web', azp: 'not ours' },
    ]);
  });

  it('holds exactly three fields, and none of the token, nonce, sub, email, names or client id values', async () => {
    const claims = googleClaims({ aud: GOOGLE_WEB, azp: GOOGLE_ANDROID });
    const token = await signToken(claims, { key: gKey });
    await verifyGoogle(token, NONCE, headers('askansari-android'));
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(Object.keys(JSON.parse(line.slice(ROLE_LINE_PREFIX.length)))).toEqual(['client', 'aud', 'azp']);
    for (const secret of [token, NONCE, claims.sub, claims.email, claims.given_name, claims.family_name, GOOGLE_WEB, GOOGLE_ANDROID, GOOGLE_IOS]) {
      expect(line).not.toContain(String(secret));
    }
  });

  it('is not written for a token that fails signature, issuer, audience or age', async () => {
    await verifyGoogle(await signToken(googleClaims(), { key: otherKey }));
    await verifyGoogle(await signToken(googleClaims({ aud: 'foreign' }), { key: gKey }));
    await verifyGoogle('garbage');
    expect(lines).toEqual([]);
  });

  it('Apple writes no role line', async () => {
    await verifyApple(await signToken(appleClaims(), { key: aKey }));
    expect(lines).toEqual([]);
  });
});
