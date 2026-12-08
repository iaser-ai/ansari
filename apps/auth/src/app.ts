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
import { createAuth, getEnv, type Auth, type Db, type Environment, type Mailer } from '@ansari/auth';
import { toNodeHandler } from 'better-auth/node';
import express, { type Express, type Request, type Response } from 'express';

import type { FailedSignInAlert, ListWalkAlert } from './alerts';
import { createPerimeterHooks } from './limits/email-limiter';
import { blockedPaths } from './middleware/blocked-paths';
import { requireClientIp } from './middleware/client-ip';
import { corsFor, mergeExposedHeaders } from './middleware/cors';
import { ACCOUNT_PATH, accountRouter } from './routes/account';
import { clientIpDiag, DIAG_PATH } from './routes/diag';
import { health } from './routes/health';
import { SERVICE_VERIFY_PATH, serviceVerifyRouter, type VerifyOptions } from './routes/service-verify';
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
  /** Where every 5xx is reported (#470); a floored reporter of the app's own by default. */
  reportServerError?: ReportServerError;
};

const AUTH_ROUTE = '/api/auth{/*path}';

export type ServiceAuthOptions = {
  alert?: (alert: ListWalkAlert) => void;
  failedSignInAlert?: (alert: FailedSignInAlert) => void;
  /** The reset-email transport; Resend by default. */
  mailer?: Mailer;
};

/** The configured Better Auth instance with apps/auth's limiters as its hooks. */
export function createServiceAuth(
  db: Db,
  { alert, failedSignInAlert, mailer }: ServiceAuthOptions = {}
): Auth {
  const hooks = createPerimeterHooks({ db, alert, failedSignInAlert });
  return createAuth(db, { ...hooks, mailer });
}

function isProduction(options: AppOptions): boolean {
  return options.production ?? getEnv().NODE_ENV === 'production';
}

/**
 * The JWKS path apps/api's verifier fetches (apps/api `lib/auth/verify-jwt.ts`),
 * on Better Auth's router under its per-IP default, at most once per 30 s cooldown.
 */
export const JWKS_ROUTE = '/api/auth/jwks';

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
  app.use(corsFor(getEnv().CORS_ORIGIN));
  app.use(mergeExposedHeaders);
  app.use(blockedPaths);
  app.get('/health', health(db, report));
  app.get(DIAG_PATH, clientIpDiag);
  // Outside Better Auth's handler path (spec 300 rule 8), so none of its
  // per-IP limits apply; each endpoint has a per-user budget instead.
  app.use(ACCOUNT_PATH, accountRouter({ auth, db }, report));
  // Better Auth reads the raw body, so no body parser runs before it. Its
  // unexpected errors are logged `{name, code}` and reported here (#470).
  app.all(AUTH_ROUTE, requireClientIp(isProduction(options)), toNodeHandler(authHandler(auth.handler, report)));
  app.use(notFound);
  app.use(unhandledError(report));
  return app;
}
