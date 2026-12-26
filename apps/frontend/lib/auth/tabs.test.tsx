// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { createFakeLocks } from '@/tests/fixtures/fake-locks';

/**
 * Several tabs of one browser (#535). Each tab is a copy of its own of the app's
 * modules, over ONE real `localStorage` and one lock. A test says when a tab hears
 * what another has written (`hear`), or that it was in the background and comes to
 * the front (`toFront`). Only the network is stood in.
 */
const world = vi.hoisted(() => ({
  digests: true,
  /** Which tab worked something out from what it read, in order. */
  trace: [] as string[],
  dead: new Set<string>(),
  holds: new Map<string, Promise<void>>(),
  signOut: vi.fn(async (_token: string) => {}),
  signIn: vi.fn(),
  signUp: vi.fn(),
  deleteAccount: vi.fn(async () => {}),
  guests: 0,
}));
vi.mock('@/lib/auth/api', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth/api')>();
  return {
    ...actual,
    createAuthApi: () => ({
      signIn: world.signIn,
      signUp: world.signUp,
      signOut: world.signOut,
      mintJwt: async (token: string) => {
        await world.holds.get(token);
        if (world.dead.has(token)) throw new actual.AuthError('gone', 401, 'token');
        return `h.${Buffer.from(JSON.stringify({ sub: token.split(':')[0], n: (minted += 1) })).toString('base64url')}.s`;
      },
    }),
  };
});
vi.mock('@/lib/auth/delete-account', () => ({ deleteAccountRequest: world.deleteAccount }));
vi.mock('expo-secure-store', () => ({}));
vi.mock('@/lib/auth/providers/google', () => ({ clearGoogleAccount: vi.fn(async () => {}) }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

let minted = 0;
const SESSION = 'ansari.sessionToken';
const NOTICE = 'ansari.endedSessions';
/** A session token is `<account>:<number>`. */
const X = 'x:1';
const Y = 'y:1';
const Z = 'z:1';
const GUEST = 'guest:0';
const nameOf = (token: string) =>
  token.startsWith('guest') ? { firstName: 'Welcome', lastName: 'Guest' } : { firstName: token, lastName: '' };

/** Holds the JWT of a session, or the answer or the digest a test names. Returns the way to let it go. */
function hold(key: string) {
  let go!: () => void;
  world.holds.set(key, new Promise((resolve) => (go = resolve)));
  return () => {
    world.holds.delete(key);
    go();
  };
}

/** A session on the device, as a build before #535 saved it. */
function put(token: string) {
  localStorage.setItem('ansari.accessToken', `h.${Buffer.from(JSON.stringify({ sub: token.split(':')[0] })).toString('base64url')}.s`);
  localStorage.setItem(SESSION, token);
  localStorage.setItem('ansari.userName', JSON.stringify({ ...nameOf(token), isGuest: token.startsWith('guest') }));
}
const storeGuest = () =>
  localStorage.setItem('ansari.guestCredentials', JSON.stringify({ email: 'guest', password: 'pw' }));
const stored = () => localStorage.getItem(SESSION);

const settle = () =>
  act(async () => {
    for (let i = 0; i < 300; i += 1) await Promise.resolve();
  });

type Auth = ReturnType<typeof import('@/lib/auth/context').useAuth>;
type Tab = Awaited<ReturnType<typeof openTab>>;

async function openTab(name: string, { wait = true } = {}) {
  vi.resetModules();
  vi.doMock('@/lib/auth/crypto', () => ({
    sha256Hex: async (value: string) => {
      world.trace.push(name);
      await world.holds.get(`digest ${value}`);
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      if (!world.digests) return { kind: 'unavailable' };
      return { kind: 'digest', hex: createHash('sha256').update(value).digest('hex') };
    },
  }));
  const { AuthProvider, useAuth } = await import('@/lib/auth/context');
  const bridge = await import('@/lib/api/auth-bridge');

  // What this tab listens to is called by the test alone: the browser tells a
  // tab nothing of its own writes.
  const listeners: Record<string, ((event: Event) => void)[]> = { storage: [], visibilitychange: [], pageshow: [] };
  const spies = [window, document].map((target) => {
    const add = target.addEventListener.bind(target);
    return vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, listener: never, options: never) => {
      if (listeners[type]) listeners[type].push(listener);
      else add(type, listener, options);
    }) as never);
  });
  let auth!: Auth;
  function Probe() {
    auth = useAuth();
    return null;
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </QueryClientProvider>,
  );
  for (const spy of spies) spy.mockRestore();
  if (wait) await settle();

  const tell = async (event: Event) => {
    act(() => listeners[event.type]!.forEach((listener) => listener(event)));
    await settle();
  };
  return {
    auth: () => auth,
    holds: () => auth.session?.sessionToken ?? null,
    jwt: () => bridge.accessTokenNow(),
    /** The storage event another tab's write of the notice gives, with its value. */
    hear: (newValue = localStorage.getItem(NOTICE)) =>
      tell(new StorageEvent('storage', { key: NOTICE, newValue })),
    toFront: () => tell(new Event('visibilitychange')),
    listens: () => listeners.storage!.length > 0,
    unauthorized: async () => {
      await act(async () => void bridge.handleUnauthorized());
      await settle();
    },
    do: async (work: (auth: Auth) => Promise<unknown>) => {
      act(() => void work(auth).catch(() => {}));
      await settle();
    },
  };
}
const signIn = (tab: Tab, token: string) => tab.do((auth) => auth.login(token, 'pw'));
/** A tab that holds `token`, whatever is stored. */
async function tabHolding(name: string, token: string) {
  put(token);
  const tab = await openTab(name);
  expect(tab.holds()).toBe(token);
  return tab;
}

