// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Mock the storage + network layers so the provider runs under jsdom with no
// React Native runtime and no real requests. The apps/auth client is one shared
// double (the provider builds its client once, at import); `AuthError` stays
// the real class, because the provider's decisions key on it.
vi.mock('@/lib/auth/store', () => ({
  loadSession: vi.fn(async () => null),
  saveSession: vi.fn(async () => {}),
  clearSession: vi.fn(async () => {}),
  loadGuestCredentials: vi.fn(async () => null),
  saveGuestCredentials: vi.fn(async () => {}),
  clearGuestCredentials: vi.fn(async () => {}),
}));
const authApiDouble = vi.hoisted(() => ({
  signIn: vi.fn(),
  signUp: vi.fn(),
  mintJwt: vi.fn(),
  signOut: vi.fn(),
  signInWithProvider: vi.fn(),
}));
vi.mock('@/lib/auth/api', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/api')>()),
  createAuthApi: () => authApiDouble,
}));

// A double by default; the expired-JWT test runs the real request against a
// stubbed fetch.
const deleteAccountRequest = vi.hoisted(() => vi.fn(async () => {}));
const realDeleteAccountRequest = vi.hoisted(() => ({ fn: null as null | (() => Promise<void>) }));
vi.mock('@/lib/auth/delete-account', async (importActual) => {
  realDeleteAccountRequest.fn = (
    await importActual<typeof import('@/lib/auth/delete-account')>()
  ).deleteAccountRequest;
  return { deleteAccountRequest };
});

// Google's remembered account (#466): cleared on sign-out only.
const clearGoogleAccount = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/auth/providers/google', () => ({ clearGoogleAccount }));

// The interface language is saved on the device (#499): an in-memory store.
const languageStorage = vi.hoisted(() => new Map<string, string>());
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => languageStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => void languageStorage.set(key, value),
    removeItem: async (key: string) => void languageStorage.delete(key),
  },
}));

