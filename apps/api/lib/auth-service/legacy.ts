import type { NextResponse } from 'next/server';
import { createErrorResponse } from '@/lib/error-response';
import { failureAnswer, type Failure } from '@/lib/report/answers';
import { FAILURE_TEXTS } from '@/lib/report/failure-texts';
import { PLACES } from '@/lib/report/places';
import { z } from 'zod';
import { isGuestAddress } from '@ansari/types/guest-address';
import { ACCOUNT_PATH, AuthServiceUnavailableError, authServiceFetch, type AuthServiceRequest } from './client';

/**
 * The compatibility layer's calls to apps/auth (spec 300, plan phase 8), and
 * the translation of apps/auth's answers into the legacy `/v2/users/*` wire:
 * the `detail` strings and status codes phase 1's contract fixtures freeze.
 *
 * Every call is an anonymous pass-through to apps/auth's public endpoints
 * (owner amendment 2026-10-17): no credential, no forwarded IP. apps/auth
 * therefore sees apps/api's IP on all of them, so it keys none of these paths
 * by IP; the per-client-IP limits run here, in the routes, before the call
 * (`limits.ts`). TEMPORARY, until the legacy system is replaced. Nothing here
 * imports better-auth or @ansari/auth: apps/auth is reached over HTTP only.
 */

export const LEGACY_DETAIL = {
  invalidCredentials: 'Invalid email or password',
  emailTaken: 'An account with this email already exists',
  emailNotVerified:
    'Please confirm your email address. Open the new Ansari app, log in there, and enter the code we email you.',
  invalidRefreshToken: 'Invalid or expired refresh token',
  invalidResetToken: 'Invalid or expired reset token',
  tooManyRequests: 'Too many requests. Please try again later.',
  unavailable: FAILURE_TEXTS.authUnavailable,
} as const;

/** The legacy weak-password `detail` (apps/auth sends the same, byte for byte). */
export function weakPasswordDetail(suggestions: string[]): string {
  return `Password is too weak. ${suggestions.join(' ')}`;
}


/**
 * apps/auth could not answer: fail closed, and never as a credentials error.
 * The caller says what failed (the caught error, or a named condition), and it
 * is reported at the one place every layer route shares, so an outage of
 * apps/auth is one event in a window, not one per route.
 */
export function unavailableResponse(failure: Failure): NextResponse {
  return failureAnswer(PLACES.authService, failure, { shape: 'detail', status: 503 }, LEGACY_DETAIL.unavailable);
}

export function tooManyRequestsResponse(retryAfter: string | null): NextResponse {
  return createErrorResponse(
    LEGACY_DETAIL.tooManyRequests,
    429,
    retryAfter ? { 'Retry-After': retryAfter } : undefined
  );
}

const errorBody = z.object({ code: z.string().optional(), message: z.string().optional() });

/** better-auth's `{code, message}` error body; empty when it is anything else. */
async function readError(response: Response): Promise<z.infer<typeof errorBody>> {
  const parsed = errorBody.safeParse(await response.json().catch(() => undefined));
  return parsed.success ? parsed.data : {};
}

const sessionBody = z.object({
  token: z.string().min(1),
  user: z.object({ id: z.string() }),
});

/** A sign-up that made an account and no session: only while the verification rule is on (#483). */
const noSessionBody = z.object({
  token: z.null(),
  user: z.object({ emailVerified: z.boolean() }),
});

const tokenBody = z.object({ token: z.string().min(1) });

type RateLimited = { kind: 'rate_limited'; retryAfter: string | null };

function rateLimited(response: Response): RateLimited {
  return { kind: 'rate_limited', retryAfter: response.headers.get('x-retry-after') };
}

async function parseOrUnavailable<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new AuthServiceUnavailableError(response.status);
  return parsed.data;
}

type Session = { kind: 'ok'; userId: string; sessionToken: string };

/** The account's address is not confirmed and the verification rule is on (#483): no session was made. */
type Unverified = { kind: 'unverified' };

const SIGN_IN_PATH = '/api/auth/sign-in/email';

async function readSession(response: Response): Promise<Session> {
  const session = await parseOrUnavailable(response, sessionBody);
  return { kind: 'ok', userId: session.user.id, sessionToken: session.token };
}

/**
 * A guest's first session while the verification rule is on. The service makes
 * none at a sign-up then, for anyone, but a guest's account is stored as
 * verified, so it can log in at once. The account was made a moment ago with
 * this password: a refusal here is the service's fault, never the person's.
 */
async function logGuestIn(email: string, password: string): Promise<Session> {
  const response = await authServiceFetch(SIGN_IN_PATH, { body: { email, password } });
  if (response.status !== 200) throw new AuthServiceUnavailableError(response.status);
  return readSession(response);
}

export type SignUpResult =
  | Session
  | Unverified
  | { kind: 'taken' }
  | { kind: 'weak'; detail: string }
  | { kind: 'invalid'; detail: string }
  | RateLimited;

