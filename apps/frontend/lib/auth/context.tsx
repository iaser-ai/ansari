import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Platform } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { setAuthTokenGetter } from '@/vendor/api-client-react/custom-fetch';
import {
  setAccessTokenGetter,
  setUnauthorizedHandler,
  tellSignedInChange,
} from '@/lib/api/auth-bridge';
import { onSessionsEnded, type HowEnded } from '@/lib/auth/session-notice';
import { createSessionStorage } from '@/lib/auth/session-storage';
import { loadGuestCredentials, type StoredSession } from '@/lib/auth/store';
import { AuthError, noAnswerError, type AuthSession, type RegisterInput } from '@/lib/auth/api';
import { authApi } from '@/lib/auth/client';
import { deleteAccountRequest } from '@/lib/auth/delete-account';
import { AccountDeleteNotSentError, AccountSessionEndedError } from '@/lib/auth/errors';
import { ApiError } from '@/vendor/api-client-react/custom-fetch';
import { sameAccount } from '@/lib/auth/jwt-sub';
import type { ProviderIdToken, ProviderName } from '@/lib/auth/providers/types';
import { clearGoogleAccount } from '@/lib/auth/providers/google';
import { useGuestSession, type GuestCheck } from '@/lib/auth/useGuestSession';

/** From posting a provider's token to its session being in place, on every platform. */
export const PROVIDER_LIMIT_MS = 60_000;

/** `loading` only until the device's storage has been read. */
type AuthStatus = 'loading' | 'signedIn' | 'signedOut';

interface AuthContextValue {
  status: AuthStatus;
  session: StoredSession | null;
  /** True while the active session is a guest's (not a real account). */
  isGuest: boolean;
  /** Aborting `signal` gives it up, as for `confirmEmail`. */
  login: (email: string, password: string, signal?: AbortSignal) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  /**
   * Proves the address with the code mailed to it, then logs in (#483), as one
   * sign-in: whatever is started after this call wins over it. After a sign-up or
   * a log-in that failed with `needsCode`.
   *
   * A failure of the code itself has the endpoint `verify-email`. Any other
   * failure came after the code was accepted, and a code works once: then only
   * `login` is left to do.
   *
   * Aborting `signal` gives it up. Nobody is signed in by it any more, and it
   * resolves. A code already sent may still prove the address.
   */
  confirmEmail: (email: string, password: string, code: string, signal?: AbortSignal) => Promise<void>;
  /**
   * Signs in with a provider's ID token (#466): `POST /sign-in/social`, then
   * the same `startSession` as an email sign-in (one `/token`). Nothing else
   * is called; never `/get-session`. A failure is an `AuthError` with fixed copy.
   * Over in 60 seconds: a session that comes later is not used.
   *
   * This, `login` and `register` also resolve when something started since has
   * won (#535). There is then nothing to show.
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
  /** Signed out at once. The promise is for the storage: do not show a wait for it. */
  logout: () => Promise<void>;
  /**
   * Checks a real account's session against apps/auth now (one `/token`):
   * a dead session (a reset elsewhere, a ban) is dropped locally at once.
   * Does nothing for a guest or with no session.
   *
   * This and the two below take the session a person acted for (#535). With
   * another one held by then nothing is sent, and the two end as
   * `AccountSessionEndedError`. Without it they mean the session held at the call.
   */
  checkSession: (sessionToken?: string) => Promise<void>;
  /** Deletes the signed-in (non-guest) account. The app is then signed out. */
  deleteAccount: (sessionToken?: string) => Promise<void>;
  /**
   * A JWT minted now for the signed-in (non-guest) account, for the account
   * endpoints at apps/auth (#466: `apple_linked`, Apple revocation). It fails
   * as the deletion does: `AccountSessionEndedError` when the session is dead
   * (ended locally), `AccountDeleteNotSentError` when it could not be minted.
   */
  freshAccountToken: (sessionToken?: string) => Promise<string>;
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
  const refreshInFlight = useRef<{ sessionToken: string; minted: Promise<string | null> } | null>(null);

  /**
   * How many log-ins, sign-ups, provider sign-ins and log-outs have started: the
   * last one started wins (#535), inside this tab. Between tabs, storage keeps the
   * one saved last, and each tab the one it holds. A guest only reads the number.
   * A session that is found dead and a deletion take none: nobody chose somebody
   * else by them.
   */
  const attempts = useRef(0);

  // Every read, save and clear of the device's session, one step at a time. A
  // sign-in's change on screen is made inside its step, so no other step finds
  // storage and screen apart. No step waits for the network.
  const [storage] = useState(() => createSessionStorage(() => sessionRef.current));

