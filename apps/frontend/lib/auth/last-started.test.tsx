// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * The sign-in started last wins (#535): the real provider over the REAL store, on
 * a phone, where a save can be slow. Only the network and the phone's own secure
 * storage are stood in, and a test holds any of their answers.
 */
const phone = vi.hoisted(() => ({
  data: new Map<string, string>(),
  gate: (async () => {}) as (op: 'get' | 'set' | 'delete', key: string, value?: string) => Promise<void>,
}));
vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-native')>();
  return { ...actual, Platform: { ...actual.Platform, OS: 'ios' } };
});
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => (await phone.gate('get', key), phone.data.get(key) ?? null),
  setItemAsync: async (key: string, value: string) => (
    await phone.gate('set', key, value), void phone.data.set(key, value)
  ),
  deleteItemAsync: async (key: string) => (await phone.gate('delete', key), void phone.data.delete(key)),
}));
vi.mock('@/lib/auth/crypto', () => ({
  sha256Hex: async (value: string) => ({ kind: 'digest', hex: createHash('sha256').update(value).digest('hex') }),
}));
const server = vi.hoisted(() => ({
  signIn: vi.fn(),
  signUp: vi.fn(),
  signInWithProvider: vi.fn(),
  verifyEmail: vi.fn(),
  mintJwt: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('@/lib/auth/api', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/api')>()),
  createAuthApi: () => server,
}));
vi.mock('@/lib/auth/providers/google', () => ({ clearGoogleAccount: vi.fn(async () => {}) }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

import { AuthError } from '@/lib/auth/api';
import { accessTokenNow, handleUnauthorized } from '@/lib/api/auth-bridge';
import { AuthProvider, useAuth } from '@/lib/auth/context';
import { jwtSub } from '@/lib/auth/jwt-sub';
import { clearGoogleAccount } from '@/lib/auth/providers/google';
import { saveGuestCredentials, saveSession } from '@/lib/auth/store';

/** Written out, so this file also runs on the code of before #535. */
const PROVIDER_LIMIT_MS = 60_000;
const STORAGE_LIMIT_MS = 15_000;
const SESSION = 'ansari.sessionToken';
const ACCESS = 'ansari.accessToken';
const jwtOf = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;

/**
 * Whoever signs in is `<session>` or `<session>@<account>`: its session token is
 * `session-<session>`, and its JWT is the account's.
 */
const sessionOf = (who: string) => `session-${who.split('@')[0]}`;
const accountOf = (who: string) => who.split('@')[1] ?? who;

type Moment = 'code' | 'answer' | 'token' | 'save';
/** What a test holds: `<moment> <session token>`. */
let holds: Map<string, { wait: Promise<unknown>; go: () => void; fail: (error: unknown) => void }>;
const people = new Map<string, string>();

function hold(moment: Moment, who: string) {
  let go!: () => void;
  let fail!: (error: unknown) => void;
  const wait = new Promise<void>((resolve, reject) => {
    go = resolve;
    fail = reject;
  });
  wait.catch(() => {});
  const key = `${moment} ${sessionOf(who)}`;
  holds.set(key, { wait, go: () => (holds.delete(key), go()), fail: (error) => (holds.delete(key), fail(error)) });
  return holds.get(key)!;
}
const waitFor = (moment: Moment, token: string) => holds.get(`${moment} ${token}`)?.wait;

let auth!: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 100; i += 1) await Promise.resolve();
  });
const pass = async (ms: number) => {
  await settle();
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await settle();
};
async function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await settle();
}
/** Closes the app and opens it again over what the phone holds. */
async function restart() {
  cleanup();
  holds.clear();
  phone.gate = async () => {};
  await open();
}

/** Who is signed in: on screen, in a request sent now, and in storage. Exact tokens. */
function expectSignedInAs(who: string | null) {
  const token = who && sessionOf(who);
  const jwt = who && jwtOf(accountOf(who));
  expect(auth.session?.sessionToken ?? null).toBe(token);
  expect(accessTokenNow()).toBe(jwt);
  if (who) expect(jwtSub(accessTokenNow())).toBe(accountOf(who));
  expect(phone.data.get(SESSION) ?? null).toBe(token);
  expect(phone.data.get(ACCESS) ?? null).toBe(jwt);
}
/** The bearers of the sign-out requests. */
const ended = () => server.signOut.mock.calls.map(([token]) => token as string).sort();

