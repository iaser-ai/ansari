import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { setAuthTokenGetter } from '@/vendor/api-client-react/custom-fetch';
import {
  setAccessTokenGetter,
  setUnauthorizedHandler,
} from '@/lib/api/auth-bridge';
import {
  clearGuestCredentials,
  clearSession,
  loadGuestCredentials,
  loadSession,
  saveGuestCredentials,
  saveSession,
  type GuestCredentials,
  type StoredSession,
} from '@/lib/auth/store';
import {
  AuthError,
  noAnswerError,
  type AuthEndpoint,
  type AuthSession,
  type RegisterInput,
} from '@/lib/auth/api';
import { authApi } from '@/lib/auth/client';
import { dropQuestion } from '@/lib/askGate';
import { deleteAccountRequest } from '@/lib/auth/delete-account';
import { AccountDeleteNotSentError, AccountSessionEndedError } from '@/lib/auth/errors';
import { ApiError } from '@/vendor/api-client-react/custom-fetch';
import { generateGuestCredentials } from '@/lib/auth/guest';
import { jwtSub } from '@/lib/auth/jwt-sub';
import type { ProviderIdToken, ProviderName } from '@/lib/auth/providers/types';
import { clearGoogleAccount } from '@/lib/auth/providers/google';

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
type GuestCheck = (accessToken?: string) => boolean;

/** `loading` only until the device's storage has been read. */
type AuthStatus = 'loading' | 'signedIn' | 'signedOut';

interface AuthContextValue {
  status: AuthStatus;
  session: StoredSession | null;
  /** True while the active session is a guest's (not a real account). */
  isGuest: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  /**
   * Signs in with a provider's ID token (#466): `POST /sign-in/social`, then
   * the same `startSession` as an email sign-in (one `/token`). Nothing else
   * is called; never `/get-session`. A failure is an `AuthError` with fixed copy.
   */
  submitProviderToken: (provider: ProviderName, idToken: ProviderIdToken) => Promise<void>;
  /**
   * Puts a guest in place: the device's stored one, or a new one when it has
   * none. The ONLY path that signs a guest up. Answers with the guest it put in
   * place, or null when it was dropped because someone is signed in, or has
   * started to sign in or out, since the tap. Fails within 10 seconds.
   */
  loginAsGuest: () => Promise<StoredSession | null>;
  /**
   * Signs back in to the device's stored guest, and never signs one up. `none`:
   * the device has no guest (or apps/auth refused it, and it is forgotten).
   * `failed`: no answer within 10 seconds, or the guest was dropped as above.
   */
  resumeGuest: () => Promise<'resumed' | 'none' | 'failed'>;
  /** True while the device's stored guest is being signed back in to. */
  resuming: boolean;
  /**
   * Looks in the device's storage again and, with nobody signed in, uses the
   * session it finds: another tab of the browser may have saved one. Answers
   * whether a session is held.
   */
  readStoredSession: () => Promise<boolean>;
  logout: () => Promise<void>;
  /**
   * Checks a real account's session against apps/auth now (one `/token`):
   * a dead session (a reset elsewhere, a ban) is dropped locally at once.
   * Does nothing for a guest or with no session.
   */
  checkSession: () => Promise<void>;
  /** Deletes the signed-in (non-guest) account. The app is then signed out. */
  deleteAccount: () => Promise<void>;
  /**
   * A JWT minted now for the signed-in (non-guest) account, for the account
   * endpoints at apps/auth (#466: `apple_linked`, Apple revocation). It fails
   * as the deletion does: `AccountSessionEndedError` when the session is dead
   * (ended locally), `AccountDeleteNotSentError` when it could not be minted.
   */
  freshAccountToken: () => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [session, setSession] = useState<StoredSession | null>(null);

  // A ref mirrors `session` so the transport-layer getters (called outside
  // React, e.g. from `customFetch` / the SSE reader) always read the latest
  // token without re-registering on every change.
  const sessionRef = useRef<StoredSession | null>(null);
  const refreshInFlight = useRef<Promise<string | null> | null>(null);