import * as store from '@/lib/auth/store';
import type { StoredSession } from '@/lib/auth/store';
import { i18n } from '@/lib/i18n';
import { LANGUAGE_KEY, saveLanguage } from '@/lib/i18n/store';
import { AuthError } from '@/lib/auth/api';
import { handleUnauthorized } from '@/lib/api/auth-bridge';
import { AuthProvider, useAuth } from '@/lib/auth/context';
import { AccountDeleteNotSentError, AccountSessionEndedError, StorageUnavailableError } from '@/lib/auth/errors';
import { ApiError, setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

const loadSessionMock = vi.mocked(store.loadSession);
const saveSessionMock = vi.mocked(store.saveSession);
const clearSessionMock = vi.mocked(store.clearSession);
const loadGuestMock = vi.mocked(store.loadGuestCredentials);
const saveGuestMock = vi.mocked(store.saveGuestCredentials);
const clearGuestMock = vi.mocked(store.clearGuestCredentials);
const { signIn, signUp, mintJwt, signOut, signInWithProvider } = authApiDouble;

const STORED_GUEST = { email: 'guest_stored@ansari.chat', password: 'Stored-guest-pw1!' };

/** What the device holds. The store double reads and writes this. */
let device: { session: StoredSession | null; guest: typeof STORED_GUEST | null };

/** A token as apps/auth mints one, for the account `sub`. */
const jwtOf = (sub: string, n = 1) =>
  `h.${Buffer.from(JSON.stringify({ sub, n })).toString('base64url')}.s`;

const real = (over: Partial<StoredSession> = {}): StoredSession => ({
  accessToken: 'real-jwt',
  sessionToken: 'real-session',
  firstName: 'Real',
  lastName: 'User',
  isGuest: false,
  ...over,
});

let authApi!: ReturnType<typeof useAuth>;

/** Every state the app was drawn in. */
const seen: string[] = [];

function Probe() {
  authApi = useAuth();
  seen.push(authApi.resuming ? `${authApi.status} resuming` : authApi.status);
  return <span>{authApi.status}</span>;
}

beforeEach(() => {
  // The browser remembers the sessions that ended (#535), and each case is a browser of its own.
  localStorage.clear();
  device = { session: null, guest: null };
  loadSessionMock.mockImplementation(async () => device.session);
  saveSessionMock.mockImplementation(async (session) => void (device.session = session));
  clearSessionMock.mockImplementation(async () => void (device.session = null));
  loadGuestMock.mockImplementation(async () => device.guest);
  saveGuestMock.mockImplementation(async (credentials) => void (device.guest = credentials));
  clearGuestMock.mockImplementation(async () => void (device.guest = null));
  signIn.mockImplementation(async (email: string) => ({
    sessionToken: `session-${email}`,
    firstName: 'X',
    lastName: 'Y',
  }));
  signUp.mockImplementation(async (input: { firstName?: string; lastName?: string }) => ({
    sessionToken: 'session-new',
    firstName: input.firstName ?? '',
    lastName: input.lastName ?? '',
  }));
  mintJwt.mockImplementation(async (sessionToken: string) => `jwt-for-${sessionToken}`);
  signOut.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

/** Mount and let startup settle: signed in to what is stored, else signed out. */
async function mount(queryClient = new QueryClient()) {
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(authApi.status).not.toBe('loading'));
  await waitFor(() => expect(authApi.resuming).toBe(false));
}

/** A guest, as a first question makes one. */
async function mountGuest(queryClient?: QueryClient) {
  await mount(queryClient);
  await act(async () => void (await authApi.loginAsGuest()));
  expect(authApi.isGuest).toBe(true);
}

/** On screen and in storage, with nothing on its way back. */
async function staysSignedOut() {
  await act(async () => {});
  expect(authApi).toMatchObject({ status: 'signedOut', session: null, resuming: false });
  expect(device.session).toBeNull();
}

/** The session on screen is the one a reload would restore. */
function holds(sessionToken: string) {
  expect(authApi.session?.sessionToken).toBe(sessionToken);
  expect(device.session?.sessionToken).toBe(sessionToken);
}

const GUEST = `session-${STORED_GUEST.email}`;
const AMINA = 'session-amina@example.com';
const never = () => new Promise<never>(() => {});
const signUpAnswer = { sessionToken: 'session-new', firstName: 'Welcome', lastName: 'Guest' };
const refused = () => new AuthError('Invalid email or password', 401, 'sign-in');
const offline = (endpoint: 'sign-in' | 'sign-up' | 'token') => new AuthError("Couldn't reach Ansari.", 0, endpoint);
const taken = () =>
  new AuthError('An account with this email already exists', 409, 'sign-up', undefined, undefined, 'USER_ALREADY_EXISTS');

/** Starts a tap, and gives what it ends in. */
function tap() {
  const ended: { guest?: StoredSession | null; error?: unknown } = {};
  act(() => {
    authApi.loginAsGuest().then(
      (guest) => void (ended.guest = guest),
      (error: unknown) => void (ended.error = error),
    );
  });
  return ended;
}
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/**
 * Launch (#484): the app waits for the device's storage and never for the
 * network, and signs nobody up.
 */
describe('launch', () => {
  it('nothing stored: signed out, with no request', async () => {
    await mount();
    await staysSignedOut();
    for (const request of [signIn, signUp, mintJwt, signOut]) expect(request).not.toHaveBeenCalled();
  });

  it.each([false, true])('a stored session is restored with no request (guest: %s)', async (isGuest) => {
    device = { session: real({ isGuest }), guest: STORED_GUEST };
    await mount();
    expect(authApi.status).toBe('signedIn');
    expect(authApi.isGuest).toBe(isGuest);
    for (const request of [signIn, signUp, mintJwt]) expect(request).not.toHaveBeenCalled();
  });

  it('a stored guest is signed back in to, in the background', async () => {
    device.guest = STORED_GUEST;
    const answer = deferred<typeof signUpAnswer>();
    signIn.mockImplementationOnce(() => answer.promise);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(authApi.status).toBe('signedOut'));
    expect(authApi.resuming).toBe(true);
    await act(async () => answer.resolve({ ...signUpAnswer, sessionToken: GUEST }));
    await waitFor(() => expect(authApi.resuming).toBe(false));
    holds(GUEST);
    expect(authApi.isGuest).toBe(true);
    expect(signUp).not.toHaveBeenCalled();
  });

  it('a stored guest that is refused is forgotten, and no account is made', async () => {
    device.guest = STORED_GUEST;
    signIn.mockRejectedValue(refused());
    await mount();
    await staysSignedOut();
    expect(device.guest).toBeNull();
    expect(signUp).not.toHaveBeenCalled();
  });

  it.each([
    ['429', new AuthError('Too many attempts.', 429, 'sign-in')],
    ['503', new AuthError('Sign-in is unavailable.', 503, 'sign-in')],
    ['the network down', offline('sign-in')],
  ])('%s: signed out, the guest kept, no sign-up', async (_label, failure) => {
    device.guest = STORED_GUEST;
    signIn.mockRejectedValue(failure);
    await mount();
    await staysSignedOut();
    expect(device.guest).toEqual(STORED_GUEST);
    expect(signUp).not.toHaveBeenCalled();
  });

  it('apps/auth never answering: the app is open, and stops waiting for the guest after 10 seconds', async () => {
    vi.useFakeTimers();
    device.guest = STORED_GUEST;
    signIn.mockImplementation(never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await pass(0);
    expect(authApi).toMatchObject({ status: 'signedOut', resuming: true });
    await pass(9_990);
    expect(authApi.resuming).toBe(true);
    await pass(20);
    expect(authApi.resuming).toBe(false);
    expect(device.guest).toEqual(STORED_GUEST);
  });

  it('a session whose JWT was lost opens at once, and has one minted (#535)', async () => {
    device.session = real({ accessToken: null });
    await mount();
    expect(authApi.status).toBe('signedIn');
    await settle();
    expect(mintJwt).toHaveBeenCalledExactlyOnceWith('real-session');
    expect(authApi.session?.accessToken).toBe('jwt-for-real-session');
    holds('real-session');
  });

  it('storage that never answers opens the app signed out after 15 seconds (#535)', async () => {
    vi.useFakeTimers();
    device.session = real();
    loadSessionMock.mockImplementationOnce(never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await pass(14_990);
    expect(authApi.status).toBe('loading');
    await pass(20);
    expect(authApi.status).toBe('signedOut');
    expect(clearSessionMock).not.toHaveBeenCalled();
  });

  it('storage that cannot be read opens the app signed out, with nothing cleared', async () => {
    loadSessionMock.mockRejectedValueOnce(new StorageUnavailableError());
    await mount();
    expect(authApi.status).toBe('signedOut');
    expect(clearSessionMock).not.toHaveBeenCalled();
    expect(signUp).not.toHaveBeenCalled();
  });
});

/** Only apps/auth refusing the stored credentials means a new guest. */
describe('loginAsGuest', () => {
  it('nothing stored: signs one guest up, saves it before /token, and answers with it', async () => {
    await mount();
    const order: string[] = [];
    saveGuestMock.mockImplementationOnce(async (credentials) => {
      order.push('save guest');
      device.guest = credentials;
    });
    mintJwt.mockImplementationOnce(async () => {
      order.push('token');
      return 'jwt-new';
    });
    const ended = tap();
    await settle();
    expect(order).toEqual(['save guest', 'token']);
    expect(signIn).not.toHaveBeenCalled();
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(signUp.mock.calls[0]![0]).toMatchObject({ firstName: 'Welcome', lastName: 'Guest', registerToMailList: false });
    expect(device.guest?.email).toBe(signUp.mock.calls[0]![0].email);
    expect(ended.guest).toBe(authApi.session);
    expect(authApi.session).toMatchObject({ accessToken: 'jwt-new', isGuest: true });
    holds('session-new');
  });

  it('after a log-out it uses the stored guest and makes no second one', async () => {
    device = { session: real(), guest: STORED_GUEST };
    await mount();
    await act(() => authApi.logout());
    await staysSignedOut();
    expect(signIn).not.toHaveBeenCalled();
    tap();
    await settle();
    holds(GUEST);
    expect(signUp).not.toHaveBeenCalled();
  });

  it('a refused stored guest is replaced', async () => {
    await mount();
    device.guest = STORED_GUEST;
    signIn.mockRejectedValue(refused());
    tap();
    await settle();
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(device.guest?.email).not.toBe(STORED_GUEST.email);
    holds('session-new');
  });

  it.each([
    ['429 (rate limited)', new AuthError('Too many attempts.', 429, 'sign-in')],
    ['503 (apps/auth down)', new AuthError('Sign-in is unavailable.', 503, 'sign-in')],
    ['a network error', offline('sign-in')],
    ['a 401 from /token, not sign-in', new AuthError('Session ended.', 401, 'token')],
  ])('%s: the same guest is kept, the error surfaces, no sign-up', async (_label, failure) => {
    await mount();
    device.guest = STORED_GUEST;
    (failure.endpoint === 'token' ? mintJwt : signIn).mockRejectedValue(failure);
    const ended = tap();
    await settle();
    expect(ended.error).toBe(failure);
    expect(signUp).not.toHaveBeenCalled();
    expect(device.guest).toEqual(STORED_GUEST);
    await staysSignedOut();
  });

  it('a late refusal does not forget the guest that has replaced the refused one', async () => {
    vi.useFakeTimers();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await pass(0);
    device.guest = STORED_GUEST;
    const late = deferred<never>();
    signIn.mockImplementationOnce(() => late.promise).mockRejectedValue(refused());
    tap();
    await pass(10_001);
    tap();
    await pass(10);
    holds('session-new');
    const kept = device.guest;
    await act(async () => late.reject(refused()));
    await pass(10);
    expect(device.guest).toEqual(kept);
    expect(signUp).toHaveBeenCalledTimes(1);
  });
});

/** A guest never replaces anyone (#484): it is dropped, and its credentials kept. */
describe('a guest that arrives after someone started to sign in or out', () => {
  const provider = { token: 'id-token', nonce: 'n' };
  const others: [string, () => Promise<void>, string | null][] = [
    ['an email log-in', () => authApi.login('amina@example.com', 'pw'), AMINA],
    ['a sign-up', () => authApi.register({ email: 'new@example.com', password: 'pw' }), 'session-registered'],
    ['Google', () => authApi.submitProviderToken('google', provider), 'session-google'],
    ['a log-out', () => authApi.logout(), null],
  ];

  /** Where the guest is when the other one starts. */
  const moments: [string, (hold: Promise<void>) => void][] = [
    [
      'before the sign-up is sent',
      (hold) =>
        loadGuestMock.mockImplementationOnce(async () => {
          await hold;
          return null;
        }),
    ],
    [
      'while the sign-up is out',
      (hold) =>
        signUp.mockImplementationOnce(async () => {
          await hold;
          return signUpAnswer;
        }),
    ],
    [
      'after its answer',
      (hold) =>
        mintJwt.mockImplementationOnce(async () => {
          await hold;
          return 'jwt-guest';
        }),
    ],
    [
      'during the save',
      (hold) =>
        saveSessionMock.mockImplementationOnce(async (session) => {
          await hold;
          device.session = session;
        }),
    ],
  ];

  const cases = others.flatMap(([who, start, ends]) =>
    moments.map(([when, holdAt]) => [`${who}, ${when}`, start, ends, holdAt, when] as const),
  );

  beforeEach(() => {
    signInWithProvider.mockResolvedValue({ sessionToken: 'session-google', firstName: 'G', lastName: '' });
  });

  it.each(cases)('%s', async (_label, start, ends, holdAt, when) => {
    await mount();
    const hold = deferred<void>();
    holdAt(hold.promise);
    const ended = tap();
    await settle();
    if (ends === 'session-registered') {
      signUp.mockResolvedValueOnce({ sessionToken: ends, firstName: 'N', lastName: '' });
    }
    let other!: Promise<void>;
    act(() => void (other = start()));
    await settle();
    await act(async () => {
      hold.resolve();
      await other;
    });
    await settle();

    expect(ended).toEqual({ guest: null });
    if (ends) holds(ends);
    else await staysSignedOut();
    expect(authApi.isGuest).toBe(false);
    const guests = signUp.mock.calls.filter(([input]) => input.firstName === 'Welcome');
    const sent = when !== 'before the sign-up is sent';
    expect(guests).toHaveLength(sent ? 1 : 0);
    expect(device.guest !== null).toBe(sent);
  });

  it('a slow resume, then Google', async () => {
    device.guest = STORED_GUEST;
    const answer = deferred<typeof signUpAnswer>();
    signIn.mockImplementationOnce(() => answer.promise);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(authApi.resuming).toBe(true));
    await act(() => authApi.submitProviderToken('google', provider));
    await act(async () => answer.resolve({ ...signUpAnswer, sessionToken: GUEST }));
    await waitFor(() => expect(authApi.resuming).toBe(false));
    holds('session-google');
    expect(device.guest).toEqual(STORED_GUEST);
  });

  it("a log-in whose own save waits behind the guest's undo: the log-in wins", async () => {
    await mount();
    const saving = deferred<void>();
    const undoing = deferred<void>();
    saveSessionMock.mockImplementationOnce(async (session) => {
      await saving.promise;
      device.session = session;
    });
    clearSessionMock.mockImplementationOnce(async () => {
      await undoing.promise;
      device.session = null;
    });
    const ended = tap();
    await settle();
    let other!: Promise<void>;
    act(() => void (other = authApi.login('amina@example.com', 'pw')));
    await settle();
    await act(async () => saving.resolve());
    expect(authApi.session).toBeNull();
    await act(async () => {
      undoing.resolve();
      await other;
    });
    await settle();
    expect(ended).toEqual({ guest: null });
    holds(AMINA);
  });

  it('a log-in being saved as the guest comes to its step: the guest saves nothing', async () => {
    await mount();
    const minted = deferred<string>();
    const saving = deferred<void>();
    mintJwt.mockImplementationOnce(() => minted.promise);
    tap();
    await settle();
    saveSessionMock.mockImplementationOnce(async (session) => {
      device.session = session;
      await saving.promise;
    });
    let other!: Promise<void>;
    act(() => void (other = authApi.login('amina@example.com', 'pw')));
    await settle();
    expect(device.session?.sessionToken).toBe(AMINA);
    expect(authApi.session).toBeNull();
    await act(async () => {
      minted.resolve('jwt-guest');
      saving.resolve();
      await other;
    });
    await settle();
    holds(AMINA);
    expect(saveSessionMock.mock.calls.map(([session]) => session.sessionToken)).toEqual([AMINA]);
  });

  it('a session already held: no request, and nothing changes', async () => {
    device = { session: real(), guest: STORED_GUEST };
    await mount();
    const ended = tap();
    await settle();
    expect(ended).toEqual({ guest: null });
    expect(signIn).not.toHaveBeenCalled();
    expect(signUp).not.toHaveBeenCalled();
    holds('real-session');
  });
});

describe('one guest, however often it is tried', () => {
  /** Mounted under a clock the test moves. */
  async function start() {
    vi.useFakeTimers();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await pass(0);
  }
  const accounts = () => new Set(signUp.mock.calls.map(([input]) => input.email)).size;
  const FAULT = expect.objectContaining({ status: 0, copy: { key: 'auth:unreachable' } });

  it('two taps share one sign-up', async () => {
    await mount();
    const first = tap();
    const second = tap();
    await settle();
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(first.guest).toBe(second.guest);
    holds('session-new');
  });

  it('a tap during a resume waits for it', async () => {
    await start();
    device.guest = STORED_GUEST;
    const answer = deferred<typeof signUpAnswer>();
    signIn.mockImplementationOnce(() => answer.promise);
    let resumed!: Promise<string>;
    act(() => void (resumed = authApi.resumeGuest()));
    const ended = tap();
    await act(async () => answer.resolve({ ...signUpAnswer, sessionToken: GUEST }));
    await pass(5);
    expect(await resumed).toBe('resumed');
    expect(ended.guest?.sessionToken).toBe(GUEST);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signUp).not.toHaveBeenCalled();
  });

  it("a tap does not take a resume's failure for its own", async () => {
    await start();
    device.guest = STORED_GUEST;
    signIn.mockRejectedValueOnce(offline('sign-in'));
    let resumed!: Promise<string>;
    act(() => void (resumed = authApi.resumeGuest()));
    const ended = tap();
    await pass(5);
    expect(await resumed).toBe('failed');
    expect(ended.guest?.sessionToken).toBe(GUEST);
    expect(signUp).not.toHaveBeenCalled();
  });

  it('a resume during a tap joins it', async () => {
    await start();
    tap();
    let resumed!: Promise<string>;
    act(() => void (resumed = authApi.resumeGuest()));
    await pass(5);
    expect(await resumed).toBe('resumed');
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(signIn).not.toHaveBeenCalled();
  });

  it('a sign-up answering after 10 seconds: a fault, nobody signed in, the guest saved for the next tap', async () => {
    await start();
    const answer = deferred<typeof signUpAnswer>();
    signUp.mockImplementationOnce(() => answer.promise);
    const ended = tap();
    await pass(9_990);
    expect(ended).toEqual({});
    await pass(20);
    expect(ended.error).toEqual(FAULT);
    await act(async () => answer.resolve(signUpAnswer));
    await pass(5);
    expect(authApi.session).toBeNull();
    expect(device.session).toBeNull();
    expect(device.guest?.email).toBe(signUp.mock.calls[0]![0].email);
    tap();
    await pass(5);
    expect(authApi.session?.sessionToken).toBe(`session-${device.guest!.email}`);
    expect(signUp).toHaveBeenCalledTimes(1);
  });

  it('a retry before the answer waits for the same sign-up', async () => {
    await start();
    const answer = deferred<typeof signUpAnswer>();
    signUp.mockImplementationOnce(() => answer.promise);
    tap();
    await pass(10_001);
    const retry = tap();
    await act(async () => answer.resolve(signUpAnswer));
    await pass(5);
    expect(retry.guest?.sessionToken).toBe('session-new');
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(signIn).not.toHaveBeenCalled();
    holds('session-new');
  });

  it('a sign-up given up after 30 seconds: the next one is for the same account, and a late answer replaces nothing', async () => {
    await start();
    const answer = deferred<typeof signUpAnswer>();
    signUp.mockImplementationOnce(() => answer.promise);
    tap();
    await pass(30_001);
    signIn.mockRejectedValueOnce(refused());
    tap();
    await pass(5);
    expect(signUp).toHaveBeenCalledTimes(2);
    expect(accounts()).toBe(1);
    holds('session-new');
    const kept = { email: 'guest_other@ansari.chat', password: 'x' };
    device.guest = kept;
    await act(async () => answer.resolve({ ...signUpAnswer, sessionToken: 'session-late' }));
    await pass(5);
    expect(device.guest).toBe(kept);
    holds('session-new');
  });

  it('a lost answer: the retry signs in to the account that was made', async () => {
    await start();
    signUp.mockRejectedValueOnce(offline('sign-up'));
    const first = tap();
    await pass(5);
    expect(first.error).toMatchObject({ status: 0 });
    const { email, password } = signUp.mock.calls[0]![0];
    tap();
    await pass(5);
    expect(signIn).toHaveBeenCalledExactlyOnceWith(email, password);
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(device.guest).toEqual({ email, password });
    holds(`session-${email}`);
  });

  it('a retry that finds a guest another tab saved meanwhile uses that one', async () => {
    await start();
    signUp.mockRejectedValueOnce(offline('sign-up'));
    tap();
    await pass(5);
    signIn.mockImplementationOnce(async () => {
      device.guest = STORED_GUEST;
      throw refused();
    });
    const retry = tap();
    await pass(5);
    expect(retry.guest?.sessionToken).toBe(GUEST);
    holds(GUEST);
    expect(signUp).toHaveBeenCalledTimes(1);
  });

  it('a retry whose own guest answers after another tab saved one uses the saved one, and ends its own (#567)', async () => {
    await start();
    signUp.mockRejectedValueOnce(offline('sign-up'));
    tap();
    await pass(5);
    const { email } = signUp.mock.calls[0]![0];
    signIn.mockImplementationOnce(async () => {
      device.guest = STORED_GUEST;
      return { ...signUpAnswer, sessionToken: `session-${email}` };
    });
    const retry = tap();
    await pass(5);
    expect(retry.guest?.sessionToken).toBe(GUEST);
    holds(GUEST);
    expect(device.guest).toEqual(STORED_GUEST);
    expect(signOut).toHaveBeenCalledExactlyOnceWith(`session-${email}`);
  });

  it('a 409 for its own email signs in', async () => {
    await start();
    signUp.mockRejectedValueOnce(taken());
    tap();
    await pass(5);
    const { email } = signUp.mock.calls[0]![0];
    expect(signIn).toHaveBeenCalledTimes(1);
    holds(`session-${email}`);
    expect(device.guest?.email).toBe(email);
  });

  it('a 409 whose sign-in is refused: a fault with no loop, and new credentials for the next tap', async () => {
    await start();
    signUp.mockRejectedValueOnce(taken());
    signIn.mockRejectedValueOnce(refused());
    const ended = tap();
    await pass(5);
    expect(ended.error).toEqual(FAULT);
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(device.guest).toBeNull();
    tap();
    await pass(5);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(accounts()).toBe(2);
    holds('session-new');
  });

  it('credentials that cannot be saved: the storage error and no session; the retry saves the same account', async () => {
    await start();
    saveGuestMock.mockRejectedValueOnce(new StorageUnavailableError());
    const ended = tap();
    await pass(5);
    expect(ended.error).toBeInstanceOf(StorageUnavailableError);
    expect(authApi.session).toBeNull();
    expect(mintJwt).not.toHaveBeenCalled();
    tap();
    await pass(5);
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(device.guest?.email).toBe(signUp.mock.calls[0]![0].email);
    expect(authApi.isGuest).toBe(true);
  });

  it('a session that cannot be saved is undone, and the retry signs in to the same guest', async () => {
    await start();
    saveSessionMock.mockImplementationOnce(async (session) => {
      device.session = session;
      throw new StorageUnavailableError();
    });
    const ended = tap();
    await pass(5);
    expect(ended.error).toBeInstanceOf(StorageUnavailableError);
    expect(authApi.session).toBeNull();
    expect(device.session).toBeNull();
    tap();
    await pass(5);
    expect(signUp).toHaveBeenCalledTimes(1);
    expect(authApi.isGuest).toBe(true);
  });

  it('/token failing after the sign-up: the retry signs in to the same guest', async () => {
    await start();
    mintJwt.mockRejectedValueOnce(new AuthError('Sign-in is unavailable.', 503, 'token'));
    const ended = tap();
    await pass(5);
    expect(ended.error).toMatchObject({ status: 503 });
    tap();
    await pass(5);
    expect(signUp).toHaveBeenCalledTimes(1);
    holds(`session-${device.guest!.email}`);
  });

  it('a save that ends after the 10 seconds is undone', async () => {
    await start();
    const saving = deferred<void>();
    saveSessionMock.mockImplementationOnce(async (session) => {
      await saving.promise;
      device.session = session;
    });
    const ended = tap();
    await pass(10_001);
    expect(ended.error).toEqual(FAULT);
    await act(async () => saving.resolve());
    await pass(5);
    expect(authApi.session).toBeNull();
    expect(device.session).toBeNull();
  });
});

describe('resumeGuest', () => {
  it('answers none with no stored guest, and never signs one up', async () => {
    await mount();
    let answer = '';
    await act(async () => void (answer = await authApi.resumeGuest()));
    expect(answer).toBe('none');
    expect(signIn).not.toHaveBeenCalled();
    expect(signUp).not.toHaveBeenCalled();
  });

  it('answers failed when the credentials cannot be read, and keeps them', async () => {
    await mount();
    device.guest = STORED_GUEST;
    loadGuestMock.mockRejectedValueOnce(new StorageUnavailableError());
    let answer = '';
    await act(async () => void (answer = await authApi.resumeGuest()));
    expect(answer).toBe('failed');
    expect(device.guest).toEqual(STORED_GUEST);
  });
});

/** A guest in the middle of a conversation keeps it when its session expires. */
describe('a session that dies', () => {
  const dies = async () => {
    mintJwt.mockRejectedValueOnce(new AuthError('Session ended.', 401, 'token'));
    await act(async () => void (await handleUnauthorized()));
    await waitFor(() => expect(authApi.resuming).toBe(false));
  };
  const guest = (sub: string): StoredSession =>
    real({ accessToken: jwtOf(sub), sessionToken: 'old', firstName: 'Welcome', lastName: 'Guest', isGuest: true });

  it("a guest's: signed back in to, once for each session; dead again at once, it stays signed out", async () => {
    device = { session: guest('g1'), guest: STORED_GUEST };
    await mount();
    mintJwt.mockImplementation(async () => jwtOf('g1', 2));
    await dies();
    holds(GUEST);
    expect(signIn).toHaveBeenCalledTimes(1);

    await dies();
    await staysSignedOut();
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(device.guest).toEqual(STORED_GUEST);
    expect(signUp).not.toHaveBeenCalled();
  });

  it('a revived guest whose session dies much later is revived again', async () => {
    device = { session: guest('g1'), guest: STORED_GUEST };
    await mount();
    mintJwt.mockImplementation(async () => jwtOf('g1', 2));
    await dies();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    await dies();
    clock.mockRestore();
    holds(GUEST);
    expect(signIn).toHaveBeenCalledTimes(2);
  });

  it('is never shown as signed out before it is shown as coming back', async () => {
    device = { session: guest('g1'), guest: STORED_GUEST };
    await mount();
    mintJwt.mockImplementation(async () => jwtOf('g1', 2));
    mintJwt.mockRejectedValueOnce(new AuthError('Session ended.', 401, 'token'));
    signIn.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { ...signUpAnswer, sessionToken: GUEST };
    });
    seen.length = 0;
    // Outside `act`, which would hold the renders back and hide a flash.
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    try {
      await handleUnauthorized();
      await waitFor(() => expect(seen.at(-1)).toBe('signedIn'));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(seen).toContain('signedOut resuming');
    expect(seen).not.toContain('signedOut');
  });

  it.each([
    ['another account', jwtOf('someone-else')],
    ['a token that cannot be read', 'not-a-jwt'],
  ])('marked a guest, but the stored guest is %s: signed out', async (_label, minted) => {
    device = { session: guest('real-person'), guest: STORED_GUEST };
    await mount();
    mintJwt.mockImplementation(async () => minted);
    await dies();
    await staysSignedOut();
    expect(device.guest).toEqual(STORED_GUEST);
  });

  it('its own token cannot be read: signed out', async () => {
    device = { session: { ...guest('g1'), accessToken: 'not-a-jwt' }, guest: STORED_GUEST };
    await mount();
    mintJwt.mockImplementation(async () => 'not-a-jwt');
    await dies();
    await staysSignedOut();
  });

  it("a real account's: signed out, and never swapped for the guest", async () => {
    device = { session: real({ accessToken: jwtOf('r1') }), guest: STORED_GUEST };
    await mount();
    await dies();
    await staysSignedOut();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('one that dies because it is being logged out does not come back', async () => {
    device = { session: guest('g1'), guest: STORED_GUEST };
    await mount();
    const leaving = deferred<void>();
    signOut.mockImplementationOnce(() => leaving.promise);
    let out!: Promise<void>;
    act(() => void (out = authApi.logout()));
    mintJwt.mockImplementation(async () => jwtOf('g1', 2));
    await dies();
    await act(async () => {
      leaving.resolve();
      await out;
    });
    await staysSignedOut();
    expect(signIn).not.toHaveBeenCalled();
  });
});

/** Another tab of the browser shares the storage and not the memory. */
describe('readStoredSession', () => {
  const read = async () => {
    let held = false;
    await act(async () => void (held = await authApi.readStoredSession()));
    return held;
  };

  it("uses another tab's session, and clears the cached threads", async () => {
    const queryClient = new QueryClient();
    await mount(queryClient);
    queryClient.setQueryData(['conversations'], [{ id: 'A-thread' }]);
    device.session = real();
    expect(await read()).toBe(true);
    holds('real-session');
    expect(queryClient.getQueryData(['conversations'])).toBeUndefined();
  });

  it('nothing stored: still signed out', async () => {
    await mount();
    expect(await read()).toBe(false);
    await staysSignedOut();
  });

  it('never replaces the session that is held', async () => {
    device.session = real();
    await mount();
    device.session = real({ sessionToken: 'other-tab' });
    loadSessionMock.mockClear();
    expect(await read()).toBe(true);
    expect(loadSessionMock).not.toHaveBeenCalled();
    expect(authApi.session?.sessionToken).toBe('real-session');
  });

  it('a log-in that started meanwhile wins', async () => {
    await mount();
    const reading = deferred<StoredSession | null>();
    const minted = deferred<string>();
    mintJwt.mockImplementationOnce(() => minted.promise);
    loadSessionMock.mockImplementationOnce(() => reading.promise);
    let held!: Promise<boolean>;
    act(() => void (held = authApi.readStoredSession()));
    let other!: Promise<void>;
    act(() => void (other = authApi.login('amina@example.com', 'pw')));
    await act(async () => {
      reading.resolve(real());
      expect(await held).toBe(false);
      minted.resolve('jwt-amina');
      await other;
    });
    holds(AMINA);
  });
});

/**
 * 401 recovery: the transport's single-flight refresh now mints a JWT from the
 * apps/auth session (`/token`). Only a dead session signs the user out.
 */
describe('refresh on 401 through /token', () => {
  async function mountSignedIn() {
    loadSessionMock.mockResolvedValueOnce({
      accessToken: 'expired-jwt',
      sessionToken: 'live-session',
      firstName: 'Real',
      lastName: 'User',
      isGuest: false,
    });
    await mount();
  }

  it('concurrent 401s share ONE /token call and all get the fresh JWT', async () => {
    await mountSignedIn();
    // A renewed JWT is saved over its own session only (#535), so it has to be there.
    device.session = real({ accessToken: 'expired-jwt', sessionToken: 'live-session' });
    let release!: () => void;
    mintJwt.mockImplementationOnce(
      () => new Promise<string>((resolve) => (release = () => resolve('fresh-jwt'))),
    );

    let results: (string | null)[] = [];
    await act(async () => {
      const pending = Promise.all([handleUnauthorized(), handleUnauthorized(), handleUnauthorized()]);
      release();
      results = await pending;
    });

    expect(mintJwt).toHaveBeenCalledTimes(1);
    expect(mintJwt).toHaveBeenCalledWith('live-session');
    expect(results).toEqual(['fresh-jwt', 'fresh-jwt', 'fresh-jwt']);
    expect(authApi.session?.accessToken).toBe('fresh-jwt');
    expect(device.session).toMatchObject({ accessToken: 'fresh-jwt', sessionToken: 'live-session' });
    expect(authApi.isGuest).toBe(false);
  });

  it('401 from /token (a real account\'s dead session): signed out, and it stays so', async () => {
    await mountSignedIn();
    mintJwt.mockRejectedValueOnce(new AuthError('Session ended.', 401, 'token'));

    let result: string | null = 'unset';
    await act(async () => {
      result = await handleUnauthorized();
    });

    expect(result).toBeNull();
    await staysSignedOut();
  });

  it.each([
    ['503', new AuthError('Sign-in is unavailable.', 503, 'token')],
    ['429', new AuthError('Too many attempts.', 429, 'token')],
    ['a network error', new AuthError("Couldn't reach Ansari.", 0, 'token')],
  ])('%s from /token keeps the session (no sign-out)', async (_label, failure) => {
    await mountSignedIn();
    mintJwt.mockRejectedValueOnce(failure);

    let result: string | null = 'unset';
    await act(async () => {
      result = await handleUnauthorized();
    });

    expect(result).toBeNull();
    expect(clearSessionMock).not.toHaveBeenCalled();
    expect(authApi.status).toBe('signedIn');
    expect(authApi.session?.sessionToken).toBe('live-session');
  });
});

/** A promise the test settles by hand, to force an interleaving. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * refresh() must not write a result back over a principal change that landed
 * while `/token` was awaited (app architect, #309 review).
 */
describe('refresh during a principal change', () => {
  async function mountSignedIn() {
    loadSessionMock.mockResolvedValueOnce({
      accessToken: 'old-jwt',
      sessionToken: 'old-session',
      firstName: 'Old',
      lastName: 'User',
      isGuest: false,
    });
    await mount();
  }

  it('sign-out during the await: the old tokens are not re-persisted', async () => {
    await mountSignedIn();
    const pending = deferred<string>();
    mintJwt.mockImplementationOnce(() => pending.promise);

    let refreshed!: Promise<string | null>;
    act(() => {
      refreshed = handleUnauthorized();
    });
    await act(async () => {
      await authApi.logout();
    });
    await act(async () => {
      pending.resolve('jwt-for-the-old-session');
      expect(await refreshed).toBeNull();
    });

    await staysSignedOut();
    const persisted = saveSessionMock.mock.calls.map(([session]) => session.sessionToken);
    expect(persisted).not.toContain('old-session');
    expect(authApi.session?.accessToken).not.toBe('jwt-for-the-old-session');
  });

  it('sign-in during the await: the new principal is kept', async () => {
    await mountSignedIn();
    const pending = deferred<string>();
    mintJwt.mockImplementationOnce(() => pending.promise);

    let refreshed!: Promise<string | null>;
    act(() => {
      refreshed = handleUnauthorized();
    });
    await act(async () => {
      await authApi.login('b@example.com', 'pw');
    });
    await act(async () => {
      pending.resolve('jwt-for-the-old-session');
      expect(await refreshed).toBeNull();
    });

    expect(authApi.session).toMatchObject({
      sessionToken: 'session-b@example.com',
      accessToken: 'jwt-for-session-b@example.com',
      isGuest: false,
    });
  });

  it('a sign-in being saved as the refresh ends: the old session is not saved over it', async () => {
    await mountSignedIn();
    const saving = deferred<void>();
    saveSessionMock.mockImplementationOnce(async (session) => {
      await saving.promise;
      device.session = session;
    });
    let signedIn!: Promise<void>;
    act(() => void (signedIn = authApi.login('b@example.com', 'pw')));
    await settle();
    let refreshed!: Promise<string | null>;
    act(() => void (refreshed = handleUnauthorized()));
    await settle();
    await act(async () => {
      saving.resolve();
      await Promise.all([signedIn, refreshed]);
    });
    holds('session-b@example.com');
  });

  it('a 401 for the OLD session after a sign-in does not sign the new principal out', async () => {
    await mountSignedIn();
    const pending = deferred<string>();
    mintJwt.mockImplementationOnce(() => pending.promise);

    let refreshed!: Promise<string | null>;
    act(() => {
      refreshed = handleUnauthorized();
    });
    await act(async () => {
      await authApi.login('b@example.com', 'pw');
    });
    await act(async () => {
      pending.reject(new AuthError('Session ended.', 401, 'token'));
      expect(await refreshed).toBeNull();
    });

    expect(clearSessionMock).not.toHaveBeenCalled();
    expect(authApi.session?.sessionToken).toBe('session-b@example.com');
  });
});

/**
 * checkSession (#311 review): after a password reset, a real account's
 * session on this device is checked at once; if the reset killed it (401
 * from /token) it is dropped locally, with no sign-out call.
 */
describe('checkSession', () => {
  async function mountReal() {
    loadSessionMock.mockResolvedValueOnce({
      accessToken: 'pre-reset-jwt',
      sessionToken: 'pre-reset-session',
      firstName: 'Real',
      lastName: 'User',
      isGuest: false,
    });
    await mount();
  }

  it('a session the reset killed (401 from /token) is dropped locally, no sign-out', async () => {
    await mountReal();
    mintJwt.mockRejectedValueOnce(new AuthError('Session ended.', 401, 'token'));
    await act(async () => {
      await authApi.checkSession();
    });
    expect(mintJwt).toHaveBeenCalledWith('pre-reset-session');
    expect(clearSessionMock).toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(authApi.session?.sessionToken).not.toBe('pre-reset-session');
  });

  it('a session still alive (another account was reset) is kept, with a fresh JWT', async () => {
    await mountReal();
    await act(async () => {
      await authApi.checkSession();
    });
    expect(clearSessionMock).not.toHaveBeenCalled();
    expect(authApi.session).toMatchObject({
      sessionToken: 'pre-reset-session',
      accessToken: 'jwt-for-pre-reset-session',
    });
  });

  it('a guest is not checked', async () => {
    await mountGuest();
    mintJwt.mockClear();
    await act(async () => {
      await authApi.checkSession();
    });
    expect(mintJwt).not.toHaveBeenCalled();
  });
});

/**
 * Account deletion (#306): apps/api deletes the account (and apps/auth's
 * copy) with the JWT; the client then ends the session LOCALLY. The session
 * and JWT are dead, so no sign-out call and no refresh is attempted, and the
 * app stays signed out.
 */
describe('deleteAccount', () => {
  async function mountReal() {
    loadSessionMock.mockResolvedValueOnce({
      accessToken: 'real-jwt',
      sessionToken: 'real-session',
      firstName: 'Real',
      lastName: 'User',
      isGuest: false,
    });
    device.guest = STORED_GUEST;
    await mount();
  }

  it('deletes through apps/api, ends the session locally, and stays signed out with the guest kept', async () => {
    await mountReal();
    await act(async () => {
      await authApi.deleteAccount();
    });
    expect(deleteAccountRequest).toHaveBeenCalledTimes(1);
    // One fresh JWT, minted before the DELETE.
    expect(mintJwt).toHaveBeenCalledWith('real-session');
    expect(mintJwt.mock.invocationCallOrder[0]!).toBeLessThan(
      deleteAccountRequest.mock.invocationCallOrder[0]!,
    );
    expect(clearSessionMock).toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    await staysSignedOut();
    expect(device.guest).toEqual(STORED_GUEST);
  });

  it('a failed delete keeps the account signed in, untouched', async () => {
    await mountReal();
    deleteAccountRequest.mockRejectedValueOnce(new Error('HTTP 503'));
    let thrown: unknown;
    await act(async () => {
      thrown = await authApi.deleteAccount().catch((error: unknown) => error);
    });
    expect(String(thrown)).toContain('HTTP 503');
    expect(clearSessionMock).not.toHaveBeenCalled();
    expect(authApi.session?.sessionToken).toBe('real-session');
  });

  it('a guest cannot delete (no request is made)', async () => {
    await mountGuest();
    await expect(
      act(async () => {
        await authApi.deleteAccount();
      }),
    ).rejects.toThrow(/Sign in/);
    expect(deleteAccountRequest).not.toHaveBeenCalled();
  });

  it('a double tap sends ONE delete', async () => {
    await mountReal();
    const pending = deferred<void>();
    deleteAccountRequest.mockImplementationOnce(() => pending.promise);
    let both!: Promise<unknown>;
    act(() => {
      both = Promise.all([authApi.deleteAccount(), authApi.deleteAccount()]);
    });
    await act(async () => {
      pending.resolve();
      await both;
    });
    expect(deleteAccountRequest).toHaveBeenCalledTimes(1);
  });

  it('a 401 with the fresh JWT (already deleted, response lost) ends the session locally, honestly', async () => {
    await mountReal();
    deleteAccountRequest.mockRejectedValueOnce(
      new ApiError(new Response(null, { status: 401 }), null, { method: 'DELETE', url: '/api/v2/users/me' }),
    );
    let thrown: unknown;
    await act(async () => {
      thrown = await authApi.deleteAccount().catch((error: unknown) => error);
    });
    expect(thrown).toBeInstanceOf(AccountSessionEndedError);
    expect(clearSessionMock).toHaveBeenCalled();
    expect(mintJwt.mock.calls.filter(([t]) => t === 'real-session')).toHaveLength(1);
    expect(signOut).not.toHaveBeenCalled();
    await staysSignedOut();
  });

  // Security review F3: the JWT lives 15 minutes and is refreshed only when a
  // request 401s; /delete-account makes no request first. The stored JWT here
  // is expired (the server 401s it); the DELETE must carry the fresh one.
  it('an expired stored JWT: a fresh one is minted and the DELETE succeeds with it', async () => {
    const sent: (string | null)[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit & { headers: Headers }) => {
      const bearer = new Headers(init.headers).get('authorization');
      sent.push(bearer);
      return bearer === 'Bearer real-jwt'
        ? new Response(JSON.stringify({ detail: 'Could not validate credentials' }), { status: 401 })
        : new Response(JSON.stringify({ message: 'Account successfully deleted' }), { status: 200 });
    });
    setBaseUrl('https://api.test');
    deleteAccountRequest.mockImplementationOnce(() => realDeleteAccountRequest.fn!());
    try {
      await mountReal();
      await act(async () => {
        await authApi.deleteAccount();
      });
      expect(sent).toEqual(['Bearer jwt-for-real-session']);
      await staysSignedOut();
    } finally {
      vi.unstubAllGlobals();
      setBaseUrl(null);
    }
  });

  it('a /token 401 (the session is dead): nothing is sent, the session ends, honestly', async () => {
    await mountReal();
    mintJwt.mockRejectedValueOnce(new AuthError('Unauthorized', 401, 'token'));
    let thrown: unknown;
    await act(async () => {
      thrown = await authApi.deleteAccount().catch((error: unknown) => error);
    });
    expect(thrown).toBeInstanceOf(AccountSessionEndedError);
    expect(deleteAccountRequest).not.toHaveBeenCalled();
    expect(clearSessionMock).toHaveBeenCalled();
  });

  it.each([429, 503])(
    'a /token %i: nothing is sent, the session is kept, and the page can offer a retry',
    async (status) => {
      await mountReal();
      mintJwt.mockRejectedValueOnce(new AuthError('Unavailable', status, 'token'));
      let thrown: unknown;
      await act(async () => {
        thrown = await authApi.deleteAccount().catch((error: unknown) => error);
      });
      expect(thrown).toBeInstanceOf(AccountDeleteNotSentError);
      expect(deleteAccountRequest).not.toHaveBeenCalled();
      expect(clearSessionMock).not.toHaveBeenCalled();
      expect(authApi.session).toMatchObject({ sessionToken: 'real-session', accessToken: 'real-jwt' });
    },
  );

  it('a network failure at /token: nothing is sent, the session is kept', async () => {
    await mountReal();
    mintJwt.mockRejectedValueOnce(new TypeError('Network request failed'));
    let thrown: unknown;
    await act(async () => {
      thrown = await authApi.deleteAccount().catch((error: unknown) => error);
    });
    expect(thrown).toBeInstanceOf(AccountDeleteNotSentError);
    expect(deleteAccountRequest).not.toHaveBeenCalled();
    expect(authApi.status).toBe('signedIn');
  });

  it('a sign-in during the request keeps the new principal', async () => {
    await mountReal();
    const pending = deferred<void>();
    deleteAccountRequest.mockImplementationOnce(() => pending.promise);
    let deleting!: Promise<void>;
    act(() => {
      deleting = authApi.deleteAccount();
    });
    await waitFor(() => expect(deleteAccountRequest).toHaveBeenCalled());
    await act(async () => {
      await authApi.login('b@example.com', 'pw');
    });
    await act(async () => {
      pending.resolve();
      await deleting;
    });
    expect(clearSessionMock).not.toHaveBeenCalled();
    expect(authApi.session?.sessionToken).toBe('session-b@example.com');
  });

  it('a sign-in while the fresh JWT is minted: nothing is sent, the new principal is kept', async () => {
    await mountReal();
    const minted = deferred<string>();
    mintJwt.mockImplementationOnce(() => minted.promise);
    let deleting!: Promise<unknown>;
    act(() => {
      deleting = authApi.deleteAccount().catch((error: unknown) => error);
    });
    await act(async () => {
      await authApi.login('b@example.com', 'pw');
    });
    let thrown: unknown;
    await act(async () => {
      minted.resolve('jwt-late');
      thrown = await deleting;
    });
    expect(thrown).toBeInstanceOf(AccountDeleteNotSentError);
    expect(deleteAccountRequest).not.toHaveBeenCalled();
    expect(clearSessionMock).not.toHaveBeenCalled();
    expect(authApi.session?.sessionToken).toBe('session-b@example.com');
  });
});

describe('sign-in, sign-up and sign-out', () => {
  it('sign-in stores the session token and its JWT', async () => {
    await mount();
    await act(async () => {
      await authApi.login('a@example.com', 'pw');
    });
    expect(authApi.session).toMatchObject({
      sessionToken: 'session-a@example.com',
      accessToken: 'jwt-for-session-a@example.com',
      isGuest: false,
    });
  });

  it('sign-up passes the mail-list opt-in through', async () => {
    await mount();
    await act(async () => {
      await authApi.register({
        email: 'new@example.com',
        password: 'Strong-pass-123!',
        firstName: 'Amina',
        registerToMailList: true,
      });
    });
    expect(signUp).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: 'new@example.com', registerToMailList: true }),
    );
    expect(authApi.session?.firstName).toBe('Amina');
    expect(authApi.isGuest).toBe(false);
  });

  it('a failed sign-in rejects and leaves the guest session in place', async () => {
    await mountGuest();
    const guestSession = authApi.session;
    signIn.mockRejectedValueOnce(new AuthError('Invalid email or password', 401, 'sign-in'));
    await expect(
      act(async () => {
        await authApi.login('a@example.com', 'wrong');
      }),
    ).rejects.toThrow('Invalid email or password');
    expect(authApi.session).toBe(guestSession);
  });

  it('sign-out calls apps/auth with the session token, clears, and stays signed out', async () => {
    await mount();
    await act(async () => {
      await authApi.login('a@example.com', 'pw');
    });
    await act(async () => {
      await authApi.logout();
    });
    expect(signOut).toHaveBeenCalledWith('session-a@example.com');
    await staysSignedOut();
  });

  it('sign-out still clears locally when apps/auth is unreachable', async () => {
    await mount();
    await act(async () => {
      await authApi.login('a@example.com', 'pw');
    });
    signOut.mockRejectedValueOnce(new AuthError("Couldn't reach Ansari.", 0, 'sign-out'));
    await act(async () => {
      await authApi.logout();
    });
    await staysSignedOut();
  });
});

