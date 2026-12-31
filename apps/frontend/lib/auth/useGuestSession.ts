import { useCallback, useRef, useState, type RefObject } from 'react';
import {
  AuthError,
  noAnswerError,
  type AuthEndpoint,
  type AuthSession,
  type RegisterInput,
} from '@/lib/auth/api';
import { authApi } from '@/lib/auth/client';
import { generateGuestCredentials } from '@/lib/auth/guest';
import { jwtSub } from '@/lib/auth/jwt-sub';
import { howEnded } from '@/lib/auth/session-notice';
import type { SessionStorage } from '@/lib/auth/session-storage';
import {
  loadGuestCredentials,
  type GuestCredentials,
  type StoredSession,
} from '@/lib/auth/store';

/**
 * The ONLY failure that means a stored guest is gone for good: apps/auth
 * refused its credentials (the account no longer exists, or the password no
 * longer verifies). A 429, a 5xx, a network error or a failed `/token` are
 * transient, and must never orphan the device's guest and its threads.
 */
function storedGuestRejected(error: unknown): boolean {
  return error instanceof AuthError && error.endpoint === 'sign-in' && error.status === 401;
}

/** apps/auth already has an account under this email. */
function alreadySignedUp(error: unknown): boolean {
  return (
    error instanceof AuthError &&
    error.endpoint === 'sign-up' &&
    error.status === 409 &&
    error.code === 'USER_ALREADY_EXISTS'
  );
}

/** Signs in to a guest; null when apps/auth refuses its credentials. */
async function signInToGuest({ email, password }: GuestCredentials): Promise<AuthSession | null> {
  try {
    return await authApi.signIn(email, password);
  } catch (error) {
    if (storedGuestRejected(error)) return null;
    throw error;
  }
}

/** What a tap, or a resume, waits in all, whatever it is waiting for. */
const GUEST_WAIT_MS = 10_000;
/** How long one guest sign-up may take. A retry in that time waits for it. */
const SIGN_UP_LIFE_MS = 30_000;
/** A guest signed back in to after its session died, and dead again this soon, is left signed out. */
const REVIVED_FOR_MS = 60_000;

/**
 * `work`, or a fault once `ms` have passed. `work` is told when its caller has
 * stopped waiting; it goes on, and what it does then is its own to decide.
 */
function within<T>(
  ms: number,
  endpoint: AuthEndpoint,
  work: (waiting: () => boolean) => Promise<T>,
): Promise<T> {
  let waiting = true;
  let timer: ReturnType<typeof setTimeout>;
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      waiting = false;
      reject(noAnswerError(endpoint));
    }, ms);
  });
  return Promise.race([work(() => waiting), tooLong]).finally(() => clearTimeout(timer));
}

/**
 * Whether a guest's new session may still become the app's. Asked again at
 * every step; the token is there once it has been minted.
 */
export type GuestCheck = (accessToken?: string | null) => boolean;

/** What the guest needs of the session, which `AuthProvider` owns. */
interface SessionParts {
  /** How many log-ins, sign-ups, provider sign-ins and log-outs have started. Only read here. */
  attempts: RefObject<number>;
  /** The session held now. Only read here. */
  sessionRef: RefObject<StoredSession | null>;
  /**
   * Makes an apps/auth session the app's; null when `mayApply` drops it, or when
   * the session it stands for turns out to have been logged out.
   */
  startSession: (
    auth: AuthSession,
    isGuest: boolean,
    mayApply: GuestCheck,
    options?: { standsFor?: string },
  ) => Promise<StoredSession | null>;
  /** Ends a session at apps/auth, without anybody waiting for it. */
  endOnServer: (sessionToken: string) => void;
  /** The device's storage. A guest's credentials are saved and forgotten through it. */
  storage: Pick<SessionStorage, 'saveGuest' | 'forgetGuest'>;
}

/**
 * The device's guest (#484): made by `loginAsGuest` alone, signed back in to by
 * the rest. For `AuthProvider` only; everything else uses `useAuth`.
 */