beforeEach(async () => {
  vi.useFakeTimers();
  holds = new Map();
  people.clear();
  phone.data.clear();
  phone.gate = async (op, key, value) => {
    if (op === 'set' && key === SESSION) await waitFor('save', value!);
  };
  const answer = async (who: string) => {
    const token = sessionOf(who);
    people.set(token, who);
    await waitFor('answer', token);
    return { sessionToken: token, firstName: who, lastName: '' };
  };
  server.signIn.mockImplementation((email: string) => answer(email));
  server.signUp.mockImplementation(({ email }: { email: string }) => answer(email));
  server.signInWithProvider.mockImplementation((_provider: string, { token }: { token: string }) => answer(token));
  server.verifyEmail.mockImplementation(async (email: string) => void (await waitFor('code', sessionOf(email))));
  server.mintJwt.mockImplementation(async (token: string) => {
    await waitFor('token', token);
    return jwtOf(accountOf(people.get(token)!));
  });
  server.signOut.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** Someone signed in, and the app opened. */
async function openAs(who: string | null, isGuest = false) {
  if (who) {
    people.set(sessionOf(who), who);
    await saveSession({
      accessToken: jwtOf(accountOf(who)),
      sessionToken: sessionOf(who),
      firstName: who,
      lastName: '',
      isGuest,
    });
  }
  await open();
  expectSignedInAs(who);
}

type Way = (who: string) => Promise<void>;
const WAYS: [string, Way][] = [
  ['email', (who) => auth.login(who, 'pw')],
  ['sign-up', (who) => auth.register({ email: who, password: 'pw' })],
  ['Google', (who) => auth.submitProviderToken('google', { token: who, nonce: 'n' })],
  ['Apple', (who) => auth.submitProviderToken('apple', { token: who, nonce: 'n' })],
  ['a code', (who) => auth.confirmEmail(who, 'pw', '123456')],
];
const LOG_OUT: [string, Way] = ['a log-out', () => auth.logout()];
const MOMENTS: Moment[] = ['answer', 'token', 'save'];

/** Starts one, and says how its promise ends. */
function begin(way: Way, who = '') {
  const end = vi.fn();
  act(() => void way(who).then(() => end('resolved'), (error: unknown) => end(error)));
  return end;
}

describe('each way of signing in, against each started after it', () => {
  const cases = WAYS.flatMap(([first, one]) =>
    [...WAYS, LOG_OUT].flatMap(([second, other]) =>
      MOMENTS.map((moment) => [first, moment, second, one, other] as const),
    ),
  );

  it.each(cases)('%s held at its %s, then %s', async (_first, moment, second, one, other) => {
    await openAs('before');
    const late = hold(moment, 'first');
    const firstEnd = begin(one, 'first');
    await settle();
    const secondEnd = begin(other, 'second');
    await settle();
    late.go();
    await settle();

    const winner = second === 'a log-out' ? null : 'second';
    expectSignedInAs(winner);
    // A beaten attempt has nothing to say, and its session, only its, is ended.
    expect(firstEnd).toHaveBeenCalledExactlyOnceWith('resolved');
    expect(secondEnd).toHaveBeenCalledExactlyOnceWith('resolved');
    // The one signed in over, or logged out, and the one that lost; never the winner's.
    expect(ended()).toEqual(['session-before', 'session-first']);
    await restart();
    expectSignedInAs(winner);
  });

  it.each(WAYS)('%s, a log-out, then a new sign-in', async (_name, way) => {
    await openAs('before');
    const late = hold('answer', 'first');
    begin(way, 'first');
    await settle();
    begin(LOG_OUT[1]);
    await settle();
    expectSignedInAs(null);
    begin(way, 'second');
    await settle();
    late.go();
    await settle();
    expectSignedInAs('second');
    expect(ended()).toEqual(['session-before', 'session-first']);
  });

  it.each([false, true])('a sign-in over a session (a guest: %s) ends that one with its own token, and not the new one', async (isGuest) => {
    await openAs('before', isGuest);
    server.signOut.mockRejectedValueOnce(new AuthError('offline', 0, 'sign-out'));
    begin(WAYS[0]![1], 'first');
    await settle();
    expect(ended()).toEqual(['session-before']);
    expectSignedInAs('first');
    await act(async () => void (await handleUnauthorized()));
    expect(auth.session?.sessionToken).toBe('session-first');
  });

  it('the one found stored is ended too, when it is not the one held', async () => {
    await openAs('before');
    await saveSession({ accessToken: jwtOf('stored'), sessionToken: 'session-stored', firstName: 'stored', lastName: '', isGuest: false });
    begin(WAYS[0]![1], 'first');
    await settle();
    expect(ended()).toEqual(['session-before', 'session-stored']);
    expectSignedInAs('first');
  });

  it('it is asked for once the new one is in place, saved and held', async () => {
    await openAs('before');
    const then: unknown[] = [];
    server.signOut.mockImplementationOnce(async () => void then.push(accessTokenNow(), phone.data.get(SESSION)));
    begin(WAYS[0]![1], 'first');
    await settle();
    expect(then).toEqual([jwtOf('first'), 'session-first']);
  });

  it('a guest brought back over nothing ends nobody', async () => {
    await openAs(null);
    await act(async () => void (await auth.loginAsGuest().catch(() => {})));
    await settle();
    expect(ended()).toEqual([]);
  });

  it('one signed in over that late writes have rebuilt: refused at the restart, and signed out', async () => {
    await openAs('before');
    begin(WAYS[0]![1], 'first');
    await settle();
    // What `session-storage.test.ts` shows two late renewals to leave.
    await saveSession({ accessToken: null, sessionToken: 'session-before', firstName: 'before', lastName: '', isGuest: false });
    cleanup();
    const minted = hold('token', 'before');
    await open();
    // Opened as exactly that one, with nothing to send yet.
    expect(auth.session?.sessionToken).toBe('session-before');
    expect(accessTokenNow()).toBeNull();
    minted.fail(new AuthError('gone', 401, 'token'));
    await settle();
    expectSignedInAs(null);
    await restart();
    expectSignedInAs(null);
  });

  it.each(['first', 'last'])('two for ONE account, the earlier answering %s: only its session is ended', async (when) => {
    await openAs(null);
    const one = hold('token', 'first@amina');
    const two = hold('token', 'second@amina');
    begin(WAYS[0]![1], 'first@amina');
    await settle();
    begin(WAYS[2]![1], 'second@amina');
    await settle();
    for (const each of when === 'first' ? [one, two] : [two, one]) {
      each.go();
      await settle();
    }
    expectSignedInAs('second@amina');
    expect(ended()).toEqual(['session-first']);
    await restart();
    expectSignedInAs('second@amina');
  });
});

/** #483: one sign-in of two requests, which the person may also leave. */
describe('a code, then the log-in', () => {
  const confirm = (who: string, signal?: AbortSignal) => begin(() => auth.confirmEmail(who, 'pw', '123456', signal));

  it('verifies, then logs in with the same address and password', async () => {
    await openAs('before', true);
    const end = confirm('first');
    await settle();
    expect(server.verifyEmail.mock.calls).toEqual([['first', '123456']]);
    expect(server.signIn.mock.calls).toEqual([['first', 'pw']]);
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expectSignedInAs('first');
  });

  it.each([...WAYS, LOG_OUT])('beaten by %s while the code is checked: no log-in is sent', async (name, way) => {
    await openAs(null);
    const code = hold('code', 'first');
    const end = confirm('first');
    await settle();
    begin(way, 'second');
    await settle();
    code.go();
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expect(server.signIn.mock.calls.filter(([email]) => email === 'first')).toEqual([]);
    expectSignedInAs(name === 'a log-out' ? null : 'second');
    expect(ended()).toEqual([]);
  });

  it.each(['code', 'answer', 'token', 'save'] as const)('left at its %s: nobody new is signed in, and the guest stays', async (moment) => {
    await openAs('before', true);
    const late = hold(moment, 'first');
    const leave = new AbortController();
    const end = confirm('first', leave.signal);
    await settle();
    act(() => leave.abort());
    await settle();
    late.go();
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expectSignedInAs('before');
    expect(server.signIn).toHaveBeenCalledTimes(moment === 'code' ? 0 : 1);
    // A session that was made is ended, whenever it came.
    expect(ended()).toEqual(moment === 'code' ? [] : ['session-first']);
    await restart();
    expectSignedInAs('before');
  });

  it.each(MOMENTS)('a log-in made from the step, left at its %s: nobody new is signed in, and the guest stays', async (moment) => {
    await openAs('before', true);
    const late = hold(moment, 'first');
    const leave = new AbortController();
    const end = begin((who) => auth.login(who, 'pw', leave.signal), 'first');
    await settle();
    act(() => leave.abort());
    await settle();
    late.go();
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expectSignedInAs('before');
    expect(ended()).toEqual(['session-first']);
    await restart();
    expectSignedInAs('before');
  });

  it.each(['code', 'answer'] as const)('left at its %s, then failing: it has nothing to say', async (moment) => {
    await openAs('before', true);
    const late = hold(moment, 'first');
    const leave = new AbortController();
    const end = confirm('first', leave.signal);
    await settle();
    leave.abort();
    late.fail(new AuthError('offline', 0, moment === 'code' ? 'verify-email' : 'sign-in'));
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expectSignedInAs('before');
  });

  it('left before it began: nothing is sent, and a sign-in on its way is not beaten', async () => {
    await openAs(null);
    const late = hold('answer', 'second');
    begin(WAYS[0]![1], 'second');
    await settle();
    const end = confirm('first', AbortSignal.abort());
    late.go();
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expect(server.verifyEmail).not.toHaveBeenCalled();
    expectSignedInAs('second');
  });

  it('left once it is signed in: it stays, and no session is ended', async () => {
    await openAs(null);
    const leave = new AbortController();
    confirm('first', leave.signal);
    await settle();
    leave.abort();
    await settle();
    expectSignedInAs('first');
    expect(ended()).toEqual([]);
  });

  it('a refused code: its own error, no log-in, and the guest stays', async () => {
    await openAs('before', true);
    const wrong = new AuthError('no', 400, 'verify-email', undefined, undefined, 'INVALID_OTP');
    server.verifyEmail.mockRejectedValueOnce(wrong);
    const end = confirm('first');
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith(wrong);
    expect(server.signIn).not.toHaveBeenCalled();
    expectSignedInAs('before');
  });

  it('accepted, and the log-in fails: the error is the log-in’s, and the guest stays', async () => {
    await openAs('before', true);
    const down = new AuthError('down', 503, 'sign-in');
    server.signIn.mockRejectedValueOnce(down);
    const end = confirm('first');
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith(down);
    expectSignedInAs('before');
  });
});

describe('an attempt that fails', () => {
  const refused = new AuthError('Invalid email or password', 401, 'sign-in');

  it('the last one: whoever it beat does not come back, and who was signed in stays', async () => {
    await openAs('before');
    const one = hold('answer', 'first');
    const two = hold('answer', 'second');
    const firstEnd = begin(WAYS[0]![1], 'first');
    const secondEnd = begin(WAYS[0]![1], 'second');
    await settle();
    two.fail(refused);
    one.go();
    await settle();
    expect(secondEnd).toHaveBeenCalledExactlyOnceWith(refused);
    expect(firstEnd).toHaveBeenCalledExactlyOnceWith('resolved');
    expectSignedInAs('before');
    expect(ended()).toEqual(['session-first']);
  });

  it('after a log-out: signed out', async () => {
    await openAs('before');
    const two = hold('answer', 'second');
    begin(LOG_OUT[1]);
    const end = begin(WAYS[0]![1], 'second');
    await settle();
    two.fail(refused);
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith(refused);
    expectSignedInAs(null);
    await restart();
    expectSignedInAs(null);
  });

  it('beaten first, then failing on the network: it has nothing to say', async () => {
    await openAs(null);
    const one = hold('answer', 'first');
    const end = begin(WAYS[0]![1], 'first');
    begin(WAYS[1]![1], 'second');
    await settle();
    one.fail(new AuthError('offline', 0, 'sign-in'));
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expectSignedInAs('second');
  });

  it('its first /token failing: it says so, and its session is ended', async () => {
    await openAs('before');
    const token = hold('token', 'first');
    const end = begin(WAYS[0]![1], 'first');
    await settle();
    const failure = new AuthError('down', 503, 'token');
    token.fail(failure);
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith(failure);
    expectSignedInAs('before');
    expect(ended()).toEqual(['session-first']);
  });

  it('its save failing: the storage error, the session ended, and the one before kept', async () => {
    await openAs('before');
    const save = hold('save', 'first');
    const end = begin(WAYS[0]![1], 'first');
    await settle();
    save.fail(new Error('full'));
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'StorageUnavailableError' }));
    expectSignedInAs('before');
    expect(ended()).toEqual(['session-first']);
    await restart();
    expectSignedInAs('before');
  });
});