let locks: ReturnType<typeof createFakeLocks>;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  world.digests = true;
  world.trace.length = 0;
  world.dead.clear();
  world.holds.clear();
  world.guests = 0;
  minted = 0;
  world.signUp.mockReset();
  world.signIn.mockImplementation(async (email: string) => {
    await world.holds.get(`answer ${email}`);
    const sessionToken = email === 'guest' ? `guest:${(world.guests += 1)}` : email;
    return { sessionToken, ...nameOf(sessionToken) };
  });
  locks = createFakeLocks();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, 'locks');
});

const withoutLock = () => Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });

/** What can happen to the session of tab A. */
const ENDS: [string, (a: Tab) => Promise<void>][] = [
  ['a log-out', (a) => a.do((auth) => auth.logout())],
  ['a session found dead', (a) => (world.dead.add(X), a.unauthorized())],
  ['a deletion', (a) => a.do((auth) => auth.deleteAccount())],
];

describe.each([
  ['with the lock', () => {}],
  ['without the lock', withoutLock],
])('two tabs, %s', (_lock, arrange) => {
  beforeEach(arrange);

  it.each(ENDS)('on two accounts: %s in one leaves the other, and what is stored', async (_label, end) => {
    const a = await tabHolding('A', X);
    const b = await tabHolding('B', Y);
    await end(a);
    expect(a.holds()).toBeNull();
    await b.hear();
    await b.toFront();
    expect(b.holds()).toBe(Y);
    expect(stored()).toBe(Y);
    expect((await openTab('C')).holds()).toBe(Y);
  });

  it('on two accounts: a refresh in one is used there, and does not write over the other', async () => {
    const a = await tabHolding('A', X);
    await tabHolding('B', Y);
    const before = a.jwt();
    await a.unauthorized();
    expect(a.holds()).toBe(X);
    expect(a.jwt()).not.toBe(before);
    expect(stored()).toBe(Y);
    expect((await openTab('C')).holds()).toBe(Y);
  });

  it.each(ENDS)('on one account: %s in one signs the other out, with no request of its own', async (_label, end) => {
    const a = await tabHolding('A', X);
    const b = await openTab('B');
    expect(b.holds()).toBe(X);
    await end(a);
    const asked = world.signOut.mock.calls.length;
    const notice = localStorage.getItem(NOTICE);
    await b.hear();
    expect(b.holds()).toBeNull();
    expect(b.jwt()).toBeNull();
    expect(b.auth().status).toBe('signedOut');
    expect(world.signOut).toHaveBeenCalledTimes(asked);
    // It leaves no notice of its own.
    expect(localStorage.getItem(NOTICE)).toBe(notice);
    expect(stored()).toBeNull();
  });

  it.each([
    ['is done', 204],
    ['finds the account gone already', 401],
  ])('on one account: a deletion that %s once its tab has moved on still signs the other out', async (_label, status) => {
    const a = await tabHolding('A', X);
    // The error of tab A's own copy of the app.
    const { ApiError } = await import('@/vendor/api-client-react/custom-fetch');
    const b = await tabHolding('B', X);
    let go!: () => void;
    const sent = new Promise<void>((resolve) => (go = resolve));
    world.deleteAccount.mockImplementationOnce(() =>
      sent.then(() => {
        if (status === 401) throw new ApiError(new Response(null, { status }), null, { method: 'DELETE', url: '/' });
      }),
    );
    await a.do((auth) => auth.deleteAccount());
    await signIn(a, Y);
    expect(localStorage.getItem(NOTICE)).toBeNull();
    go();
    await settle();
    await b.hear();
    expect(b.holds()).toBeNull();
    expect(a.holds()).toBe(Y);
    expect(stored()).toBe(Y);
  });

  it('on one account, with a third stored by then: signed out, and the third is not taken on', async () => {
    const a = await tabHolding('A', X);
    const b = await openTab('B');
    const c = await openTab('C');
    await signIn(c, Z);
    await a.do((auth) => auth.logout());
    await b.hear();
    expect([a.holds(), b.holds(), c.holds()]).toEqual([null, null, Z]);
    expect(stored()).toBe(Z);
  });

  it('a tab that was in the background finds out at the front, also after another log-out', async () => {
    const a = await tabHolding('A', X);
    const b = await openTab('B');
    const c = await tabHolding('C', Y);
    await a.do((auth) => auth.logout());
    await c.do((auth) => auth.logout());
    expect(b.holds()).toBe(X);
    await b.toFront();
    expect(b.holds()).toBeNull();
  });

  it('a log-out, and a sign-in at once after it: the other tab is signed out, and the new one stays', async () => {
    const a = await tabHolding('A', X);
    const b = await openTab('B');
    await a.do((auth) => Promise.all([auth.logout(), auth.login(Y, 'pw')]));
    await b.hear();
    expect(b.holds()).toBeNull();
    expect(a.holds()).toBe(Y);
    expect(stored()).toBe(Y);
  });

  it('a sign-in over a session does not end it at apps/auth: another tab may hold it', async () => {
    const a = await tabHolding('A', X);
    const b = await tabHolding('B', X);
    await signIn(a, Y);
    expect(a.holds()).toBe(Y);
    expect(world.signOut).not.toHaveBeenCalled();
    expect(b.holds()).toBe(X);
  });

  it('a sign-in in one leaves the other, whose refresh does not write over it', async () => {
    const a = await openTab('A');
    const b = await tabHolding('B', X);
    await signIn(a, Y);
    await b.toFront();
    expect(b.holds()).toBe(X);
    await b.unauthorized();
    expect(b.holds()).toBe(X);
    expect(stored()).toBe(Y);
  });

  it('a sign-in on its way when the notice arrives still lands', async () => {
    const a = await tabHolding('A', X);
    const b = await openTab('B');
    const go = hold(`answer ${Y}`);
    await signIn(b, Y);
    await a.do((auth) => auth.logout());
    await b.hear();
    expect(b.holds()).toBeNull();
    go();
    await settle();
    expect(b.holds()).toBe(Y);
    expect(stored()).toBe(Y);
  });

  it('a tab that has moved on while the notice is looked up is left alone', async () => {
    const a = await tabHolding('A', X);
    const b = await openTab('B');
    await a.do((auth) => auth.logout());
    const go = hold(`digest ${X}`);
    await b.hear();
    expect(b.holds()).toBe(X);
    await signIn(b, Y);
    expect(b.holds()).toBe(Y);
    go();
    await settle();
    expect(b.holds()).toBe(Y);
    expect(stored()).toBe(Y);
  });
});

