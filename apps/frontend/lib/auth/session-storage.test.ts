import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoredSession } from '@/lib/auth/store';
import { createFakeLocks } from '@/tests/fixtures/fake-locks';

/**
 * The stored session (#535), through the REAL store: a browser's `localStorage`,
 * and a phone's secure storage whose calls a test can hold, fail or cut off.
 */

const ACCESS = 'ansari.accessToken';
const SESSION = 'ansari.sessionToken';
const NAME = 'ansari.userName';
const LEGACY = 'ansari.refreshToken';
const GUEST = 'ansari.guestCredentials';

const jwtOf = (sub: string, n = 1) => `h.${Buffer.from(JSON.stringify({ sub, n })).toString('base64url')}.s`;
const sessionOf = (who: string, n = 1): StoredSession => ({
  accessToken: jwtOf(who, n),
  sessionToken: `session-${who}`,
  firstName: who,
  lastName: '',
  isGuest: false,
});
const X = sessionOf('x');
const Y = sessionOf('y');
const Z = sessionOf('z');

/** The device. It outlives a restart. */
let data: Map<string, string>;
/** Asked before each call a phone's storage gets: it may hold it, or throw. */
let gate: (op: 'get' | 'set' | 'delete', key: string) => Promise<void> | void;
let digests: boolean;
/** Holds the digest of one value while it is set. */
let digestGate: { of: string | null; until: Promise<void> } | undefined;
let held: StoredSession | null;

const never = () => new Promise<never>(() => {});
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

type Store = typeof import('@/lib/auth/store');
type Module = typeof import('@/lib/auth/session-storage');
let store: Store;
let storage: ReturnType<Module['createSessionStorage']>;

/** Starts the app over what the device holds: nothing it remembered is left. */
async function start(os: 'web' | 'ios') {
  vi.resetModules();
  vi.doMock('react-native', () => ({ Platform: { OS: os } }));
  vi.doMock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => (await gate('get', key), data.get(key) ?? null),
    setItemAsync: async (key: string, value: string) => (await gate('set', key), void data.set(key, value)),
    deleteItemAsync: async (key: string) => (await gate('delete', key), void data.delete(key)),
  }));
  vi.doMock('@/lib/auth/crypto', () => ({
    sha256Hex: async (value: string) => (
      digestGate?.of === value && (await digestGate.until), digests ? { kind: 'digest', hex: hash(value) } : { kind: 'unavailable' }
    ),
  }));
  store = await import('@/lib/auth/store');
  const module = await import('@/lib/auth/session-storage');
  held = null;
  storage = module.createSessionStorage(() => held);
}
const restart = start;

const apply = (session: StoredSession) => void (held = session);
const signIn = (next: StoredSession, mayApply = () => true) => storage.start(next, { mayApply, apply });
const asGuest = (next: StoredSession, mayApply = () => true) =>
  storage.start(next, { mayApply, apply, found: (stored) => (apply(stored), stored) });