describe('a stored guest being signed back in', () => {
  it.each([...WAYS, LOG_OUT].flatMap(([name, way]) => MOMENTS.map((moment) => [name, moment, way] as const)))(
    '%s wins, with the guest held at its %s',
    async (name, moment, way) => {
      await saveGuestCredentials({ email: 'guest', password: 'pw' });
      const late = hold(moment, 'guest');
      await open();
      expect(auth.resuming).toBe(true);
      begin(way, 'person');
      await settle();
      late.go();
      await settle();
      expectSignedInAs(name === 'a log-out' ? null : 'person');
      // A guest's session is only forgotten.
      expect(ended()).toEqual([]);
    },
  );
});

describe('a log-out', () => {
  const never = () => new Promise<never>(() => {});

  it('signs out at the tap, though the request never settles, and sends nothing after', async () => {
    await openAs('before');
    server.signOut.mockImplementation(never);
    const end = begin(LOG_OUT[1]);
    // In the same turn as the tap.
    expect(auth.status).toBe('signedOut');
    expect(accessTokenNow()).toBeNull();
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expectSignedInAs(null);
    server.mintJwt.mockClear();
    await pass(2_000);
    await act(async () => expect(await handleUnauthorized()).toBeNull());
    await act(() => auth.checkSession());
    expect(server.mintJwt).not.toHaveBeenCalled();
    await expect(auth.freshAccountToken()).rejects.toMatchObject({ name: 'AccountSessionEndedError' });
  });

  it('is not held up by a stuck step, and the clearing follows', async () => {
    await openAs('before');
    hold('save', 'first');
    begin(WAYS[0]![1], 'first');
    await settle();
    begin(LOG_OUT[1]);
    expect(auth.status).toBe('signedOut');
    await pass(STORAGE_LIMIT_MS);
    expect(phone.data.has(SESSION)).toBe(false);
    await restart();
    expectSignedInAs(null);
  });

  it('whose clearing fails: no question and no guest brings that session back', async () => {
    await saveGuestCredentials({ email: 'guest', password: 'pw' });
    await openAs('before');
    phone.gate = async (op) => {
      if (op === 'delete') throw new Error('locked');
    };
    const end = begin(LOG_OUT[1]);
    await settle();
    expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
    expect(phone.data.get(SESSION)).toBe('session-before');
    await act(async () => expect(await auth.readStoredSession()).toBe(false));
    await act(async () => expect(await auth.resumeGuest()).toBe('resumed'));
    expectSignedInAs('guest');
  });

  it('a request or an SDK that rejects is nobody’s unhandled failure', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    await openAs('before');
    server.signOut.mockRejectedValue(new AuthError('no', 500, 'sign-out'));
    vi.mocked(clearGoogleAccount).mockRejectedValueOnce(new Error('sdk'));
    begin(LOG_OUT[1]);
    await settle();
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 5));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expectSignedInAs(null);
  });
});