describe('a session that ended and is still stored', () => {
  /** The log-out is told, and its clearing fails. */
  async function leftBehind(token: string) {
    const a = await tabHolding('A', token);
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError');
    });
    await a.do((auth) => auth.logout());
    remove.mockRestore();
    expect(stored()).toBe(token);
  }

  it('a tab opened then is signed out, and a question does not take it up', async () => {
    await leftBehind(X);
    const c = await openTab('C');
    expect(c.auth().status).toBe('signedOut');
    let found: boolean | undefined;
    await c.do(async (auth) => (found = await auth.readStoredSession()));
    expect(found).toBe(false);
    expect(c.holds()).toBeNull();
  });

  it('a guest is saved over it, and does not use it', async () => {
    await leftBehind(X);
    storeGuest();
    const c = await openTab('C');
    expect(c.holds()).toBe('guest:1');
    expect(stored()).toBe('guest:1');
  });

  it('a sign-in that is beaten does not put it back', async () => {
    await leftBehind(X);
    const c = await openTab('C');
    // Beaten during its own save, so what it found would be put back.
    const set = Storage.prototype.setItem;
    let left: Promise<void> | undefined;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      set.call(this, key, value);
      if (key === SESSION && value === Y) left = c.auth().logout();
    });
    await signIn(c, Y);
    expect(left).toBeDefined();
    expect(c.holds()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('a log-out told while a tab is starting: it listens already, and does not sign in', async () => {
    put(X);
    // The lock is held, so the read of the starting tab waits.
    let release!: () => void;
    void locks.request('ansari.session', {}, () => new Promise<void>((resolve) => (release = resolve)));
    const b = await openTab('B', { wait: false });
    expect(b.listens()).toBe(true);
    localStorage.setItem(NOTICE, JSON.stringify([{ hash: createHash('sha256').update(X).digest('hex'), how: 'out' }]));
    release();
    await settle();
    expect(b.auth().status).toBe('signedOut');
  });
});