/**
 * BLOCKER 2 regression: cached, user-scoped queries must not outlive a principal
 * transition, or one account's threads render for the next (routine here via the
 * guest → register flow on one device). Without the `queryClient.clear()` in
 * `applySession`, both assertions below fail — the seeded data survives.
 */
describe('a slow log-out', () => {
  const AMINA_LOGS_IN = () => authApi.login('amina@example.com', 'password');
  /** Logs out of the stored account; the answer comes when the test says so. */
  async function startLogout() {
    device.session = real();
    await mount();
    const answer = deferred<void>();
    signOut.mockImplementationOnce(() => answer.promise);
    let done!: Promise<void>;
    act(() => void (done = authApi.logout()));
    return () => act(async () => (answer.resolve(), await done));
  }

  it('a log-in that lands first stays, on screen and in storage', async () => {
    const answered = await startLogout();
    await act(AMINA_LOGS_IN);
    holds(AMINA);
    await answered();
    holds(AMINA);
    expect(authApi.status).toBe('signedIn');
  });

  it('a log-in still being saved when it answers stays too', async () => {
    const answered = await startLogout();
    const save = deferred<void>();
    saveSessionMock.mockImplementationOnce(async (session) => {
      await save.promise;
      device.session = session;
    });
    act(() => void AMINA_LOGS_IN());
    await settle();
    const out = answered();
    save.resolve();
    await out;
    await settle();
    holds(AMINA);
    expect(authApi.status).toBe('signedIn');
  });

  it('nothing is asked with that session in that time: signed out at the tap (#535)', async () => {
    const answered = await startLogout();
    await staysSignedOut();
    await act(() => authApi.checkSession());
    await act(async () => void (await handleUnauthorized()));
    expect(mintJwt).not.toHaveBeenCalled();
    await answered();
    await staysSignedOut();
  });
});