const readNow = () => storage.read((stored) => stored);
/** What the device's storage would sign a restarted app in as. */
async function afterRestart(os: 'web' | 'ios') {
  gate = () => {};
  await restart(os);
  return readNow();
}
const settle = async () => {
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
};
const pass = async (ms: number) => {
  await settle();
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
/** Puts a session on the device, as the app saves it. */
async function put(session: StoredSession, os: 'web' | 'ios') {
  await start(os);
  await store.saveSession(session);
  await start(os);
}
/** As a build before #535 saved it. */
const putOld = (session: StoredSession) => {
  data.set(ACCESS, session.accessToken!);
  data.set(SESSION, session.sessionToken);
  data.set(NAME, JSON.stringify({ firstName: session.firstName, lastName: '', isGuest: session.isGuest }));
};

beforeEach(() => {
  vi.useFakeTimers();
  data = new Map();
  gate = () => {};
  digests = true;
  digestGate = undefined;
  // Node has locks of its own, which would outlive a restart. A phone has none.
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(['web', 'ios'] as const)('whose session is stored, on %s', (os) => {
  it('a sign-in replaces whatever is stored', async () => {
    await put(X, os);
    expect(await signIn(Y)).toEqual(Y);
    expect(held).toEqual(Y);
    expect(await afterRestart(os)).toEqual(Y);
  });

  it('a sign-in is told whose place it takes, held or stored, and never its own', async () => {
    const replacing = async (next: StoredSession) => {
      let tokens: string[] = [];
      await storage.start(next, { mayApply: () => true, apply: (session, replaced) => ((tokens = replaced), apply(session)) });
      return tokens;
    };
    await put(X, os);
    held = Z;
    expect(await replacing(Y)).toEqual([Z.sessionToken, X.sessionToken]);
    expect(await replacing(Y)).toEqual([]);
    await storage.end(Y, null);
    held = null;
    expect(await replacing(Z)).toEqual([]);
  });

  it('a guest is saved over nobody, and uses the session it finds', async () => {
    await put(X, os);
    expect(await asGuest(Y)).toEqual(X);
    expect(held).toEqual(X);
    expect(await afterRestart(os)).toEqual(X);
  });

  it('a guest is saved over a session this tab has ended', async () => {
    await put(X, os);
    storage.lose(X.sessionToken);
    expect(await asGuest(Y)).toEqual(Y);
    expect(await afterRestart(os)).toEqual(Y);
  });

  it.each([
    ['its own', X, sessionOf('x', 2)],
    ["another tab's", Y, Y],
    ['none', null, null],
  ])('a renewed JWT, with %s stored', async (_label, stored, after) => {
    if (stored) await put(stored, os);
    else await start(os);
    held = sessionOf('x', 2);
    await storage.renew(held);
    expect(await afterRestart(os)).toEqual(after);
  });

  it('a renewed JWT whose session is no longer held is not saved', async () => {
    await put(X, os);
    held = Y;
    await storage.renew(sessionOf('x', 2));
    expect(await afterRestart(os)).toEqual(X);
  });

  it.each([
    ['its own', X, null],
    ["another's", Y, Y],
  ])('a session that ended, with %s stored', async (_label, stored, after) => {
    await put(stored, os);
    held = Z;
    await storage.end(X, 'out');
    expect(await afterRestart(os)).toEqual(after);
  });

  it.each([
    ['the session that was stored', X],
    ['nothing', null],
  ])('a sign-in beaten during its save gives back %s', async (_label, before) => {
    if (before) await put(before, os);
    else await start(os);
    let latest = true;
    const asked = signIn(Y, () => {
      const answer = latest;
      if (data.get(SESSION) === Y.sessionToken) latest = false;
      return answer && latest;
    });
    expect(await asked).toBeNull();
    expect(held).toBeNull();
    expect(await afterRestart(os)).toEqual(before);
  });

  it('a sign-in that has lost before its step writes nothing', async () => {
    await put(X, os);
    const before = new Map(data);
    expect(await signIn(Y, () => false)).toBeNull();
    expect(data).toEqual(before);
  });

  it('a session that was ended is not adopted, though it is still stored', async () => {
    await put(X, os);
    storage.lose(X.sessionToken);
    expect(await readNow()).toBeNull();
    await settle();
    expect(await readNow()).toBeNull();
  });

  it.each([
    ['held here', () => void (held = X)],
    ['stored', () => put(X, os)],
  ])('a session a sign-in replaced, %s, is not taken up again, though it is stored again', async (_label, arrange) => {
    await start(os);
    await arrange();
    await signIn(Y);
    held = null;
    await store.saveSession(X);
    expect(await readNow()).toBeNull();
    // It is this tab's memory: another one, or a restart, may use it.
    expect(await afterRestart(os)).toEqual(X);
  });

  it('with no digest the ended session is still not adopted', async () => {
    digests = false;
    await put(X, os);
    // A phone reads a record without a digest only from before this change.
    if (os === 'ios') putOld(X);
    expect(await readNow()).toEqual(X);
    storage.lose(X.sessionToken);
    await settle();
    expect(await readNow()).toBeNull();
  });

  it('the guest: saved when there is none, and forgotten only by its own email', async () => {
    await start(os);
    const g1 = { email: 'g1@example.com', password: 'p' };
    expect(await storage.saveGuest(g1)).toEqual(g1);
    expect(await storage.saveGuest({ email: 'g2@example.com', password: 'p' })).toEqual(g1);
    await storage.forgetGuest({ email: 'g2@example.com', password: 'p' });
    expect(await store.loadGuestCredentials()).toEqual(g1);
    await storage.forgetGuest(g1);
    expect(await store.loadGuestCredentials()).toBeNull();
  });
});

describe.each(['web', 'ios'] as const)('one record or none, on %s', (os) => {
  it.each([
    ['no session token', () => data.delete(SESSION)],
    ['no name', () => data.delete(NAME)],
    ['a name that cannot be read', () => data.set(NAME, '{')],
    ["another's session token", () => data.set(SESSION, Y.sessionToken)],
  ])('%s: no session, and nothing is removed', async (_label, spoil) => {
    await put(X, os);
    spoil();
    const before = new Map(data);
    expect(await readNow()).toBeNull();
    expect(data).toEqual(before);
  });

  it.each([
    ["another's JWT", () => data.set(ACCESS, Y.accessToken!)],
    ['no JWT', () => data.delete(ACCESS)],
  ])('%s: the same session, without one', async (_label, spoil) => {
    await put(X, os);
    spoil();
    expect(await readNow()).toEqual({ ...X, accessToken: null });
  });

  it('a session held without a JWT is saved and read back as that', async () => {
    await start(os);
    await signIn({ ...X, accessToken: null });
    expect(await afterRestart(os)).toEqual({ ...X, accessToken: null });
  });

  it('the old refresh token with no session token: the old pair is deleted, the guest kept', async () => {
    data = new Map([[ACCESS, 'old'], [LEGACY, 'old'], [NAME, '{}'], [GUEST, '{}']]);
    await start(os);
    expect(await readNow()).toBeNull();
    expect([...data.keys()]).toEqual([GUEST]);
  });

  it('the tokens are not in the name entry, and the check is not in what is read', async () => {
    await put(X, os);
    const name = data.get(NAME)!;
    expect(name).not.toContain(X.accessToken!);
    expect(name).not.toContain(X.sessionToken);
    expect(JSON.parse(name).check).toEqual({
      session: hash(X.sessionToken).slice(0, 16),
      jwt: hash(X.accessToken!).slice(0, 16),
    });
    expect(Object.keys((await readNow())!).sort()).toEqual(Object.keys(X).sort());
  });

  it.each([
    ['at the save', false, true, null],
    ['at the read', true, false, null],
    ['at both', false, false, X],
  ])('no digest %s', async (_label, atSave, atRead, read) => {
    digests = atSave;
    await put(X, os);
    if (!atSave) expect(JSON.parse(data.get(NAME)!).check).toBe('unavailable');
    digests = atRead;
    // A phone's save may have been cut short, and nothing would say so.
    expect(await readNow()).toEqual(os === 'web' ? read : null);
  });

  it('a record of before this change loads, and a new one loads in the old code', async () => {
    await start(os);
    putOld(X);
    expect(await readNow()).toEqual(X);
    data.clear();
    await store.saveSession(Y);
    const old = await import('@/tests/fixtures/old-store');
    // The entries the app wrote are the ones the old code knows.
    expect([...data.keys()].sort()).toEqual([...old.KEYS].sort());
    expect(await old.loadSession()).toEqual(Y);
    await old.saveSession({ ...Z, accessToken: Z.accessToken! });
    expect(await readNow()).toEqual(Z);
  });
});

describe('what is remembered of the last read', () => {
  it.each(['web', 'ios'] as const)('no token once its session was logged out, on %s', async (os) => {
    await put(X, os);
    expect(await readNow()).toEqual(X);
    held = null;
    await storage.end(X, 'out');
    expect(JSON.stringify(store.lastReadForTests())).not.toContain('session-');
    expect(JSON.stringify(store.lastReadForTests())).not.toContain(X.accessToken!);
  });

  it('a phone, which has no other writer, remembers nothing', async () => {
    await put(X, 'ios');
    expect(await readNow()).toEqual(X);
    expect(store.lastReadForTests()).toBeNull();
  });

  it("a browser still sees another tab's save after a clear, and its own empty storage as unchanged", async () => {
    await put(X, 'web');
    await store.loadSession();
    await store.clearSession({ ifUnchanged: true });
    putOld(Y);
    expect(await store.saveSession(Z, { ifUnchanged: true })).toBe('changed');
    expect(await store.clearSession({ ifUnchanged: true })).toBe('changed');
    expect(data.get(SESSION)).toBe(Y.sessionToken);
    data.clear();
    expect(await store.saveSession(Z, { ifUnchanged: true })).toBeUndefined();
    expect(data.get(SESSION)).toBe(Z.sessionToken);
  });
});

describe('a record saved without a digest', () => {
  it('a phone, whose saves are cut short, does not take it for a whole one', async () => {
    digests = false;
    await put(Y, 'ios');
    // Y's save went no further than its name entry and its JWT.
    data.set(SESSION, X.sessionToken);
    expect(await readNow()).toBeNull();
    data.set(SESSION, Y.sessionToken);
    expect(await afterRestart('ios')).toBeNull();
    // One of before this change has always been saved without, and still opens.
    putOld(X);
    expect(await afterRestart('ios')).toEqual(X);
  });

  it('a plain-http page, which saves in one turn, does', async () => {
    digests = false;
    await put(Y, 'web');
    expect(await readNow()).toEqual(Y);
  });
});

describe('a browser whose storage is full in the middle of a save', () => {
  /** The write that throws: the name goes first, then the JWT, then the session. */
  const fullAt = (key: string) =>
    vi.stubGlobal('localStorage', {
      ...globalThis.localStorage,
      setItem: (now: string, value: string) => {
        if (now === key) throw new Error('QuotaExceededError');
        data.set(now, value);
      },
    });

  it.each([ACCESS, SESSION])('without a digest, at %s: no session, and not a mixture of two', async (key) => {
    digests = false;
    await put(X, 'web');
    fullAt(key);
    await expect(store.saveSession(Y)).rejects.toMatchObject({ name: 'StorageUnavailableError' });
    expect(await store.loadSession()).toBeNull();
    // Nor after a reload of the page.
    vi.stubGlobal('localStorage', { ...globalThis.localStorage, setItem: (now: string, value: string) => void data.set(now, value) });
    expect(await afterRestart('web')).toBeNull();
  });

  it('with one, a refresh cut short there leaves its person signed in', async () => {
    await put(X, 'web');
    fullAt(ACCESS);
    await expect(store.saveSession(sessionOf('x', 2))).rejects.toMatchObject({ name: 'StorageUnavailableError' });
    expect(await afterRestart('web')).toEqual({ ...X, accessToken: null });
  });
});

describe("a phone killed in the middle of a save", () => {
  /** The entries that reach the device before the app is gone. */
  const cuts = [[], [NAME], [NAME, ACCESS], [NAME, SESSION], [NAME, ACCESS, SESSION]];
  const records: [string, (session: StoredSession) => Promise<void>][] = [
    ['a record with a check', (session) => put(session, 'ios')],
    ['a record of before this change', async (session) => (await start('ios'), putOld(session))],
  ];
  const cutTo = (keys: string[]) => {
    gate = (op, key) => (op === 'get' || keys.includes(key) ? undefined : never());
  };

  describe.each(records)('over %s', (_label, record) => {
    it('no token is written before the name entry has settled', async () => {
      await record(X);
      const asked: string[] = [];
      gate = (op, key) => {
        if (op !== 'set') return undefined;
        asked.push(key);
        return key === NAME ? never() : undefined;
      };
      void signIn(Y);
      await settle();
      expect(asked).toEqual([NAME]);
    });

    it.each(cuts)('a sign-in, with %s %s %s written: the old one, the new one or none', async (...written) => {
      await record(X);
      cutTo(written as string[]);
      void signIn(Y);
      await settle();
      const found = await afterRestart('ios');
      if (written.length === 0) expect(found).toEqual(X);
      else if (!written.includes(SESSION)) expect(found).toBeNull();
      // The new session is there; its JWT may not be, and the old one's never passes for it.
      else expect(found).toEqual({ ...Y, accessToken: written.includes(ACCESS) ? Y.accessToken : null });
    });

    it.each(cuts)("a refresh, with %s %s %s written: still signed in to the same account", async (...written) => {
      await record(X);
      held = sessionOf('x', 2);
      cutTo(written as string[]);
      void storage.renew(held);
      await settle();
      const found = await afterRestart('ios');
      expect(found?.sessionToken).toBe(X.sessionToken);
      // The JWT is one of the account's own, or none.
      expect([X.accessToken, jwtOf('x', 2), null]).toContain(found!.accessToken);
    });
  });
});

describe('storage that does not answer', () => {
  const LIMIT = 15_000;
  /** Holds one kind of call until the test lets it go. */
  function hold(op: 'get' | 'set' | 'delete', ...keys: string[]) {
    let release!: () => void;
    let fail!: () => void;
    const held = new Promise<void>((resolve, reject) => {
      release = resolve;
      fail = () => reject(new Error('late'));
    });
    held.catch(() => {});
    let open = false;
    gate = (now, key) => (!open && now === op && keys.includes(key) ? held : undefined);
    return { release, fail, ignoreNew: () => void (open = true) };
  }
  const caught = (work: Promise<unknown>) => work.then(() => 'done', (error: Error) => error.name);

  it.each([
    ['a save', () => (hold('set', NAME), signIn(Y))],
    ['a clear', () => (hold('delete', SESSION), storage.end(X, 'out'))],
    ['a read', () => (hold('get', SESSION), readNow())],
  ])('%s that never settles is given up after 15 seconds, and the queue goes on', async (_label, begin) => {
    await put(X, 'ios');
    const ended = vi.fn();
    void caught(begin()).then(ended);
    const later = vi.fn();
    void storage.saveGuest({ email: 'g@example.com', password: 'p' }).then(later);
    await pass(LIMIT - 1);
    expect(ended).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
    await pass(1);
    expect(ended).toHaveBeenCalledWith('StorageUnavailableError');
    expect(later).toHaveBeenCalled();
    expect(held).toBeNull();
  });

  it('a lone sign-in saved after its limit is not applied, and a restart opens signed out', async () => {
    await put(X, 'ios');
    const late = hold('set', NAME, ACCESS, SESSION);
    void caught(signIn(Y));
    await pass(LIMIT);
    late.release();
    late.ignoreNew();
    await pass(0);
    expect(held).toBeNull();
    expect(await afterRestart('ios')).toBeNull();
  });

  it('one whose tokens land after that is not used in this run; a restart opens as it', async () => {
    await start('ios');
    const late = hold('set', ACCESS, SESSION);
    void caught(signIn(Y));
    await pass(LIMIT);
    late.release();
    await pass(0);
    expect(held).toBeNull();
    expect(await readNow()).toBeNull();
    expect(await asGuest(Z)).toEqual(Z);
    // With nothing saved over it, a restart cannot tell. `context.tsx` ends its session at apps/auth.
    await store.saveSession(Y);
    expect(await afterRestart('ios')).toEqual(Y);
  });

  it('a restart after it was given up finds one whole session or none', async () => {
    await put(X, 'ios');
    hold('set', SESSION);
    void caught(signIn(Y));
    await pass(LIMIT);
    expect(data.get(NAME)).toContain('"y"');
    expect(data.get(SESSION)).toBe(X.sessionToken);
    expect(await afterRestart('ios')).toBeNull();
    // Or the entry has just landed.
    data.set(SESSION, Y.sessionToken);
    expect(await afterRestart('ios')).toEqual(Y);
  });

  it.each(['web', 'ios'] as const)('a save whose digest is late writes nothing once it is given up on, on %s', async (os) => {
    await put(X, os);
    held = sessionOf('x', 2);
    let answer!: () => void;
    // The new token's, so what is stored is read and it is the save that waits.
    digestGate = { of: held.accessToken, until: new Promise((resolve) => (answer = resolve)) };
    void caught(storage.renew(held));
    await pass(LIMIT);
    digestGate = undefined;
    await signIn(Y);
    held = null;
    await storage.end(Y, 'out');
    expect(await readNow()).toBeNull();
    const write = vi.spyOn(data, 'set');
    answer();
    await pass(0);
    expect(write).not.toHaveBeenCalled();
    expect(await afterRestart(os)).toBeNull();
  });

  it('a log-out whose digest is late: the other tabs are told all the same, and nothing else is written', async () => {
    await put(X, 'web');
    let answer!: () => void;
    digestGate = { of: X.sessionToken, until: new Promise((resolve) => (answer = resolve)) };
    void caught(storage.end(X, 'out'));
    await pass(LIMIT);
    digestGate = undefined;
    const write = vi.spyOn(data, 'set');
    const remove = vi.spyOn(data, 'delete');
    answer();
    await pass(0);
    expect(write).toHaveBeenCalledExactlyOnceWith('ansari.endedSessions', expect.stringContaining(hash(X.sessionToken)));
    expect(remove).not.toHaveBeenCalled();
  });

  it('a log-out while a renewed JWT is being saved: it is not saved, and a restart opens signed out', async () => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    let answer!: () => void;
    digestGate = { of: held.accessToken, until: new Promise((resolve) => (answer = resolve)) };
    void storage.renew(held);
    await settle();
    const save = vi.spyOn(data, 'set');
    held = null;
    const cleared = storage.end(X, 'out');
    digestGate = undefined;
    answer();
    await cleared;
    expect(save).not.toHaveBeenCalled();
    expect(await afterRestart('ios')).toBeNull();
  });

  it('a renewed JWT whose save is late at its name entry does not come back after a log-out', async () => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    const late = hold('set', NAME);
    void caught(storage.renew(held));
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    held = null;
    await storage.end(Y, 'out');
    late.release();
    await pass(0);
    expect(await afterRestart('ios')).toBeNull();
  });

  it.each([
    ['save', 'set', NAME, () => storage.renew(held!)],
    ['sign-in', 'set', NAME, () => signIn(Z)],
    ['clear', 'delete', SESSION, () => ((held = null), storage.end(X, 'out'))],
    ["clear of the old version's tokens", 'delete', SESSION, () => (data.delete(SESSION), data.set(LEGACY, 'old'), (held = null), readNow())],
  ] as const)('a %s given up in its first round starts no second one: signed out, and not somebody else', async (_label, op, key, begin) => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    const late = hold(op, key);
    void caught(begin());
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    const begun: string[] = [];
    const slow = gate;
    gate = (now, name) => (now !== 'get' && begun.push(`${now} ${name}`), slow(now, name));
    late.release();
    await pass(0);
    expect(begun).toEqual([]);
    expect(held).toEqual(Y);
    expect(await afterRestart('ios')).toBeNull();
  });

  it("a JWT alone that lands late, with somebody signed in since: they stay, and have one minted", async () => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    const late = hold('set', ACCESS);
    void caught(storage.renew(held));
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    late.release();
    await pass(0);
    expect(await afterRestart('ios')).toEqual({ ...Y, accessToken: null });
  });

  it('somebody who signed in before older tokens land stays signed in here, and a restart signs them out', async () => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    const late = hold('set', ACCESS, SESSION);
    void caught(storage.renew(held));
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    late.release();
    await pass(0);
    expect(held).toEqual(Y);
    // A refresh is used here, and does not mend what is stored.
    held = sessionOf('y', 2);
    await storage.renew(held);
    expect(await afterRestart('ios')).toBeNull();
  });

  it.each([
    ['somebody signed in since', async () => void (await signIn(Y))],
    ['somebody signed in and out since', async () => (await signIn(Y), (held = null), storage.end(Y, 'out'))],
    ['its own session logged out since', async () => ((held = null), storage.end(X, 'out'))],
  ])('a renewed JWT whose tokens land late, with %s: nobody opens as the account before', async (_label, since) => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    const late = hold('set', ACCESS, SESSION);
    void caught(storage.renew(held));
    await pass(LIMIT);
    late.ignoreNew();
    await since();
    late.release();
    await pass(0);
    expect(data.get(SESSION)).toBe(X.sessionToken);
    // Neither a question asked now nor a restart: the name entry is not theirs any more.
    expect(await readNow()).toBeNull();
    expect(await afterRestart('ios')).toBeNull();
  });

  it('two renewals of the account before that both land late rebuild it: a restart opens as it', async () => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    const tokens = hold('set', ACCESS, SESSION);
    void caught(storage.renew(held));
    await pass(LIMIT);
    held = sessionOf('x', 3);
    const name = hold('set', NAME);
    void caught(storage.renew(held));
    await pass(LIMIT);
    name.ignoreNew();
    await signIn(Y);
    tokens.release();
    name.release();
    await pass(0);
    // A named limit. `context.tsx` has ended X at apps/auth when Y signed in.
    expect(await readNow()).toBeNull();
    expect(await afterRestart('ios')).toEqual({ ...X, accessToken: null });
  });

  it("the old version's tokens, read too late: a sign-in saved since stays", async () => {
    await start('ios');
    data.set(ACCESS, 'old');
    data.set(LEGACY, 'old-refresh');
    const late = hold('get', LEGACY);
    void caught(readNow());
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    // What a late read answers with was read before the sign-in removed it.
    data.set(LEGACY, 'old-refresh');
    late.release();
    await pass(0);
    expect(held).toEqual(Y);
    expect(await afterRestart('ios')).toEqual(Y);
  });
});

