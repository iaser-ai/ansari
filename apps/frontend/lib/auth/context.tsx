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
  clearSession,
  loadGuestCredentials,
  loadSession,
  saveSession,
  type GuestCredentials,
  type StoredSession,
} from '@/lib/auth/store';
import { AuthError, type AuthSession, type RegisterInput } from '@/lib/auth/api';
import { authApi } from '@/lib/auth/client';
import { dropQuestion } from '@/lib/askGate';
import { deleteAccountRequest } from '@/lib/auth/delete-account';
import { AccountDeleteNotSentError, AccountSessionEndedError } from '@/lib/auth/errors';
import { ApiError } from '@/vendor/api-client-react/custom-fetch';
import { sameAccount } from '@/lib/auth/jwt-sub';
import type { ProviderIdToken, ProviderName } from '@/lib/auth/providers/types';
import { clearGoogleAccount } from '@/lib/auth/providers/google';
import { useGuestSession, type GuestCheck } from '@/lib/auth/useGuestSession';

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
   * place, or null when it was dropped because someone is signed in, here or in
   * the device's storage, or has started to sign in or out, since the tap. Fails
   * within 10 seconds.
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
  /** The session a log-out is ending: its death is no reason to come back. */
  const leaving = useRef<StoredSession | null>(null);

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
        // Nor over what another tab has stored since: that session is used here.
        const stored = isGuest ? await loadSession() : null;
        if (stored) {
          if (!mayApply(accessToken)) return null;
          applySession(stored);
          return sameAccount(stored.accessToken, accessToken) ? stored : null;
        }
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

  // The device's guest: making one, signing back in to it, bringing it back.
  const { loginAsGuest, resume, resumeGuest, reviveGuest, resuming } = useGuestSession({
    attempts,
    inOrder,
    leaving,
    sessionRef,
    startSession,
  });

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
