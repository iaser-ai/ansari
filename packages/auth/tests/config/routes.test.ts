// Every routed Better Auth path of the configured instance is classified
// (#467): used by an Ansari client, kept with no client, or refused. A
// better-auth or plugin bump that adds, removes or re-methods a route fails
// here by name, before it can be served unclassified.
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  blockedAuthPaths,
  createAuth,
  EMAIL_CODE_ENDPOINT_COUNT,
  EMAIL_CODE_PATHS,
  KEPT_AUTH_PATHS,
  UNUSED_AUTH_PATHS,
  UNUSED_AUTH_ROUTE_PREFIXES,
  UNUSED_PARAMETRIC_AUTH_PATHS,
  USED_AUTH_PATHS,
  VERIFY_EMAIL_PATH,
  resetEnvCache,
  type Auth,
} from '../../src/index';
import { clearSocialEnv, SOCIAL_ENV } from '../social/helpers';
import { drizzleFor, migrate, setAuthEnv } from '../helpers/auth-db';
import { BASE, call, signIn } from '../helpers/http';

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

type Endpoint = {
  path?: string;
  options?: { method?: string | string[]; metadata?: { SERVER_ONLY?: boolean } };
};

const endpoints = (instance: Auth = auth) => Object.entries(instance.api as unknown as Record<string, Endpoint>);

/**
 * What better-call's router registers (better-call 1.4.6 `dist/router.mjs`,
 * `createRouter`): an endpoint with options and a path that is not
 * `metadata.SERVER_ONLY`, once per method. Path → its methods, sorted.
 */
function routed(instance: Auth = auth): Record<string, string> {
  const methods = new Map<string, string[]>();
  for (const [, e] of endpoints(instance)) {
    if (!e.options || !e.path || e.options.metadata?.SERVER_ONLY) continue;
    const m = e.options.method;
    methods.set(e.path, [...(methods.get(e.path) ?? []), ...(Array.isArray(m) ? m : [m ?? ''])]);
  }
  return Object.fromEntries([...methods].map(([path, m]) => [path, [...m].sort().join(',')]));
}

/** Routed at better-auth 1.7.7, 1.7.29 and 1.7.30 with this configuration, and at 1.7.29 with the one-time-code plugin (#483; 62 paths). */
const INVENTORY: Record<string, string> = {
  '/account-info': 'GET',
  '/admin/ban-user': 'POST',
  '/admin/create-user': 'POST',
  '/admin/get-user': 'GET',
  '/admin/has-permission': 'POST',
  '/admin/impersonate-user': 'POST',
  '/admin/list-user-sessions': 'POST',
  '/admin/list-users': 'GET',
  '/admin/remove-user': 'POST',
  '/admin/revoke-user-session': 'POST',
  '/admin/revoke-user-sessions': 'POST',
  '/admin/set-role': 'POST',
  '/admin/set-user-password': 'POST',
  '/admin/stop-impersonating': 'POST',
  '/admin/unban-user': 'POST',
  '/admin/update-user': 'POST',
  '/api-key/create': 'POST',
  '/api-key/delete': 'POST',
  '/api-key/get': 'GET',
  '/api-key/list': 'GET',
  '/api-key/update': 'POST',
  '/callback/:id': 'GET,POST',
  '/change-email': 'POST',
  '/change-password': 'POST',
  '/delete-user/callback': 'GET',
  '/delete-user': 'POST',
  '/email-otp/change-email': 'POST',
  '/email-otp/check-verification-otp': 'POST',
  '/email-otp/request-email-change': 'POST',
  '/email-otp/request-password-reset': 'POST',
  '/email-otp/reset-password': 'POST',
  '/email-otp/send-verification-otp': 'POST',
  '/email-otp/verify-email': 'POST',
  '/error': 'GET',
  '/expo-authorization-proxy': 'GET',
  '/forget-password/email-otp': 'POST',
  '/get-access-token': 'POST',
  '/get-session': 'GET,POST',
  '/jwks': 'GET',
  '/link-social': 'POST',
  '/list-accounts': 'GET',
  '/list-sessions': 'GET',
  '/ok': 'GET',
  '/refresh-token': 'POST',
  '/request-password-reset': 'POST',
  '/reset-password': 'POST',
  '/reset-password/:token': 'GET',
  '/revoke-other-sessions': 'POST',
  '/revoke-session': 'POST',
  '/revoke-sessions': 'POST',
  '/send-verification-email': 'POST',
  '/sign-in/email': 'POST',
  '/sign-in/email-otp': 'POST',
  '/sign-in/social': 'POST',
  '/sign-out': 'POST',
  '/sign-up/email': 'POST',
  '/token': 'GET',
  '/unlink-account': 'POST',
  '/update-session': 'POST',
  '/update-user': 'POST',
  '/verify-email': 'GET',
  '/verify-password': 'POST',
};

