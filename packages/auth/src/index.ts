// Better Auth configuration — the whole auth "brain" for the Ansari monorepo.
//
// apps/auth is the runnable service that mounts it (spec 300: the only place
// that signs users in, signs them up, resets passwords or manages sessions).
// Every setting below that the cutover depends on is pinned by a test in
// tests/ that fails when the setting is removed.
import { CLIENT_HEADER, CLIENT_SRC_PARAM, parseClientId } from '@ansari/types/attribution';
import { isGuestAddress } from '@ansari/types/guest-address';
import { apiKey } from '@better-auth/api-key';
import { expo } from '@better-auth/expo';
import { APIError, BASE_ERROR_CODES, betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createAuthMiddleware, formCsrfMiddleware } from 'better-auth/api';
import { admin, bearer, jwt } from 'better-auth/plugins';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { z } from 'zod';

import { createDb, type Db } from './db';
import { resendMailer, type Mailer } from './email';
import { getEnv, type AuthEnv } from './env';
import { JWT_LIFETIME_SECONDS, SESSION_LIFETIME_SECONDS, SESSION_UPDATE_AGE_SECONDS } from './lifetimes';
import { DEFAULT_RULE, LONGEST_WINDOW, ROUTER_RULES } from './limits';
import { logBetterAuth, redactError } from './logger';
import { deriveName } from './name';
import { subscribeToNewsletter } from './newsletter';
import {
  checkPasswordStrength,
  hashPassword,
  verifyPassword,
  weakPasswordMessage,
} from './password';
import { isReservedAddress, normalizeEmail } from './reserved';
import { createResetPasswordSender } from './reset-email';
import * as schema from './schema';
import { resolveSocialConfig } from './social/config';
import { socialProviders, type SocialDeps, type SocialSetup } from './social/providers';
import { invalidSocialRequest, isSocialSignInBody } from './social/shape';
import { deleteSessions, markEmailVerified } from './users';
import {
  createCodeRequest,
  EMAIL_CODE_PATHS,
  emailCodeOptions,
  endSessionsBeforeMark,
  INVALID_OTP,
  OTP_EXPIRED,
  TOO_MANY_ATTEMPTS,
  VERIFY_EMAIL_PATH,
  type CodeRequestDeps,
} from './verification';

export * as accountMetadata from './account-metadata';
export * as emailVerification from './email-verification';
export * as schema from './schema';
export { createDb, hasAuthUniqueConstraint, pingDatabase, type Db } from './db';
export { getEnv, resetEnvCache, type AuthEnv } from './env';
export { guestAddressSql } from './guest';
export { logBetterAuth, redactError, redactLogArgs } from './logger';
export * as limits from './limits';
export { clearWindow, consumeWindow, keysSeenSince, peekWindow, touchKey, type WindowState } from './rate-limit-store';
export {
  isNoreplyAddress,
  isReservedAddress,
  isSystemAddress,
  normalizeEmail,
  NOREPLY_EMAIL_DOMAIN,
  serviceAddress,
  SYSTEM_EMAIL_DOMAIN,
  whatsappAddress,
} from './reserved';
export * as users from './users';
export * as serviceUsers from './service-users';
export { resolveSocialConfig, type SocialConfig } from './social/config';
export type { SocialDeps } from './social/providers';
export { APPLE_JWKS_URL, JwksCache, type KeyCacheDeps } from './social/jwks-cache';
export { verifyAppleTokenResponse, type VerifiedClaims } from './social/verify';
export {
  INVALID_SOCIAL_REQUEST,
  isSocialSignInBody,
  NONCE_MAX_LENGTH,
  NONCE_MIN_LENGTH,
  NAME_PART_MAX_LENGTH,
} from './social/shape';
export * as whatsapp from './whatsapp';
export * from './lifetimes';
export {
  resetEmailHtml,
  resetLink,
  RESET_EMAIL_FROM,
  RESET_EMAIL_SUBJECT,
} from './reset-email';
export type { EmailMessage, Mailer } from './email';
export { CODE_EMAIL_FROM, CODE_EMAIL_SUBJECT } from './code-email';
export {
  CODE_ATTEMPTS,
  CODE_LENGTH,
  CODE_LIFETIME_SECONDS,
  EMAIL_CODE_ENDPOINT_COUNT,
  EMAIL_CODE_PATHS,
  findCode,
  hashCode,
  VERIFY_EMAIL_PATH,
} from './verification';
export {
  CLIENT_HEADER,
  isApiClientId,
  isMcpClientId,
  API_CLIENT_ID_RESERVED,
  MCP_CLIENT_ID_PATTERN,
} from '@ansari/types/attribution';
export { GUEST_ADDRESS_PATTERN, isGuestAddress } from '@ansari/types/guest-address';
export { ENVIRONMENTS, environmentIssue, type Environment } from '@ansari/types/environment';

