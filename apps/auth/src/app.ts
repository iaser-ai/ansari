// The Express app apps/auth serves (plan P-1, owner amendment 2026-10-17),
// built without listening so tests can drive it. One listener, behind the
// public domain; there is no internal listener and no shared credential.
//
//   /api/auth/*     Better Auth's router (its JWKS at /api/auth/jwks included)
//   /api/account/*  the account endpoints, bound to the caller's own JWT
//   /api/whatsapp/session  the WhatsApp token exchange, bound to a service key
//   /api/service/verify-key  the key verify route (#314, #441), for apps/api
//   /health and the diag route
//
// Every 5xx it answers is logged and reported to one floored reporter (#470, server-errors.ts).
import { createAuth, getEnv, type Auth, type Db, type Environment, type Mailer, type SocialDeps } from '@ansari/auth';
import { toNodeHandler } from 'better-auth/node';
import express, { type Express, type Request, type Response } from 'express';

import type { CodeVolumeAlert, FailedSignInAlert, ListWalkAlert } from './alerts';
import { createCodeLimiter } from './limits/code-limiter';
import { createPerimeterHooks } from './limits/email-limiter';
import { blockedPaths } from './middleware/blocked-paths';
import { requireClientIp } from './middleware/client-ip';
import { corsFor, mergeExposedHeaders } from './middleware/cors';
import { resolveAppleRevocation } from './apple/revocation-config';
import { ACCOUNT_PATH, accountRouter, accountSpellings, type AccountRouterOptions } from './routes/account';
import { clientIpDiag, DIAG_PATH } from './routes/diag';
import { health } from './routes/health';
import { socialPreflightSpelling, socialSignIn, withoutSocialSignIn, type SocialSignInOptions } from './routes/social-sign-in';
import { SERVICE_VERIFY_PATH, serviceVerifyRouter, type VerifyOptions } from './routes/service-verify';
import { verifyEmailGuard } from './routes/verify-email';
import { WHATSAPP_SESSION_PATH, whatsappRouter, type ExchangeOptions } from './routes/whatsapp';
import { authHandler, createServerErrorReporter, unhandledError, type ReportServerError } from './server-errors';

export type ServiceDeps = { auth: Auth; db: Db };
export type AppOptions = {
  /** Refuse router requests with no usable client IP. Defaults to NODE_ENV=production. */
  production?: boolean;
  /** The WhatsApp exchange's alerts and clock; the defaults in production. */
  exchange?: ExchangeOptions;
  /** The verify route's alerts (per served service) and clock; the defaults in production. */
  verify?: VerifyOptions;
  /** This deployment's ENVIRONMENT for both key routes (#314 Amendment 3); defaults to getEnv(). */
  environment?: Environment;
  /** S10's Apple revocation (#466): config, fetch, alert and clock; resolved from the env by default. */
  account?: AccountRouterOptions;
  /** The social sign-in path's clock (#466); the real one by default. Its 5xx go to the app's one reporter. */
  social?: Omit<SocialSignInOptions, 'production' | 'report'>;
  /** Where every 5xx is reported (#470); a floored reporter of the app's own by default. */
  reportServerError?: ReportServerError;
};

const AUTH_ROUTE = '/api/auth{/*path}';

export type ServiceAuthOptions = {
  alert?: (alert: ListWalkAlert) => void;
  failedSignInAlert?: (alert: FailedSignInAlert) => void;
  codeVolumeAlert?: (alert: CodeVolumeAlert) => void;
  /** The limiters' clock; the real one by default. */
  now?: () => number;
  /** The transport of the reset and code emails; Resend by default. */
  mailer?: Mailer;
  /** The providers' key fetch, clock and log writers (#466); the real ones by default. */
  social?: SocialDeps;
  /**
   * Where the providers' key caches report an outage (#466, #470), and where a
   * step after a password reset reports its failure (#483): the same reporter
   * createApp is given, so the service has one floor. When absent (tests that
   * build an instance without an app), the first is a no-op and the second a log line.
   */
  reportServerError?: ReportServerError;
};

