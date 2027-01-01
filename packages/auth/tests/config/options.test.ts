// The resolved createAuth() options the cutover depends on (spec 300, phase 3).
// Each behaviour is also proven over HTTP in the sibling suites; this file pins
// the settings themselves, so a removal names the setting that moved.
import type { PGlite } from '@electric-sql/pglite';
import { apiKey } from '@better-auth/api-key';
import { admin } from 'better-auth/plugins';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  API_KEY_ENDPOINT_COUNT,
  API_KEY_OPTIONS,
  API_KEY_PATHS,
  blockedAuthPaths,
  EMAIL_CODE_PATHS,
  UNUSED_AUTH_PATHS,
  createAuth,
  JWT_EXPIRATION,
  type Auth,
} from '../../src/index';
import { hashPassword, verifyPassword } from '../../src/password';
import {
  drizzleFor,
  migrate,
  setAuthEnv,
  TEST_JWT_AUDIENCE,
  TEST_JWT_ISSUER,
} from '../helpers/auth-db';
import { BASE } from '../helpers/http';
import {
  APPLE_BUNDLE,
  APPLE_SERVICES_ID,
  clearSocialEnv,
  GOOGLE_ANDROID,
  GOOGLE_IOS,
  GOOGLE_WEB,
  SOCIAL_ENV,
} from '../social/helpers';

let client: PGlite;
let auth: Auth;

beforeAll(async () => {
  setAuthEnv(BASE);
  client = await migrate();
  auth = createAuth(drizzleFor(client));
});

afterAll(async () => {
  await client?.close();
});

type PluginLike = { id: string; options?: Record<string, unknown> };
const plugin = (id: string) =>
  (auth.options.plugins as PluginLike[]).find((p) => p.id === id);

describe('createAuth() options', () => {
  it('maps the user model to auth.users with database-generated UUIDs', () => {
    expect(auth.options.user?.modelName).toBe('users');
    expect(auth.options.advanced?.database?.generateId).toBe('uuid');
  });

  it('declares the additional user fields, registered_via server-only, and no phone number (spec 329 §5)', () => {
    const fields = auth.options.user?.additionalFields ?? {};
    expect(Object.keys(fields).sort()).toEqual(['first_name', 'last_name', 'registered_via']);
    expect(fields.registered_via?.input).toBe(false);
  });

  it('uses the dual-verify password functions and revokes sessions on reset', () => {
    const ep = auth.options.emailAndPassword;
    expect(ep?.password?.hash).toBe(hashPassword);
    expect(ep?.password?.verify).toBe(verifyPassword);
    expect(ep?.revokeSessionsOnPasswordReset).toBe(true);
  });

  // The router awaits `ctx.checkSchema()` before every routed request (better-auth
  // 1.7.29 dist/api/index.mjs:172); the drizzle adapter's check compares schema.ts
  // with the model better-auth expects. It must be on, so it cannot pass by not
  // running, and it must find nothing (#467).
  it('keeps the request-time schema check on, and schema.ts passes it', async () => {
    expect(auth.options.advanced?.database).not.toHaveProperty('validateSchema');
    const context = (await auth.$context) as { checkSchema?: () => Promise<void> | undefined };
    expect(typeof context.checkSchema).toBe('function');
    await expect(Promise.resolve(context.checkSchema?.())).resolves.toBeUndefined();
  });

  it('lets every error that is not an APIError leave the router, unlogged (#470: apps/auth logs and reports it)', () => {
    expect(auth.options.onAPIError).toEqual({ throw: true });
  });

  it('keeps sessions 30 days, refreshed after 1 day', () => {
    expect(auth.options.session).toMatchObject({ expiresIn: 30 * 86_400, updateAge: 86_400 });
  });

  it('turns off change-email and delete-user', () => {
    expect(auth.options.user?.changeEmail?.enabled).toBe(false);
    expect(auth.options.user?.deleteUser?.enabled).toBe(false);
  });

  it('runs exactly expo, bearer, jwt, admin, api-key, email-otp and the rate-limit retention rule', () => {
    expect((auth.options.plugins as PluginLike[]).map((p) => p.id).sort()).toEqual([
      'admin',
      'ansari-rate-limit-retention',
      'api-key',
      'bearer',
      'email-otp',
      'expo',
      'jwt',
    ]);
  });

  it('disables every admin and api-key endpoint, change-email, update-user, change-password, the unused routes and the one-time-code routes on the router', () => {
    const adminPaths = Object.values(admin().endpoints).map((e) => e.path);
    expect(adminPaths).toContain('/admin/impersonate-user');
    expect(adminPaths).toContain('/admin/set-role');
    const blocked = [
      ...adminPaths,
      ...API_KEY_PATHS,
      '/change-email',
      '/update-user',
      '/change-password',
      ...UNUSED_AUTH_PATHS,
      ...EMAIL_CODE_PATHS,
    ];
    expect(UNUSED_AUTH_PATHS).toHaveLength(19);
    expect(auth.options.disabledPaths).toEqual(blocked);
    expect(blockedAuthPaths(false)).toEqual(blocked);
    expect(blocked).not.toContain(undefined);
  });

  it('derives the api-key paths from the installed plugin: 7 endpoints, 5 routed (spec 329)', () => {
    // verifyApiKey and deleteAllExpiredApiKeys are server-only and have no
    // path. A plugin bump that changes either number fails here, loudly.
    expect(API_KEY_ENDPOINT_COUNT).toBe(7);
    expect(Object.keys(apiKey().endpoints)).toHaveLength(7);
    expect([...API_KEY_PATHS].sort()).toEqual([
      '/api-key/create',
      '/api-key/delete',
      '/api-key/get',
      '/api-key/list',
      '/api-key/update',
    ]);
  });

  it('configures api-key: metadata on, start not stored, never a session (spec 329)', () => {
    // The settings themselves; tests/config/api-key.test.ts proves each one's
    // behaviour against the database.
    expect(API_KEY_OPTIONS.enableSessionForAPIKeys).toBe(false);
    expect(API_KEY_OPTIONS.enableMetadata).toBe(true);
    expect(API_KEY_OPTIONS.startingCharactersConfig.shouldStore).toBe(false);
  });

  it('runs the origin check under NODE_ENV=test too (#266)', () => {
    expect(auth.options.advanced?.disableOriginCheck).toBe(false);
  });

  it('leaves bearer requireSignature unset', () => {
    expect(plugin('bearer')?.options?.requireSignature).toBeUndefined();
  });

  it('signs EdDSA JWTs with the configured iss, aud and a 15-minute lifetime', () => {
    const options = plugin('jwt')?.options as {
      jwks: { keyPairConfig: { alg: string } };
      jwt: { issuer: string; audience: string; expirationTime: string; definePayload: unknown };
    };
    expect(options.jwks.keyPairConfig.alg).toBe('EdDSA');
    expect(options.jwt).toMatchObject({
      issuer: TEST_JWT_ISSUER,
      audience: TEST_JWT_AUDIENCE,
      expirationTime: '15m',
    });
    expect(JWT_EXPIRATION).toBe('15m');
    expect(typeof options.jwt.definePayload).toBe('function');
  });
});