  /** How many log-ins, sign-ups, provider sign-ins and log-outs have started. A guest only reads it. */
  const attempts = useRef(0);
  const [resuming, setResuming] = useState(false);

  // The device's session is read, saved and cleared one step at a time, in the
  // order asked. A step's change on screen is made inside it, so no other step
  // finds storage and screen apart. No step waits for the network.
  const lastStep = useRef<Promise<unknown>>(Promise.resolve());
  const inOrder = useCallback(<T,>(step: () => Promise<T>): Promise<T> => {
    const done = lastStep.current.then(step);
    lastStep.current = done.catch(() => {});
    return done;
  }, []);

  // Every call to this is a PRINCIPAL TRANSITION (sign-in, guest sign-in,
  // logout, or a session read from storage). Wipe the React Query cache so one account's
  // cached threads can never render for the next — the guest→register flow makes
  // switching principal on one device routine. (Refresh SUCCESS keeps the same
  // principal and deliberately does NOT go through here.)
  const applySession = useCallback(
    (next: StoredSession | null) => {
      queryClient.clear();
      sessionRef.current = next;
      setSession(next);
      setStatus(next ? 'signedIn' : 'signedOut');
    },
    [queryClient],
  );

  // A new apps/auth session becomes the app's session: mint its first JWT,
  // persist both tokens, and switch principal. Every way of signing in ends
  // here. A guest brings its check, and is dropped (null) once that fails.
  const startSession = useCallback(
    async (
      auth: AuthSession,
      isGuest: boolean,
      mayApply: GuestCheck = () => true,
    ): Promise<StoredSession | null> => {
      const accessToken = await authApi.mintJwt(auth.sessionToken);
      const next: StoredSession = {
        accessToken,
        sessionToken: auth.sessionToken,
        firstName: auth.firstName,
        lastName: auth.lastName,
        isGuest,
      };
      // Storage goes back to what the screen shows. A log-in that started
      // meanwhile saves in a later step, so this can never wipe it.
      const undoSave = async () => {
        const held = sessionRef.current;
        await (held ? saveSession(held) : clearSession());
      };
      return inOrder(async () => {
        // First, so a dropped guest never writes over what is stored.
        if (!mayApply(accessToken)) return null;
        try {
          await saveSession(next);
        } catch (error) {
          if (isGuest) await undoSave();
          throw error;
        }
        if (!mayApply(accessToken)) {
          await undoSave();
          return null;
        }
        applySession(next);
        return next;
      });
    },
    [applySession, inOrder],
  );

  const login = useCallback(
    async (email: string, password: string) => {
      attempts.current += 1;
      await startSession(await authApi.signIn(email, password), false);
    },
    [startSession],
  );

  const register = useCallback(
    async (input: RegisterInput) => {
      attempts.current += 1;
      await startSession(await authApi.signUp(input), false);
    },
    [startSession],
  );

  const submitProviderToken = useCallback(
    async (provider: ProviderName, idToken: ProviderIdToken) => {
      attempts.current += 1;
      await startSession(await authApi.signInWithProvider(provider, idToken), false);
    },
    [startSession],
  );

  // A guest never replaces anyone (#484): it is put in place only while nobody
  // is signed in, nobody has started to sign in or out since `began`, and its
  // caller still waits.
  const guestCheck = useCallback((waiting: () => boolean): GuestCheck => {
    const began = attempts.current;
    return () => waiting() && sessionRef.current === null && attempts.current === began;
  }, []);

