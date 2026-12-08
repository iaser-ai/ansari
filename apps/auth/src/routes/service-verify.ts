// The key verify route (#314, #441): apps/api asks whether the key a machine
// caller presented is a good key of ONE service, and learns its `client_id`.
// It serves a closed list: every entry of SERVICES whose `verify` is not null
// (`ansari-mcp` for `/v2/mcp-complete`, `api` for
// `/v1/chat/completions`). The next machine caller is a registry entry, its
// alert labels and its tests, not a change here.
//
//   POST /api/service/verify-key
//     Content-Type: application/json
//     { "key": "<api key>", "permissions": { "mcp": ["complete"] } }
//
//   200 { valid: true, client_id, key_id }
//   200 { valid: false }  every refusal, one body: unknown, disabled, expired,
//       wrong permission, another owner, another environment's prefix, a
//       missing or off-rule client_id; and, for a service that does not
//       disclose its limits (`ansari-mcp`), exhausted and rate limited
//   200 { valid: false, limited: "rate", retry_after_ms }
//   200 { valid: false, limited: "budget" }
//       only for a service whose registry entry has `discloseLimits`
//       (`api`): the key is at its rate-limit window or its daily
//       budget, so apps/api can answer 429 and not 401
//   400 Invalid request   not JSON, over the byte limit, a key out of bounds, or
//       a permission set that is not exactly one served service's; no key is
//       touched
//   500 Internal error    the database, `auth.apikey`, or the service user
//
// The request picks the service by its permission set, which must equal one
// served service's closed set exactly. Every later check is bound to that
// service: the plugin verifies with that set, the key's owner must be that
// service's user, the stored prefix that service's and this environment's, the
// client id inside that service's rule. So the route cannot verify or spend a
// WhatsApp key (its set is not served: 400), and a key of one served service
// presented for another's set lacks the permission, which the plugin checks
// before it spends anything: the plain refusal, the key unspent.
//
// A limited answer is safe to disclose: the plugin reports a limit only for a
// key that exists, is enabled, is not expired and holds the requested
// permission. It comes without the key's row, so the owner and the prefix are
// not checked on it (spec 441 §3, accepted residual): a key made outside the
// script with the permission but another owner is answered "limited" where it
// would otherwise be refused. It is never served.
//
// The key is the only credential; there is no shared secret. Each verify
// spends one unit of the key's budget and one rate-limit slot (the plugin's own
// throttle); a verify the plugin refuses for the window has already spent its
// unit of budget. No response, log line or Sentry event carries the key or the
// body; errors log `{name, code}` only.
//
// Like the WhatsApp exchange, the router answers every request to its path
// itself (any other method is a bare 404) and is mounted ahead of `corsFor`,
// so no response carries an `Access-Control-*` header. It is outside Better
// Auth's handler path, so no router per-IP rule applies: apps/api calls from
// its egress IP.
import { limits, redactError, serviceUsers, type Environment } from '@ansari/auth';
import express, { Router, type NextFunction, type Request, type Response } from 'express';

import { createVerifyAlerts, type KeyRefusalCode, type VerifyAlerts } from '../alerts';
import type { ServiceDeps } from '../app';
import type { ReportServerError } from '../server-errors';
import { createApiKeyRelationCheck } from './apikey-relation';

export const SERVICE_VERIFY_PATH = '/api/service/verify-key';

type VerifiableServiceName = serviceUsers.VerifiableServiceName;

/** One service the route serves, as its registry entry describes it. */
type ServedService = {
  name: VerifiableServiceName;
  /** The closed permission set, as `[resource, actions]` pairs in the registry's order. */
  permissions: readonly (readonly [string, readonly string[]])[];
  /** The service's one client-id rule. */
  acceptsClientId: (value: unknown) => value is string;
  /** Whether a key at its window or its budget is answered as limited. */
  discloseLimits: boolean;
  /** The longest rate-limit window a key of the service can have, in ms: the ceiling of `retry_after_ms`. */
  longestWindowMs: number;
};

/**
 * The served list, built once from the registry at run time: every entry whose
 * `verify` is not null. The registry is the single place that says which
 * services this route serves.
 */
