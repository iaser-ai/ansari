// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * A social sign-in's requests, as the network sees them (#466, spec section
 * 5): exactly `POST /sign-in/social`, then `GET /token`, and nothing else;
 * no request ever names `/get-session`. The real context and the real
 * apps/auth client run against a recording fetch; only storage is stood in.
 */
vi.mock('@/lib/auth/store', () => ({
  // A signed-in guest is restored, so start-up makes no request of its own.
  loadSession: vi.fn(async () => ({
    accessToken: 'guest-jwt',
    sessionToken: 'guest-session',
    firstName: '',
    lastName: '',
    isGuest: true,
  })),
  saveSession: vi.fn(async () => {}),
  clearSession: vi.fn(async () => {}),
  loadGuestCredentials: vi.fn(async () => null),
  saveGuestCredentials: vi.fn(async () => {}),
  clearGuestCredentials: vi.fn(async () => {}),
}));

import { saveSession } from '@/lib/auth/store';
import { AuthProvider, useAuth } from '@/lib/auth/context';

const requests: { method: string; url: string; body: unknown }[] = [];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(String(url));
    requests.push({
      method: init.method ?? 'GET',
      url: String(url),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    if (pathname.endsWith('/sign-in/social')) {
      return json(200, {
        redirect: false,
        token: 'social-session',
        user: { id: 'u1', first_name: 'Amina', last_name: null },
      });
    }
    if (pathname.endsWith('/token')) return json(200, { token: 'social-jwt' });
    return json(404, {});
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let ctx!: ReturnType<typeof useAuth>;
function Probe() {
  ctx = useAuth();
  return null;
}

describe('a social sign-in', () => {
  it('sends exactly POST /sign-in/social then GET /token, and becomes the session', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(ctx.status).toBe('signedIn'));
    expect(requests).toEqual([]);

    const idToken = { token: 'google.id.token', nonce: 'n'.repeat(64) };
    await act(() => ctx.submitProviderToken('google', idToken));

    expect(requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'POST /api/auth/sign-in/social',
      'GET /api/auth/token',
    ]);
    expect(requests[0]?.body).toEqual({ provider: 'google', idToken });
    expect(requests.some((r) => r.url.includes('get-session'))).toBe(false);
    // A real account now, not the guest it replaced.
    expect(ctx.isGuest).toBe(false);
    expect(ctx.session).toMatchObject({
      sessionToken: 'social-session',
      accessToken: 'social-jwt',
      firstName: 'Amina',
      lastName: '',
      isGuest: false,
    });
    expect(vi.mocked(saveSession)).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionToken: 'social-session', isGuest: false }),
      expect.anything(),
    );
  });
});
