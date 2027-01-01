// The admin plugin's HTTP surface, the api-key plugin's surface (spec 329), change-email,
// update-user and change-password never answer (spec 300; scenario 28), nor does any routed
// endpoint no Ansari client calls (#467). The admin endpoints are
// enumerated from the installed package, so a better-auth upgrade that adds one
// is covered without editing this file. Every request carries a VALID admin
// session, so a pass cannot come from a missing or non-admin session.
import { request } from 'node:http';

import {
  API_KEY_ENDPOINT_COUNT,
  API_KEY_PATHS,
  blockedAuthPaths,
  EMAIL_CODE_PATHS,
  KEPT_AUTH_PATHS,
  UNUSED_AUTH_PATHS,
  USED_AUTH_PATHS,
  VERIFY_EMAIL_PATH,
} from '@ansari/auth';
import { admin } from 'better-auth/plugins';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { canonicalPath, createBlockedPathCheck } from '../src/middleware/blocked-paths';
import {
  send,
  signIn,
  signUp,
  startService,
  STRONG_PASSWORD,
  type Service,
} from './helpers/service';
import { pathVariants, sendRaw } from './helpers/path-variants';

/** Verification not required, as the service below runs. */
const BLOCKED = blockedAuthPaths(false);
const isBlockedPath = createBlockedPathCheck(false);

let service: Service;
let adminToken: string;

const ADMIN_USER = 'operator@example.com';

beforeAll(async () => {
  service = await startService();
  expect((await signUp(service, ADMIN_USER)).status).toBe(200);
  await service.client.query(`update auth.users set role = 'admin' where email = $1`, [ADMIN_USER]);
  const res = await signIn(service, ADMIN_USER, STRONG_PASSWORD);
  expect(res.status).toBe(200);
  adminToken = ((await res.json()) as { token: string }).token;
});

afterAll(async () => {
  await service?.close();
});

type ApiEndpoint = { path?: string; options?: { method?: string | string[] } };

/** The admin plugin's endpoints, walked from the running instance's `auth.api`. */
function adminEndpoints(): { path: string; method: string }[] {
  return Object.values(service.auth.api as unknown as Record<string, ApiEndpoint>)
    .filter((e) => typeof e.path === 'string' && e.path.startsWith('/admin/'))
    .map((e) => {
      const method = e.options?.method;
      return { path: e.path as string, method: (Array.isArray(method) ? method[0] : method) ?? 'POST' };
    });
}

/** A routed path's first method, from the running instance (`/callback/:id` → GET). */
function methodOf(path: string): string {
  const endpoint = Object.values(service.auth.api as unknown as Record<string, ApiEndpoint>).find((e) => e.path === path);
  const method = endpoint?.options?.method;
  expect(method, `${path} is routed`).toBeDefined();
  return (Array.isArray(method) ? method[0] : method) ?? 'GET';
}

/** The variants a router could still map to the same endpoint (helpers/path-variants.ts). */
const variants = (path: string) => pathVariants('/api/auth', path);

/** Sent raw, so a dot-segment or backslash variant reaches the server as spelled (fetch would resolve it first). */
async function expectBlocked(baseUrl: string, path: string, method: string, headers: Record<string, string> = {}) {
  const res = await sendRaw(baseUrl, path, {
    method,
    bearer: adminToken,
    headers,
    body: method === 'GET' ? undefined : '{}',
  });
  expect({ path, ...res }).toEqual({ path, status: 404, body: '' });
}

describe('the admin session is real', () => {
  it('the admin token is accepted by the admin plugin in process', async () => {
    const res = await service.auth.api.listUsers({
      headers: new Headers({ authorization: `Bearer ${adminToken}` }),
      query: {},
      asResponse: true,
    });
    expect(res.status).toBe(200);
  });
});

