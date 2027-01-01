// Relative imports, not `@/`: apps/auth's contract suite
// (apps/auth/tests/frontend-client.test.ts) runs this module against a real
// apps/auth, and that package has no `@` alias.
import { ApiError, customFetch } from '../../vendor/api-client-react/custom-fetch';
import {
  authSessionSchema,
  authStatusSchema,
  authTokenSchema,
  signOutSchema,
  signUpAnswerSchema,
} from '../api/wire-schemas';
import { isGuestAddress } from './guest';
import type { ProviderIdToken, ProviderName } from './providers/types';

/**
 * The `apps/auth` (better-auth) client. One transport on web, iOS and
 * Android: every call goes through `customFetch` (`credentials: 'omit'`, no
 * cookies anywhere), and the session token travels as `Authorization: Bearer`.
 * The apps/api JWT is never sent here: `customFetch` attaches it only to
 * base-URL requests, and these URLs are absolute.
 *
 * - sign-in / sign-up answer with the session token in the body. While the
 *   service requires a proven address (#483), an account without one gets none
 *   from either, and a code is mailed: `needsCode`.
 * - email-otp/verify-email takes that code. It makes no session: a sign-in follows.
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
  | 'verify-email'
  | 'token'
  | 'sign-out'
  | 'request-password-reset'
  | 'reset-password';

/**
 * The catalogue key of an auth failure's text (#499). Named here as string
 * literals: this module imports nothing from the app (see the top), and the
 * screens that show it pass `key` to `t`, so `tsc` checks each one exists.
 * `lib/auth/copy-keys.test.ts` checks that each key's English is the
 * `message` the same error carries.
 */
export type AuthCopyKey =
  | 'auth:banned'
  | 'auth:codeExpired'
  | 'auth:codeFailed'
  | 'auth:codeInvalid'
  | 'auth:codeTooManyTries'
  | 'auth:emailNotVerified'
  | 'auth:providerEmailTaken'
  | 'auth:providerRefused'
  | 'auth:resetEmailFailed'
  | 'auth:resetFailed'
  | 'auth:serverEmailTaken'
  | 'auth:serverInvalidEmail'
  | 'auth:serverInvalidEmailOrPassword'
  | 'auth:serverInvalidResetToken'
  | 'auth:serverInvalidToken'
  | 'auth:serverPasswordTooLong'
  | 'auth:serverPasswordTooShort'
  | 'auth:serverTokenExpired'
  | 'auth:serverUserExists'
  | 'auth:serverUserExistsUseAnother'
  | 'auth:sessionEnded'
  | 'auth:signInFailed'
  | 'auth:signOutFailed'
  | 'auth:signUpFailed'
  | 'auth:tooMany'
  | 'auth:unavailable'
  | 'auth:unreachable';

/** What a screen shows for an auth failure, in the interface's language. */
export type AuthCopy = { key: AuthCopyKey; params?: { provider: string } };

/**
 * A human-readable auth failure. `status` is the HTTP status, or 0 when no
 * usable response arrived (network failure, unexpected body); `endpoint`
 * says which call failed, so a caller can tell "this password no longer
 * verifies" (401 from sign-in) from everything transient.
 *
 * `message` is the English text, as it always was. `copy`, when set, names
 * the same text in the catalogue; a screen shows `t(copy.key, copy.params)`
 * and falls back to `message` when there is none (a server message this
 * client does not know).
 */
