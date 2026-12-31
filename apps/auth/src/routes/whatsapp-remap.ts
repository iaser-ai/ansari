// The BSUID remap (spec 359): the WhatsApp service, holding a service key,
// tells apps/auth that Meta changed a person's business-scoped user ID, so the
// account row moves to the new one and the person keeps their thread, messages
// and `/expiry` preference.
//
//   POST /api/whatsapp/remap
//     Authorization: Bearer <api key>
//     { "from_bsuid": "<old BSUID>", "to_bsuid": "<new BSUID>" }
//
//   200 { outcome }  for EVERY outcome: `remapped`, `orphaned` or `no-user`.
//   400 Invalid request  401 Unauthorized (every key refusal, one body)
//   500 Internal error (an outage, never an outcome)
//
// Why every outcome is 200: Meta redelivers a webhook it did not see answered
// for up to 7 days, and each redelivery would hit the same condition. A
// non-200 here would be a retry storm over a state that cannot change.
//
// Why this is not the exchange: the exchange applies a per-user rate limit, a
// ban check and eligibility checks, all of which exist to protect token
// minting. A remap is an identity correction, not an authentication, so it is
// not subject to them and cannot be refused by them. It also mints no session
// for a message nobody sent.
//
// No response, log line or Sentry event carries a BSUID. The outcome kind is
// logged, and for an orphan the old user id, so an operator can see what was
// left behind.
import express, { Router, type NextFunction, type Request, type Response } from 'express';

import { limits, whatsapp, type Environment } from '@ansari/auth';

import { createExchangeAlerts, sendRemapAlert, type ExchangeAlerts } from '../alerts';
import type { ServiceDeps } from '../app';
import type { ReportServerError } from '../server-errors';
import { BSUID, createServiceKeyAuth } from './service-key-auth';

export const WHATSAPP_REMAP_PATH = '/api/whatsapp/remap';

const SERVICE = 'whatsapp';

/** The remap's own action. A key issued before spec 359 holds only `mint` and is refused here until it is rotated. */
const REQUIRED_PERMISSIONS = { whatsapp: ['remap'] };

/** The name its 5xx reports go under (server-errors.ts, #470). */
const WHATSAPP_REMAP = 'whatsapp-remap';

export type RemapOptions = {
  /**
   * The route's own alerts, so a pre-rotation 401 here never counts toward the
   * exchange's `unauthorized-volume` alert. Defaults to a fresh instance under
   * the remap's own Sentry label (`whatsapp-remap-*`), not the exchange's.
   */
  alerts?: ExchangeAlerts;
  /** The clock for the relation-check cache; tests advance it. */
  now?: () => number;
};

type RemapBody = { fromBsuid: string; toBsuid: string };

const invalidRequest = (res: Response) => res.status(400).json({ message: 'Invalid request' });
const internalError = (res: Response) => res.status(500).json({ message: 'Internal error' });

/**
 * The body's sanity bounds, the same as the exchange's: both BSUIDs must pass
 * `BSUID`, and both must be present. A missing or malformed one is a bug in the
 * caller, not an outcome.
 */
function remapBody(body: unknown): RemapBody | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { from_bsuid, to_bsuid } = body as Record<string, unknown>;
  if (typeof from_bsuid !== 'string' || !BSUID.test(from_bsuid)) return null;
  if (typeof to_bsuid !== 'string' || !BSUID.test(to_bsuid)) return null;
  return { fromBsuid: from_bsuid, toBsuid: to_bsuid };
}

/**
 * `environment` is this deployment's ENVIRONMENT (#314 Amendment 3): only a key
 * whose stored prefix names it, or a legacy prefix while the window is open, is
 * served. createApp passes it; it is the one place it is set.
 */
export function whatsappRemapRouter(
  { auth, db }: ServiceDeps,
  options: RemapOptions,
  environment: Environment,
  reportServerError: ReportServerError
): Router {
  const alerts = options.alerts ?? createExchangeAlerts({ send: sendRemapAlert });
  const router = Router();

  const authenticate = createServiceKeyAuth(
    { auth, db },
    {
      service: SERVICE,
      permissions: REQUIRED_PERMISSIONS,
      environment,
      alerts,
      reportName: WHATSAPP_REMAP,
      reportServerError,
      now: options.now,
    }
  );

  /** body-parser 2.x skips a body it does not handle instead of raising, so the media type is checked here. */
  function requireJson(req: Request, res: Response, next: NextFunction): void {
    if (req.is('application/json') !== 'application/json') return void invalidRequest(res);
    next();
  }

  /** The parser's errors (malformed JSON, over the limit, a bad charset) → the one 400, never Express's error page. */
  // Express recognizes an error handler by its four parameters, so `_next` stays.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  function parseFailure(_err: unknown, _req: Request, res: Response, _next: NextFunction): void {
    invalidRequest(res);
  }

  async function remap(req: Request, res: Response): Promise<void> {
    try {
      const body = remapBody(req.body);
      if (!body) return void invalidRequest(res);

      const outcome = await whatsapp.remapWhatsappUser(db, body);
      // The outcome kind always, and the user id for an applied remap or an orphan, so an operator can match an
      // ineligible-user alert for a benign mid-exchange remap to the user it was about. Never a BSUID.
      if (outcome.kind === 'orphaned') {
        console.warn('whatsapp remap: orphaned (the new BSUID already has a user)', { userId: outcome.userId });
      } else if (outcome.kind === 'remapped') {
        console.info('whatsapp remap: remapped', { userId: outcome.userId });
      } else {
        console.info('whatsapp remap: no-user', { outcome: outcome.kind });
      }
      res.status(200).json({ outcome: outcome.kind });
    } catch (err) {
      reportServerError(WHATSAPP_REMAP, err, 'whatsapp remap failed:');
      if (!res.headersSent) internalError(res);
    }
  }

  router.post(
    '/',
    authenticate,
    requireJson,
    express.json({ limit: limits.EXCHANGE_BODY_LIMIT }),
    parseFailure,
    remap
  );
  // Every other method (OPTIONS included) and every sub-path ends here, so
  // nothing falls through to corsFor.
  router.use((_req: Request, res: Response) => {
    res.status(404).end();
  });
  return router;
}