/** The configured Better Auth instance with apps/auth's limiters as its hooks. */
export function createServiceAuth(
  db: Db,
  { alert, failedSignInAlert, codeVolumeAlert, now, mailer, social, reportServerError }: ServiceAuthOptions = {}
): Auth {
  const codes = createCodeLimiter({ db, alert: codeVolumeAlert, now });
  const hooks = createPerimeterHooks({ db, alert, failedSignInAlert, countCodeTry: codes.countTry, now });
  return createAuth(db, {
    ...hooks,
    mayIssueCode: codes.mayIssueCode,
    afterPasswordReset: codes.clearTries,
    mailer,
    report: reportServerError,
    social: { report: reportServerError, ...social },
  });
}

function isProduction(options: AppOptions): boolean {
  return options.production ?? getEnv().NODE_ENV === 'production';
}

/**
 * The JWKS path apps/api's verifier fetches (apps/api `lib/auth/verify-jwt.ts`),
 * on Better Auth's router under its per-IP default, at most once per 30 s cooldown.
 */
export const JWKS_ROUTE = '/api/auth/jwks';

/**
 * Better Auth's handler for every path but `/sign-in/social`, which only the
 * social sign-in handler may reach (architect, 2026-12-08).
 */
export function generalAuthHandler(auth: Auth, report: ReportServerError) {
  return withoutSocialSignIn(authHandler((request) => auth.handler(request), report));
}

function notFound(_req: Request, res: Response): void {
  res.status(404).end();
}

export function createApp({ auth, db }: ServiceDeps, options: AppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  // Ahead of corsFor (spec 329): corsFor decides by origin alone and answers
  // OPTIONS itself, so a route after it would get CORS for the configured
  // origin. Each router answers every request to its path, so nothing reaches
  // corsFor; a browser can never read a response from either.
  // The one environment knob for both key routes (second review, finding 7).
  const environment = options.environment ?? getEnv().ENVIRONMENT;
  const report = options.reportServerError ?? createServerErrorReporter();
  app.use(WHATSAPP_SESSION_PATH, whatsappRouter({ auth, db }, options.exchange ?? {}, environment, report));
  app.use(SERVICE_VERIFY_PATH, serviceVerifyRouter({ auth, db }, options.verify ?? {}, environment, report));
  app.use(socialPreflightSpelling);
  app.use(corsFor(getEnv().CORS_ORIGIN));
  app.use(mergeExposedHeaders);
  app.use(blockedPaths(getEnv().EMAIL_VERIFICATION_REQUIRED));
  app.get('/health', health(db, report));
  app.get(DIAG_PATH, clientIpDiag);
  // Outside Better Auth's handler path (spec 300 rule 8), so none of its
  // per-IP limits apply; each endpoint has a per-user budget instead.
  app.use(accountSpellings);
  app.use(
    ACCOUNT_PATH,
    accountRouter({ auth, db }, report, { corsOrigins: getEnv().CORS_ORIGIN, apple: resolveAppleRevocation(getEnv()), ...options.account })
  );
  // Google and Apple sign-in (#466): apps/auth answers every spelling of the
  // path itself, ahead of the router, so it sees every final answer.
  app.use(socialSignIn({ auth, db }, { production: isProduction(options), ...options.social, report }));
  app.use(verifyEmailGuard);
  // Better Auth reads the raw body, so no body parser runs before it. Its
  // unexpected errors are logged `{name, code}` and reported here (#470).
  // Closed to /sign-in/social: only the handler above may reach that route.
  app.all(AUTH_ROUTE, requireClientIp(isProduction(options)), toNodeHandler(generalAuthHandler(auth, report)));
  app.use(notFound);
  app.use(unhandledError(report));
  return app;
}