describe('a guest in two tabs', () => {
  const both = async () => {
    storeGuest();
    const a = await tabHolding('A', GUEST);
    const b = await openTab('B');
    expect(b.holds()).toBe(GUEST);
    return { a, b };
  };

  it('found dead in one: both have the same guest again, and only one is stored', async () => {
    const { a, b } = await both();
    world.dead.add(GUEST);
    await a.unauthorized();
    expect(a.holds()).toBe('guest:1');
    await b.hear();
    // The one the first tab stored is of the same account, so it is used.
    expect(b.holds()).toBe('guest:1');
    expect(stored()).toBe('guest:1');
  });

  it('logged out in one: the other is signed out, and no guest is brought back', async () => {
    const { a, b } = await both();
    await a.do((auth) => auth.logout());
    await b.hear();
    expect(b.holds()).toBeNull();
    expect(world.signIn).not.toHaveBeenCalled();
  });

  it('a 401 met after a log-out the tab has not heard of brings no guest back', async () => {
    const { a, b } = await both();
    world.dead.add(GUEST);
    await a.do((auth) => auth.logout());
    await b.unauthorized();
    expect(b.holds()).toBeNull();
    expect(world.signIn).not.toHaveBeenCalled();
    // Found dead there, and still told as logged out.
    expect(localStorage.getItem(NOTICE)).toContain('"out"');
    expect(localStorage.getItem(NOTICE)).not.toContain('"dead"');
  });

  it('a log-out while the other is bringing it back: that is dropped', async () => {
    const { a, b } = await both();
    world.dead.add(GUEST);
    const go = hold('answer guest');
    await b.unauthorized();
    expect(b.auth().resuming).toBe(true);
    await a.do((auth) => auth.logout());
    go();
    await settle();
    expect(world.signIn).toHaveBeenCalledTimes(1);
    expect(b.holds()).toBeNull();
    expect(b.auth().resuming).toBe(false);
    expect(stored()).toBeNull();
  });

  it('a guest brought back that is said to be dead again at once is not brought back again', async () => {
    const { a, b } = await both();
    world.dead.add(GUEST);
    await a.unauthorized();
    await b.hear();
    world.dead.add('guest:1');
    await a.unauthorized();
    expect(a.holds()).toBeNull();
    const asked = world.signIn.mock.calls.length;
    await b.hear();
    expect(b.holds()).toBeNull();
    expect(world.signIn).toHaveBeenCalledTimes(asked);
  });
});