describe('the admin surface, from the installed package', () => {
  it('enumerates the same endpoints as the admin plugin, impersonation included', () => {
    const fromApi = adminEndpoints().map((e) => e.path).sort();
    const fromPlugin = Object.values(admin().endpoints).map((e) => e.path).sort();
    expect(fromApi).toEqual(fromPlugin);
    expect(fromApi).toContain('/admin/impersonate-user');
    expect(fromApi).toContain('/admin/set-role');
    expect(fromApi.length).toBeGreaterThanOrEqual(14);
    expect(BLOCKED).toEqual(expect.arrayContaining(fromApi));
  });

  it('every admin endpoint and each of its variants gets the block response', async () => {
    for (const { path, method } of adminEndpoints()) {
      for (const variant of variants(path)) await expectBlocked(service.publicUrl, variant, method);
    }
  });
});

// The api-key plugin's surface (spec 329): keys are created, listed and changed
// only by apps/auth's operator script, so every path under /api/auth/api-key is
// refused, the two server-only endpoints' would-be paths included.
describe('the api-key surface, from the installed package', () => {
  const methodOf: Record<string, string> = {
    '/api-key/create': 'POST',
    '/api-key/update': 'POST',
    '/api-key/delete': 'POST',
    '/api-key/get': 'GET',
    '/api-key/list': 'GET',
  };

  it('blocks exactly the five routed api-key endpoints, none undefined', () => {
    expect([...API_KEY_PATHS].sort()).toEqual(Object.keys(methodOf).sort());
    expect(BLOCKED).toEqual(expect.arrayContaining([...API_KEY_PATHS]));
    expect(BLOCKED).not.toContain(undefined);
  });

  it('every api-key endpoint, each variant and a suffixed path get the block response', async () => {
    for (const path of API_KEY_PATHS) {
      const method = methodOf[path] ?? 'POST';
      for (const variant of [...variants(path), `/api/auth${path}/suffix`]) {
        await expectBlocked(service.publicUrl, variant, method);
      }
    }
  });

  it('the server-only endpoints are blocked under the prefix too', async () => {
    for (const path of ['/api-key/verify', '/api-key/delete-all-expired-api-keys', '/api-key']) {
      await expectBlocked(service.publicUrl, `/api/auth${path}`, 'POST');
    }
  });

  // The plugin-upgrade guard (#314, owner request 2026-11-11). The plugin's
  // docs advertise `POST /api-key/verify`, but no published version routes it
  // (1.7.7, 1.7.20, 1.7.29 and 1.8.0-beta.7 all mark verifyApiKey serverOnly). The MCP
  // verify route calls it in process; if a plugin bump ever gives it a path,
  // these fail loudly, and the blocked-path prefix rule must still refuse it.
  // Re-check both on every @better-auth/api-key upgrade.
  it('verifyApiKey stays server-only: no path, 7 endpoints, 5 routed', () => {
    const endpoint = service.auth.api.verifyApiKey as unknown as ApiEndpoint;
    expect(endpoint.path).toBeUndefined();
    expect(API_KEY_ENDPOINT_COUNT).toBe(7);
    expect(API_KEY_PATHS).toHaveLength(5);
    expect(API_KEY_PATHS).not.toContain('/api-key/verify');
  });

  it('POST /api/auth/api-key/verify and its case and trailing-slash variants are refused today', async () => {
    for (const variant of [...variants('/api-key/verify'), '/api/auth/API-KEY/VERIFY', '/api/auth/api-key/verify/']) {
      await expectBlocked(service.publicUrl, variant, 'POST');
    }
  });

  it('a path that only starts with "api-key" is not blocked', () => {
    expect(isBlockedPath('/api/auth/api-keys')).toBe(false);
    expect(isBlockedPath('/api/auth/api-key-x')).toBe(false);
  });
});