describe('a storage that fails', () => {
  const throws = () => {
    throw new Error('SecurityError');
  };
  const withStorage = (over: object) =>
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
      ...over,
    });

  it.each([
    ['throws', () => withStorage({ getItem: throws })],
    ['is missing', () => vi.stubGlobal('localStorage', undefined)],
  ])('a web read that %s is a failure, and not "nothing stored"', async (_label, spoil) => {
    await put(X, 'web');
    spoil();
    await expect(readNow()).rejects.toMatchObject({ name: 'StorageUnavailableError' });
    await expect(signIn(Y)).rejects.toMatchObject({ name: 'StorageUnavailableError' });
    held = sessionOf('x', 2);
    await expect(storage.renew(held)).rejects.toMatchObject({ name: 'StorageUnavailableError' });
    withStorage({});
    expect(await afterRestart('web')).toEqual(X);
  });

  it('a web delete that throws is a failed clear: the session is still never adopted', async () => {
    await put(X, 'web');
    withStorage({ removeItem: throws });
    await expect(storage.end(X, 'out')).rejects.toMatchObject({ name: 'StorageUnavailableError' });
    expect(await readNow()).toBeNull();
    expect(await asGuest(Y)).toEqual(Y);
  });

  it('a sign-in whose undo fails is not adopted either', async () => {
    await start('web');
    withStorage({ removeItem: throws });
    expect(await signIn(Y, () => data.get(SESSION) !== Y.sessionToken)).toBeNull();
    expect(data.get(SESSION)).toBe(Y.sessionToken);
    expect(await readNow()).toBeNull();
  });

  it("a browser's read that fails: an end removes nothing, since what is stored may be another tab's", async () => {
    await put(Y, 'web');
    held = X;
    const works = globalThis.localStorage;
    vi.stubGlobal('localStorage', { ...works, getItem: throws });
    held = null;
    await expect(storage.end(X, 'out')).rejects.toMatchObject({ name: 'StorageUnavailableError' });
    vi.stubGlobal('localStorage', works);
    expect(await afterRestart('web')).toEqual(Y);
  });

  it("a phone's read that fails: a sign-in writes nothing, an end clears all the same", async () => {
    await put(X, 'ios');
    gate = (op) => (op === 'get' ? throws() : undefined);
    await expect(signIn(Y)).rejects.toMatchObject({ name: 'StorageUnavailableError' });
    expect(data.get(SESSION)).toBe(X.sessionToken);
    await storage.end(X, 'out');
    expect(data.has(SESSION)).toBe(false);
  });
});

