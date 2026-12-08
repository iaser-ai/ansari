// better-auth 1.7.29 facts phase 3 of #466 is built on, each pinned so a bump
// that changes one fails here by name.
import type { PGlite } from '@electric-sql/pglite';
import { formCsrfMiddleware } from 'better-auth/api';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAuth, type Auth } from '../../src/index';
import { APPLE_JWKS_URL, GOOGLE_JWKS_URL } from '../../src/social/jwks-cache';
import { drizzleFor, migrate, setAuthEnv } from '../helpers/auth-db';
import { BASE } from '../helpers/http';
import { clearSocialEnv, googleClaims, KeyEndpoints, NONCE, setSocialEnv, signToken, testKey, type TestKey } from './helpers';

let client: PGlite;
let auth: Auth;
let gKey: TestKey;
const after = vi.fn(async () => {});

beforeAll(async () => {
  setAuthEnv(BASE);
  setSocialEnv();
  client = await migrate();
  gKey = await testKey('g1');
  const endpoints = new KeyEndpoints();
  endpoints.sets.set(GOOGLE_JWKS_URL, [gKey.jwk]);
  endpoints.sets.set(APPLE_JWKS_URL, []);
  auth = createAuth(drizzleFor(client), { after, social: { fetch: endpoints.fetch, logRole: () => {} } });
});

afterAll(async () => {
  clearSocialEnv();
  await client?.close();
});

/** POST /api/auth/sign-in/social through `auth.handler`, as apps/auth calls it. */
async function handle(body: unknown): Promise<Response> {
  return auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, 'x-real-ip': '203.0.113.50' },
      body: JSON.stringify(body),
    })
  );
}

const validBody = async (overrides = {}) => ({
  provider: 'google',
  idToken: { token: await signToken(googleClaims(overrides), { key: gKey }), nonce: NONCE },
});

describe('the origin rule (S8)', () => {
  type Endpoint = { options?: { use?: unknown[] } };
  const api = () => auth.api as unknown as Record<string, Endpoint>;

  it('formCsrfMiddleware is exported from better-auth/api under that name', () => {
    expect(typeof formCsrfMiddleware).toBe('function');
  });

  it('/sign-in/email carries it, /sign-in/social does not (dist/api/routes/sign-in.mjs:246, :118-149)', () => {
    expect(api().signInEmail?.options?.use).toContain(formCsrfMiddleware);
    expect(api().signInSocial?.options?.use ?? []).not.toContain(formCsrfMiddleware);
  });
});

describe('hooks', () => {
  it('a request refused in hooks.before never reaches hooks.after (dispatch.mjs:105-108), so apps/auth counts refusals on the final answer', async () => {
    after.mockClear();
    const refused = await handle({ provider: 'google' });
    expect(refused.status).toBe(400);
    expect(after).not.toHaveBeenCalled();
    const accepted = await handle(await validBody());
    expect(accepted.status).toBe(200);
    expect(after).toHaveBeenCalled();
  });
});

describe('the ID-token branch redirects on a database failure', () => {
  it.each(['findAccountOwnerByKey', 'findUserByEmail'] as const)(
    'a failure at %s answers 302 to /error from auth.handler itself (link-account.mjs:111-118, :158-163), which is why apps/auth rewrites it',
    async (method) => {
      const context = await auth.$context;
      const failing = vi.spyOn(context.internalAdapter, method).mockRejectedValue(new Error('connection terminated'));
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const res = await handle(await validBody());
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toMatch(/\/api\/auth\/error\?error=internal_server_error$/);
      } finally {
        failing.mockRestore();
        quiet.mockRestore();
      }
    }
  );
});