describe('change-email, update-user and change-password', () => {
  it.each(['/change-email', '/update-user', '/change-password'])('%s and its variants get the block response', async (path) => {
    for (const variant of variants(path)) {
      await expectBlocked(service.publicUrl, variant, 'POST');
    }
  });

  it('the profile is unchanged', async () => {
    await send(service.publicUrl, '/api/auth/update-user', {
      bearer: adminToken,
      body: { name: 'Changed' },
    });
    const { rows } = await service.client.query<{ name: string }>(
      'select name from auth.users where email = $1',
      [ADMIN_USER]
    );
    expect(rows[0]?.name).toBe('Test User');
  });

  // Better Auth's change-password checks only the length and, by default,
  // keeps the other sessions alive; it must not answer at all.
  it('the password is unchanged, and the other sessions live on', async () => {
    const res = await send(service.publicUrl, '/api/auth/change-password', {
      bearer: adminToken,
      body: { currentPassword: STRONG_PASSWORD, newPassword: 'aaaaaaaa', revokeOtherSessions: false },
    });
    expect(res.status).not.toBe(200);
    expect((await signIn(service, ADMIN_USER, 'aaaaaaaa')).status).toBe(401);
    expect((await signIn(service, ADMIN_USER, STRONG_PASSWORD)).status).toBe(200);
    expect((await send(service.publicUrl, '/api/auth/get-session', { bearer: adminToken })).status).toBe(200);
  });
});

// The routed endpoints no Ansari client calls (#467): the exact paths, and the two
// parametric routes by prefix, with a concrete segment, since `disabledPaths` can
// never match `/callback/google`.
describe('the unused routes (#467)', () => {
  it.each([...UNUSED_AUTH_PATHS])('%s and its variants get the block response', async (path) => {
    const method = methodOf(path);
    for (const variant of variants(path)) await expectBlocked(service.publicUrl, variant, method);
  });

  it.each([
    ['/callback/google', 'GET'],
    ['/callback/google', 'POST'],
    ['/callback/apple', 'POST'],
    ['/callback/anything/deeper', 'GET'],
    ['/reset-password/0123456789abcdefghij', 'GET'],
    ['/reset-password/x', 'GET'],
  ])('%s (%s) and its variants get the block response', async (path, method) => {
    for (const variant of [...variants(path), `/api/auth${path}?callbackURL=/x`]) {
      await expectBlocked(service.publicUrl, variant, method);
    }
  });

  it('every routed path is used, kept, or blocked by this middleware', () => {
    const routes = Object.values(service.auth.api as unknown as Record<string, ApiEndpoint>)
      .map((e) => e.path)
      .filter((path): path is string => typeof path === 'string');
    for (const path of routes) {
      const concrete = path.replace(/:[a-z]+/i, 'x');
      const open = USED_AUTH_PATHS.includes(path) || path in KEPT_AUTH_PATHS;
      expect({ path, blocked: isBlockedPath(`/api/auth${concrete}`) }).toEqual({ path, blocked: !open });
    }
  });
});

// The one-time-code plugin (#483). With verification required, the verify route
// opens in its exact spelling only: email-verification.test.ts.
describe('the one-time-code surface, with verification not required', () => {
  it.each([...EMAIL_CODE_PATHS])('%s and its variants get the block response', async (path) => {
    for (const variant of variants(path)) await expectBlocked(service.publicUrl, variant, 'POST');
  });

  it('required, the middleware lets the verify route through and refuses the other eight', () => {
    const check = createBlockedPathCheck(true);
    expect(EMAIL_CODE_PATHS.filter((path) => !check(`/api/auth${path}`))).toEqual([VERIFY_EMAIL_PATH]);
  });
});

