// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A deletion belongs to the account that confirmed it (#535). The page runs under
 * the real session provider, its storage and the real clients; `fetch` is a small
 * server that can be made to wait at any request, and Apple's sheet is a double.
 */
vi.mock('expo-router', () => ({ router: { replace: () => {}, push: () => {} } }));
vi.mock('expo-secure-store', () => ({}));
vi.mock('@/components/PressableScale', async () => {
  const { Pressable } = await import('react-native');
  return { PressableScale: Pressable };
});
vi.mock('@/components/AuthPage', () => ({
  AuthPage: ({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) => (
    <div>
      <h1>{title}</h1>
      <p>{subtitle}</p>
      {children}
    </div>
  ),
  authPageStyles: {},
}));
vi.mock('@/lib/auth/providers/google', () => ({ clearGoogleAccount: async () => {} }));
const requestAppleCode = vi.hoisted(() => vi.fn<() => Promise<{ kind: string; code?: string }>>());
vi.mock('@/lib/auth/apple-code', () => ({
  APPLE_REVOKE_CLIENT: 'ios',
  appleCodeOffered: () => true,
  prepareAppleCode: () => {},
  requestAppleCode,
}));

import DeleteAccountScreen from '@/app/delete-account';
import { AuthProvider, useAuth } from '@/lib/auth/context';
import { setAuthTokenGetter, setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

const TOKEN = 'GET /api/auth/token';
const LINKED = 'GET /api/account/me';
const REVOKE = 'POST /api/account/apple/revoke';
const DELETE = 'DELETE /api/v2/users/me';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const jwtOf = (account: string) => `h.${btoa(JSON.stringify({ sub: account }))}.s`;
/** Whose request it is: a session token is the account's name, and a JWT carries it. */
const accountOf = (bearer: string) =>
  bearer.startsWith('h.') ? (JSON.parse(atob(bearer.split('.')[1]!)) as { sub: string }).sub : bearer;

/** Every request, as "METHOD /path account". */
let calls: string[] = [];
/** What a request waits for, and what it answers instead, by the same name. */
let waits: Record<string, Promise<void>> = {};
let replies: Record<string, () => Response> = {};

async function server(url: string, init: RequestInit = {}): Promise<Response> {
  const route = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
  const bearer = new Headers(init.headers).get('authorization')?.replace('Bearer ', '') ?? '';
  const call = `${route} ${accountOf(bearer)}`;
  calls.push(call);
  await waits[call];
  if (replies[call]) return replies[call]!();
  switch (route) {
    case 'POST /api/auth/sign-in/email': {
      const name = (JSON.parse(init.body as string) as { email: string }).email.split('@')[0]!;
      return json({ token: name, user: { id: name, name } });
    }
    case TOKEN:
      return json({ token: jwtOf(bearer) });
    case LINKED:
      return json({ apple_linked: true });
    case REVOKE:
    case DELETE:
      return new Response(null, { status: 204 });
    case 'POST /api/auth/sign-out':
      return json({ success: true });
    default:
      throw new Error(`No reply for ${call}`);
  }
}

let auth!: ReturnType<typeof useAuth>;
function Page() {
  auth = useAuth();
  return <DeleteAccountScreen />;
}

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await act(() => vi.advanceTimersByTimeAsync(10));
};
const press = async (testID: string) => {
  fireEvent.click(screen.getByTestId(testID));
  await settle();
};
const logIn = async (name: string) => {
  await act(() => auth.login(`${name}@x.org`, 'password'));
  await settle();
};
/** Makes a request wait, and gives what lets it go on. */
function hold(call: string) {
  let release!: () => void;
  waits[call] = new Promise((resolve) => (release = resolve));
  return async () => {
    delete waits[call];
    release();
    await settle();
  };
}
/** The requests that disconnect or delete anything. */
const done = () => calls.filter((call) => call.startsWith(REVOKE) || call.startsWith(DELETE));
const shown = () => document.querySelector('h1')!.textContent;
const isBusy = (testID: string) => screen.getByTestId(testID).getAttribute('aria-disabled') === 'true';

beforeEach(async () => {
  vi.useFakeTimers();
  setBaseUrl('https://api.test');
  calls = [];
  waits = {};
  replies = {};
  localStorage.clear();
  requestAppleCode.mockReset().mockResolvedValue({ kind: 'code', code: 'fresh-code' });
  vi.stubGlobal('fetch', server);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <Page />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await settle();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setBaseUrl(null);
});

/** Bilal is on the first step, and nothing of Amina's run is on the page. */
function onBilalsFirstStep() {
  expect(auth.session?.sessionToken).toBe('bilal');
  expect(shown()).toBe('Delete your account');
  expect(screen.queryByTestId('delete-start')).not.toBeNull();
  expect(screen.queryByTestId('delete-error')).toBeNull();
  expect(screen.queryByTestId('delete-apple-choice')).toBeNull();
}

/** Bilal's own deletion still asks Apple, and is for Bilal alone. */
async function bilalDeletes() {
  const before = done().length;
  requestAppleCode.mockClear();
  requestAppleCode.mockResolvedValue({ kind: 'code', code: 'fresh-code' });
  await press('delete-start');
  expect(isBusy('delete-confirm')).toBe(false);
  await press('delete-confirm');
  expect(requestAppleCode).toHaveBeenCalledTimes(1);
  expect(done().slice(before)).toEqual([`${REVOKE} bilal`, `${DELETE} bilal`]);
  expect(shown()).toBe('Your account has been deleted');
  expect(auth.session).toBeNull();
}

describe('another account signs in while a deletion is under way', () => {
  const confirm = async () => {
    await press('delete-start');
    await press('delete-confirm');
  };
  const sheet = () => {
    let answer!: () => void;
    requestAppleCode.mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve({ kind: 'code', code: 'fresh-code' }))),
    );
    return async () => {
      answer();
      await settle();
    };
  };

  /** Where it waits, how that is arranged, and what has gone out for Amina by the end. */
  const points: [string, () => Promise<() => Promise<void>>, string[]][] = [
    [
      'the read of whether Apple is linked',
      async () => {
        const release = hold(`${LINKED} amina`);
        await logIn('amina');
        await press('delete-start');
        expect(isBusy('delete-confirm')).toBe(true);
        return release;
      },
      [],
    ],
    [
      'Apple’s sheet',
      async () => {
        await logIn('amina');
        const release = sheet();
        await confirm();
        expect(requestAppleCode).toHaveBeenCalledTimes(1);
        return release;
      },
      [],
    ],
    [
      'the JWT for the disconnection',
      async () => {
        await logIn('amina');
        const release = hold(`${TOKEN} amina`);
        await confirm();
        return release;
      },
      [],
    ],
    [
      'the disconnection',
      async () => {
        await logIn('amina');
        const release = hold(`${REVOKE} amina`);
        await confirm();
        return release;
      },
      [`${REVOKE} amina`],
    ],
    [
      'the JWT for the deletion',
      async () => {
        await logIn('amina');
        const revoke = hold(`${REVOKE} amina`);
        await confirm();
        const release = hold(`${TOKEN} amina`);
        await revoke();
        return release;
      },
      [`${REVOKE} amina`],
    ],
    [
      'the deletion itself',
      async () => {
        await logIn('amina');
        const release = hold(`${DELETE} amina`);
        await confirm();
        return release;
      },
      [`${REVOKE} amina`, `${DELETE} amina`],
    ],
    [
      'the choice to try again',
      async () => {
        await logIn('amina');
        replies[`${REVOKE} amina`] = () => json({ code: 'APPLE_ID_MISMATCH' }, 409);
        await confirm();
        expect(screen.queryByTestId('delete-apple-retry')).not.toBeNull();
        return settle;
      },
      [`${REVOKE} amina`],
    ],
  ];

  it.each(points)('at %s: nothing is done as them, and their own deletion is untouched', async (_label, reach, sent) => {
    const release = await reach();
    await logIn('bilal');
    onBilalsFirstStep();
    await release();
    onBilalsFirstStep();
    expect(done()).toEqual(sent);
    await bilalDeletes();
  });

  it.each([
    ['refused as ended', () => json({}, 401)],
    ['that failed', () => json({}, 503)],
    ['of another Apple ID', () => json({ code: 'APPLE_ID_MISMATCH' }, 409)],
  ])('a disconnection %s, answered late, changes nothing on their page', async (_label, reply) => {
    await logIn('amina');
    replies[`${REVOKE} amina`] = reply;
    const release = hold(`${REVOKE} amina`);
    await confirm();
    await logIn('bilal');
    const tokens = calls.filter((call) => call.startsWith(TOKEN)).length;
    await release();
    onBilalsFirstStep();
    expect(done()).toEqual([`${REVOKE} amina`]);
    // Bilal's session is not checked for Amina's answer either.
    expect(calls.filter((call) => call.startsWith(TOKEN))).toHaveLength(tokens);
  });

  it('their own deletion under way stays busy when the first one ends, and is sent beside it', async () => {
    await logIn('amina');
    const release = hold(`${DELETE} amina`);
    await confirm();
    await logIn('bilal');
    const finish = hold(`${DELETE} bilal`);
    await confirm();
    expect(done().slice(-1)).toEqual([`${DELETE} bilal`]);
    await release();
    expect(auth.session?.sessionToken).toBe('bilal');
    expect(isBusy('delete-confirm')).toBe(true);
    // Asked for again, it is still the one under way.
    const again = auth.deleteAccount('bilal');
    await settle();
    await finish();
    await again;
    expect(shown()).toBe('Your account has been deleted');
    expect(done().filter((call) => call.startsWith(DELETE))).toEqual([`${DELETE} amina`, `${DELETE} bilal`]);
  });

  it('after a deletion: they see their own first step, and nothing of it once they log out', async () => {
    await logIn('amina');
    await confirm();
    expect(shown()).toBe('Your account has been deleted');
    await logIn('bilal');
    onBilalsFirstStep();
    await act(() => auth.logout());
    await settle();
    expect(shown()).toBe('Delete your account');
    expect(screen.queryByTestId('delete-sign-in')).not.toBeNull();
  });

  it.each([
    ['is done', undefined],
    ['is refused as ended', () => json({}, 401)],
  ])('a deletion that %s after somebody else came and went: the page says nothing of it', async (_label, reply) => {
    await logIn('amina');
    if (reply) replies[`${DELETE} amina`] = reply;
    const release = hold(`${DELETE} amina`);
    await confirm();
    await logIn('bilal');
    await act(() => auth.logout());
    await settle();
    await release();
    expect(shown()).toBe('Delete your account');
    expect(screen.queryByTestId('delete-sign-in')).not.toBeNull();
  });

  it('a log-out with nobody after it: nothing is deleted, and the page says the session has ended', async () => {
    await logIn('amina');
    const release = sheet();
    await confirm();
    await act(() => auth.logout());
    await release();
    expect(done()).toEqual([]);
    expect(shown()).toBe('Your session has ended');
  });
});