describe('a session found dead, and one renewed', () => {
  const dead = new AuthError('ended', 401, 'token');

  it('found dead while a sign-in is in the air: that sign-in still lands', async () => {
    await openAs('before');
    const late = hold('answer', 'first');
    begin(WAYS[0]![1], 'first');
    await settle();
    server.mintJwt.mockRejectedValueOnce(dead);
    await act(async () => void (await handleUnauthorized()));
    expect(auth.status).toBe('signedOut');
    late.go();
    await settle();
    expectSignedInAs('first');
    expect(ended()).toEqual([]);
  });

  it('two sessions never share one refresh', async () => {
    await openAs('before');
    const old = hold('token', 'before');
    let first!: Promise<string | null>;
    act(() => void (first = handleUnauthorized()));
    await settle();
    begin(WAYS[0]![1], 'first');
    await settle();
    await act(async () => expect(await handleUnauthorized()).toBe(jwtOf('first')));
    old.go();
    await act(async () => expect(await first).toBeNull());
    await settle();
    expectSignedInAs('first');
  });

  it('a renewed JWT is used at once, though its save never settles', async () => {
    await openAs('before');
    phone.gate = (op) => (op === 'set' ? never() : Promise.resolve());
    const never = () => new Promise<never>(() => {});
    server.mintJwt.mockResolvedValueOnce('h.renewed.s');
    await act(async () => expect(await handleUnauthorized()).toBe('h.renewed.s'));
    expect(auth.session?.accessToken).toBe('h.renewed.s');
  });
});