export class AuthError extends Error {
  readonly name = 'AuthError';
  readonly status: number;
  readonly endpoint: AuthEndpoint;
  readonly copy?: AuthCopy;
  /** The server's own code, on an email call it answered. Never shown. */
  readonly code?: string;
  /** How long a 429 says to wait, when it says so. */
  readonly retryAfterSeconds?: number;
  constructor(
    message: string,
    status: number,
    endpoint: AuthEndpoint,
    cause?: unknown,
    copy?: AuthCopy,
    code?: string,
    retryAfterSeconds?: number,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.status = status;
    this.endpoint = endpoint;
    if (copy) this.copy = copy;
    if (code) this.code = code;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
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

/** Each fixed copy's English, by its catalogue key. */
const FIXED = {
  'auth:tooMany': TOO_MANY,
  'auth:unavailable': UNAVAILABLE,
  'auth:unreachable': UNREACHABLE,
  'auth:signInFailed': 'Could not sign you in. Please try again.',
  'auth:signUpFailed': 'Could not create your account. Please try again.',
  'auth:sessionEnded': 'Your session has ended. Please sign in again.',
  'auth:signOutFailed': 'Could not sign you out.',
  'auth:resetEmailFailed': 'Could not send the reset email. Please try again.',
  'auth:resetFailed': 'Could not reset your password. Please try again.',
  'auth:emailNotVerified': 'Confirm your email address to sign in.',
  'auth:codeInvalid': "That code isn't right, or it no longer works. Check it, or send a new one.",
  'auth:codeExpired': 'That code has expired. Send a new one.',
  'auth:codeTooManyTries': 'Too many wrong codes. Send a new one, or choose Forgot password.',
  'auth:codeFailed': 'Could not check the code. Please try again.',
} as const satisfies Partial<Record<AuthCopyKey, string>>;

type FixedKey = keyof typeof FIXED;

/**
 * The server messages a screen may show translated (#499): better-auth's
 * email-flow codes and apps/auth's own. A message is translated only when
 * BOTH its code and its exact English are listed: a server whose wording
 * changes is shown as it speaks, in English, never under a key whose text
 * says something else. apps/auth/tests/frontend-client.test.ts pins the
 * ones apps/auth actually serves.
 */
export const SERVER_COPY: readonly { code: string; message: string; key: AuthCopyKey }[] = [
  { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password', key: 'auth:serverInvalidEmailOrPassword' },
  // apps/auth's one answer for a taken or reserved address (EMAIL_TAKEN_MESSAGE).
  { code: 'USER_ALREADY_EXISTS', message: 'An account with this email already exists', key: 'auth:serverEmailTaken' },
  { code: 'USER_ALREADY_EXISTS', message: 'User already exists.', key: 'auth:serverUserExists' },
  {
    code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
    message: 'User already exists. Use another email.',
    key: 'auth:serverUserExistsUseAnother',
  },
  { code: 'PASSWORD_TOO_SHORT', message: 'Password too short', key: 'auth:serverPasswordTooShort' },
  { code: 'PASSWORD_TOO_LONG', message: 'Password too long', key: 'auth:serverPasswordTooLong' },
  { code: 'INVALID_EMAIL', message: 'Invalid email', key: 'auth:serverInvalidEmail' },
  // apps/auth's INVALID_RESET_TOKEN_MESSAGE, under better-auth's code.
  { code: 'INVALID_TOKEN', message: INVALID_RESET_TOKEN_MESSAGE, key: 'auth:serverInvalidResetToken' },
  { code: 'INVALID_TOKEN', message: 'Invalid token', key: 'auth:serverInvalidToken' },
  { code: 'TOKEN_EXPIRED', message: 'Token expired', key: 'auth:serverTokenExpired' },
  // The admin plugin's default ban message, which apps/auth keeps.
  {
    code: 'BANNED_USER',
    message: 'You have been banned from this application. Please contact support if you believe this is an error.',
    key: 'auth:banned',
  },
];

function fixedError(key: FixedKey, status: number, endpoint: AuthEndpoint, cause?: unknown): AuthError {
  return new AuthError(FIXED[key], status, endpoint, cause, { key });
}

/** The failure a call ends in when it is given up without an answer. */
export function noAnswerError(endpoint: AuthEndpoint): AuthError {
  return fixedError('auth:unreachable', 0, endpoint);
}

const EMAIL_NOT_VERIFIED = 'EMAIL_NOT_VERIFIED';

/** No session until the address is proven (#483): the one error of a sign-up and of a log-in. */
function notVerifiedError(status: number, endpoint: AuthEndpoint): AuthError {
  const key = 'auth:emailNotVerified';
  return new AuthError(FIXED[key], status, endpoint, undefined, { key }, EMAIL_NOT_VERIFIED);
}

/**
 * True when a sign-up or a log-in was right and only the address is still to be
 * proven (#483), with the code that was mailed to it: `verifyEmail`.
 */
export function needsCode(error: unknown): boolean {
  return error instanceof AuthError && error.code === EMAIL_NOT_VERIFIED;
}

/** The refusals of a code, by the service's own codes. */
const CODE_REFUSALS: ReadonlyMap<string | undefined, FixedKey> = new Map([
  ['INVALID_OTP', 'auth:codeInvalid'],
  ['OTP_EXPIRED', 'auth:codeExpired'],
  ['TOO_MANY_ATTEMPTS', 'auth:codeTooManyTries'],
]);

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
    return new AuthError(providerCopy.unreachable, 0, endpoint, error, { key: 'auth:unreachable' });
  }
  const { status } = error;
  const code = errorCode(error.data);
  if (status === 429) {
    return new AuthError(providerCopy.tooMany, status, endpoint, undefined, { key: 'auth:tooMany' });
  }
  if (status >= 500) {
    return new AuthError(providerCopy.unreachable, status, endpoint, undefined, { key: 'auth:unreachable' });
  }
  if (status === 401 && code === 'OAUTH_LINK_ERROR') {
    return new AuthError(providerCopy.emailTaken, status, endpoint, undefined, { key: 'auth:providerEmailTaken' });
  }
  if (status === 403 && code === 'BANNED_USER') {
    return new AuthError(providerCopy.banned, status, endpoint, undefined, { key: 'auth:banned' });
  }
  return new AuthError(providerCopy.refused(provider), status, endpoint, undefined, {
    key: 'auth:providerRefused',
    params: { provider: PROVIDER_LABEL[provider] },
  });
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

/** The seconds an `X-Retry-After` gives, or undefined when it gives none that can be read. */
function retryAfterSeconds(header: string | null): number | undefined {
  if (header === null || header.trim() === '') return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function toAuthError(error: unknown, endpoint: AuthEndpoint, fallback: FixedKey): AuthError {
  if (error instanceof ApiError) {
    if (error.status === 429) {
      const copy = { key: 'auth:tooMany' } as const;
      const wait = retryAfterSeconds(error.headers.get('x-retry-after'));
      return new AuthError(TOO_MANY, 429, endpoint, undefined, copy, undefined, wait);
    }
    if (error.status >= 500) return fixedError('auth:unavailable', error.status, endpoint);
    const message = serverMessage(error.data);
    if (message === undefined) return fixedError(fallback, error.status, endpoint);
    const code = errorCode(error.data);
    if (code === EMAIL_NOT_VERIFIED) return notVerifiedError(error.status, endpoint);
    const known = SERVER_COPY.find((entry) => entry.code === code && entry.message === message);
    return new AuthError(message, error.status, endpoint, undefined, known && { key: known.key }, code);
  }
  // No response (fetch threw) or a body of the wrong shape (ZodError,
  // ResponseParseError): nothing the account did, so status 0.
  return fixedError('auth:unreachable', 0, endpoint, error);
}

/**
 * A failed `verifyEmail`. As for a provider, the text is fixed and chosen from the
 * status and code alone: the server's "Invalid OTP" never reaches a person.
 */
function verifyError(error: unknown): AuthError {
  const endpoint: AuthEndpoint = 'verify-email';
  if (!(error instanceof ApiError) || error.status === 429 || error.status >= 500) {
    return toAuthError(error, endpoint, 'auth:codeFailed');
  }
  const code = errorCode(error.data);
  const key = CODE_REFUSALS.get(code) ?? 'auth:codeFailed';
  return new AuthError(FIXED[key], error.status, endpoint, undefined, { key }, code);
}

export interface AuthApiOptions {
  /** apps/auth's origin, no trailing slash. */
  baseUrl: string;
  /** The `X-Ansari-Client` id (`lib/auth/client-id.ts`). */
  clientId: string;
}

export interface AuthApi {
  signIn(email: string, password: string): Promise<AuthSession>;
  /** Fails with an error that `needsCode` recognises when the address must be proven first. */
  signUp(input: RegisterInput): Promise<AuthSession>;
  /**
   * Proves the address with the code mailed to it (#483). It signs nobody in,
   * and a code works once. Its `AuthError` never carries the code typed.
   */
  verifyEmail(email: string, code: string): Promise<void>;
  /**
   * Signs in with a provider's ID token (`POST /sign-in/social`). A failure
   * is an `AuthError` carrying section 1's fixed copy.
   */
  signInWithProvider(
    provider: ProviderName,
    idToken: ProviderIdToken,
    signal?: AbortSignal,
  ): Promise<AuthSession>;
  /** `apple_linked` from `GET /api/account/me`, with the caller's own JWT. */
  appleLinked(jwt: string): Promise<AppleLinked>;
  /**
   * Disconnects the caller's own Apple identity (S10) with a fresh Apple
   * authorization code. The body is exactly `{code, client}`. Never throws.
   */
  revokeApple(jwt: string, code: string, client: 'ios' | 'web'): Promise<AppleRevokeAnswer>;
  /** A fresh apps/api JWT for a live session. */
  mintJwt(sessionToken: string, signal?: AbortSignal): Promise<string>;
  /** Ends one session. In a browser the request outlives the page that sent it. */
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

  const signIn: AuthApi['signIn'] = async (email, password) => {
    try {
      const raw = await customFetch<unknown>(url('/sign-in/email'), {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ email, password }),
      });
      return toSession(raw);
    } catch (error) {
      throw toAuthError(error, 'sign-in', 'auth:signInFailed');
    }
  };

  return {
    signIn,

    async signUp(input) {
      let verified: boolean | undefined;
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
        const answer = signUpAnswerSchema.parse(raw);
        if (answer.token !== null) return toSession(raw, input);
        verified = answer.user.emailVerified;
      } catch (error) {
        throw toAuthError(error, 'sign-up', 'auth:signUpFailed');
      }
      // No session was made (#483). Outside the `catch`, which would turn
      // either of these into "couldn't reach Ansari".
      if (verified === false) throw notVerifiedError(200, 'sign-up');
      if (verified && isGuestAddress(input.email)) return signIn(input.email, input.password);
      throw noAnswerError('sign-up');
    },

    async verifyEmail(email, code) {
      try {
        const raw = await customFetch<unknown>(url('/email-otp/verify-email'), {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ email, otp: code }),
        });
        authStatusSchema.parse(raw);
      } catch (error) {
        throw verifyError(error);
      }
    },

    async signInWithProvider(provider, idToken, signal) {
      try {
        const raw = await customFetch<unknown>(url('/sign-in/social'), {
          method: 'POST',
          headers: { ...headers(), 'content-type': 'application/json' },
          body: JSON.stringify(providerSignInBody(provider, idToken)),
          signal,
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

    async mintJwt(sessionToken, signal) {
      try {
        const raw = await customFetch<unknown>(url('/token'), {
          method: 'GET',
          headers: headers(sessionToken),
          signal,
        });
        return authTokenSchema.parse(raw).token;
      } catch (error) {
        throw toAuthError(error, 'token', 'auth:sessionEnded');
      }
    },

    async signOut(sessionToken) {
      try {
        const raw = await customFetch<unknown>(url('/sign-out'), {
          method: 'POST',
          headers: headers(sessionToken),
          body: '{}',
          keepalive: true,
        });
        signOutSchema.parse(raw);
      } catch (error) {
        throw toAuthError(error, 'sign-out', 'auth:signOutFailed');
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
          'auth:resetEmailFailed',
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
        throw toAuthError(error, 'reset-password', 'auth:resetFailed');
      }
    },
  };
}