const SERVER_ONLY = ['createVerificationOTP', 'deleteAllExpiredApiKeys', 'getVerificationOTP', 'setPassword', 'signJWT', 'verifyApiKey', 'verifyJWT'];

/** The three sets, by whether verification is required (#483): it opens one route and nothing else. */
const setsFor = (required: boolean): Record<string, readonly string[]> => ({
  used: [...USED_AUTH_PATHS, ...(required ? [VERIFY_EMAIL_PATH] : [])],
  'kept, no client': Object.keys(KEPT_AUTH_PATHS),
  refused: [...blockedAuthPaths(required), ...UNUSED_PARAMETRIC_AUTH_PATHS],
});

describe('every routed path is classified', () => {
  it('the routed surface is exactly the frozen inventory', () => {
    expect(routed()).toEqual(INVENTORY);
    expect(Object.keys(INVENTORY)).toHaveLength(62);
  });

  it('configuring Google and Apple adds no route: the inventory is the same with both providers (#466, S1)', () => {
    try {
      Object.assign(process.env, SOCIAL_ENV);
      resetEnvCache();
      const configured = createAuth(drizzleFor(client));
      expect(Object.keys(configured.options.socialProviders ?? {}).sort()).toEqual(['apple', 'google']);
      expect(routed(configured)).toEqual(INVENTORY);
    } finally {
      clearSocialEnv();
      setAuthEnv(BASE);
    }
  });

  it.each([false, true])('every routed path is in exactly one set: used, kept with no client, or refused (verification required: %s)', (required) => {
    const unclassified: string[] = [];
    const doubled: string[] = [];
    for (const path of Object.keys(routed())) {
      const sets = Object.entries(setsFor(required)).filter(([, paths]) => paths.includes(path)).map(([name]) => name);
      if (sets.length === 0) unclassified.push(path);
      if (sets.length > 1) doubled.push(`${path}: ${sets.join(' + ')}`);
    }
    expect({ unclassified, doubled }).toEqual({ unclassified: [], doubled: [] });
  });

  it.each([false, true])('no set names a path that is not routed (verification required: %s)', (required) => {
    const routes = routed();
    for (const [name, paths] of Object.entries(setsFor(required))) {
      expect({ name, stray: paths.filter((path) => !(path in routes)) }).toEqual({ name, stray: [] });
    }
  });

  it('eight used, one kept with its reason, and the refused set as counted', () => {
    expect([...USED_AUTH_PATHS].sort()).toEqual(
      ['/jwks', '/request-password-reset', '/reset-password', '/sign-in/email', '/sign-in/social', '/sign-out', '/sign-up/email', '/token']
    );
    // #466 opens only /sign-in/social; the code flow's callback and error page stay refused.
    expect(UNUSED_PARAMETRIC_AUTH_PATHS).toContain('/callback/:id');
    const blocked = blockedAuthPaths(false);
    expect(blocked).toContain('/error');
    expect(Object.keys(KEPT_AUTH_PATHS)).toEqual(['/get-session']);
    for (const reason of Object.values(KEPT_AUTH_PATHS)) expect(reason.length).toBeGreaterThan(20);
    // 15 admin + 5 api-key + change-email, update-user, change-password + 19 unused + 9 one-time-code.
    expect(blocked).toHaveLength(51);
    expect(new Set(blocked).size).toBe(blocked.length);
    expect(UNUSED_PARAMETRIC_AUTH_PATHS).toEqual(['/callback/:id', '/reset-password/:token']);
    expect(UNUSED_AUTH_ROUTE_PREFIXES).toEqual(['/callback/', '/reset-password/']);
  });

  it('verification opens exactly one route of the one-time-code plugin: 11 endpoints, 9 routed (#483)', () => {
    expect(EMAIL_CODE_ENDPOINT_COUNT).toBe(11);
    expect(EMAIL_CODE_PATHS).toHaveLength(9);
    expect(blockedAuthPaths(false)).toEqual(expect.arrayContaining([...EMAIL_CODE_PATHS]));
    const required = blockedAuthPaths(true);
    expect(blockedAuthPaths(false).filter((path) => !required.includes(path))).toEqual(['/email-otp/verify-email']);
    expect(required.filter((path) => !blockedAuthPaths(false).includes(path))).toEqual([]);
  });

  it('the routed surface is the same with verification required', () => {
    try {
      setAuthEnv(BASE, { emailVerificationRequired: true });
      expect(routed(createAuth(drizzleFor(client)))).toEqual(INVENTORY);
    } finally {
      setAuthEnv(BASE);
    }
  });

  it('the server-only endpoints have no route', () => {
    const serverOnly = endpoints()
      .filter(([, e]) => !e.options || !e.path || e.options.metadata?.SERVER_ONLY)
      .map(([name]) => name)
      .sort();
    expect(serverOnly).toEqual(SERVER_ONLY);
    for (const name of SERVER_ONLY) expect((auth.api as unknown as Record<string, Endpoint>)[name]?.path).toBeUndefined();
  });
});