  // Every call to this is a PRINCIPAL TRANSITION (sign-in, guest sign-in,
  // logout, or a session read from storage). Wipe the React Query cache so one account's
  // cached threads can never render for the next — the guest→register flow makes
  // switching principal on one device routine. (Refresh SUCCESS keeps the same
  // principal and deliberately does NOT go through here.)
  const applySession = useCallback(
    (next: StoredSession | null) => {
      const before = sessionRef.current;
      sessionRef.current = next;
      queryClient.clear();
      setSession(next);
      setStatus(next ? 'signedIn' : 'signedOut');
      if (before?.sessionToken !== next?.sessionToken) tellSignedInChange('changed');
    },
    [queryClient],
  );

  /**
   * This tab is signed out at once. The session is cleared from storage after, if
   * it is still the one there, and the browser's other tabs are told how it ended
   * (null: one of them told this one).
   */
  const signOutHere = useCallback(
    (ended: StoredSession, how: HowEnded | null): Promise<void> => {
      applySession(null);
      // Storage that fails keeps nobody signed in: the session is not adopted again.
      return storage.end(ended, how).catch(() => {});
    },
    [applySession, storage],
  );

  // Ends a session at apps/auth, without anybody waiting for it. A failure
  // changes nothing here: that session then expires.
  const endOnServer = useCallback((sessionToken: string) => {
    void (async () => {
      try {
        await authApi.signOut(sessionToken);
      } catch {
        // See above.
      }
    })();
  }, []);

  // A new apps/auth session becomes the app's session: mint its first JWT,
  // persist both tokens, and switch principal. Every way of signing in ends
  // here with its check, and is dropped (null) once that fails.
  const startSession = useCallback(
    async (
      auth: AuthSession,
      isGuest: boolean,
      mayApply: GuestCheck,
      // Its own attempt's limit. Never `refresh`'s, whose `/token` call is shared.
      { signal, onApplied, standsFor }: { signal?: AbortSignal; onApplied?: (replaced: string[]) => void; standsFor?: string } = {},
    ): Promise<StoredSession | null> => {
      const accessToken = await (signal
        ? authApi.mintJwt(auth.sessionToken, signal)
        : authApi.mintJwt(auth.sessionToken));
      const next: StoredSession = {
        accessToken,
        sessionToken: auth.sessionToken,
        firstName: auth.firstName,
        lastName: auth.lastName,
        isGuest,
      };
      return storage.start(next, {
        mayApply: () => mayApply(accessToken),
        apply: (session, replaced) => {
          onApplied?.(replaced);
          applySession(session);
        },
        // A guest is not saved over what another tab has stored since: that
        // session is used here, if it is one this guest may give way to.
        found: isGuest
          ? (stored) => {
              if (!mayApply(stored.accessToken)) return null;
              applySession(stored);
              return sameAccount(stored.accessToken, accessToken) ? stored : null;
            }
          : undefined,
        standsFor,
      });
    },
    [applySession, storage],
  );