/** Same bounds as the legacy register schema, and better-auth's own defaults. */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

/** The JWT access-token lifetime: the revocation window (spec 300, item 11). */
export const JWT_EXPIRATION = `${JWT_LIFETIME_SECONDS / 60}m`;

/** The one response for a taken OR reserved address, so sign-up is no oracle. */
export const EMAIL_TAKEN_MESSAGE = 'An account with this email already exists';

/** The legacy reset failure, for a missing, unknown, expired or used token. */
export const INVALID_RESET_TOKEN_MESSAGE = 'Invalid or expired reset token';

/**
 * better-auth's own 429, for apps/auth's limiters. Built here so the error is
 * an instance of the better-auth copy that runs the router (apps/auth resolves
 * a second copy, whose APIError the router would not recognize).
 */
export function tooManyRequests(retryAfterSeconds: number): APIError {
  return new APIError(
    'TOO_MANY_REQUESTS',
    { message: 'Too many requests. Please try again later.' },
    { 'X-Retry-After': String(retryAfterSeconds) }
  );
}

/** The plugin's 403 for a code with too many wrong tries, for apps/auth's bound on an address's tries (#483). Built here as `tooManyRequests` is. */
export function tooManyAttempts(): APIError {
  return APIError.from('FORBIDDEN', TOO_MANY_ATTEMPTS);
}

/** The plugin's 400 for a wrong code, and for none on record: for a try that apps/auth answers itself (#483). */
export function invalidCode(): APIError {
  return APIError.from('BAD_REQUEST', INVALID_OTP);
}

/** The plugin's 400 for a code past its time, likewise. */
export function expiredCode(): APIError {
  return APIError.from('BAD_REQUEST', OTP_EXPIRED);
}

/**
 * True when an endpoint's result (`ctx.context.returned` in an after hook) is
 * an error response. Duck-typed on `statusCode`, so it holds for better-call's
 * base APIError as well as better-auth's subclass.
 */
export function isAuthError(value: unknown): boolean {
  if (!(value instanceof Error) || !('statusCode' in value)) return false;
  const status = (value as { statusCode: unknown }).statusCode;
  return typeof status === 'number' && status >= 400;
}

/**
 * True when that result is the refusal of a right password for an address that
 * is not proven (#483): nothing failed that a guesser would make fail.
 */
export function isUnverifiedRefusal(value: unknown): boolean {
  if (!isAuthError(value)) return false;
  return (value as { body?: { code?: unknown } }).body?.code === BASE_ERROR_CODES.EMAIL_NOT_VERIFIED.code;
}

function emailTaken(): APIError {
  return new APIError('CONFLICT', { message: EMAIL_TAKEN_MESSAGE, code: 'USER_ALREADY_EXISTS' });
}

function weakPassword(suggestions: string[]): APIError {
  return new APIError('BAD_REQUEST', {
    message: weakPasswordMessage(suggestions),
    code: 'PASSWORD_TOO_WEAK',
  });
}

type Body = Record<string, unknown>;

