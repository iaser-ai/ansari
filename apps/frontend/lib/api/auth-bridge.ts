/**
 * A tiny registration bridge between the auth session (which owns the tokens)
 * and the transport layer (`http.ts`, `streaming.ts`). The `AuthProvider`
 * registers a token getter and an unauthorized handler here at startup; the
 * transport reads them without importing React or creating a dependency cycle.
 *
 * The vendored `custom-fetch.ts` already has its own `setAuthTokenGetter` used
 * for attaching the bearer header on generated/`customFetch` calls. This bridge
 * additionally exposes the current token to the streaming path (which bypasses
 * `customFetch`) and a single-flight refresh handler for 401 recovery.
 */

type TokenGetter = () => Promise<string | null> | string | null;

/** Attempts a token refresh; resolves to a fresh access token, or null on failure. */
type UnauthorizedHandler = () => Promise<string | null>;

let _tokenGetter: TokenGetter | null = null;
let _unauthorizedHandler: UnauthorizedHandler | null = null;

export function setAccessTokenGetter(getter: TokenGetter | null): void {
  _tokenGetter = getter;
}

/** The token a request sent now would carry, or null with nobody signed in. */
export function accessTokenNow(): string | null {
  const token = _tokenGetter?.();
  return typeof token === 'string' ? token : null;
}

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  _unauthorizedHandler = handler;
}

/**
 * Invoked by the transport on a 401. Delegates to the registered handler (the
 * AuthProvider, which does single-flight refresh + logout-on-failure). Returns a
 * fresh access token to retry with, or null if the caller should give up.
 */
export async function handleUnauthorized(): Promise<string | null> {
  if (!_unauthorizedHandler) return null;
  return _unauthorizedHandler();
}

/**
 * `leaving`: a person logs out, told before anything else is done about it.
 * `changed`: another session is held now, or none. A refresh is neither.
 */
export type SignedInChange = 'leaving' | 'changed';

const signedInListeners = new Set<(change: SignedInChange) => void>();

/**
 * Told, in the same turn, when who is signed in is changing (#535). So a screen's
 * flow follows the session, and the session layer knows no screen.
 *
 * A listener may be called inside a step of the stored session, which holds the
 * lock between tabs (`session-storage.ts`): it must be synchronous and cheap, and
 * never wait for anything.
 */
export function onSignedInChange(listener: (change: SignedInChange) => void): () => void {
  signedInListeners.add(listener);
  return () => {
    signedInListeners.delete(listener);
  };
}

/** For the AuthProvider alone. */
export function tellSignedInChange(change: SignedInChange): void {
  for (const listener of signedInListeners) {
    try {
      listener(change);
    } catch (error) {
      // A screen that fails must not hold back a log-out, nor the other listeners.
      console.warn('auth-bridge: a listener failed', error instanceof Error ? error.name : 'unknown');
    }
  }
}