  // One sign-in a person started. It is applied only while nothing was started
  // after it, and it is either applied or given up, once. Given up, its session
  // is ended at apps/auth: by the token of its OWN answer, so never the winner's.
  // `signIn` of more than one request asks `isLatest` between them, and answers
  // null when it sent no more. `leaving` is the person giving up: it gives up as being
  // beaten does, and cuts no request short, since only an answer names its session.
  const attempt = useCallback(
    (
      signIn: (signal: AbortSignal | undefined, isLatest: () => boolean) => Promise<AuthSession | null>,
      { limitMs, leaving }: { limitMs?: number; leaving?: AbortSignal } = {},
    ): Promise<void> => {
      if (leaving?.aborted) return Promise.resolve();
      attempts.current += 1;
      const own = attempts.current;
      let state: 'open' | 'applied' | 'given up' = 'open';
      let sessionToken: string | null = null;
      const isLatest = () => state !== 'given up' && attempts.current === own;
      const drop = (token: string) => {
        storage.lose(token);
        if (sessionRef.current?.sessionToken !== token) endOnServer(token);
      };
      const giveUp = () => {
        if (state !== 'open') return;
        state = 'given up';
        if (sessionToken) drop(sessionToken);
      };

      const run = async (signal?: AbortSignal) => {
        try {
          const auth = await signIn(signal, isLatest);
          if (!auth) return giveUp();
          sessionToken = auth.sessionToken;
          // Its limit passed first, when there was no session to end yet.
          if (state === 'given up') return drop(sessionToken);
          if (!isLatest()) return giveUp();
          let replaced: string[] = [];
          const onApplied = (tokens: string[]) => {
            state = 'applied';
            replaced = tokens;
          };
          if (!(await startSession(auth, false, isLatest, { signal, onApplied }))) giveUp();
          // A phone has no other tab that may hold what it was signed in over, so that
          // is ended: writes of it that land late must not bring it back for long. The
          // storage step is over by now, and each request carries its own session's token.
          else if (Platform.OS !== 'web') replaced.forEach(endOnServer);
        } catch (error) {
          const beaten = !isLatest();
          giveUp();
          if (!beaten) throw error;
        }
      };
      leaving?.addEventListener('abort', giveUp);
      if (limitMs === undefined) return run();

      const limit = new AbortController();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (state === 'applied') return;
          const beaten = !isLatest();
          giveUp();
          if (beaten) resolve();
          else reject(noAnswerError('sign-in-social'));
          limit.abort();
        }, limitMs);
        run(limit.signal)
          .then(resolve, reject)
          .finally(() => clearTimeout(timer));
      });
    },
    [endOnServer, startSession, storage],
  );

  const login = useCallback(
    (email: string, password: string, signal?: AbortSignal) =>
      attempt(() => authApi.signIn(email, password), { leaving: signal }),
    [attempt],
  );

  const register = useCallback((input: RegisterInput) => attempt(() => authApi.signUp(input)), [attempt]);

  const confirmEmail = useCallback(
    (email: string, password: string, code: string, signal?: AbortSignal) =>
      attempt(
        async (_signal, isLatest) => {
          await authApi.verifyEmail(email, code);
          return isLatest() ? authApi.signIn(email, password) : null;
        },
        { leaving: signal },
      ),
    [attempt],
  );

  const submitProviderToken = useCallback(
    (provider: ProviderName, idToken: ProviderIdToken) =>
      attempt((signal) => authApi.signInWithProvider(provider, idToken, signal), {
        limitMs: PROVIDER_LIMIT_MS,
      }),
    [attempt],
  );

  // The device's guest: making one, signing back in to it, bringing it back.
  const { loginAsGuest, resume, resumeGuest, reviveGuest, resuming } = useGuestSession({
    attempts,
    sessionRef,
    startSession,
    endOnServer,
    storage,
  });

  // Single-flight refresh: on a 401 the transport calls this; concurrent callers
  // share one round-trip to apps/auth's `/token`, which mints a fresh JWT from
  // the session. Only a 401 there (the session is dead: signed out elsewhere,
  // reset, banned, expired) signs the user out; any other failure keeps the
  // session, and the request that 401'd fails on its own.
  const refresh = useCallback(async (): Promise<string | null> => {
    const current = sessionRef.current;
    if (!current) return null;
    const { sessionToken } = current;
    // Shared by those who wait for the same session, and by nobody else.
    if (refreshInFlight.current?.sessionToken === sessionToken) return refreshInFlight.current.minted;
    const minted = (async () => {
      try {
        const accessToken = await authApi.mintJwt(sessionToken);
        // A sign-out or sign-in landed during the await: the result belongs
        // to a principal that is gone.
        if (sessionRef.current?.sessionToken !== sessionToken) return null;
        const updated: StoredSession = { ...sessionRef.current, accessToken };
        sessionRef.current = updated;
        setSession(updated);
        // One that cannot be saved is used all the same, and nobody waits for it.
        storage.renew(updated).catch(() => {});
        return accessToken;
      } catch (error) {
        if (!(error instanceof AuthError && error.status === 401)) return null;
        // Same guard: only the session that failed may be signed out.
        if (sessionRef.current?.sessionToken !== sessionToken) return null;
        void signOutHere(current, 'dead');
        // In the same turn, so the screen never shows a guest's thread as signed
        // out before it shows it as coming back.
        void reviveGuest(current);
        return null;
      } finally {
        if (refreshInFlight.current?.sessionToken === sessionToken) refreshInFlight.current = null;
      }
    })();
    refreshInFlight.current = { sessionToken, minted };
    return minted;
  }, [reviveGuest, signOutHere, storage]);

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

  // Another tab of the browser has ended a session (#535). If it is the one held
  // here, this tab is signed out of it too. It only ever signs out: it takes no
  // number, so a sign-in on its way here goes on, and sends no request. A guest
  // that was found dead is brought back as if it had been found here. Installed
  // before the startup read below, which asks the list itself.
  useEffect(
    () =>
      onSessionsEnded((howEnded) => {
        const current = sessionRef.current;
        if (!current) return;
        void howEnded(current.sessionToken).then((how) => {
          const now = sessionRef.current;
          if (!how || now?.sessionToken !== current.sessionToken) return;
          void signOutHere(now, null);
          if (how === 'dead') void reviveGuest(now);
        });
      }),
    [reviveGuest, signOutHere],
  );

  const readStoredSession = useCallback(async () => {
    if (sessionRef.current) return true;
    const began = attempts.current;
    try {
      await storage.read((stored) => {
        if (stored && !sessionRef.current && attempts.current === began) applySession(stored);
      });
    } catch (error) {
      // A browser whose storage is closed to the page has nobody in it. The
      // person is told when something has to be saved.
      if (Platform.OS !== 'web') throw error;
    }
    return sessionRef.current !== null;
  }, [applySession, storage]);

  // Startup waits for the device's storage and never for the network. A saved
  // session is restored. With none the app is signed out, which is a state it
  // can stay in (#484), and the device's stored guest, if it has one, is signed
  // back in to in the background. Nothing here signs a guest up.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await storage.read(async (stored, wanted) => {
          const guest = stored ? null : await loadGuestCredentials();
          if (!active || !wanted() || sessionRef.current) return;
          applySession(stored);
          if (guest) void resume();
          // Its JWT was lost with an interrupted save: a new one is minted now.
          if (stored && !stored.accessToken) void refresh();
        });
      } catch {
        // Storage that cannot be read, or does not answer, opens the app signed
        // out. Nothing is cleared, and the next question reads it again.
        if (active && !sessionRef.current) applySession(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [applySession, refresh, resume, storage]);

  // Signed out at the tap: nothing more is sent with that session, and nobody
  // waits for the server or the storage. The request goes on by itself. The
  // device stays signed out: its stored guest is kept, and signed in to at the
  // next question or launch. What it answers means that the storage is cleared, or
  // was given up on, and not "signed out", which is so already: nothing on screen
  // should wait for it.
  const logout = useCallback(async () => {
    attempts.current += 1;
    // A question waiting on the agreement step must not go out meanwhile.
    tellSignedInChange('leaving');
    const current = sessionRef.current;
    if (!current) return;
    const cleared = signOutHere(current, 'out');
    endOnServer(current.sessionToken);
    // The Google SDK forgets its account too, so the next Google tap shows
    // the account chooser (#466). Only on this explicit sign-out: a session
    // that ended with a 401 (`refresh`) does not come here.
    clearGoogleAccount().catch(() => {});
    await cleared;
  }, [endOnServer, signOutHere]);

  // The account's session, if it is the one meant (#535): `sessionToken`, or with
  // none given whoever is held now. Null for a guest, who has no account.
  const accountHeld = useCallback((sessionToken?: string): StoredSession | null => {
    const current = sessionRef.current;
    if (!current || current.isGuest) return null;
    return sessionToken === undefined || current.sessionToken === sessionToken ? current : null;
  }, []);

  const checkSession = useCallback(
    async (sessionToken?: string) => {
      if (accountHeld(sessionToken)) await refresh();
    },
    [accountHeld, refresh],
  );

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
  // Single-flight for one session: a double tap shares one attempt, and another
  // account's deletion is its own.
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

  const freshAccountToken = useCallback(
    async (sessionToken?: string): Promise<string> => {
      if (!accountHeld(sessionToken)) throw new AccountSessionEndedError();
      return (await mintForAccount()).token;
    },
    [accountHeld, mintForAccount],
  );

  const deleteInFlight = useRef<{ sessionToken: string; done: Promise<void> } | null>(null);
  const deleteAccount = useCallback((confirmed?: string): Promise<void> => {
    const current = accountHeld(confirmed);
    if (!current) {
      return Promise.reject(
        confirmed === undefined
          ? new Error('Sign in to the account you want to delete.')
          : new AccountSessionEndedError(),
      );
    }
    const { sessionToken } = current;
    if (deleteInFlight.current?.sessionToken === sessionToken) return deleteInFlight.current.done;
    const done = (async () => {
      // The DELETE goes out only with the JWT just minted, never a stale one.
      const { token, fresh } = await mintForAccount();
      const endLocally = async () => {
        if (sessionRef.current?.sessionToken === fresh.sessionToken) return signOutHere(fresh, 'out');
        // A sign-out or sign-in during the request already left this account. The
        // browser's other tabs may still hold it, so they are told all the same.
        await storage.end(fresh, 'out').catch(() => {});
      };
      try {
        await deleteAccountRequest(token);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          await endLocally();
          throw new AccountSessionEndedError();
        }
        throw error;
      }
      await endLocally();
      // The deleted account's Google account is forgotten too (#466), so the
      // next Google tap shows the chooser. Not awaited.
      clearGoogleAccount().catch(() => {});
    })().finally(() => {
      if (deleteInFlight.current?.sessionToken === sessionToken) deleteInFlight.current = null;
    });
    deleteInFlight.current = { sessionToken, done };
    return done;
  }, [accountHeld, mintForAccount, signOutHere, storage]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      session,
      isGuest: session?.isGuest ?? false,
      login,
      register,
      confirmEmail,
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
      confirmEmail,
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