function asBody(body: unknown): Body {
  return body && typeof body === 'object' ? (body as Body) : {};
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * The client id a sign-up came through, from `X-Ansari-Client` (or `?src=`),
 * by the parser apps/api shares. NULL when neither was sent.
 */
function registeredVia(headers: Headers | undefined, url: string | undefined): string | null {
  const srcParam = url ? new URL(url).searchParams.get(CLIENT_SRC_PARAM) : null;
  return parseClientId(headers?.get(CLIENT_HEADER) ?? null, srcParam).clientId;
}

/** The context better-auth hands a `hooks.before` / `hooks.after` middleware. */
export type AuthHookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * apps/auth's perimeter hooks (its per-email and reset limiters). `before` runs
 * first in `hooks.before`, ahead of every guard here but the verify route's
 * origin and address checks, so a limit counts every request; it may throw an
 * APIError.
 * `after` runs first in `hooks.after`.
 */
export type AuthExtensions = {
  before?: (ctx: AuthHookContext) => Promise<void>;
  after?: (ctx: AuthHookContext) => Promise<void>;
  /** Delivers the reset and code emails. Defaults to Resend with RESEND_API_KEY. */
  mailer?: Mailer;
  /** The providers' key fetch, clock and role-line writer; the real ones by default. */
  social?: SocialDeps;
  /**
   * Where a failure behind an answer that stands is told (#483): apps/auth's
   * 5xx reporter. One log line, `{name, code}` only, by default.
   */
  report?: (where: string, err: unknown) => void;
  /** Whether a one-time code may be issued for an address now (#483). Always, by default. */
  mayIssueCode?: CodeRequestDeps['mayIssueCode'];
  /** Runs last after a completed password reset (#483). A throw goes to `report`. */
  afterPasswordReset?: (user: { id: string; email: string }) => Promise<void>;
};

function logFailure(where: string, err: unknown): void {
  console.error(`${where} failed:`, err instanceof Error ? redactError(err) : { name: 'unknown' });
}

/**
 * After better-auth has written the new password (#483). The emailed link proved
 * the address, so it is marked, whether or not verification is required. The
 * sessions are ended a second time: better-auth ends them before it writes the
 * password (better-auth 1.7.29 utils/password.mjs:31-52), so the old one could
 * still sign in between the two.
 *
 * The reset has happened by now, so a step that fails is reported and never
 * answered, and the next one still runs.
 */
function passwordResetSteps(
  db: Db,
  { report = logFailure, afterPasswordReset }: AuthExtensions
): (data: { user: { id: string; email: string } }) => Promise<void> {
  return async ({ user }) => {
    const steps: [where: string, run: () => Promise<unknown> | undefined][] = [
      ['password-reset-mark', () => markEmailVerified(db, user.id)],
      ['password-reset-sessions', () => deleteSessions(db, user.id)],
      ['password-reset-after', () => afterPasswordReset?.(user)],
    ];
    for (const [where, run] of steps) {
      try {
        await run();
      } catch (err) {
        report(where, err);
      }
    }
  };
}

/** The ID-token providers (#466). Only these rows are stripped of provider tokens (S5). */
export const SOCIAL_PROVIDER_IDS: readonly string[] = ['google', 'apple'];

/**
 * S5: an account row for Google or Apple is written with no provider token.
 * better-auth would store the verified ID token and whatever access or
 * refresh token the request carried (better-auth 1.7.29
 * oauth2/link-account.mjs:305-314). Every other row, a `credential` row with
 * its password above all, passes through untouched.
 */
export function stripProviderTokens<T extends { providerId?: string }>(account: T): T {
  if (!account.providerId || !SOCIAL_PROVIDER_IDS.includes(account.providerId)) return account;
  return {
    ...account,
    accessToken: null,
    refreshToken: null,
    idToken: null,
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    scope: null,
  };
}

/**
 * Router paths that never answer: the whole admin plugin surface, the
 * api-key plugin's routes (spec 329), the two profile-changing routes, and
 * change-password (spec 300). The admin plugin stays only for its `role` and
 * ban columns. No client changes a password while
 * signed in, and Better Auth's route would skip the strength guard and keep
 * the other sessions alive; a future feature must add both. better-auth
 * matches `disabledPaths` exactly, so apps/auth also blocks every variant of
 * these paths before its handler.
 */
export const ADMIN_PATHS: readonly string[] = Object.values(admin().endpoints).map(
  (endpoint) => endpoint.path
);

/**
 * The api-key plugin's options (spec 329). Keys are created and verified only
 * in process (apps/auth's operator script and its exchange route); its HTTP
 * surface is blocked below. A key is never a session (`enableSessionForAPIKeys`
 * stays false), the first characters of a key are not stored, and metadata
 * carries the partner's client id.
 */
export const API_KEY_OPTIONS = {
  enableMetadata: true,
  enableSessionForAPIKeys: false,
  startingCharactersConfig: { shouldStore: false },
  rateLimit: { enabled: true },
} as const;

/**
 * The api-key plugin's routed endpoints. Two of its seven endpoints
 * (`verifyApiKey`, `deleteAllExpiredApiKeys`) are server-only and have no
 * path, so they are filtered out rather than mapped to `undefined`.
 */
export const API_KEY_ENDPOINT_COUNT = Object.keys(apiKey(API_KEY_OPTIONS).endpoints).length;
export const API_KEY_PATHS: readonly string[] = Object.values(apiKey(API_KEY_OPTIONS).endpoints)
  .map((endpoint) => (endpoint as { path?: string }).path)
  .filter((path): path is string => typeof path === 'string');

/**
 * Every routed Better Auth path is in exactly one of three sets (#467):
 * used, kept with no client, or refused. `tests/config/routes.test.ts` fails on
 * a routed path in none of them, so a better-auth bump that adds a route must
 * classify it. The one-time-code plugin's verify route moves between two of
 * them: used while verification is required, refused otherwise (#483).
 *
 * Used: the routes an Ansari client calls over HTTP. apps/frontend calls them
 * through `lib/auth/api.ts`; apps/api's `/v2/users` layer calls the first five
 * (`lib/auth-service/legacy.ts`) and reads `/jwks` to verify JWTs
 * (`lib/auth/verify-jwt.ts`). The released mobile app reaches apps/auth only
 * through that layer.
 */
export const USED_AUTH_PATHS: readonly string[] = [
  '/sign-in/email',
  '/sign-up/email',
  '/token',
  '/request-password-reset',
  '/reset-password',
  '/sign-out',
  '/jwks',
  // Google and Apple, ID-token mode only (#466): S2 refuses a request without
  // `idToken`, so the browser code flow never starts.
  '/sign-in/social',
];

/**
 * Routed, called by no Ansari client, and kept for now, each with its reason.
 */
export const KEPT_AUTH_PATHS: Readonly<Record<string, string>> = {
  '/get-session':
    "the test suites' session probe (token exposure, session slide, the default rate-limit rule, a key is never a session); refusing it means re-pointing those probes first",
};

/**
 * Routed endpoints no Ansari client has ever called (#467), refused by exact
 * path. Social sign-in (#466) opens only `/sign-in/social`, in ID-token mode;
 * `/callback/:id` and `/error` stay refused, because the browser code flow
 * they complete is never started.
 */
export const UNUSED_AUTH_PATHS: readonly string[] = [
  '/account-info',
  '/delete-user',
  '/delete-user/callback',
  '/error',
  '/expo-authorization-proxy',
  '/get-access-token',
  '/link-social',
  '/list-accounts',
  '/list-sessions',
  '/ok',
  '/refresh-token',
  '/revoke-other-sessions',
  '/revoke-session',
  '/revoke-sessions',
  '/send-verification-email',
  '/unlink-account',
  '/update-session',
  '/verify-email',
  '/verify-password',
];

/**
 * Parametric routes no Ansari client calls. `disabledPaths` matches a concrete
 * path exactly, so it can never match `/callback/google`; apps/auth refuses
 * every path under each one's prefix (`UNUSED_AUTH_ROUTE_PREFIXES`) instead.
 * The bare `POST /reset-password` is used and stays open.
 */
export const UNUSED_PARAMETRIC_AUTH_PATHS: readonly string[] = ['/callback/:id', '/reset-password/:token'];
export const UNUSED_AUTH_ROUTE_PREFIXES: readonly string[] = UNUSED_PARAMETRIC_AUTH_PATHS.map((path) =>
  path.slice(0, path.indexOf(':'))
);

/**
 * The refused paths without a parameter, for createAuth()'s `disabledPaths` and
 * apps/auth's middleware alike. The one-time-code plugin's are all refused
 * (#483) but the verify route, which opens only while verification is required.
 */
export function blockedAuthPaths(emailVerificationRequired: boolean): readonly string[] {
  return [
    ...ADMIN_PATHS,
    ...API_KEY_PATHS,
    '/change-email',
    '/update-user',
    '/change-password',
    ...UNUSED_AUTH_PATHS,
    ...EMAIL_CODE_PATHS.filter((path) => !(emailVerificationRequired && path === VERIFY_EMAIL_PATH)),
  ];
}

/**
 * better-auth prunes `rate_limit` rows older than the longest window it knows
 * of. apps/auth's own rows live in the same table with longer windows (the
 * per-email reset cap is an hour), so this rule, which matches no path, makes
 * the pruner keep every row for the longest window in limits.ts.
 */
const rateLimitRetention = {
  id: 'ansari-rate-limit-retention' as const,
  rateLimit: [{ pathMatcher: () => false, window: LONGEST_WINDOW, max: 1 }],
};

/**
 * Development-only origins: `exp://` is Expo Go, `http://localhost:8081` is
 * Metro's web/dev server. Neither is a production client, and a production
 * service (NODE_ENV=production, staging included) never trusts them.
 */
export const DEV_TRUSTED_ORIGINS = ['exp://', 'http://localhost:8081'] as const;

/** The origins Better Auth trusts for this environment. */
export function trustedOriginsFor(
  env: Pick<AuthEnv, 'CORS_ORIGIN' | 'AUTH_LAYER_ORIGIN' | 'NODE_ENV'>
): string[] {
  return [
    ...env.CORS_ORIGIN,
    env.AUTH_LAYER_ORIGIN,
    'ansarichat://',
    ...(env.NODE_ENV === 'production' ? [] : DEV_TRUSTED_ORIGINS),
  ];
}

/**
 * Build a configured Better Auth instance.
 *
 * @param db - optional Drizzle client. Defaults to the package's own
 *   node-postgres client. Injectable so tests can pass a throwaway database.
 * @param extensions - apps/auth's perimeter hooks; none in library tests.
 */
export function createAuth(db: Db = createDb(), extensions: AuthExtensions = {}) {
  const env: AuthEnv = getEnv();

  // A browser SILENTLY DISCARDS a `Secure` cookie sent over plain HTTP, so
  // hardcoding secure:true breaks local web login (http://localhost:8081) with
  // no visible error. Tie cookie security to the actual transport: Secure iff
  // the service is served over HTTPS (its baseURL is https).
  const secureCookies = env.BETTER_AUTH_URL.startsWith('https://');

  // Google and Apple, each only when its ids are set (#466). A half-configured
  // provider is left out, with one warning naming the missing variable.
  const social = resolveSocialConfig(env);
  for (const warning of social.warnings) console.warn(`[social] ${warning}`);
  const socialSetup = socialProviders(social, extensions.social);

  const verificationRequired = env.EMAIL_VERIFICATION_REQUIRED;
  const mailer = extensions.mailer ?? resendMailer(env.RESEND_API_KEY);
  // Typed here, because the instance it calls is built from options that refer
  // to it. In process, past `disabledPaths`: over HTTP the same route is refused.
  const issueCode: CodeRequestDeps['issue'] = (email) =>
    auth.api.sendVerificationOTP({ body: { email, type: 'email-verification' } });

  const auth = betterAuth({
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema,
    }),
    // CORS_ORIGIN is the web origins; the rest are the Expo app's origins. The
    // custom scheme MUST match apps/frontend/app.json (`"scheme": "ansarichat"`,
    // the legacy store app's scheme, kept by its successor — #262)
    // — a native request carries `expo-origin: ansarichat://…`, and a mismatch
    // fails origin validation in production. AUTH_LAYER_ORIGIN is apps/api's,
    // for its server-side layer calls; it is not a CORS origin. The dev origins
    // (Expo Go, Metro web) are trusted outside production only.
    trustedOrigins: trustedOriginsFor(env),
    disabledPaths: [...blockedAuthPaths(verificationRequired)],
    // The user model is `auth.users` (schema.ts). Ids are UUIDs, generated by
    // the database default, so a migrated user keeps the UUID their app data
    // already references.
    user: {
      modelName: 'users',
      additionalFields: {
        first_name: { type: 'string', required: false, fieldName: 'firstName' },
        last_name: { type: 'string', required: false, fieldName: 'lastName' },
        // Set by the server from X-Ansari-Client, never by the client.
        registered_via: {
          type: 'string',
          required: false,
          input: false,
          fieldName: 'registeredVia',
        },
      },
      // The profile copy in the app database cannot follow an email change
      // until a sync design exists (spec 300 follow-up), so it is off.
      changeEmail: { enabled: false },
      // Deletion goes through apps/auth's account endpoint, never this route.
      deleteUser: { enabled: false },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      // Permanent bcrypt + scrypt dual verify (password.ts).
      password: { hash: hashPassword, verify: verifyPassword },
      // A reset kills every session, so no new JWT can be minted from one.
      revokeSessionsOnPasswordReset: true,
      // The emailed link has the legacy shape (reset-email.ts), not
      // better-auth's own `/reset-password/:token` callback URL.
      sendResetPassword: createResetPasswordSender(env.FRONTEND_URL, mailer),
      onPasswordReset: passwordResetSteps(db, extensions),
      // #483: no session for an unverified account, at a sign-up or a sign-in.
      // Off, a new user signs in at once, and no sign-in reads `email_verified`.
      requireEmailVerification: verificationRequired,
    },
    // #483: a code is mailed at a sign-up, and at a sign-in with the right
    // password to an unverified account. While the rule is off there is no
    // sender at all, so nothing can be sent.
    emailVerification: {
      sendOnSignUp: verificationRequired,
      sendOnSignIn: verificationRequired,
      sendVerificationEmail: verificationRequired
        ? createCodeRequest({ issue: issueCode, mayIssueCode: extensions.mayIssueCode })
        : undefined,
      beforeEmailVerification: endSessionsBeforeMark(db),
      // A verified address signs nobody in: a session still needs the
      // password, so a code alone opens nothing.
      autoSignInAfterVerification: false,
    },
    // Ansari's verifier and profile step for each configured provider
    // (social/providers.ts). `disableImplicitSignUp` stays default: a new
    // identity with a new email creates an account.
    socialProviders: socialSetup.providers,
    account: {
      // A provider identity is never joined to an existing account at sign-in
      // (#466, D1 option A): an email match with no account row for this
      // (provider, sub) is refused before any write (better-auth 1.7.29
      // oauth2/link-account.mjs:169-177), whatever either side's
      // email_verified says. The mark is not proof enough to join on: whoever
      // registered a stranger's address may have got hold of one code (#483).
      accountLinking: { disableImplicitLinking: true },
      // A returning sign-in writes nothing to the account row (S5;
      // link-account.mjs:244-262).
      updateAccountOnSignIn: false,
      // Ours, not better-auth's (account-metadata.ts, #637): never taken from
      // input, and `returned: false` keeps it out of every account answer.
      // better-auth 1.7.29 honours this option but does not document it, so
      // tests/account-metadata.test.ts pins it.
      additionalFields: {
        metadata: { type: 'json', required: false, input: false, returned: false },
      },
    },
    // 30 days, slid forward at most once a day by any session use, including
    // the session → JWT exchange at /token. Better Auth's defaults are 7d / 1d.
    session: { expiresIn: SESSION_LIFETIME_SECONDS, updateAge: SESSION_UPDATE_AGE_SECONDS },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    // Every Error argument is reduced to {name, code} (logger.ts): a driver
    // error must never reach a log line, and better-auth logs caught errors
    // as they are (spec 329).
    logger: { log: logBetterAuth },
    // An error that is not an APIError leaves auth.handler instead of being
    // logged here (better-auth `api/index.mjs` onError logs a message that
    // names a column or table as it is) and printed raw by better-call
    // (`router.mjs`, `# SERVER_ERROR`). APIErrors and redirects still become
    // their answers. apps/auth's `authHandler` (#470) catches what leaves,
    // logs `{name, code}`, reports it and answers the same empty 500.
    onAPIError: { throw: true },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: DEFAULT_RULE.window,
      max: DEFAULT_RULE.max,
      customRules: { ...ROUTER_RULES },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // First, so that neither a refused origin nor a malformed address is
        // counted as a try (#483).
        if (ctx.path === VERIFY_EMAIL_PATH) {
          await checkOriginAsSignIn(ctx);
          verifyEmailGuard(asBody(ctx.body));
        }
        await extensions.before?.(ctx);
        if (ctx.path === '/sign-up/email') return signUpGuard(ctx.body, ctx.context);
        if (ctx.path === '/sign-in/social') return socialSignInGuard(ctx, socialSetup.keysAvailable);
        if (ctx.path === '/reset-password') {
          return resetGuard(asBody(ctx.body), ctx.query, ctx.context);
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        await extensions.after?.(ctx);
        if (ctx.path !== '/sign-up/email') return;
        if (asBody(ctx.body).register_to_mail_list !== true) return;
        const user = ctx.context.newSession?.user as
          | { email: string; first_name?: string | null; last_name?: string | null }
          | undefined;
        if (!user) return;
        // Fire-and-forget: a failed subscribe never fails a sign-up. Nothing
        // here logs the email.
        void subscribeToNewsletter(
          env.MARKETMAKER_URL,
          user.email,
          user.first_name ?? null,
          user.last_name ?? null
        )
          .then((result) => {
            if (!result.success) console.error('Newsletter subscription failed:', result.error);
          })
          .catch((err: unknown) => {
            console.error(
              'Newsletter subscription unexpected error:',
              err instanceof Error ? err.name : 'unknown'
            );
          });
      }),
    },
    databaseHooks: {
      account: {
        create: {
          before: async (account) => ({ data: stripProviderTokens(account) }),
        },
      },
      user: {
        create: {
          before: async (user, ctx) => {
            // Defence in depth behind signUpGuard: no path may ever create a
            // reserved address in the auth database.
            if (isReservedAddress(user.email)) throw emailTaken();
            const extra = user as typeof user & { first_name?: string | null; last_name?: string | null };
            return {
              data: {
                ...user,
                // Nobody reads mail at a guest address, so a guest is never
                // asked to prove one (#483). The mark proves nothing there.
                emailVerified: isGuestAddress(user.email) || user.emailVerified,
                name: user.name?.trim() ? user.name : deriveName(extra.first_name, extra.last_name, user.email),
                registered_via: registeredVia(ctx?.headers ?? ctx?.request?.headers, ctx?.request?.url),
              },
            };
          },
        },
      },
    },
    advanced: {
      database: {
        generateId: 'uuid',
      },
      // The client IP is X-Real-IP alone (spec 300, Client IP): Railway's edge
      // overwrites it. X-Forwarded-For is never read, and trustedProxies stays
      // unset, because Railway publishes no stable proxy ranges.
      ipAddress: { ipAddressHeaders: ['x-real-ip'] },
      // Explicit, so NODE_ENV=test runs the same origin check as production
      // (better-auth skips it under test when this is unset, #266).
      disableOriginCheck: false,
      defaultCookieAttributes: {
        // sameSite:'none' lets the session cookie ride cross-origin requests
        // from the Expo app / a web client on a different origin. But the cookie
        // spec REQUIRES Secure alongside SameSite=None, and Secure needs HTTPS —
        // so over plain HTTP (local dev) we must drop to 'lax' + non-Secure or
        // the browser discards the cookie. Both attributes track the transport
        // together via `secureCookies`.
        sameSite: secureCookies ? 'none' : 'lax',
        secure: secureCookies,
        httpOnly: true,
      },
    },
    plugins: [
      expo(),
      // `requireSignature` stays UNSET: the compatibility layer holds the raw
      // session token (the legacy refresh_token), and better-auth 1.7.29 accepts
      // an unsigned bearer only then (dist/plugins/bearer/index.mjs:34-37).
      bearer(),
      jwt({
        jwks: { keyPairConfig: { alg: 'EdDSA' } },
        jwt: {
          issuer: env.AUTH_JWT_ISSUER,
          audience: env.AUTH_JWT_AUDIENCE,
          expirationTime: JWT_EXPIRATION,
          // The default payload is the whole user object (email, names). Only
          // the subject and the session id go into a token.
          definePayload: ({ user, session }) => ({ sub: user.id, sid: session.id }),
        },
      }),
      // Kept for its `role` and ban columns; its HTTP surface is blocked in
      // apps/auth (spec 300).
      admin(),
      // Service keys (spec 329); HTTP surface blocked, see API_KEY_PATHS.
      apiKey(API_KEY_OPTIONS),
      // One-time codes (#483); only its verify route is ever open, see blockedAuthPaths.
      emailOTP(emailCodeOptions(env.BETTER_AUTH_SECRET, mailer)),
      rateLimitRetention,
    ],
  });
  return auth;
}