describe('the limits', () => {
  it.each(['answer', 'token'] as const)('a provider that never gives its %s: over at 60 seconds, for good', async (moment) => {
    await openAs('before');
    const late = hold(moment, 'first');
    const end = begin(WAYS[2]![1], 'first');
    await pass(PROVIDER_LIMIT_MS - 1);
    expect(end).not.toHaveBeenCalled();
    await pass(1);
    expect(end).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 0, copy: { key: 'auth:unreachable' } }),
    );
    // Known already, its session is ended now; else when it comes.
    expect(ended()).toEqual(moment === 'token' ? ['session-first'] : []);
    const signal = moment === 'token' ? server.mintJwt.mock.lastCall![1] : server.signInWithProvider.mock.lastCall![2];
    expect(signal.aborted).toBe(true);
    late.go();
    await settle();
    expectSignedInAs('before');
    expect(ended()).toEqual(['session-first']);
  });

  it("does not reach a refresh, which others share", async () => {
    await openAs('before');
    hold('answer', 'first');
    begin(WAYS[2]![1], 'first');
    await settle();
    const token = hold('token', 'before');
    let refreshed!: Promise<string | null>;
    act(() => void (refreshed = handleUnauthorized()));
    await pass(PROVIDER_LIMIT_MS);
    expect(server.mintJwt.mock.lastCall).toEqual(['session-before']);
    token.go();
    await act(async () => expect(await refreshed).toBe(jwtOf('before')));
  });

  it('a save that never settles: the storage error at 15 seconds, and nothing applied when it does', async () => {
    await openAs(null);
    const late = hold('save', 'first');
    const end = begin(WAYS[2]![1], 'first');
    await pass(STORAGE_LIMIT_MS);
    expect(end).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'StorageUnavailableError' }));
    expect(ended()).toEqual(['session-first']);
    late.go();
    await settle();
    // It lands in storage and nothing repairs that. Its session is ended at
    // apps/auth, and this run of the app never takes it up.
    expect(phone.data.get(SESSION)).toBe('session-first');
    let used: boolean | undefined;
    await act(async () => void (used = await auth.readStoredSession()));
    expect(used).toBe(false);
    expect(auth.session).toBeNull();
    expect(accessTokenNow()).toBeNull();
    await pass(PROVIDER_LIMIT_MS);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('one applied just before its limit stays, though the browser is still letting go of the lock', async () => {
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, _options: object, work: () => Promise<unknown>) => {
          const done = await work();
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          return done;
        },
      },
    });
    try {
      await openAs(null);
      await pass(1_000);
      const late = hold('token', 'first');
      const end = begin(WAYS[2]![1], 'first');
      await pass(PROVIDER_LIMIT_MS - 500);
      late.go();
      await settle();
      expectSignedInAs('first');
      await pass(2_000);
      expect(end).toHaveBeenCalledExactlyOnceWith('resolved');
      expectSignedInAs('first');
      expect(ended()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('one that has landed is not touched by its limit', async () => {
    await openAs(null);
    begin(WAYS[2]![1], 'first');
    await pass(PROVIDER_LIMIT_MS * 2);
    expectSignedInAs('first');
    expect(ended()).toEqual([]);
  });
});

it('a guest whose session died does not take on another account that is stored', async () => {
  await saveGuestCredentials({ email: 'guest2@guest', password: 'pw' });
  await openAs('guest', true);
  const other = { accessToken: jwtOf('other'), sessionToken: 'session-other', firstName: 'O', lastName: '', isGuest: false };
  await saveSession(other);
  server.mintJwt.mockRejectedValueOnce(new AuthError('ended', 401, 'token'));
  await act(async () => void (await handleUnauthorized()));
  await settle();
  expect(auth.status).toBe('signedOut');
  expect(phone.data.get(SESSION)).toBe('session-other');
});