describe('near misses still reach Better Auth', () => {
  it.each([...USED_AUTH_PATHS, ...Object.keys(KEPT_AUTH_PATHS)])('%s is not blocked', (path) => {
    expect(isBlockedPath(`/api/auth${path}`)).toBe(false);
    expect(isBlockedPath(`/api/auth${path}?x=1`)).toBe(false);
  });

  // Each used route answers from Better Auth itself: not the block response
  // (404 with an empty body). No bearer, so no session is touched.
  it.each([...USED_AUTH_PATHS])('%s answers from Better Auth', async (path) => {
    const method = methodOf(path);
    const res = await send(service.publicUrl, `/api/auth${path}`, { method, body: method === 'GET' ? undefined : {} });
    const body = await res.text();
    expect({ path, blocked: res.status === 404 && body === '' }).toEqual({ path, blocked: false });
  });

  it('paths that only start like an unused route are not blocked', () => {
    for (const path of [
      '/api/auth/reset-password',
      '/api/auth/reset-password-x',
      '/api/auth/callback',
      '/api/auth/callbacks/google',
      '/api/auth/ok-x',
      '/api/auth/error-x',
      '/api/auth/sign-in/socialx',
      '/api/auth/get-session',
    ]) {
      expect({ path, blocked: isBlockedPath(path) }).toEqual({ path, blocked: false });
    }
  });

  it('get-session answers for the admin session', async () => {
    const res = await send(service.publicUrl, '/api/auth/get-session', { bearer: adminToken });
    expect(res.status).toBe(200);
  });

  it('a path that only starts with "admin" is not blocked', () => {
    expect(isBlockedPath('/api/auth/administrator')).toBe(false);
    expect(isBlockedPath('/api/auth/update-user-x')).toBe(false);
    expect(isBlockedPath('/api/auth/change-password-x')).toBe(false);
    expect(isBlockedPath('/api/auth/sign-in/email')).toBe(false);
  });
});

describe('canonicalPath', () => {
  it.each([
    ['/api/auth/ADMIN/Set-Role/', '/api/auth/admin/set-role'],
    ['/api/auth/%61dmin/set-role', '/api/auth/admin/set-role'],
    ['/api/auth/%2561dmin/set-role', '/api/auth/admin/set-role'],
    ['/api/auth//admin///set-role', '/api/auth/admin/set-role'],
    ['/api/auth/x/../admin/./set-role', '/api/auth/admin/set-role'],
    ['/api/auth\\admin\\set-role', '/api/auth/admin/set-role'],
    ['/api/auth/admin%2Fset-role?y=1#z', '/api/auth/admin/set-role'],
    ['http://auth.example/api/auth/admin/set-role', '/api/auth/admin/set-role'],
    ['HTTPS://auth.example:3100/api/auth/Change-Password/', '/api/auth/change-password'],
    ['/', '/'],
  ])('%s → %s', (raw, expected) => {
    expect(canonicalPath(raw)).toBe(expected);
  });

  // A request line may carry an absolute-form target (RFC 9112 3.2.2), which
  // Node passes through as req.url. Sent raw, on the wire.
  it('an absolute-form request target gets the block response', async () => {
    for (const base of [service.publicUrl]) {
      const { port } = new URL(base);
      for (const target of [
        `http://localhost:${port}/api/auth/admin/list-users`,
        `http://localhost:${port}/api/auth/change-password`,
        ...API_KEY_PATHS.map((path) => `http://localhost:${port}/api/auth${path}`),
        `http://localhost:${port}/api/auth/API-KEY/list`,
        ...UNUSED_AUTH_PATHS.map((path) => `http://localhost:${port}/api/auth${path}`),
        `http://localhost:${port}/api/auth/callback/google`,
        `http://localhost:${port}/api/auth/reset-password/0123456789abcdefghij`,
        `HTTP://LOCALHOST:${port}/api/auth/Callback/google/`,
      ]) {
        const status = await new Promise<number>((resolve, reject) => {
          const req = request(
            {
              host: '127.0.0.1',
              port: Number(port),
              method: 'POST',
              path: target,
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${adminToken}`,
              },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
            }
          );
          req.on('error', reject);
          req.end('{}');
        });
        expect({ base, target, status }).toEqual({ base, target, status: 404 });
      }
    }
  });

  it('malformed percent-encoding is refused', () => {
    expect(canonicalPath('/api/auth/%E0%A4%A')).toBeNull();
    expect(isBlockedPath('/api/auth/%E0%A4%A')).toBe(true);
  });
});
