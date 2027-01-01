// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Sign-up, code and guests as the network sees them, while the service requires a
 * proven address and while it does not (#483). The real context and the real
 * apps/auth client run against a small stand-in for the service; storage is stood
 * in too. apps/auth/tests/frontend-client.test.ts holds the client to the service.
 */
type Guest = { email: string; password: string };
const device = vi.hoisted(() => ({ session: null as { sessionToken: string } | null, guest: null as Guest | null }));
vi.mock('@/lib/auth/store', () => ({
  loadSession: async () => device.session,
  saveSession: async (session: { sessionToken: string }) => void (device.session = session),
  clearSession: async () => void (device.session = null),
  loadGuestCredentials: async () => device.guest,
  saveGuestCredentials: async (guest: Guest) => void (device.guest = guest),
  clearGuestCredentials: async () => void (device.guest = null),
}));

import { needsCode } from '@/lib/auth/api';
import { AuthProvider, useAuth } from '@/lib/auth/context';
import { isGuestAddress } from '@/lib/auth/guest';

const PERSON = { email: 'amina@example.com', password: 'Strong-pass-123!' };
const CODE = '123456';

const service = {
  required: true,
  accounts: new Map<string, { password: string; verified: boolean }>(),
  /** Answers one request in place of the service, once. */
  instead: null as null | ((path: string) => Response | null),
  asked: [] as string[],
  ended: [] as string[],
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function answer(path: string, body: Record<string, string>, bearer: string): Response {
  const account = service.accounts.get(body.email ?? '');
  const session = () =>
    json(200, { token: `session-${body.email}`, user: { id: 'u', first_name: null, last_name: null, emailVerified: account?.verified } });
  switch (path) {
    case '/sign-up/email': {
      if (account) return json(409, { code: 'USER_ALREADY_EXISTS', message: 'taken' });
      const verified = isGuestAddress(body.email!);
      service.accounts.set(body.email!, { password: body.password!, verified });
      return service.required ? json(200, { token: null, user: { id: 'u', emailVerified: verified } }) : session();
    }
    case '/sign-in/email':
      if (account?.password !== body.password) return json(401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'no' });
      if (service.required && !account?.verified) return json(403, { code: 'EMAIL_NOT_VERIFIED', message: 'no' });
      return session();
    case '/email-otp/verify-email':
      if (!account || body.otp !== CODE) return json(400, { code: 'INVALID_OTP', message: 'no' });
      account.verified = true;
      return json(200, { status: true, token: null });
    case '/token':
      return json(200, { token: `jwt-${bearer}` });
    case '/sign-out':
      service.ended.push(bearer);
      return json(200, { success: true });
    default:
      return json(404, {});
  }
}

let ctx!: ReturnType<typeof useAuth>;
function Probe() {
  ctx = useAuth();
  return null;
}

beforeEach(async () => {
  localStorage.clear();
  Object.assign(device, { session: null, guest: null });
  service.accounts.clear();
  Object.assign(service, { required: true, instead: null, asked: [], ended: [] });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname.replace('/api/auth', '');
    service.asked.push(path);
    const special = service.instead?.(path);
    if (special) {
      service.instead = null;
      return special;
    }
    const bearer = (new Headers(init.headers).get('authorization') ?? '').replace('Bearer ', '');
    return answer(path, init.body ? JSON.parse(String(init.body)) : {}, bearer);
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(ctx.status).toBe('signedOut'));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** What a call ends in: its error, or what it answered. */
async function end(call: () => Promise<unknown>): Promise<unknown> {
  let outcome: unknown;
  await act(async () => {
    outcome = await call().catch((error: unknown) => error);
  });
  return outcome;
}
const guestSession = () => `session-${device.guest?.email}`;

describe('with the rule on', () => {
  it('a guest signs up, then asks for a code, and is the guest until the code is accepted', async () => {
    await end(() => ctx.loginAsGuest());
    expect(service.asked).toEqual(['/sign-up/email', '/sign-in/email', '/token']);
    const guest = guestSession();
    expect(ctx).toMatchObject({ isGuest: true, session: { sessionToken: guest } });

    service.asked = [];
    expect(needsCode(await end(() => ctx.register(PERSON)))).toBe(true);
    expect(ctx.session?.sessionToken).toBe(guest);
    expect(await end(() => ctx.confirmEmail(PERSON.email, PERSON.password, '000000'))).toMatchObject({ code: 'INVALID_OTP' });
    expect(ctx.session?.sessionToken).toBe(guest);
    expect(service.asked).toEqual(['/sign-up/email', '/email-otp/verify-email']);

    service.asked = [];
    expect(await end(() => ctx.confirmEmail(PERSON.email, PERSON.password, CODE))).toBeUndefined();
    expect(service.asked).toEqual(['/email-otp/verify-email', '/sign-in/email', '/token']);
    expect(ctx).toMatchObject({ isGuest: false, session: { sessionToken: `session-${PERSON.email}` } });
  });

  it('a guest whose log-in after the sign-up failed: the next tap is the same account', async () => {
    service.instead = (path) => (path === '/sign-in/email' ? json(503, {}) : null);
    expect(await end(() => ctx.loginAsGuest())).toMatchObject({ endpoint: 'sign-in', status: 503 });
    expect(ctx.status).toBe('signedOut');
    await end(() => ctx.loginAsGuest());
    expect([...service.accounts.keys()]).toEqual([device.guest?.email]);
    expect(ctx).toMatchObject({ isGuest: true, session: { sessionToken: guestSession() } });
  });

  it("a guest that gives way to another tab's ends the session its log-in made (#567)", async () => {
    const other = { email: 'guest_abcdefghij@ansari.chat', password: 'Other-pass-123!' };
    service.accounts.set(other.email, { password: other.password, verified: true });
    service.instead = (path) => {
      if (path === '/sign-in/email') device.guest = other;
      return null;
    };
    await end(() => ctx.loginAsGuest());
    const own = [...service.accounts.keys()].find((email) => email !== other.email);
    expect(own).toBeDefined();
    expect(service.ended).toEqual([`session-${own}`]);
    expect(device.guest).toEqual(other);
    expect(ctx.session?.sessionToken).toBe(`session-${other.email}`);
  });
});

describe('with the rule off', () => {
  beforeEach(() => void (service.required = false));

  it.each([
    ['a guest', () => ctx.loginAsGuest()],
    ['a person', () => ctx.register(PERSON)],
  ])('%s signs up with no request more than before', async (_who, signUp) => {
    await end(signUp);
    expect(service.asked).toEqual(['/sign-up/email', '/token']);
    expect(ctx.status).toBe('signedIn');
  });
});