type HookContext = {
  internalAdapter: {
    findUserByEmail: (email: string) => Promise<unknown>;
    findVerificationValue: (
      identifier: string
    ) => Promise<{ expiresAt: Date } | null | undefined>;
  };
};

/**
 * `/sign-up/email`, in the legacy register order (no oracle):
 *   validation → reserved or taken (one identical 409) → strength → create.
 * The email and length checks run here, so validation stays first whether or
 * not better-auth's own body validation would have run before this hook. The
 * name is derived when the client sent none.
 */
async function signUpGuard(rawBody: unknown, context: HookContext) {
  const body = asBody(rawBody);
  const email = str(body.email);
  const password = str(body.password);

  if (!email || !z.email().safeParse(email).success) {
    throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.INVALID_EMAIL);
  }
  if (password === undefined) throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.INVALID_PASSWORD);
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.PASSWORD_TOO_SHORT);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.PASSWORD_TOO_LONG);
  }

  if (isReservedAddress(email)) throw emailTaken();
  if (await context.internalAdapter.findUserByEmail(normalizeEmail(email))) throw emailTaken();

  const strength = checkPasswordStrength(password);
  if (!strength.valid) throw weakPassword(strength.suggestions);

  const name = str(body.name);
  if (name?.trim()) return;
  return {
    context: {
      body: { ...body, name: deriveName(str(body.first_name), str(body.last_name), email) },
    },
  };
}

