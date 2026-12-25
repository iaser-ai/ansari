import { Platform } from 'react-native';

import { sha256Hex } from '@/lib/auth/crypto';
import { StorageUnavailableError } from '@/lib/auth/errors';
import { howEnded, noteEnded, type HowEnded } from '@/lib/auth/session-notice';
import {
  clearGuestCredentials,
  clearSession,
  loadGuestCredentials,
  loadSession,
  saveGuestCredentials,
  saveSession,
  type GuestCredentials,
  type StoredSession,
  type WriteResult,
} from '@/lib/auth/store';

/**
 * The one way to the stored session (#535). Every read, save and clear is a step
 * of ONE queue, and every write but a person's own sign-in first looks at whose
 * session is stored and leaves somebody else's alone. "Whose" is the session
 * token.
 *
 * - A step is given up after 15 seconds and the queue goes on: a phone's secure
 *   storage may never answer. A write it had begun cannot be called back, so once
 *   that settles another step puts storage right. An app closed before then
 *   opens with what the late write left.
 * - Between the tabs of a browser a step holds a lock; steps that only read share
 *   it. Without one (Safari before 15.4, a plain-http page, or a lock that does
 *   not come in time) each write looks again in the turn it writes in.
 * - NOTHING SLOW RUNS INSIDE A STEP, and above all no request. A lock once given
 *   cannot be taken back, so a step that waits holds up every other tab.
 */

export const STORAGE_LIMIT_MS = 15_000;
const LOCK = 'ansari.session';
/** How long a step waits for the tabs' lock before it goes on without. */
export const LOCK_WAIT_MS = 5_000;
/** How often putting storage right may follow itself, should it be late too. */
const PUT_RIGHT_ROUNDS = 3;
/** How many sessions not to adopt are remembered. */
const LOST_KEPT = 20;
/** How often a write that finds another tab was quicker looks again. */
const LOOKS = 3;

/** False once the step has been given up on: it must then write and apply nothing. */
export type Wanted = () => boolean;

type Mode = 'exclusive' | 'shared';

/**
 * Runs `work` with the tabs' lock. Without it where the browser has none, does
 * not allow it, or does not give it in time: a good session is not refused
 * because another tab is stuck.
 */