export function useGuestSession({
  attempts,
  sessionRef,
  startSession,
  endOnServer,
  storage,
}: SessionParts) {
  const [resuming, setResuming] = useState(false);

  // A guest never replaces anyone (#484): it is put in place only while nobody
  // is signed in, nobody has started to sign in or out since `began`, and its
  // caller still waits.
  const guestCheck = useCallback((waiting: () => boolean): GuestCheck => {
    const began = attempts.current;
    return () => waiting() && sessionRef.current === null && attempts.current === began;
  }, [attempts, sessionRef]);

  // The device's ONE stored guest, by sign-in only. `none` when there is none,
  // or when apps/auth refuses it (401 from sign-in) and it is forgotten. Every
  // other failure is thrown with the credentials kept, so a rate limit or an
  // outage never costs the device its guest and its threads.
  const signInToStoredGuest = useCallback(
    async (mayApply: GuestCheck, standsFor?: string): Promise<StoredSession | null | 'none'> => {
      const stored = await loadGuestCredentials();
      if (!stored) return 'none';
      if (!mayApply()) return null;
      const auth = await signInToGuest(stored);
      if (auth) return startSession(auth, true, mayApply, { standsFor });
      await storage.forgetGuest(stored);
      return 'none';
    },
    [startSession, storage],
  );

  // One set of credentials for each new visitor, kept in memory until the
  // device has a guest saved, and used by every retry. So a lost answer, a late
  // one or a failed save never makes a second account.
  const newGuest = useRef<RegisterInput | null>(null);
  const signUpInFlight = useRef<Promise<AuthSession | null> | null>(null);

  // Null when the device kept another tab's guest (#567): this one's credentials
  // are stored nowhere, so its session is ended and never used.
  const keepNewGuest = useCallback(
    async (creds: RegisterInput, auth: AuthSession): Promise<AuthSession | null> => {
      const kept = await storage.saveGuest({ email: creds.email, password: creds.password });
      if (newGuest.current === creds) newGuest.current = null;
      if (kept.email === creds.email) return auth;
      endOnServer(auth.sessionToken);
      return null;
    },
    [endOnServer, storage],
  );

  /** Starts the session of a new guest, or of the stored one if the new one lost. */
  const startNewGuest = useCallback(
    async (auth: AuthSession | null, mayApply: GuestCheck): Promise<StoredSession | null> => {
      if (auth) return startSession(auth, true, mayApply);
      const stored = await signInToStoredGuest(mayApply);
      // Refused, and forgotten by now: the next tap makes a new guest.
      if (stored === 'none') throw noAnswerError('sign-in');
      return stored;
    },
    [signInToStoredGuest, startSession],
  );

  // The sign-up outlives the tap that sent it. When it answers, however late,
  // the credentials are saved BEFORE the `/token` exchange, and that is all it
  // does by itself.
  const signUpGuest = useCallback((): Promise<AuthSession | null> => {
    const creds = (newGuest.current ??= generateGuestCredentials());
    signUpInFlight.current = within(SIGN_UP_LIFE_MS, 'sign-up', async () => {
      let auth: AuthSession | null;
      try {
        auth = await authApi.signUp(creds);
      } catch (error) {
        if (!alreadySignedUp(error)) throw error;
        // An earlier sign-up went through and its answer was lost.
        auth = await signInToGuest(creds);
        if (!auth) {
          // Not this visitor's account: the next tap starts with new credentials.
          if (newGuest.current === creds) newGuest.current = null;
          throw noAnswerError('sign-up');
        }
      }
      return keepNewGuest(creds, auth);
    }).finally(() => {
      signUpInFlight.current = null;
    });
    return signUpInFlight.current;
  }, [keepNewGuest]);

  // Single-flight, both: two taps, or a tap during a resume, end in one guest.
  const guestInFlight = useRef<Promise<StoredSession | null> | null>(null);
  const resumeInFlight = useRef<Promise<StoredSession | 'none' | 'failed'> | null>(null);

  const loginAsGuest = useCallback((): Promise<StoredSession | null> => {
    if (guestInFlight.current) return guestInFlight.current;
    guestInFlight.current = within(GUEST_WAIT_MS, 'sign-up', async (waiting) => {
      const mayApply = guestCheck(waiting);
      const resumed = await resumeInFlight.current;
      if (resumed && typeof resumed === 'object') return resumed;
      // A resume that failed is not this tap's failure: it tries for itself.
      const stored = await signInToStoredGuest(mayApply);
      if (stored !== 'none') return stored;

      if (signUpInFlight.current) {
        return startNewGuest(await signUpInFlight.current, mayApply);
      }
      const creds = newGuest.current;
      if (creds) {
        const auth = await signInToGuest(creds);
        if (auth) return startNewGuest(await keepNewGuest(creds, auth), mayApply);
        // Another tab may have saved a guest during that request.
        const saved = await signInToStoredGuest(mayApply);
        if (saved !== 'none') return saved;
      }
      if (!mayApply()) return null;
      return startNewGuest(await signUpGuest(), mayApply);
    }).finally(() => {
      guestInFlight.current = null;
    });
    return guestInFlight.current;
  }, [guestCheck, keepNewGuest, signInToStoredGuest, signUpGuest, startNewGuest]);

  // `died` is the guest session this resume stands in for, if any. The new
  // token must then belong to the same account: a real account that is named as
  // guests are counts as a guest here, and must not be swapped for one. One that
  // a person logged out, in whichever tab, is not brought back: asked here, and
  // again before the new session is saved.
  const resume = useCallback(
    (died?: StoredSession): Promise<StoredSession | 'none' | 'failed'> => {
      if (guestInFlight.current) {
        return guestInFlight.current.then(
          (guest) => guest ?? 'failed',
          () => 'failed',
        );
      }
      if (resumeInFlight.current) return resumeInFlight.current;
      setResuming(true);
      resumeInFlight.current = within(GUEST_WAIT_MS, 'sign-in', async (waiting) => {
        const mayApply = guestCheck(waiting);
        if (!died) return signInToStoredGuest(mayApply);
        if ((await howEnded(died.sessionToken)) === 'out') return null;
        const account = jwtSub(died.accessToken);
        return signInToStoredGuest(
          (accessToken) =>
            mayApply() &&
            (accessToken === undefined || (account !== null && jwtSub(accessToken) === account)),
          died.sessionToken,
        );
      })
        .then(
          (guest) => guest ?? 'failed',
          () => 'failed' as const,
        )
        .finally(() => {
          resumeInFlight.current = null;
          setResuming(false);
        });
      return resumeInFlight.current;
    },
    [guestCheck, signInToStoredGuest],
  );

  const resumeGuest = useCallback(async () => {
    const guest = await resume();
    return typeof guest === 'string' ? guest : 'resumed';
  }, [resume]);

  // A guest whose own session ended is signed back in to, once for each session
  // that ended. A revived one that dies again at once is not, which ends a loop.
  const revived = useRef<{ sessionToken: string; at: number } | null>(null);
  const reviveGuest = useCallback(
    async (died: StoredSession) => {
      if (!died.isGuest) return;
      const last = revived.current;
      if (last?.sessionToken === died.sessionToken && Date.now() - last.at < REVIVED_FOR_MS) return;
      const guest = await resume(died);
      if (typeof guest === 'string') return;
      revived.current = { sessionToken: guest.sessionToken, at: Date.now() };
    },
    [resume],
  );

  return { loginAsGuest, resume, resumeGuest, reviveGuest, resuming };
}
