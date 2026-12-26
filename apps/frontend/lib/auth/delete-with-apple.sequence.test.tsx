// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Deletion with Apple as the network sees it (#466, S10). The real auth
 * context and the real clients run against a recording fetch; only storage
 * and Apple's sheet are stood in for. apps/api's DELETE must be
 * byte-identical with and without the Apple step, and the Apple step must be
 * exactly: a fresh /token, the revoke with `{code, client}`.
 */
vi.mock('@/lib/auth/store', () => ({
  loadSession: vi.fn(async () => ({
    accessToken: 'old-jwt',
    sessionToken: 'live-session',
    firstName: 'Amina',
    lastName: 'Yusuf',
    isGuest: false,
  })),
  saveSession: vi.fn(async () => {}),
  clearSession: vi.fn(async () => {}),
  loadGuestCredentials: vi.fn(async () => null),
  saveGuestCredentials: vi.fn(async () => {}),
  clearGuestCredentials: vi.fn(async () => {}),
}));
vi.mock('@/lib/auth/providers/google', () => ({ clearGoogleAccount: vi.fn(async () => {}) }));

import { AuthProvider, useAuth } from '@/lib/auth/context';
import { authApi } from '@/lib/auth/client';
import { deleteWithApple } from '@/lib/auth/delete-with-apple';
import { setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

type Recorded = { method: string; url: string; headers: Record<string, string>; body: string | null };
const requests: Recorded[] = [];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  requests.length = 0;
  setBaseUrl('https://api.test');
  let minted = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    requests.push({ method: init.method ?? 'GET', url: String(url), headers, body: typeof init.body === 'string' ? init.body : null });
    const { pathname } = new URL(String(url));
    if (pathname.endsWith('/api/auth/token')) return json(200, { token: `jwt-${++minted}` });
    if (pathname.endsWith('/api/account/apple/revoke')) return new Response(null, { status: 204 });
    if (pathname === '/api/v2/users/me') return new Response(null, { status: 204 });
    return json(404, {});
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setBaseUrl(null);
});

let ctx!: ReturnType<typeof useAuth>;
function Probe() {
  ctx = useAuth();
  return null;
}

async function mounted() {
  // Each run is a browser of its own: the session of the last one has ended (#535).
  localStorage.clear();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(ctx.status).toBe('signedIn'));
}

async function run(appleLinked: 'linked' | 'not-linked') {
  await mounted();
  await act(async () => {
    await deleteWithApple({
      appleLinked,
      client: 'ios',
      requestCode: async () => ({ kind: 'code', code: 'fresh-code' }),
      freshJwt: ctx.freshAccountToken,
      revoke: (jwt, code, client) => authApi.revokeApple(jwt, code, client),
      deleteAccount: ctx.deleteAccount,
      checkSession: ctx.checkSession,
      onRevoked: () => {},
    });
  });
  return requests.map((r) => ({ ...r, path: `${r.method} ${new URL(r.url).pathname}` }));
}

const strip = ({ method, url, headers, body }: Recorded) => ({ method, url, headers, body });

describe('the requests of a deletion', () => {
  it("with Apple: /token, the revoke with exactly {code, client}, /token, then apps/api's DELETE", async () => {
    const seen = await run('linked');
    // After the DELETE the device is signed out; not part of this.
    const upToDelete = seen.slice(0, seen.findIndex((r) => r.path === 'DELETE /api/v2/users/me') + 1);
    expect(upToDelete.map((r) => r.path)).toEqual([
      'GET /api/auth/token',
      'POST /api/account/apple/revoke',
      'GET /api/auth/token',
      'DELETE /api/v2/users/me',
    ]);
    const revoke = seen[1];
    expect(JSON.parse(String(revoke?.body))).toEqual({ code: 'fresh-code', client: 'ios' });
    expect(revoke?.headers.authorization).toBe('Bearer jwt-1');
  });

  it("apps/api's DELETE is byte-identical with and without the Apple step", async () => {
    const plain = (await run('not-linked')).filter((r) => r.path === 'DELETE /api/v2/users/me');
    cleanup();
    requests.length = 0;
    const withApple = (await run('linked')).filter((r) => r.path === 'DELETE /api/v2/users/me');
    expect(plain).toHaveLength(1);
    expect(withApple).toHaveLength(1);
    // The bearer is the JWT minted just before the DELETE in each run.
    const normalise = (r: Recorded) => ({ ...strip(r), headers: { ...r.headers, authorization: 'Bearer <fresh>' } });
    expect(normalise(withApple[0] as Recorded)).toEqual(normalise(plain[0] as Recorded));
    expect(plain[0]?.headers.authorization).toMatch(/^Bearer jwt-\d+$/);
  });
});