describe("the tabs' lock", () => {
  const withLocks = () => {
    const locks = createFakeLocks();
    vi.stubGlobal('navigator', { locks });
    return locks;
  };

  it('is held for each step and let go after it', async () => {
    const locks = withLocks();
    await start('web');
    const during: number[] = [];
    await storage.read(() => void during.push(locks.held()));
    await signIn(X, () => (during.push(locks.held()), true));
    expect(during.length).toBeGreaterThanOrEqual(3);
    expect(during.every((count) => count === 1)).toBe(true);
    await settle();
    expect(locks.held()).toBe(0);
  });

  it('a step that only reads shares it; one that writes waits', async () => {
    const locks = withLocks();
    await put(X, 'web');
    let letGo!: () => void;
    void locks.request('ansari.session', { mode: 'shared' }, () => new Promise<void>((resolve) => (letGo = resolve)));
    expect(await readNow()).toEqual(X);
    const saved = vi.fn();
    void signIn(Y).then(saved);
    await settle();
    expect(saved).not.toHaveBeenCalled();
    letGo();
    await settle();
    expect(saved).toHaveBeenCalled();
  });

  it('one that is not given in 5 seconds is done without: a good session still opens', async () => {
    const locks = withLocks();
    await put(X, 'web');
    void locks.request('ansari.session', {}, never);
    const read = readNow();
    await pass(5_000);
    expect(await read).toEqual(X);
    const signedIn = signIn(Y);
    await pass(5_000);
    expect(await signedIn).toEqual(Y);
    expect(locks.waiting()).toBe(0);
  });

  it('one that is never handed back holds up nobody, and the session it was held for stays good', async () => {
    await start('web');
    vi.stubGlobal('navigator', {
      locks: { request: async (_name: string, _options: unknown, work: () => Promise<unknown>) => (await work(), never()) },
    });
    const signedIn = signIn(Y);
    await pass(0);
    expect(await Promise.race([signedIn, Promise.resolve('waits')])).toEqual(Y);
    await pass(20_000);
    expect(held).toEqual(Y);
    const read = readNow();
    await pass(0);
    expect(await Promise.race([read, Promise.resolve('waits')])).toEqual(Y);
  });

  it('a page that may not use locks goes on without', async () => {
    vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new DOMException('no', 'SecurityError')) } });
    await start('web');
    expect(await signIn(X)).toEqual(X);
  });

  it('without a lock, a write another tab got in front of looks again', async () => {
    await put(X, 'web');
    // Another tab signs in after this one's look, before its clear.
    const other = await import('@/lib/auth/crypto');
    let once = true;
    vi.spyOn(other, 'sha256Hex').mockImplementation(async (value: string) => {
      if (once && value === X.accessToken) {
        once = false;
        await Promise.resolve();
        putOld(Y);
      }
      return { kind: 'digest', hex: hash(value) };
    });
    await storage.end(X, 'out');
    expect(await readNow()).toEqual(Y);
  });
});