async function withLock<T>(mode: Mode, work: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return work();
  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), LOCK_WAIT_MS);
  let ran = false;
  try {
    return await locks.request(LOCK, { mode, signal: waiting.signal }, () => {
      ran = true;
      clearTimeout(timer);
      return work();
    });
  } catch (error) {
    if (ran) throw error;
    return work();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sessions this tab has ended or replaced, or whose sign-in lost: never to be
 * taken up from storage again. Remembered at once, by the token, which gives way
 * to its hash as soon as that is known. In memory only, and never logged.
 */
function createLostSessions() {
  const lost: { token?: string; hash?: string }[] = [];
  return {
    add(token: string) {
      if (lost.some((one) => one.token === token)) return;
      const one: (typeof lost)[number] = { token };
      lost.push(one);
      if (lost.length > LOST_KEPT) lost.shift();
      void sha256Hex(token).then((digest) => {
        if (digest.kind !== 'digest') return;
        one.hash = digest.hex;
        delete one.token;
      });
    },
    async has(token: string): Promise<boolean> {
      if (lost.length === 0) return false;
      const digest = await sha256Hex(token);
      const hash = digest.kind === 'digest' ? digest.hex : null;
      return lost.some((one) => one.token === token || (hash !== null && one.hash === hash));
    },
  };
}

export type SessionStorage = ReturnType<typeof createSessionStorage>;

/** `held` answers who this tab is signed in as now. */
export function createSessionStorage(held: () => StoredSession | null) {
  const lost = createLostSessions();
  let last: Promise<unknown> = Promise.resolve();

  /** `onGivenUp` runs in the same turn as the limit passes, before the next step. */
  function inOrder<T>(
    step: (wanted: Wanted) => Promise<T>,
    { onGivenUp, mode = 'exclusive' }: { onGivenUp?: () => void; mode?: Mode } = {},
  ): Promise<T> {
    const run = () =>
      new Promise<T>((resolve, reject) => {
        let wanted = true;
        const timer = setTimeout(() => {
          wanted = false;
          onGivenUp?.();
          reject(new StorageUnavailableError());
        }, STORAGE_LIMIT_MS);
        // Over when the step is, not when the lock has been handed back: one that
        // has applied a session must not be given up on after that.
        withLock(mode, () =>
          step(() => wanted)
            .then(resolve, reject)
            .finally(() => clearTimeout(timer)),
        ).catch(reject);
      });
    const done = last.then(run);
    last = done.catch(() => {});
    return done;
  }

  /**
   * A write of the session. Should it settle after its step was given up, storage
   * is put right.
   */
  async function write(wanted: Wanted, work: () => Promise<WriteResult>, round = 0): Promise<WriteResult> {
    try {
      return await work();
    } finally {
      if (!wanted() && round < PUT_RIGHT_ROUNDS) putRight(round + 1);
    }
  }

  /** What is stored. The old version's tokens, if that is all there is, are removed as any write is made. */
  const load = (wanted: Wanted) =>
    loadSession(async (clear) => {
      if (wanted()) await write(wanted, () => clear({ wanted }));
    });

  /**
   * Looks at what is stored and does what `decide` answers, if anything. Looks
   * again if another tab has written in between. A save `whileHeld` is begun only
   * while its session is still the one held: a log-out does not wait for a step.
   */
  async function change(
    wanted: Wanted,
    decide: (stored: StoredSession | null) => Promise<{ save: StoredSession; whileHeld?: true } | 'clear' | null>,
    round?: number,
  ): Promise<void> {
    for (let look = 0; look < LOOKS; look += 1) {
      const wants = await decide(await load(wanted));
      if (!wants || !wanted()) return;
      const mayWrite = () =>
        wanted() &&
        (wants === 'clear' || !wants.whileHeld || held()?.sessionToken === wants.save.sessionToken);
      const options = { ifUnchanged: true, wanted: mayWrite };
      const result = await write(
        wanted,
        () => (wants === 'clear' ? clearSession(options) : saveSession(wants.save, options)),
        round,
      );
      if (result !== 'changed') return;
    }
  }

  /**
   * Asked before EVERY use of a session found in storage: not one this tab has
   * ended or replaced, or whose sign-in lost, nor one that another tab says has
   * ended. The notice is asked last, so nothing is waited for after its answer.
   */
  const mayAdopt = async ({ sessionToken }: StoredSession) =>
    !(await lost.has(sessionToken)) && (await howEnded(sessionToken)) === null;

  /**
   * After a late write: storage holds who is signed in here again, or nobody. It
   * leaves a session that is neither this tab's own nor one it has ended or
   * replaced.
   */
  function putRight(round: number) {
    inOrder(
      (wanted) =>
        change(
          wanted,
          async (stored) => {
            const own = stored === null || stored.sessionToken === held()?.sessionToken;
            if (!own && (await mayAdopt(stored))) return null;
            // Read after that wait: a log-out may have come in it.
            const now = held();
            if (!now) return 'clear';
            const same = stored?.sessionToken === now.sessionToken && stored.accessToken === now.accessToken;
            return same ? null : { save: now, whileHeld: true };
          },
          round,
        ),
    ).catch(() => {
      // Storage that still fails. A mixture does not load, and a lost session is not adopted.
    });
  }

  /** The stored session, if this tab may use it. */
  async function readAdoptable(wanted: Wanted): Promise<StoredSession | null> {
    const stored = await load(wanted);
    return stored && (await mayAdopt(stored)) ? stored : null;
  }

  /** Takes a save back: what was stored before it, or nothing. A failure is covered by `lost`. */
  async function undo(wanted: Wanted, own: StoredSession, before: StoredSession | null) {
    const back = before && (await mayAdopt(before)) ? before : null;
    await change(wanted, async (stored) => {
      if (stored && stored.sessionToken !== own.sessionToken) return null;
      if (back) return { save: back };
      return 'clear';
    }).catch(() => {});
  }

  /** What the app last stored, or deleted, in time. Undefined: nothing in this run. */
  let guest: GuestCredentials | null | undefined;

  /** After a late write of the guest's credentials: the ones stored since are not lost by it. */
  function putGuestRight() {
    const kept = guest;
    if (!kept) return;
    inOrder(async (wanted) => {
      const stored = await loadGuestCredentials();
      if (wanted() && guest === kept && stored?.email !== kept.email) await saveGuestCredentials(kept);
    }).catch(() => {});
  }

  return {
    /** Remembers a session as never to be taken up from storage again. */
    lose: lost.add,

    /**
     * What is stored, given to `use` inside the step, so what it does on screen
     * is one with the read. `use` is not called for a step that was given up.
     */
    read: <T>(use: (stored: StoredSession | null, wanted: Wanted) => T | Promise<T>): Promise<T> =>
      inOrder(
        async (wanted) => {
          const stored = await readAdoptable(wanted);
          if (!wanted()) throw new StorageUnavailableError();
          return use(stored, wanted);
        },
        { mode: 'shared' },
      ),

    /**
     * Saves a new session and applies it, as one step. `mayApply` is asked before
     * the save and after it: a session that loses is taken back and null is
     * answered. A guest is saved over nobody's session: one that is found is
     * given to `found` instead. One that stands in for a session that died
     * (`standsFor`) is dropped if a person has logged that one out meanwhile.
     */
    start: (
      next: StoredSession,
      parts: {
        mayApply: () => boolean;
        apply: (session: StoredSession) => void;
        found?: (stored: StoredSession) => StoredSession | null;
        standsFor?: string;
      },
    ): Promise<StoredSession | null> => {
      let saved = false;
      return inOrder(
        async (wanted) => {
          const { mayApply, apply, found, standsFor } = parts;
          // First, so an attempt that has lost writes nothing.
          if (!mayApply()) return null;
          const before = await readAdoptable(wanted);
          if (standsFor && (await howEnded(standsFor)) === 'out') return null;
          if (!wanted() || !mayApply()) return null;
          if (before && found) return found(before);
          try {
            const save = () => saveSession(next, { wanted, ifUnchanged: !!found });
            if ((await write(wanted, save)) === 'changed') {
              // Another tab was quicker. For a guest, what it stored is used.
              const quicker = await readAdoptable(wanted);
              return quicker && wanted() && mayApply() ? found!(quicker) : null;
            }
            saved = true;
          } catch (error) {
            lost.add(next.sessionToken);
            if (wanted()) await undo(wanted, next, before);
            throw error;
          }
          if (!wanted()) return null;
          if (!mayApply()) {
            lost.add(next.sessionToken);
            await undo(wanted, next, before);
            return null;
          }
          // What it replaces, on screen and in storage, is done with here: a late
          // write of it is not another tab's. A tab that still holds it goes on.
          for (const replaced of [held(), before]) {
            if (replaced && replaced.sessionToken !== next.sessionToken) lost.add(replaced.sessionToken);
          }
          apply(next);
          return next;
        },
        {
          onGivenUp: () => {
            lost.add(next.sessionToken);
            // Given up after its save, before it could be applied or taken back.
            if (saved) putRight(1);
          },
        },
      );
    },

    /** Saves a renewed JWT, if the session is still the one held and the one stored. */
    renew: (session: StoredSession): Promise<void> =>
      inOrder((wanted) =>
        change(wanted, async (stored) => {
          const now = held();
          const same = stored?.sessionToken === session.sessionToken && now?.sessionToken === session.sessionToken;
          return same ? { save: now, whileHeld: true } : null;
        }),
      ),

    /**
     * Clears a session that has ended, and leaves any other. It is not adopted
     * again, whatever comes of it. `how` is told to the browser's other tabs;
     * null when it was one of them that said so.
     */
    end: (session: StoredSession, how: HowEnded | null): Promise<void> => {
      lost.add(session.sessionToken);
      return inOrder(async (wanted) => {
        // First: a clear that fails must not keep it from the other tabs.
        if (how) await noteEnded(session.sessionToken, how);
        try {
          await change(wanted, async (stored) =>
            stored === null || stored.sessionToken === session.sessionToken || !(await mayAdopt(stored))
              ? 'clear'
              : null,
          );
        } catch (error) {
          // A read that fails does not say whose session is stored. In a browser it
          // may be another tab's, so it is left: the one that ended is on the list,
          // and is not adopted here. A phone has no other tab: the clear is made.
          if (!wanted() || Platform.OS === 'web') throw error;
          await write(wanted, () => clearSession({ wanted }));
        }
      });
    },

    /** Saves the device's guest, unless it has one. */
    saveGuest: (credentials: GuestCredentials): Promise<void> =>
      inOrder(async (wanted) => {
        if ((await loadGuestCredentials()) || !wanted()) return;
        try {
          await saveGuestCredentials(credentials);
          if (wanted()) guest = credentials;
        } finally {
          if (!wanted()) putGuestRight();
        }
      }),

    /** Forgets a guest that apps/auth refused, unless another has replaced it. */
    forgetGuest: ({ email }: GuestCredentials): Promise<void> =>
      inOrder(async (wanted) => {
        if ((await loadGuestCredentials())?.email !== email || !wanted()) return;
        try {
          await clearGuestCredentials();
          if (wanted()) guest = null;
        } finally {
          if (!wanted()) putGuestRight();
        }
      }),
  };
}
