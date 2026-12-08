// Relative imports, not `@/`: apps/auth's contract suite
// (apps/auth/tests/frontend-client.test.ts) runs this module against a real
// apps/auth, and that package has no `@` alias.
import { ApiError, customFetch } from '../../vendor/api-client-react/custom-fetch';
import {
  authSessionSchema,
  authStatusSchema,
  authTokenSchema,
  signOutSchema,
} from '../api/wire-schemas';
import type { ProviderIdToken, ProviderName } from './providers/types';

/**
 * The `apps/auth` (better-auth) client. One transport on web, iOS and
 * Android: every call goes through `customFetch` (`credentials: 'omit'`, no
 * cookies anywhere), and the session token travels as `Authorization: Bearer`.
 * The apps/api JWT is never sent here: `customFetch` attaches it only to
 * base-URL requests, and these URLs are absolute.
 *
 * - sign-in / sign-up answer with the session token in the body.
 * - `GET /api/auth/token` exchanges that session for a JWT for `apps/api`.
 * - sign-out ends the session.
 * - request-password-reset and reset-password are the two halves of a reset
 *   (`app/forgot-password.tsx`, `app/reset-password.tsx`). They need no
 *   session. The reset token is a credential: it is sent in the body and
 *   never logged.
 *
 * Every response is zod-validated. Tokens flow through here but are never
 * logged.
 */

export interface RegisterInput {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  registerToMailList?: boolean;
}

export interface AuthSession {
  sessionToken: string;
  firstName: string;
  lastName: string;
}

export type AuthEndpoint =
  | 'sign-in'
  | 'sign-up'
  | 'sign-in-social'
  | 'token'
  | 'sign-out'
  | 'request-password-reset'
  | 'reset-password';

/**
 * A human-readable auth failure. `status` is the HTTP status, or 0 when no
 * usable response arrived (network failure, unexpected body); `endpoint`
 * says which call failed, so a caller can tell "this password no longer
 * verifies" (401 from sign-in) from everything transient.
 */
export class AuthError extends Error {
  readonly name = 'AuthError';
  readonly status: number;
  readonly endpoint: AuthEndpoint;
  constructor(message: string, status: number, endpoint: AuthEndpoint, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.status = status;
    this.endpoint = endpoint;
  }
}

/**
 * apps/auth's answer to a reset token that is unknown, expired or already
 * used (`INVALID_RESET_TOKEN_MESSAGE` in @ansari/auth, which this app cannot
 * import). apps/auth/tests/frontend-client.test.ts pins the two equal.
 */
export const INVALID_RESET_TOKEN_MESSAGE = 'Invalid or expired reset token';

const UNREACHABLE = "Couldn't reach Ansari. Check your connection and try again.";
const UNAVAILABLE = 'Sign-in is unavailable right now. Please try again shortly.';
const TOO_MANY = 'Too many attempts. Please wait a minute and try again.';

const PROVIDER_LABEL: Record<ProviderName, string> = { google: 'Google', apple: 'Apple' };

/**
 * The fixed copy for a provider sign-in (#466, spec section 1). It is chosen
 * from the status and `code` alone: unlike the email calls, the server's own
 * message (better-auth's "account not linked", for one) never reaches a person.
 */
export const providerCopy = {
  refused: (provider: ProviderName) =>
    `Couldn't sign in with ${PROVIDER_LABEL[provider]}. Use your email below.`,
  emailTaken:
    'An Ansari account already uses this email. Sign in the way you did before, or choose Forgot password to set a password.',
  /**
   * What a banned email sign-in shows today: the admin plugin's default
   * message, which apps/auth keeps (no `bannedUserMessage`).
   * apps/auth/tests/frontend-client.test.ts pins the two equal.
   */
  banned:
    'You have been banned from this application. Please contact support if you believe this is an error.',
  tooMany: 'Too many attempts. Please wait a minute and try again.',
  unreachable: "Couldn't reach Ansari. Check your connection and try again.",
} as const;