/**
 * `/email-otp/verify-email` (#483): the plugin's own check of the address
 * (better-auth 1.7.29 dist/plugins/email-otp/routes.mjs:286-287), made here as
 * well because its handler runs after the count of tries. An address or a code
 * that is no string is left to the plugin's body check, and is not counted
 * either (apps/auth `limits/code-limiter.ts`).
 */
function verifyEmailGuard(body: Body): void {
  const email = str(body.email);
  if (email !== undefined && !z.email().safeParse(email.toLowerCase()).success) {
    throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.INVALID_EMAIL);
  }
}

/**
 * `/reset-password`, in the legacy order (reset_password/route.ts): the token
 * is looked up first — missing, unknown or expired is the one 400 — and only
 * then is the new password's strength checked. better-auth then consumes the
 * token atomically, so a token raced by two requests still drives one change.
 */
async function resetGuard(body: Body, query: unknown, context: HookContext) {
  const token = str(body.token) || str(asBody(query).token);
  if (!token) throw invalidResetToken();
  const verification = await context.internalAdapter.findVerificationValue(
    `reset-password:${token}`
  );
  if (!verification || verification.expiresAt < new Date()) throw invalidResetToken();

  const newPassword = str(body.newPassword);
  if (newPassword === undefined) return;
  const strength = checkPasswordStrength(newPassword);
  if (!strength.valid) throw weakPassword(strength.suggestions);
}