export const SERVED_SERVICES: readonly ServedService[] = (
  Object.keys(serviceUsers.SERVICES) as serviceUsers.ServiceName[]
).flatMap((name): ServedService[] => {
  const entry = serviceUsers.SERVICES[name];
  if (entry.verify === null) return [];
  return [
    {
      name: name as VerifiableServiceName,
      permissions: Object.entries(entry.permissions),
      acceptsClientId: entry.clientId.accepts,
      discloseLimits: entry.verify.discloseLimits,
      longestWindowMs: entry.bounds.rateLimitTimeWindow.max,
    },
  ];
});

/** Printable ASCII with no space: sanity bounds only (a real key is 75 characters). */
const KEY = new RegExp(`^[\\x21-\\x7E]{1,${limits.VERIFY_KEY_MAX_LENGTH}}$`);

const isLimitCode = (code: unknown): code is KeyRefusalCode => code === 'USAGE_EXCEEDED' || code === 'RATE_LIMITED';

export type VerifyOptions = {
  /** A service's alerts; any service not given gets the defaults (Sentry). Tests inject one or both. */
  alerts?: Partial<Record<VerifiableServiceName, VerifyAlerts>>;
  /** The clock for the relation-check cache; tests advance it. */
  now?: () => number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** True only for exactly `service`'s closed set: no other resource, action, order or repeat. */
function isPermissionSetOf(service: ServedService, value: Record<string, unknown>): boolean {
  const entries = Object.entries(value);
  return (
    entries.length === service.permissions.length &&
    service.permissions.every(([resource, actions], i) => {
      const [givenResource, givenActions] = entries[i] as [string, unknown];
      return (
        givenResource === resource &&
        Array.isArray(givenActions) &&
        givenActions.length === actions.length &&
        givenActions.every((action, j) => action === actions[j])
      );
    })
  );
}

/** The served service whose closed set `value` equals exactly, or null. */
function servedServiceFor(value: unknown): ServedService | null {
  if (!isRecord(value)) return null;
  return SERVED_SERVICES.find((service) => isPermissionSetOf(service, value)) ?? null;
}

/** The key and the service asked for, when the body is within bounds and names one served set; null otherwise. Other fields are ignored. */
function presentedKey(body: unknown): { key: string; service: ServedService } | null {
  if (!isRecord(body)) return null;
  const { key, permissions } = body;
  if (typeof key !== 'string' || !KEY.test(key)) return null;
  const service = servedServiceFor(permissions);
  return service ? { key, service } : null;
}

/**
 * How long until a rate-limited key's window frees, in whole milliseconds, from
 * the plugin's refusal. In 1.7.29, as in 1.7.7, the plugin throws the wait under `details`
 * and verifyApiKey spreads the error body, so it is at `error.details.tryAgainIn`,
 * outside the plugin's return type: read through `unknown`, never a cast. Zero
 * or more (the plugin reports 0 at the exact edge of a window), and never
 * beyond the longest window a key of the service can have. A refusal with no
 * usable wait is 0, never an error: the caller floors what it tells its client.
 */
function retryAfterMs(error: unknown, service: ServedService): number {
  const details = isRecord(error) ? error.details : undefined;
  const wait = isRecord(details) ? details.tryAgainIn : undefined;
  if (typeof wait !== 'number' || !Number.isFinite(wait)) return 0;
  return Math.min(Math.max(Math.ceil(wait), 0), service.longestWindowMs);
}

// THE ANSWER SHAPES ARE A TWO-RELEASE CONTRACT. apps/api
// (`lib/auth-service/client.ts`) accepts exactly the three 200 bodies built in
// this file (REFUSED, the two limited bodies, the valid body) and treats any
// other shape as an outage. apps/auth and apps/api deploy independently, so a
// field added to ANY of them here turns every `mcp-complete` and chat-completions
// request into 503 until apps/api knows it. Release apps/api accepting the new
// shape first; only then release apps/auth sending it.
const REFUSED = { valid: false } as const;
const invalidRequest = (res: Response) => res.status(400).json({ message: 'Invalid request' });
const internalError = (res: Response) => res.status(500).json({ message: 'Internal error' });

/** The name a service's failures are logged under (`mcp key verify failed:` predates the registry). */
const logName = (service: ServedService | null) =>
  service === null ? 'service' : service.name === 'ansari-mcp' ? 'mcp' : service.name;

/**
 * `environment` is this deployment's ENVIRONMENT (#314 Amendment 3): only a key
 * whose stored prefix names it is served. Neither served service has a legacy
 * window (their LEGACY_PREFIXES are empty). createApp passes it; it is the one place it is set.
 */
export function serviceVerifyRouter(
  { auth, db }: ServiceDeps,
  options: VerifyOptions,
  environment: Environment,
  reportServerError: ReportServerError
): Router {
  // One tracker per served service, so a refusal is counted for the service the request asked for.
  const alertsOf = new Map<VerifiableServiceName, VerifyAlerts>(
    SERVED_SERVICES.map(({ name }) => [name, options.alerts?.[name] ?? createVerifyAlerts(name)])
  );
  const checkApiKeyRelation = createApiKeyRelationCheck(db, options.now ?? Date.now);
  const router = Router();

  function fail(res: Response, service: ServedService | null, err: unknown): void {
    console.error(`${logName(service)} key verify failed:`, err instanceof Error ? redactError(err) : { name: 'unknown' });
    reportServerError(`${logName(service)}-key-verify`, err);
    if (!res.headersSent) internalError(res);
  }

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

  async function verify(req: Request, res: Response): Promise<void> {
    let service: ServedService | null = null;
    try {
      const presented = presentedKey(req.body);
      if (!presented) return void invalidRequest(res);
      service = presented.service;
      const served = presented.service;
      const alerts = alertsOf.get(served.name);
      if (!alerts) throw new Error('no alerts for a served service');
      const refuse = (): void => {
        alerts.unauthorized();
        res.status(200).json(REFUSED);
      };

      const permissions = Object.fromEntries(served.permissions.map(([resource, actions]) => [resource, [...actions]]));
      const verified = await auth.api.verifyApiKey({ body: { key: presented.key, permissions } });
      if (!verified.valid || !verified.key) {
        const code: unknown = verified.error?.code;
        if (isLimitCode(code)) {
          // The plugin reports a limit only after it has read the key's row, so
          // this cannot be an outage in disguise: no relation check, for any
          // service (it would be a database round trip per refused request in
          // a burst).
          alerts.keyRefused(code);
          if (!served.discloseLimits) return refuse();
          // Disclosed, and not counted as unauthorized: a burst at the window
          // is expected of a benchmark run and is not a sign of guessing.
          // A two-release contract (see REFUSED): no field is added here in one release.
          const limited =
            code === 'RATE_LIMITED'
              ? { valid: false, limited: 'rate', retry_after_ms: retryAfterMs(verified.error, served) }
              : { valid: false, limited: 'budget' };
          return void res.status(200).json(limited);
        }
        // An outage reads as INVALID_API_KEY; it must be a 500, not a refusal.
        await checkApiKeyRelation();
        return refuse();
      }

      // Only after the plugin accepts: no state of the service user makes a refused key valid.
      const owner = await serviceUsers.findServiceUser(db, served.name);
      if (owner.kind !== 'one') {
        alerts.serviceUserUnresolvable(owner.kind === 'many' ? owner.ids.length : 0);
        return fail(res, served, new Error(`${served.name} service user unresolvable`));
      }
      if (verified.key.referenceId !== owner.user.id) return refuse();
      // A key whose stored prefix is not this service's and this environment's
      // (another environment's label, another service's, a hand-made one) is
      // the same refusal (#314 Amendment 3). No legacy prefix is accepted here:
      // the window is closed for every served service (second external review,
      // finding 1).
      if (!serviceUsers.isAcceptedKeyPrefix(served.name, environment, verified.key.prefix)) return refuse();

      const clientId = serviceUsers.clientIdOf(verified.key.metadata);
      if (clientId === null || !served.acceptsClientId(clientId)) {
        alerts.clientIdInvalid(verified.key.id);
        return refuse();
      }
      // Counted only for a key that is served: a wrong owner or a bad client id
      // is a refusal, already counted by refuse() (security architect, #314).
      alerts.keyVerified(verified.key);
      // A two-release contract (see REFUSED): no field is added here in one release.
      res.status(200).json({ valid: true, client_id: clientId, key_id: verified.key.id });
    } catch (err) {
      fail(res, service, err);
    }
  }

  router.post('/', requireJson, express.json({ limit: limits.VERIFY_BODY_LIMIT }), parseFailure, verify);
  // Every other method (OPTIONS included) and every sub-path ends here, so
  // nothing falls through to corsFor.
  router.use((_req: Request, res: Response) => {
    res.status(404).end();
  });
  return router;
}