// disabledPaths is read only in the router's onRequest (better-auth 1.7.29
// dist/api/index.mjs:169-171); `auth.api.<name>()` goes through toAuthEndpoints
// (dist/api/to-auth-endpoints.mjs) without the router. So a refused path still
// answers a direct server-side call, and refusing it cannot break one.
describe('a refused path refuses HTTP, not an in-process call', () => {
  const EMAIL = 'routes@example.com';
  const PASSWORD = 'Correct-Horse-9-Battery';

  it('list-sessions: 404 over the handler, answered by auth.api in process', async () => {
    expect(UNUSED_AUTH_PATHS).toContain('/list-sessions');
    expect((await call(auth, '/sign-up/email', { body: { email: EMAIL, password: PASSWORD, name: 'R' } })).status).toBe(200);
    const { token } = await signIn(auth, EMAIL, PASSWORD);
    expect(token).toBeDefined();
    const headers = new Headers({ authorization: `Bearer ${token}` });

    expect((await call(auth, '/list-sessions', { bearer: token })).status).toBe(404);
    const sessions = await auth.api.listSessions({ headers });
    expect(sessions.length).toBeGreaterThanOrEqual(1);

    // The kept probe still answers both ways.
    expect((await call(auth, '/get-session', { bearer: token })).status).toBe(200);
    expect((await auth.api.getSession({ headers }))?.user.email).toBe(EMAIL);
  });

  it('every exact refused path is 404 over the handler', async () => {
    for (const path of [...UNUSED_AUTH_PATHS, ...EMAIL_CODE_PATHS]) {
      const method = INVENTORY[path]?.split(',')[0] ?? 'GET';
      const res = await call(auth, path, { method, body: method === 'GET' ? undefined : {} });
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
  });
});