  // The device's ONE stored guest, by sign-in only. `none` when there is none,
  // or when apps/auth refuses it (401 from sign-in) and it is forgotten. Every
  // other failure is thrown with the credentials kept, so a rate limit or an
  // outage never costs the device its guest and its threads.
  const signInToStoredGuest = useCallback(
    async (mayApply: GuestCheck): Promise<StoredSession | null | 'none'> => {
      const stored = await loadGuestCredentials();
      if (!stored) return 'none';
      if (!mayApply()) return null;
      const auth = await signInToGuest(stored);
      if (auth) return startSession(auth, true, mayApply);
      await inOrder(async () => {
        // A late refusal must not forget the guest that has replaced this one.
        if ((await loadGuestCredentials())?.email === stored.email) await clearGuestCredentials();
      });
      return 'none';
    },
    [inOrder, startSession],
  );

  // One set of credentials for each new visitor, kept in memory until the
  // device has a guest saved, and used by every retry. So a lost answer, a late
  // one or a failed save never makes a second account.
  const newGuest = useRef<RegisterInput | null>(null);
  const signUpInFlight = useRef<Promise<AuthSession> | null>(null);

  const keepNewGuest = useCallback(
    (creds: RegisterInput) =>
      inOrder(async () => {
        if (!(await loadGuestCredentials())) {
          await saveGuestCredentials({ email: creds.email, password: creds.password });
        }
        if (newGuest.current === creds) newGuest.current = null;
      }),
    [inOrder],
  );