/**
 * The origin rule of email sign-in, for a route better-auth gives none: its own
 * `formCsrfMiddleware`, called as it is, so a change to the rule reaches every
 * such route together. better-auth 1.7.29 applies it to `/sign-in/email`
 * (`use: [formCsrfMiddleware]`, dist/api/routes/sign-in.mjs:246), but neither to
 * `/sign-in/social` (no `use`, :118-149) nor to `/email-otp/verify-email`
 * (dist/plugins/email-otp/routes.mjs:255-285), where any web page could
 * otherwise spend a stranger's tries from its visitors' browsers.
 */
async function checkOriginAsSignIn(ctx: AuthHookContext): Promise<void> {
  await formCsrfMiddleware(ctx as Parameters<typeof formCsrfMiddleware>[0]);
}

/**
 * `/sign-in/social` (#466), in this order, nothing outbound before the last:
 *
 * 1. S2's shape (400, the one fixed body).
 * 2. S8, the origin rule of email sign-in (`checkOriginAsSignIn`). Its 403 is
 *    a refusal; apps/auth counts it on the final answer.
 * 3. Whether the named provider's signing keys can be had, only for a
 *    well-formed request from an admitted origin, so neither a malformed nor a
 *    refused request causes an outbound fetch; it reads nothing of the token. No keys
 * is an outage, not a refusal: 503, which apps/auth answers with its fixed
 * body and does not count. It must be thrown here: a throw from the verifier
 * is swallowed into a 401 (@better-auth/core 1.7.29
 * dist/oauth2/verify-id-token.mjs:88-98, api/routes/sign-in.mjs:161-163),
 * while a before-hook APIError keeps its own status (better-auth 1.7.29
 * dist/api/dispatch.mjs:106-108, outside the endpoint's catch at :255).
 */
async function socialSignInGuard(ctx: AuthHookContext, keysAvailable: SocialSetup['keysAvailable']) {
  const body: unknown = ctx.body;
  if (!isSocialSignInBody(body)) throw invalidSocialRequest();
  await checkOriginAsSignIn(ctx);
  if ((await keysAvailable(body.provider)) === false) {
    throw new APIError('SERVICE_UNAVAILABLE', { message: 'Sign-in is unavailable', code: 'SERVICE_UNAVAILABLE' });
  }
}

function invalidResetToken(): APIError {
  return new APIError('BAD_REQUEST', {
    message: INVALID_RESET_TOKEN_MESSAGE,
    code: 'INVALID_TOKEN',
  });
}

export type Auth = ReturnType<typeof createAuth>;
