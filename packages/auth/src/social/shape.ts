// S2 (#466): the body allow-list for POST /sign-in/social, run in
// `hooks.before`, which sees the router-parsed body with every key before
// better-call's schema strips unknown ones (better-auth 1.7.29
// dist/api/dispatch.mjs:231 runs the hooks before the endpoint validates).
// The accepted input is exactly what the app sends (S9):
//
//   { provider: 'google' | 'apple',
//     idToken: { token: string, nonce: string (32..128),
//                user?: { name?: { firstName?: string (<= 100), lastName?: string (<= 100) } } } }
//
// Anything else is the one fixed 400, before any verification or outbound
// request. In particular no `idToken` (which would start the browser code
// flow), and no `accessToken`, `refreshToken`, `expiresAt` (which the route
// would store unverified), `user.email`, `callbackURL`, `requestSignUp`,
// `scopes` or `additionalData`. The media type and the query string are
// checked by apps/auth before better-auth, on headers and URL only.
import { APIError } from 'better-auth';

export const SOCIAL_PROVIDERS = ['google', 'apple'] as const;
export const NONCE_MIN_LENGTH = 32;
export const NONCE_MAX_LENGTH = 128;
export const NAME_PART_MAX_LENGTH = 100;

/** The one answer for every refused shape: the same status and body, whatever was wrong. */
export const INVALID_SOCIAL_REQUEST = { message: 'Invalid sign-in request', code: 'INVALID_SOCIAL_REQUEST' } as const;

export function invalidSocialRequest(): APIError {
  return new APIError('BAD_REQUEST', { ...INVALID_SOCIAL_REQUEST });
}

type Plain = Record<string, unknown>;

const isPlain = (value: unknown): value is Plain =>
  !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

const onlyKeys = (value: Plain, allowed: readonly string[]) => Object.keys(value).every((k) => allowed.includes(k));

const namePart = (value: unknown) => value === undefined || (typeof value === 'string' && value.length <= NAME_PART_MAX_LENGTH);

/** True when the body is exactly the shape the app sends. */
export function isSocialSignInBody(body: unknown): body is { provider: (typeof SOCIAL_PROVIDERS)[number]; idToken: Plain } {
  if (!isPlain(body) || !onlyKeys(body, ['provider', 'idToken'])) return false;
  if (!SOCIAL_PROVIDERS.includes(body.provider as (typeof SOCIAL_PROVIDERS)[number])) return false;
  const idToken = body.idToken;
  if (!isPlain(idToken) || !onlyKeys(idToken, ['token', 'nonce', 'user'])) return false;
  if (typeof idToken.token !== 'string' || idToken.token.length === 0) return false;
  const nonce = idToken.nonce;
  if (typeof nonce !== 'string' || nonce.length < NONCE_MIN_LENGTH || nonce.length > NONCE_MAX_LENGTH) return false;
  if (idToken.user === undefined) return true;
  const user = idToken.user;
  if (!isPlain(user) || !onlyKeys(user, ['name'])) return false;
  if (user.name === undefined) return true;
  const name = user.name;
  return isPlain(name) && onlyKeys(name, ['firstName', 'lastName']) && namePart(name.firstName) && namePart(name.lastName);
}