  // The sign-up outlives the tap that sent it. When it answers, however late,
  // the credentials are saved BEFORE the `/token` exchange, and that is all it
  // does by itself.
  const signUpGuest = useCallback((): Promise<AuthSession> => {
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
      await keepNewGuest(creds);
      return auth;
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
        return startSession(await signUpInFlight.current, true, mayApply);
      }
      const creds = newGuest.current;
      if (creds) {
        const auth = await signInToGuest(creds);
        if (auth) {
          await keepNewGuest(creds);
          return startSession(auth, true, mayApply);
        }
        // Another tab may have saved a guest during that request.
        const saved = await signInToStoredGuest(mayApply);
        if (saved !== 'none') return saved;
      }
      if (!mayApply()) return null;
      return startSession(await signUpGuest(), true, mayApply);
    }).finally(() => {
      guestInFlight.current = null;
    });
    return guestInFlight.current;
  }, [guestCheck, keepNewGuest, signInToStoredGuest, signUpGuest, startSession]);

  // `died` is the guest session this resume stands in for, if any. The new
  // token must then belong to the same account: a real account that is named as
  // guests are counts as a guest here, and must not be swapped for one.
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
      resumeInFlight.current = within(GUEST_WAIT_MS, 'sign-in', (waiting) => {
        const mayApply = guestCheck(waiting);
        if (!died) return signInToStoredGuest(mayApply);
        const account = jwtSub(died.accessToken);
        return signInToStoredGuest(
          (accessToken) =>
            mayApply() &&
            (accessToken === undefined || (account !== null && jwtSub(accessToken) === account)),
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
  /** The session a log-out is ending: its death is no reason to come back. */
  const leaving = useRef<StoredSession | null>(null);
  const reviveGuest = useCallback(
    async (died: StoredSession) => {
      if (!died.isGuest || leaving.current?.sessionToken === died.sessionToken) return;
      const last = revived.current;
      if (last?.sessionToken === died.sessionToken && Date.now() - last.at < REVIVED_FOR_MS) return;
      const guest = await resume(died);
      if (typeof guest === 'string') return;
      revived.current = { sessionToken: guest.sessionToken, at: Date.now() };
    },
    [resume],
  );

  // Single-flight refresh: on a 401 the transport calls this; concurrent callers
  // share one round-trip to apps/auth's `/token`, which mints a fresh JWT from
  // the session. Only a 401 there (the session is dead: signed out elsewhere,
  // reset, banned, expired) signs the user out; any other failure keeps the
  // session, and the request that 401'd fails on its own.
  const refresh = useCallback(async (): Promise<string | null> => {
    if (!sessionRef.current) return null;
    if (refreshInFlight.current) return refreshInFlight.current;
    refreshInFlight.current = (async () => {
      const current = sessionRef.current;
      if (!current) return null;
      try {
        const accessToken = await authApi.mintJwt(current.sessionToken);
        // A sign-out or sign-in landed during the await: the result belongs
        // to a principal that is gone, so writing it back would re-persist
        // cleared tokens or revert the new principal.
        if (sessionRef.current !== current) return null;
        const updated: StoredSession = { ...current, accessToken };
        sessionRef.current = updated;
        await inOrder(async () => {
          // Someone else's session may have been put in place by an earlier step.
          if (sessionRef.current !== updated) return;
          await saveSession(updated);
          setSession(updated);
        });
        return accessToken;
      } catch (error) {
        if (!(error instanceof AuthError && error.status === 401)) return null;
        // Same guard: only the session that failed may be signed out.
        if (sessionRef.current !== current) return null;
        // Failed refresh is a principal transition (→ signed out): clear the
        // cache too, so a subsequent sign-in never inherits stale threads.
        queryClient.clear();
        sessionRef.current = null;
        await inOrder(async () => {
          if (sessionRef.current) return;
          await clearSession();
          setSession(null);
          setStatus('signedOut');
          // Here, so the screen never shows a guest's thread as signed out
          // before it shows it as coming back.
          void reviveGuest(current);
        });
        return null;
      } finally {
        refreshInFlight.current = null;
      }
    })();
    return refreshInFlight.current;
  }, [inOrder, queryClient, reviveGuest]);

  // Register transport bridges ONCE. The getters read the ref, so they stay
  // current across logins/refreshes without re-registration.
  useEffect(() => {
    const getToken = () => sessionRef.current?.accessToken ?? null;
    setAuthTokenGetter(getToken);
    setAccessTokenGetter(getToken);
    setUnauthorizedHandler(refresh);
    return () => {
      setAuthTokenGetter(null);
      setAccessTokenGetter(null);
      setUnauthorizedHandler(null);
    };
  }, [refresh]);

  const readStoredSession = useCallback(async () => {
    if (sessionRef.current) return true;
    const began = attempts.current;
    await inOrder(async () => {
      const stored = await loadSession();
      if (stored && !sessionRef.current && attempts.current === began) applySession(stored);
    });
    return sessionRef.current !== null;
  }, [applySession, inOrder]);

  // Startup waits for the device's storage and never for the network. A saved
  // session is restored. With none the app is signed out, which is a state it
  // can stay in (#484), and the device's stored guest, if it has one, is signed
  // back in to in the background. Nothing here signs a guest up.
  useEffect(() => {
    let active = true;
    (async () => {
      let restored: StoredSession | null = null;
      let guest: GuestCredentials | null = null;
      try {
        restored = await inOrder(loadSession);
        if (!restored) guest = await loadGuestCredentials();
      } catch {
        // Storage that cannot be read opens the app signed out. Nothing is
        // cleared, and the next question reads it again.
      }
      if (!active || sessionRef.current) return;
      applySession(restored);
      if (guest) void resume();
    })();
    return () => {
      active = false;
    };
  }, [applySession, inOrder, resume]);

  // The device stays signed out: its stored guest is kept, and signed in to at
  // the next question or launch.
  const logout = useCallback(async () => {
    attempts.current += 1;
    // A question waiting on the agreement step must not go out meanwhile.
    dropQuestion();
    const current = sessionRef.current;
    leaving.current = current;
    if (current) {
      try {
        await authApi.signOut(current.sessionToken);
      } catch {
        // Even if the server call fails, clear locally so the device is signed out.
      }
      // The Google SDK forgets its account too, so the next Google tap shows
      // the account chooser (#466). Only on this explicit sign-out: a session
      // that ended with a 401 (`refresh`) does not come here. Not awaited, and
      // it never throws.
      void clearGoogleAccount();
    }
    // A log-in that landed while the sign-out was in the air is kept. (A
    // refresh in that time renews the JWT and keeps the session token.)
    const held = sessionRef.current;
    if (held && held.sessionToken !== current?.sessionToken) return;
    sessionRef.current = null;
    await inOrder(async () => {
      if (sessionRef.current) return;
      await clearSession();
      applySession(null);
    });
  }, [applySession, inOrder]);

  const checkSession = useCallback(async () => {
    const current = sessionRef.current;
    if (!current || current.isGuest) return;
    await refresh();
  }, [refresh]);

  // The account is gone once apps/api answers 2xx: its session and JWT are
  // dead (the JWT gets 401 on data routes at once). So the session is ended
  // locally only, with no sign-out call and no refresh attempt, and the app
  // stays signed out. A guest's stored credentials are a different account and
  // are kept.
  //
  // The JWT lives 15 minutes and is refreshed only when a request 401s, so a
  // user who signed in earlier holds an expired one, and /delete-account makes
  // no request before the DELETE. So a fresh JWT is minted first (one `/token`):
  // - `/token` 401: the session is dead (a reset or ban elsewhere). `refresh`
  //   has already ended it locally; `AccountSessionEndedError` says so.
  // - any other `/token` failure: nothing is sent and the session is kept.
  // - DELETE 401 with the fresh JWT: only the tombstone answers that (an
  //   earlier confirm committed and its response was lost): it ends locally.
  // Single-flight: a double tap shares one attempt.
  // One JWT minted now for the account (the deletion and the account
  // endpoints share it). `refresh` answers null both for a dead session
  // (cleared) and for a transient failure (kept), so the session is re-read
  // after the await. The JWT is the one just minted, never a stale one.
  const mintForAccount = useCallback(async () => {
    const token = await refresh();
    const fresh = sessionRef.current;
    if (!fresh) throw new AccountSessionEndedError();
    if (token === null || fresh.accessToken !== token) throw new AccountDeleteNotSentError();
    return { token, fresh };
  }, [refresh]);

  const freshAccountToken = useCallback(async (): Promise<string> => {
    const current = sessionRef.current;
    if (!current || current.isGuest) throw new AccountSessionEndedError();
    return (await mintForAccount()).token;
  }, [mintForAccount]);

  const deleteInFlight = useRef<Promise<void> | null>(null);
  const deleteAccount = useCallback((): Promise<void> => {
    if (deleteInFlight.current) return deleteInFlight.current;
    const current = sessionRef.current;
    if (!current || current.isGuest) {
      return Promise.reject(new Error('Sign in to the account you want to delete.'));
    }
    deleteInFlight.current = (async () => {
      // The DELETE goes out only with the JWT just minted, never a stale one.
      const { fresh } = await mintForAccount();
      const endLocally = async () => {
        // A sign-out or sign-in during the request already left this account.
        if (sessionRef.current !== fresh) return;
        sessionRef.current = null;
        await inOrder(async () => {
          if (sessionRef.current) return;
          await clearSession();
          applySession(null);
        });
      };
      try {
        await deleteAccountRequest();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          await endLocally();
          throw new AccountSessionEndedError();
        }
        throw error;
      }
      await endLocally();
      // The deleted account's Google account is forgotten too (#466), so the
      // next Google tap shows the chooser. Not awaited; it never throws.
      void clearGoogleAccount();
    })().finally(() => {
      deleteInFlight.current = null;
    });
    return deleteInFlight.current;
  }, [applySession, inOrder, mintForAccount]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      session,
      isGuest: session?.isGuest ?? false,
      login,
      register,
      submitProviderToken,
      loginAsGuest,
      resumeGuest,
      resuming,
      readStoredSession,
      logout,
      checkSession,
      deleteAccount,
      freshAccountToken,
    }),
    [
      status,
      session,
      login,
      register,
      submitProviderToken,
      loginAsGuest,
      resumeGuest,
      resuming,
      readStoredSession,
      logout,
      checkSession,
      deleteAccount,
      freshAccountToken,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error('useAuth must be used within an <AuthProvider>');
  }
  return value;
}