function errorCode(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const code = (data as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function providerError(error: unknown, provider: ProviderName): AuthError {
  const endpoint: AuthEndpoint = 'sign-in-social';
  if (!(error instanceof ApiError)) {
    // No response, or a 200 of the wrong shape.
    return new AuthError(providerCopy.unreachable, 0, endpoint, error);
  }
  const { status } = error;
  const code = errorCode(error.data);
  if (status === 429) return new AuthError(providerCopy.tooMany, status, endpoint);
  if (status >= 500) return new AuthError(providerCopy.unreachable, status, endpoint);
  if (status === 401 && code === 'OAUTH_LINK_ERROR') {
    return new AuthError(providerCopy.emailTaken, status, endpoint);
  }
  if (status === 403 && code === 'BANNED_USER') {
    return new AuthError(providerCopy.banned, status, endpoint);
  }
  return new AuthError(providerCopy.refused(provider), status, endpoint);
}

/**
 * The request body, built field by field so its key set is exactly S9's:
 * `provider`, and `idToken` holding the token, the nonce and, only when
 * there is one, Apple's first-authorization name.
 */
export function providerSignInBody(provider: ProviderName, idToken: ProviderIdToken) {
  const name = idToken.user?.name;
  const firstName = typeof name?.firstName === 'string' ? name.firstName : undefined;
  const lastName = typeof name?.lastName === 'string' ? name.lastName : undefined;
  const hasName = firstName !== undefined || lastName !== undefined;
  return {
    provider,
    idToken: {
      token: idToken.token,
      nonce: idToken.nonce,
      ...(hasName
        ? {
            user: {
              name: {
                ...(firstName === undefined ? {} : { firstName }),
                ...(lastName === undefined ? {} : { lastName }),
              },
            },
          }
        : {}),
    },
  };
}

/**
 * Whether the caller's own account has an Apple identity that can be
 * disconnected at deletion (S10's `apple_linked`). `unknown` when it could
 * not be read; the deletion flow then deletes as today (spec section 5).
 */
export type AppleLinked = 'linked' | 'not-linked' | 'unknown';

/**
 * The answer to `POST /api/account/apple/revoke`, as the deletion flow needs
 * it. A status (and `code`, and `X-Retry-After` in seconds) is carried as
 * given; what each one means is decided in `lib/auth/delete-with-apple.ts`.
 * The server's message is never read.
 */
export type AppleRevokeAnswer =
  | { kind: 'revoked' }
  | { kind: 'answered'; status: number; code?: string; retryAfterSeconds?: number }
  | { kind: 'no-answer' };

/** better-auth's error body is `{code, message}`. */
function serverMessage(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const message = (data as { message?: unknown }).message;
  return typeof message === 'string' && message.trim() ? message : undefined;
}

function toAuthError(error: unknown, endpoint: AuthEndpoint, fallback: string): AuthError {
  if (error instanceof ApiError) {
    if (error.status === 429) return new AuthError(TOO_MANY, 429, endpoint);
    if (error.status >= 500) return new AuthError(UNAVAILABLE, error.status, endpoint);
    return new AuthError(serverMessage(error.data) ?? fallback, error.status, endpoint);
  }
  // No response (fetch threw) or a body of the wrong shape (ZodError,
  // ResponseParseError): nothing the account did, so status 0.
  return new AuthError(UNREACHABLE, 0, endpoint, error);
}

export interface AuthApiOptions {
  /** apps/auth's origin, no trailing slash. */
  baseUrl: string;
  /** The `X-Ansari-Client` id (`lib/auth/client-id.ts`). */
  clientId: string;
}

export interface AuthApi {
  signIn(email: string, password: string): Promise<AuthSession>;
  signUp(input: RegisterInput): Promise<AuthSession>;
  /**
   * Signs in with a provider's ID token (`POST /sign-in/social`). A failure
   * is an `AuthError` carrying section 1's fixed copy.
   */
  signInWithProvider(provider: ProviderName, idToken: ProviderIdToken): Promise<AuthSession>;
  /** `apple_linked` from `GET /api/account/me`, with the caller's own JWT. */
  appleLinked(jwt: string): Promise<AppleLinked>;
  /**
   * Disconnects the caller's own Apple identity (S10) with a fresh Apple
   * authorization code. The body is exactly `{code, client}`. Never throws.
   */
  revokeApple(jwt: string, code: string, client: 'ios' | 'web'): Promise<AppleRevokeAnswer>;
  /** A fresh apps/api JWT for a live session. */
  mintJwt(sessionToken: string): Promise<string>;
  signOut(sessionToken: string): Promise<void>;
  /** Asks for a reset email. Answers the same whether or not the account exists. */
  requestPasswordReset(email: string): Promise<void>;
  /** Sets a new password with the emailed token. Ends every session of the account. */
  resetPassword(token: string, newPassword: string): Promise<void>;
}

export function createAuthApi({ baseUrl, clientId }: AuthApiOptions): AuthApi {
  const url = (path: string) => `${baseUrl}/api/auth${path}`;
  const headers = (sessionToken?: string): Record<string, string> => ({
    'X-Ansari-Client': clientId,
    ...(sessionToken ? { authorization: `Bearer ${sessionToken}` } : {}),
  });

  const toSession = (raw: unknown, fallback: { firstName?: string; lastName?: string } = {}) => {
    const parsed = authSessionSchema.parse(raw);
    return {
      sessionToken: parsed.token,
      firstName: parsed.user.first_name ?? fallback.firstName ?? '',
      lastName: parsed.user.last_name ?? fallback.lastName ?? '',
    };
  };

  return {
    async signIn(email, password) {
      try {
        const raw = await customFetch<unknown>(url('/sign-in/email'), {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ email, password }),
        });
        return toSession(raw);
      } catch (error) {
        throw toAuthError(error, 'sign-in', 'Could not sign you in. Please try again.');
      }
    },

    async signUp(input) {
      try {
        const raw = await customFetch<unknown>(url('/sign-up/email'), {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            email: input.email,
            password: input.password,
            first_name: input.firstName,
            last_name: input.lastName,
            register_to_mail_list: input.registerToMailList ?? false,
          }),
        });
        return toSession(raw, input);
      } catch (error) {
        throw toAuthError(error, 'sign-up', 'Could not create your account. Please try again.');
      }
    },

    async signInWithProvider(provider, idToken) {
      try {
        const raw = await customFetch<unknown>(url('/sign-in/social'), {
          method: 'POST',
          headers: { ...headers(), 'content-type': 'application/json' },
          body: JSON.stringify(providerSignInBody(provider, idToken)),
        });
        return toSession(raw);
      } catch (error) {
        throw providerError(error, provider);
      }
    },

    async appleLinked(jwt) {
      try {
        const raw = await customFetch<unknown>(`${baseUrl}/api/account/me`, {
          method: 'GET',
          headers: { 'X-Ansari-Client': clientId, authorization: `Bearer ${jwt}` },
        });
        const linked = (raw as { apple_linked?: unknown } | null)?.apple_linked;
        if (linked === true) return 'linked';
        if (linked === false || linked === undefined) return 'not-linked';
        return 'unknown';
      } catch {
        return 'unknown';
      }
    },

    async revokeApple(jwt, code, client) {
      // Plain fetch, with customFetch's transport rules (no cookies, the
      // bearer, the client id): only a 204 means revoked, and customFetch
      // does not tell a 204 from any other answer without a body.
      let response: Response;
      try {
        response = await fetch(`${baseUrl}/api/account/apple/revoke`, {
          method: 'POST',
          credentials: 'omit',
          headers: {
            'X-Ansari-Client': clientId,
            authorization: `Bearer ${jwt}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ code, client }),
        });
      } catch {
        return { kind: 'no-answer' };
      }
      if (response.status === 204) return { kind: 'revoked' };
      let data: unknown = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      const errorCodeValue = errorCode(data);
      const header = response.headers.get('x-retry-after');
      // Absent: no wait was given. Present but unreadable: treated as an
      // unbounded wait, so "try again" is not offered.
      const retryAfter =
        header == null || header.trim() === ''
          ? undefined
          : Number.isFinite(Number(header)) && Number(header) >= 0
            ? Number(header)
            : Number.POSITIVE_INFINITY;
      return {
        kind: 'answered',
        status: response.status,
        ...(errorCodeValue ? { code: errorCodeValue } : {}),
        ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }),
      };
    },

    async mintJwt(sessionToken) {
      try {
        const raw = await customFetch<unknown>(url('/token'), {
          method: 'GET',
          headers: headers(sessionToken),
        });
        return authTokenSchema.parse(raw).token;
      } catch (error) {
        throw toAuthError(error, 'token', 'Your session has ended. Please sign in again.');
      }
    },

    async signOut(sessionToken) {
      try {
        const raw = await customFetch<unknown>(url('/sign-out'), {
          method: 'POST',
          headers: headers(sessionToken),
          body: '{}',
        });
        signOutSchema.parse(raw);
      } catch (error) {
        throw toAuthError(error, 'sign-out', 'Could not sign you out.');
      }
    },

    async requestPasswordReset(email) {
      try {
        const raw = await customFetch<unknown>(url('/request-password-reset'), {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ email }),
        });
        authStatusSchema.parse(raw);
      } catch (error) {
        throw toAuthError(
          error,
          'request-password-reset',
          'Could not send the reset email. Please try again.',
        );
      }
    },

    async resetPassword(token, newPassword) {
      try {
        const raw = await customFetch<unknown>(url('/reset-password'), {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ token, newPassword }),
        });
        authStatusSchema.parse(raw);
      } catch (error) {
        throw toAuthError(error, 'reset-password', 'Could not reset your password. Please try again.');
      }
    },
  };
}