describe('the session a person acted for', () => {
  it('another one is held: nothing is sent, and the two end as an ended session', async () => {
    await logIn('bilal');
    calls = [];
    await expect(auth.deleteAccount('amina')).rejects.toMatchObject({ name: 'AccountSessionEndedError' });
    await expect(auth.freshAccountToken('amina')).rejects.toMatchObject({ name: 'AccountSessionEndedError' });
    await act(() => auth.checkSession('amina'));
    expect(calls).toEqual([]);
    expect(auth.session?.sessionToken).toBe('bilal');
  });

  it('the deletion carries the JWT minted for it, whatever the transport would pick up', async () => {
    await logIn('bilal');
    setAuthTokenGetter(() => jwtOf('amina'));
    await act(() => auth.deleteAccount('bilal'));
    expect(done()).toEqual([`${DELETE} bilal`]);
  });

  it('it is the one held, or none is given: the one held is meant', async () => {
    await logIn('bilal');
    await act(async () => {
      await expect(auth.freshAccountToken('bilal')).resolves.toBe(jwtOf('bilal'));
      await expect(auth.freshAccountToken()).resolves.toBe(jwtOf('bilal'));
      await auth.checkSession('bilal');
      await Promise.all([auth.deleteAccount('bilal'), auth.deleteAccount()]);
    });
    expect(done()).toEqual([`${DELETE} bilal`]);
  });
});