describe.each([
  ['with the lock', () => {}],
  ['without the lock', withoutLock],
])('a first question in two tabs at once, %s (#567)', (_lock, arrange) => {
  beforeEach(arrange);

  /** The email of the guest whose credentials the browser has. */
  const kept = () => (JSON.parse(localStorage.getItem('ansari.guestCredentials')!) as { email: string }).email;
  const accountOf = (token: string | null) => token?.split(':')[0];
  /**
   * Each tab signs up a guest of its own. The answers are held, and so is each
   * tab's token: also the one of a tab that signs in to the other's guest instead.
   */
  async function bothAsk() {
    const emails: string[] = [];
    const answers: (() => void)[] = [];
    const tokens: (() => void)[] = [];
    world.signUp.mockImplementation(async ({ email }: { email: string }) => {
      const sessionToken = `${email}:up`;
      emails.push(email);
      tokens.push(hold(sessionToken));
      answers.push(hold(`answer ${email}`));
      await world.holds.get(`answer ${email}`);
      return { sessionToken, ...nameOf('guest') };
    });
    let answered = 0;
    world.signIn.mockImplementation(async (email: string) => {
      const sessionToken = `${email}:in${(world.guests += 1)}`;
      if (world.guests === 1) tokens[answered] = hold(sessionToken);
      return { sessionToken, ...nameOf('guest') };
    });
    const a = await openTab('A');
    const b = await openTab('B');
    const guests: (string | undefined)[] = [];
    const faults: unknown[] = [];
    const ask = (tab: Tab, i: number) =>
      tab.do((auth) =>
        auth.loginAsGuest().then(
          (guest) => void (guests[i] = accountOf(guest?.sessionToken ?? null)),
          (fault) => void (faults[i] = fault),
        ),
      );
    await ask(a, 0);
    await ask(b, 1);
    expect(new Set(emails).size).toBe(2);
    const release = async (go: () => void) => {
      go();
      await settle();
    };
    return {
      a,
      b,
      guests,
      faults,
      emails,
      answer: (i: number) => ((answered = i), release(answers[i]!)),
      /** The first tab gets to the storage first, so the second one loses. */
      bothAnswer: () => ((answered = 1), release(() => answers.forEach((go) => go()))),
      token: (i: number) => release(tokens[i]!),
    };
  }

  it.each([
    ['the first', 0, [0, 1]],
    ['the first', 0, [1, 0]],
    ['the second', 1, [0, 1]],
    ['the second', 1, [1, 0]],
  ] as const)('%s sign-up answers first (tab %i), tokens in the order %j: one guest, the stored one', async (_label, first, order) => {
    const { a, b, guests, emails, answer, token } = await bothAsk();
    await answer(first);
    await answer(1 - first);
    expect(stored()).toBeNull();
    const winner = emails[first];
    for (const i of order) {
      await token(i);
      // Whichever token comes first, its session is one of the stored guest.
      expect(accountOf(stored())).toBe(winner);
    }
    expect(kept()).toBe(winner);
    expect(guests).toEqual([winner, winner]);
    // The session of the guest that lost is ended, and no other.
    expect(world.signOut.mock.calls).toEqual([[`${emails[1 - first]}:up`]]);
    expect([a.holds(), b.holds(), stored()].map(accountOf)).toEqual([winner, winner, winner]);
    // When the session ends, the device comes back to the same guest.
    world.dead.add(b.holds()!);
    await b.unauthorized();
    expect(accountOf(b.holds())).toBe(winner);
  });

  it('both sign-ups answer at once: neither save goes over the other', async () => {
    const { a, b, guests, emails, bothAnswer, token } = await bothAsk();
    await bothAnswer();
    await token(0);
    await token(1);
    const winner = kept();
    const loser = emails.find((email) => email !== winner);
    expect(guests).toEqual([winner, winner]);
    expect([a.holds(), b.holds(), stored()].map(accountOf)).toEqual([winner, winner, winner]);
    expect(world.signOut.mock.calls).toEqual([[`${loser}:up`]]);
  });

  it('the stored guest cannot be signed in to: a fault, and not the guest that lost', async () => {
    const { b, emails, faults, answer, token } = await bothAsk();
    await answer(0);
    const { AuthError } = await import('@/lib/auth/api');
    world.signIn.mockRejectedValueOnce(new AuthError('later', 429, 'sign-in'));
    await answer(1);
    await token(1);
    expect(world.signOut.mock.calls).toEqual([[`${emails[1]}:up`]]);
    expect(b.holds()).toBeNull();
    expect(stored()).toBeNull();
    expect(kept()).toBe(emails[0]);
    // The next tap is for the stored guest, with no other sign-up.
    expect(faults[1]).toMatchObject({ status: 429, endpoint: 'sign-in' });
    world.guests = 1;
    await b.do((auth) => auth.loginAsGuest());
    expect(accountOf(b.holds())).toBe(emails[0]);
    expect(world.signUp).toHaveBeenCalledTimes(2);
  });

  it('the stored guest is refused: a fault with nobody signed in, and the next tap makes a new one', async () => {
    const { b, emails, faults, answer } = await bothAsk();
    await answer(0);
    // Refusals are told apart by class, so the error is tab B's own copy's.
    const { AuthError } = await import('@/lib/auth/api');
    world.signIn.mockRejectedValueOnce(new AuthError('gone', 401, 'sign-in'));
    await answer(1);
    expect(faults[1]).toMatchObject({ status: 0, copy: { key: 'auth:unreachable' } });
    expect(b.holds()).toBeNull();
    expect(localStorage.getItem('ansari.guestCredentials')).toBeNull();
    await b.do((auth) => auth.loginAsGuest());
    expect(emails).toHaveLength(3);
    await answer(2);
    expect(kept()).toBe(emails[2]);
  });
});