describe('AuthProvider clears the query cache on principal transitions', () => {
  it('signing in as a real account wipes the guest cache', async () => {
    const queryClient = new QueryClient();
    await mountGuest(queryClient);

    queryClient.setQueryData(['conversations'], [{ id: 'A-thread', title: 'A secret' }]);
    expect(queryClient.getQueryData(['conversations'])).toBeTruthy();

    await act(async () => {
      await authApi.login('b@example.com', 'pw');
    });

    expect(authApi.status).toBe('signedIn');
    expect(authApi.isGuest).toBe(false);
    expect(queryClient.getQueryData(['conversations'])).toBeUndefined();
  });

  it('logging out of a real account wipes the cache', async () => {
    const queryClient = new QueryClient();
    await mount(queryClient);

    await act(async () => {
      await authApi.login('a@example.com', 'pw');
    });
    expect(authApi.isGuest).toBe(false);
    queryClient.setQueryData(['conversations'], [{ id: 'A-thread' }]);
    expect(queryClient.getQueryData(['conversations'])).toBeTruthy();

    await act(async () => {
      await authApi.logout();
    });

    await staysSignedOut();
    expect(queryClient.getQueryData(['conversations'])).toBeUndefined();
  });
});

describe("sign-out clears Google's remembered account (#466)", () => {
  async function mountSignedIn() {
    loadSessionMock.mockResolvedValueOnce({
      accessToken: 'jwt',
      sessionToken: 'live-session',
      firstName: 'Real',
      lastName: 'User',
      isGuest: false,
    });
    await mount();
  }

  it('an explicit sign-out asks the Google SDK to forget its account', async () => {
    await mountSignedIn();
    await act(async () => {
      await authApi.logout();
    });
    expect(clearGoogleAccount).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith('live-session');
  });

  it('a clearing that fails or hangs never holds up or breaks the sign-out', async () => {
    await mountSignedIn();
    clearGoogleAccount.mockImplementationOnce(() => new Promise<void>(() => {}));
    await act(async () => {
      await authApi.logout();
    });
    await staysSignedOut();
  });

  it('a session that ends with a 401 (refresh) does not call it', async () => {
    await mountSignedIn();
    mintJwt.mockRejectedValueOnce(new AuthError('Session ended.', 401, 'token'));
    await act(async () => {
      await handleUnauthorized();
    });
    await staysSignedOut();
    expect(clearGoogleAccount).not.toHaveBeenCalled();
  });
});

