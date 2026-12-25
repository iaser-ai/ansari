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
/** Holds the digest of one value while it is set, but for the first `skip` times it is asked. */
let digestGate: { of: string | null; until: Promise<void>; skip?: number } | undefined;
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
      digestGate?.of === value && !(digestGate.skip && digestGate.skip--) && (await digestGate.until), digests ? { kind: 'digest', hex: hash(value) } : { kind: 'unavailable' }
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
    await storage.saveGuest(g1);
    await storage.saveGuest({ email: 'g2@example.com', password: 'p' });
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

  it('a lone sign-in saved after its limit is not applied, and storage is put right', async () => {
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

  it('nobody adopts it between its completion and the putting right', async () => {
    await start('ios');
    // Its tokens are on their way when it is given up on, so both land.
    const late = hold('set', ACCESS, SESSION);
    void caught(signIn(Y));
    await pass(LIMIT);
    late.ignoreNew();
    // It lands whole while a read and a guest are already waiting their turn.
    const block = hold('get', GUEST);
    void caught(storage.saveGuest({ email: 'g@example.com', password: 'p' }));
    await settle();
    const read = readNow();
    const guest = asGuest(Z);
    late.release();
    await settle();
    expect(data.get(SESSION)).toBe(Y.sessionToken);
    block.release();
    await pass(0);
    expect(await read).toBeNull();
    expect(await guest).toEqual(Z);
    expect(held).toEqual(Z);
    expect(await afterRestart('ios')).toEqual(Z);
  });

  it('a restart before the putting right finds one whole session or none', async () => {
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

  it.each(['completes', 'fails'])('a save that %s late does not undo a sign-in saved since', async (how) => {
    await start('ios');
    const late = hold('set', ACCESS);
    void caught(signIn(X));
    await pass(LIMIT);
    late.ignoreNew();
    expect(await signIn(Y)).toEqual(Y);
    if (how === 'completes') late.release();
    else late.fail();
    await pass(0);
    expect(held).toEqual(Y);
    expect(await afterRestart('ios')).toEqual(Y);
  });

  it('one entry failing at once does not end the wait for the other', async () => {
    await start('ios');
    let letGo!: () => void;
    const slow = new Promise<void>((resolve) => (letGo = resolve));
    let first = true;
    gate = (op, key) => {
      if (!first || op !== 'set') return undefined;
      if (key === SESSION) throw new Error('refused');
      return key === ACCESS ? slow : undefined;
    };
    void caught(signIn(X));
    await pass(LIMIT);
    first = false;
    await signIn(Y);
    letGo();
    await pass(0);
    expect(await afterRestart('ios')).toEqual(Y);
  });

  it('a clear that completes late does not take a sign-in saved since', async () => {
    await put(X, 'ios');
    const late = hold('delete', SESSION);
    void caught(storage.end(X, 'out'));
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    late.release();
    await pass(0);
    expect(await afterRestart('ios')).toEqual(Y);
  });

  it.each([
    ['somebody signed in since', Y],
    ['nobody signed in since', X],
  ])('a renewed JWT saved late, with %s: a restart signs in as who is held', async (_label, now) => {
    await put(X, 'ios');
    const renewed = sessionOf('x', 2);
    held = renewed;
    const late = hold('set', ACCESS, SESSION);
    void caught(storage.renew(renewed));
    await pass(LIMIT);
    late.ignoreNew();
    if (now !== X) await signIn(now);
    late.release();
    await pass(0);
    const holds = now === X ? renewed : now;
    expect(held).toEqual(holds);
    expect(await afterRestart('ios')).toEqual(holds);
  });

  /** Storage is being put right for Y, who is signed in over a late X. */
  const puttingRight = async () => {
    held = sessionOf('x', 2);
    const late = hold('set', NAME);
    void caught(storage.renew(held));
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    await store.saveSession(X);
    return late.release;
  };
  const renewing = async () => {
    await signIn(Y);
    held = sessionOf('y', 2);
    return () => void caught(storage.renew(held!));
  };
  it.each([
    ['put right, as what is stored is looked up', puttingRight, X.sessionToken, 1],
    ['put right, just before the save', puttingRight, Y.accessToken, 0],
    ['saved with a renewed JWT', renewing, sessionOf('y', 2).accessToken, 0],
  ])('a log-out while the session is being %s: it is not saved', async (_label, arrange, of, skip) => {
    await put(X, 'ios');
    const go = await arrange();
    let answer!: () => void;
    digestGate = { of, skip, until: new Promise((resolve) => (answer = resolve)) };
    go();
    await settle();
    const save = vi.spyOn(data, 'set');
    const ended = held!;
    held = null;
    const cleared = storage.end(ended, 'out');
    digestGate = undefined;
    answer();
    await pass(0);
    await cleared;
    expect(save).not.toHaveBeenCalled();
    expect(await afterRestart('ios')).toBeNull();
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

  it.each([
    ['its name entry', [NAME]],
    ['its tokens', [ACCESS, SESSION]],
  ])('a renewed JWT whose save is late at %s does not come back after a log-out', async (_label, keys) => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    const late = hold('set', ...keys);
    void caught(storage.renew(held));
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    held = null;
    await storage.end(Y, 'out');
    late.release();
    await pass(0);
    expect(data.has(SESSION)).toBe(false);
    expect(data.has(ACCESS)).toBe(false);
    expect(await afterRestart('ios')).toBeNull();
  });

  it.each([
    ['save', 'set', NAME, () => storage.renew(held!)],
    ['sign-in', 'set', NAME, () => signIn(Z)],
    ['clear', 'delete', SESSION, () => ((held = null), storage.end(X, 'out'))],
    ["clear of the old version's tokens", 'delete', SESSION, () => (data.delete(SESSION), data.set(LEGACY, 'old'), (held = null), readNow())],
  ] as const)('a %s given up in its first round starts no second one, and storage is put right', async (_label, op, key, begin) => {
    await put(X, 'ios');
    held = sessionOf('x', 2);
    const late = hold(op, key);
    void caught(begin());
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    // The queue is kept busy, so whatever begins now is that step's own.
    const block = hold('get', GUEST);
    void caught(storage.saveGuest({ email: 'g@example.com', password: 'p' }));
    await settle();
    const begun: string[] = [];
    const slow = gate;
    gate = (now, name) => (now !== 'get' && begun.push(`${now} ${name}`), slow(now, name));
    late.release();
    await settle();
    expect(begun).toEqual([]);
    block.release();
    await pass(0);
    expect(held).toEqual(Y);
    expect(await afterRestart('ios')).toEqual(Y);
  });

  it('a session put back late does not replace one signed in to since', async () => {
    await put(X, 'ios');
    let latest = true;
    let late!: ReturnType<typeof hold>;
    void caught(
      signIn(Y, () => {
        // Beaten once it is saved: what it replaced is put back, and that stalls.
        if (data.get(SESSION) === Y.sessionToken && latest) {
          latest = false;
          late = hold('set', ACCESS, SESSION);
        }
        return latest;
      }),
    );
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Z);
    late.release();
    await pass(0);
    expect(await afterRestart('ios')).toEqual(Z);
  });

  it.each([
    ['its read', 'get', LEGACY],
    ['its clear', 'delete', SESSION],
  ] as const)("the old version's tokens, with %s late: a sign-in saved since stays", async (_label, op, key) => {
    await start('ios');
    data.set(ACCESS, 'old');
    data.set(LEGACY, 'old-refresh');
    const late = hold(op, key);
    void caught(readNow());
    await pass(LIMIT);
    late.ignoreNew();
    await signIn(Y);
    // What a late read answers with was read before the sign-in removed it.
    if (op === 'get') data.set(LEGACY, 'old-refresh');
    const removed: string[] = [];
    const slow = gate;
    gate = (now, name) => (now === 'delete' && removed.push(name), slow(now, name));
    late.release();
    await pass(0);
    // A read that was given up on removes nothing at all, not even for a moment.
    if (op === 'get') expect(removed).toEqual([]);
    expect(held).toEqual(Y);
    expect(await afterRestart('ios')).toEqual(Y);
  });

  it('a step given up between its save and its undo is put right', async () => {
    await start('ios');
    let latest = true;
    const asked = caught(
      signIn(Y, () => {
        if (data.get(SESSION) === Y.sessionToken && latest) {
          latest = false;
          hold('get', SESSION);
        }
        return latest;
      }),
    );
    await settle();
    expect(data.get(SESSION)).toBe(Y.sessionToken);
    void pass(LIMIT);
    await vi.advanceTimersByTimeAsync(LIMIT - 1);
    gate = () => {};
    await pass(1);
    expect(await asked).toBe('StorageUnavailableError');
    expect(data.has(SESSION)).toBe(false);
  });

  it('putting right that is late too is followed by another, three in a row at most', async () => {
    await start('ios');
    let writes = 0;
    // Every write takes longer than a step may.
    gate = (op, key) => {
      if (op === 'get' || (key !== NAME && key !== SESSION)) return undefined;
      writes += key === SESSION ? 1 : 0;
      return new Promise((resolve) => setTimeout(resolve, LIMIT + 1));
    };
    void caught(signIn(X));
    await pass(LIMIT * 20);
    // The save, then no more than three clears of what it left.
    expect(writes).toBeGreaterThan(1);
    expect(writes).toBeLessThanOrEqual(4);
  });

  it("a guest's credentials saved late do not replace the ones saved since", async () => {
    await start('ios');
    const g1 = { email: 'g1@example.com', password: 'p' };
    const g2 = { email: 'g2@example.com', password: 'p' };
    const late = hold('set', GUEST);
    void caught(storage.saveGuest(g1));
    await pass(LIMIT);
    late.ignoreNew();
    await storage.saveGuest(g2);
    late.release();
    await pass(0);
    expect(await store.loadGuestCredentials()).toEqual(g2);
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