it('a page without a digest: no notice, and the other tab finds out at its next refresh', async () => {
  world.digests = false;
  const a = await tabHolding('A', X);
  const b = await openTab('B');
  await a.do((auth) => auth.logout());
  expect(localStorage.getItem(NOTICE)).toBeNull();
  await b.toFront();
  expect(b.holds()).toBe(X);
  world.dead.add(X);
  await b.unauthorized();
  expect(b.holds()).toBeNull();
});

describe('what one tab reads and then writes', () => {
  /** Both sign in at once; answers how often the work passed from one tab to the other. */
  async function changes() {
    const a = await openTab('A');
    const b = await openTab('B');
    await signIn(a, X);
    world.trace.length = 0;
    act(() => {
      void a.auth().login(Y, 'pw');
      void b.auth().login(Z, 'pw');
    });
    await settle();
    expect([a.holds(), b.holds()]).toEqual([Y, Z]);
    expect(new Set(world.trace)).toEqual(new Set(['A', 'B']));
    return world.trace.filter((tab, i) => i > 0 && tab !== world.trace[i - 1]).length;
  }

  it('is not mixed with what the other does', async () => {
    expect(await changes()).toBe(1);
  });

  it('is mixed without the lock (so the case above can fail)', async () => {
    withoutLock();
    expect(await changes()).toBeGreaterThan(1);
  });
});