/**
 * `POST /api/auth/sign-up/email`. apps/auth runs the legacy guard order:
 * reserved or taken (one 409) before strength (400).
 *
 * While the verification rule is on (#483) a 200 carries no token. The account
 * then has to be confirmed in the new app, unless it is a guest's. Verified and
 * not a guest's is an answer apps/auth never gives: an outage, with no log-in
 * tried, so a registration never spends a try at a real account's password.
 */
export async function signUp(
  body: {
    email: string;
    password: string;
    first_name?: string;
    last_name?: string;
    register_to_mail_list: boolean;
  },
  request: Pick<AuthServiceRequest, 'headers'> = {}
): Promise<SignUpResult> {
  const response = await authServiceFetch('/api/auth/sign-up/email', { ...request, body });
  if (response.status === 200) {
    const answer = await parseOrUnavailable(response, z.union([sessionBody, noSessionBody]));
    if (answer.token !== null) return { kind: 'ok', userId: answer.user.id, sessionToken: answer.token };
    if (!answer.user.emailVerified) return { kind: 'unverified' };
    if (isGuestAddress(body.email)) return logGuestIn(body.email, body.password);
    throw new AuthServiceUnavailableError(response.status);
  }
  if (response.status === 409) return { kind: 'taken' };
  if (response.status === 429) return rateLimited(response);
  if (response.status === 400 || response.status === 422) {
    const { code, message } = await readError(response);
    if (code === 'PASSWORD_TOO_WEAK' && message) return { kind: 'weak', detail: message };
    return { kind: 'invalid', detail: message ?? 'Invalid request' };
  }
  throw new AuthServiceUnavailableError(response.status);
}

export type SignInResult = Session | Unverified | { kind: 'invalid' } | RateLimited;

/**
 * `POST /api/auth/sign-in/email`. Any refusal is the one generic 401, except
 * the one for an address still to be confirmed, which apps/auth gives only
 * after the right password.
 */
export async function signIn(body: { email: string; password: string }): Promise<SignInResult> {
  const response = await authServiceFetch(SIGN_IN_PATH, { body });
  if (response.status === 200) return readSession(response);
  if (response.status === 429) return rateLimited(response);
  if (response.status === 403 && (await readError(response)).code === 'EMAIL_NOT_VERIFIED') {
    return { kind: 'unverified' };
  }
  if (response.status >= 400 && response.status < 500) return { kind: 'invalid' };
  throw new AuthServiceUnavailableError(response.status);
}

/**
 * `GET /api/auth/token`: a live session token (the legacy refresh_token) for a
 * fresh JWT. Null when the session is dead or the token is not a session token.
 */
export async function mintJwt(sessionToken: string): Promise<string | null> {
  const response = await authServiceFetch('/api/auth/token', { bearer: sessionToken });
  if (response.status === 200) return (await parseOrUnavailable(response, tokenBody)).token;
  // A dead session is a 401. Anything else (a 403 from the origin check, say)
  // is a fault, never read as "logged out".
  if (response.status === 401) return null;
  throw new AuthServiceUnavailableError(response.status);
}

/**
 * Every session of the bearer (legacy logout is all devices). False when
 * apps/auth refuses the token because its session has already ended (401).
 */
export async function revokeSessions(jwt: string): Promise<boolean> {
  const response = await authServiceFetch(`${ACCOUNT_PATH}/revoke-sessions`, {
    method: 'POST',
    bearer: jwt,
  });
  if (response.status === 204) return true;
  if (response.status === 401) return false;
  throw new AuthServiceUnavailableError(response.status);
}

/** `POST /api/auth/request-password-reset`: the same answer for every email. */
export async function requestPasswordReset(email: string): Promise<{ kind: 'ok' } | RateLimited> {
  const response = await authServiceFetch('/api/auth/request-password-reset', { body: { email } });
  if (response.status === 429) return rateLimited(response);
  if (response.status !== 200) throw new AuthServiceUnavailableError(response.status);
  return { kind: 'ok' };
}

export type ResetResult =
  | { kind: 'ok' }
  | { kind: 'invalid_token' }
  | { kind: 'weak'; detail: string }
  | RateLimited;

/**
 * `POST /api/auth/reset-password`. apps/auth checks the token before the
 * strength, the legacy order. better-auth's own minimum length (8) can refuse
 * a password the strength score passed; that is a weak password too.
 */
export async function resetPassword(token: string, newPassword: string): Promise<ResetResult> {
  const response = await authServiceFetch('/api/auth/reset-password', {
    body: { token, newPassword },
  });
  if (response.status === 200) return { kind: 'ok' };
  if (response.status === 429) return rateLimited(response);
  if (response.status === 400) {
    const { code, message } = await readError(response);
    if (code === 'PASSWORD_TOO_WEAK' && message) return { kind: 'weak', detail: message };
    if (code === 'PASSWORD_TOO_SHORT') {
      return { kind: 'weak', detail: weakPasswordDetail(['Use at least 8 characters']) };
    }
    return { kind: 'invalid_token' };
  }
  throw new AuthServiceUnavailableError(response.status);
}
