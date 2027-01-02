// The key check the WhatsApp service's routes share (spec 329, spec 359).
//
// Two routes take the same caller and the same key: the token exchange
// (`POST /api/whatsapp/session`, `whatsapp: mint`) and the BSUID remap
// (`POST /api/whatsapp/remap`, `whatsapp: remap`). They differ in the action
// they require and in the alerts they raise, and in nothing else, so the check
// lives here once rather than twice.
//
// What it proves, in order: the bearer is present; the plugin accepts it for
// the route's action; the key is owned by the service's user; its stored prefix
// names this service and this environment. Every refusal is the same 401 body,
// so a caller cannot tell a revoked key from a wrong one.
import { serviceUsers, type Environment } from '@ansari/auth';
import type { NextFunction, Request, Response } from 'express';

import type { KeyAlerts, KeyRefusalCode } from '../alerts';
import type { ServiceDeps } from '../app';
import type { ReportServerError } from '../server-errors';
import { createApiKeyRelationCheck } from './apikey-relation';

/**
 * A non-empty string of at most 256 characters, with no whitespace, control
 * character or format character (zero-width, bidi overrides): sanity bounds
 * only (spec 329 item 9). A format character would let two BSUIDs that look
 * identical name two users.
 */
export const BSUID = /^[^\s\p{Cc}\p{Cf}]{1,256}$/u;

/** The plugin's refusal codes that mean "this key is out of budget", not "this key is wrong". */
const KEY_REFUSAL_CODES: readonly string[] = ['USAGE_EXCEEDED', 'RATE_LIMITED'] satisfies KeyRefusalCode[];

/** The bearer token, or `null`. The scheme is case-insensitive (RFC 7235 §2.1). */
export function bearerOf(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  return match?.[1] ?? null;
}

export const unauthorized = (res: Response) => res.status(401).json({ message: 'Unauthorized' });

export type ServiceKeyAuthOptions = {
  /** The registry entry the key must belong to (`whatsapp`). */
  service: serviceUsers.ServiceName;
  /** The actions this route requires; every one must be on the key. */
  permissions: Record<string, string[]>;
  /** This deployment's ENVIRONMENT (#314 Amendment 3). */
  environment: Environment;
  /** The route's own alerts, so one route's refusals never count toward another's. */
  alerts: KeyAlerts;
  /** The name this route's 5xx reports go under (server-errors.ts, #470). */
  reportName: string;
  reportServerError: ReportServerError;
  /** The clock for the relation-check cache; tests advance it. */
  now?: () => number;
};

/**
 * The route's `authenticate` middleware. It answers 401 for every key refusal
 * and 500 for an outage, and calls `next()` only for a key that is served.
 */
export function createServiceKeyAuth(
  { auth, db }: ServiceDeps,
  { service, permissions, environment, alerts, reportName, reportServerError, now = Date.now }: ServiceKeyAuthOptions
): (req: Request, res: Response, next: NextFunction) => Promise<void> {
  const checkApiKeyRelation = createApiKeyRelationCheck(db, now);

  function refuse(res: Response): void {
    alerts.unauthorized();
    unauthorized(res);
  }

  function fail(res: Response, err: unknown): void {
    reportServerError(reportName, err, `${service} key route failed:`);
    if (!res.headersSent) res.status(500).json({ message: 'Internal error' });
  }

  return async function authenticate(req, res, next) {
    try {
      const key = bearerOf(req);
      if (!key) return refuse(res);
      const verified = await auth.api.verifyApiKey({ body: { key, permissions } });
      if (!verified.valid || !verified.key) {
        const code = verified.error?.code;
        if (typeof code === 'string' && KEY_REFUSAL_CODES.includes(code)) {
          alerts.keyRefused(code as KeyRefusalCode);
        }
        await checkApiKeyRelation();
        return refuse(res);
      }
      const owner = await serviceUsers.findServiceUser(db, service);
      if (owner.kind !== 'one') {
        alerts.serviceUserUnresolvable(owner.kind === 'many' ? owner.ids.length : 0);
        return fail(res, new Error(`${service} service user unresolvable`));
      }
      if (verified.key.referenceId !== owner.user.id) return refuse(res);
      // A key whose stored prefix is not this service's and this environment's
      // (another environment's label, another service's, a hand-made one) is
      // the same refusal (#314 Amendment 3). The legacy prefixes (`ansari_wa_`, `wa_`) are accepted
      // while serviceUsers.LEGACY_UNLABELLED_KEYS holds.
      if (!serviceUsers.isAcceptedKeyPrefix(service, environment, verified.key.prefix)) return refuse(res);
      // Counted only for a key that is served, as on the verify route: a wrong
      // owner or prefix is a refusal, already counted by refuse() (second
      // review, finding 6; supersedes leaving the exchange's order as it was).
      alerts.keyVerified(verified.key);
      next();
    } catch (err) {
      fail(res, err);
    }
  };
}