describe('ID-token providers (#466)', () => {
  type ProviderOptions = {
    clientId?: unknown;
    audience?: unknown;
    clientSecret?: unknown;
    verifyIdToken?: unknown;
    getUserInfo?: unknown;
    requireEmailVerification?: unknown;
    disableImplicitSignUp?: unknown;
    disableSignUp?: unknown;
  };
  const providers = (a: Auth) => (a.options.socialProviders ?? {}) as Record<string, ProviderOptions>;

  function authWith(vars: Record<string, string>): Auth {
    setAuthEnv(BASE);
    clearSocialEnv();
    Object.assign(process.env, vars);
    return createAuth(drizzleFor(client));
  }

  afterEach(() => {
    clearSocialEnv();
    setAuthEnv(BASE);
    vi.restoreAllMocks();
  });

  it('with no ids set, no provider is registered', () => {
    expect(providers(auth)).toEqual({});
  });

  it('the audiences equal the env-derived lists exactly: Google web first, then iOS, then Android; Apple bundle ids, then the Services ID', () => {
    const a = authWith({
      GOOGLE_CLIENT_ID: ` ${GOOGLE_WEB} `,
      GOOGLE_IOS_CLIENT_ID: `${GOOGLE_IOS}, ,${GOOGLE_IOS}`,
      GOOGLE_ANDROID_CLIENT_ID: `${GOOGLE_ANDROID},${GOOGLE_WEB},android-2`,
      APPLE_CLIENT_ID: APPLE_SERVICES_ID,
      APPLE_APP_BUNDLE_IDENTIFIER: `${APPLE_BUNDLE}, ${APPLE_BUNDLE},`,
    });
    const { google, apple } = providers(a);
    expect(google?.clientId).toEqual([GOOGLE_WEB, GOOGLE_IOS, GOOGLE_ANDROID, 'android-2']);
    expect(apple?.clientId).toEqual([APPLE_BUNDLE, APPLE_SERVICES_ID]);
    expect(apple?.audience).toEqual([APPLE_BUNDLE, APPLE_SERVICES_ID]);
  });

  it("each provider uses Ansari's verifier and profile step, no secret, and no email-verification rule", () => {
    const a = authWith({ ...SOCIAL_ENV });
    for (const id of ['google', 'apple']) {
      const p = providers(a)[id];
      expect(typeof p?.verifyIdToken).toBe('function');
      expect(typeof p?.getUserInfo).toBe('function');
      expect(p?.clientSecret).toBeUndefined();
      // 403 EMAIL_NOT_VERIFIED needs the provider's own flag (link-account.mjs:363-368).
      expect(p?.requireEmailVerification).toBeUndefined();
      // A new identity with a new email creates an account.
      expect(p?.disableImplicitSignUp).toBeUndefined();
      expect(p?.disableSignUp).toBeUndefined();
    }
  });

  it('never joins at sign-in, and a returning sign-in writes no account update', () => {
    expect(auth.options.account?.accountLinking).toEqual({ disableImplicitLinking: true });
    expect(auth.options.account?.updateAccountOnSignIn).toBe(false);
    expect(typeof auth.options.databaseHooks?.account?.create?.before).toBe('function');
  });

  it('a half-configured provider is not registered, and one warning names only the variable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = authWith({ GOOGLE_IOS_CLIENT_ID: 'ios-only.apps', GOOGLE_ANDROID_CLIENT_ID: 'android-only.apps' });
    expect(providers(a)).toEqual({});
    expect(warn.mock.calls).toEqual([['[social] Google sign-in is off: GOOGLE_CLIENT_ID is not set.']]);
  });

  it('a configured deployment warns about nothing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    authWith({ ...SOCIAL_ENV });
    expect(warn).not.toHaveBeenCalled();
  });
});