describe("account deletion clears Google's remembered account (#466)", () => {
  async function mountSignedIn() {
    loadSessionMock.mockResolvedValueOnce({
      accessToken: 'jwt',
      sessionToken: 'live-session',
      firstName: 'Real',
      lastName: 'User',
      isGuest: false,
    });
    await mount();
  }

  it('a successful deletion asks the Google SDK to forget its account', async () => {
    await mountSignedIn();
    await act(async () => {
      await authApi.deleteAccount();
    });
    expect(deleteAccountRequest).toHaveBeenCalledTimes(1);
    expect(clearGoogleAccount).toHaveBeenCalledTimes(1);
  });

  it('a deletion that fails does not', async () => {
    await mountSignedIn();
    deleteAccountRequest.mockRejectedValueOnce(new Error('lost response'));
    await act(async () => {
      await authApi.deleteAccount().catch(() => {});
    });
    expect(clearGoogleAccount).not.toHaveBeenCalled();
  });

  it('freshAccountToken mints a JWT for the account', async () => {
    await mountSignedIn();
    let token = '';
    await act(async () => {
      token = await authApi.freshAccountToken();
    });
    expect(token).toBe('jwt-for-live-session');
    expect(mintJwt).toHaveBeenCalledWith('live-session');
  });
});

/** The interface language is the device's, not the account's (#499). */
describe('the interface language across sign-in and sign-out', () => {
  afterEach(async () => {
    languageStorage.clear();
    await i18n.changeLanguage('en');
  });

  it('sign-in and sign-out leave the saved language and the language in force untouched', async () => {
    expect(await saveLanguage('ar')).toBe(true);
    await i18n.changeLanguage('ar');
    await mount();
    await act(async () => {
      await authApi.login('a@example.com', 'pw');
    });
    expect(languageStorage.get(LANGUAGE_KEY)).toBe('ar');
    expect(i18n.language).toBe('ar');
    await act(async () => {
      await authApi.logout();
    });
    await staysSignedOut();
    expect(languageStorage.get(LANGUAGE_KEY)).toBe('ar');
    expect(i18n.language).toBe('ar');
  });

  it('a new guest leaves them untouched too', async () => {
    expect(await saveLanguage('ar')).toBe(true);
    await i18n.changeLanguage('ar');
    await mountGuest();
    expect(languageStorage.get(LANGUAGE_KEY)).toBe('ar');
    expect(i18n.language).toBe('ar');
  });
});
