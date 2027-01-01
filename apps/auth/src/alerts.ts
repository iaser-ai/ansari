// The list-walk alert (spec 300, Client IP fallback; plan P-2). When per-email
// limits trip for many distinct emails in a short period, someone is likely
// walking an email list. The event carries counts and 8-character prefixes of
// the email hashes, never an email.
//
// The WhatsApp exchange's alerts (spec 329) keep the same posture: no personal
// identifier in a Sentry event. A per-key alert names the key by its id (a
// plugin-made UUID that identifies a credential, not a person, and that `list`
// prints), so the operator can act on it. The one personal id an operator
// needs, an ineligible user's, goes only in a server log line. The key verify
// route (#314, #441) raises the same per-key kinds through the same factory,
// once per service it serves, each with its own thresholds, message and tags.
import { limits, serviceUsers } from '@ansari/auth';
import { createFixedWindowTally, type FixedWindowTally } from '@ansari/server-errors';
import * as Sentry from '@sentry/node';

export type ListWalkAlert = {
  /** Distinct emails that hit a per-email limit inside the window. */
  distinctEmails: number;
  /** The window, in seconds. */
  windowSeconds: number;
  /** First 8 hex characters of sha256(normalized email), a sample. */
  hashPrefixes: string[];
};

export const LIST_WALK_MESSAGE = 'auth: per-email limits tripped across many emails (list walk?)';

/**
 * Failed sign-ins over SIGN_IN_FAILED_ALERT in one window, every email
 * together (a spray under the per-email lock). Nothing is refused.
 */
export type FailedSignInAlert = {
  /** Failed sign-ins in the window, every email together. */
  failedSignIns: number;
  /** The window, in seconds. */
  windowSeconds: number;
  /** failedSignIns per minute over the window. */
  perMinute: number;
  /** Distinct emails that failed inside the window. */
  distinctEmails: number;
  /** First 8 hex characters of sha256(normalized email), a sample. */
  hashPrefixes: string[];
};

export const FAILED_SIGN_IN_MESSAGE = 'auth: failed sign-ins over the alert threshold, every email together (spray?)';

/** One-time codes at CODE_VOLUME_ALERT in one window (#483), every address together. Counts only; nothing is refused. */
export type CodeVolumeAlert = {
  /** Codes in the window when the alert fired: the threshold. */
  codes: number;
  /** The window, in seconds. */
  windowSeconds: number;
};

export const CODE_VOLUME_MESSAGE = 'auth: one-time codes at the alert threshold, every address together';

/** The exchange's path: the route, app.ts, the outage probe and a docs test read it from here. */
export const WHATSAPP_SESSION_PATH = '/api/whatsapp/session';

/**
 * Headers an event may keep: none is a credential, and the user agent is one
 * of the few things that tells a botnet spray from a broken client.
 */
const KEPT_HEADERS = new Set(['host', 'user-agent', 'content-type']);

/**
 * Sentry's request-data integration attaches the in-flight request (headers,
 * cookies, query string and body) to every event raised while it is handled:
 * a sign-in's email and password, a bearer. `sendDefaultPii: false` does not
 * cover bodies or the Authorization header, so every event keeps only the
 * request's method, path and the headers in KEPT_HEADERS. That includes the
 * WhatsApp exchange (spec 329): its body carries the BSUID and the phone
 * number, and its `Authorization` header the service key.
 */
export function scrubRequestEvent<E extends Sentry.Event>(event: E): E {
  const request = event.request;
  if (!request) return event;
  const headers = Object.fromEntries(
    Object.entries(request.headers ?? {}).filter(([name]) => KEPT_HEADERS.has(name.toLowerCase()))
  );
  event.request = { method: request.method, url: request.url?.split('?')[0], headers };
  return event;
}

/**
 * The service's Sentry options beside the DSN and environment; tests add only a transport.
 * No breadcrumbs, service-wide: an HTTP breadcrumb carries its request's query
 * string, and the Console integration records every `console` line as a
 * breadcrumb that rides on the next event, so the ineligible-user log line (a
 * user id) would reach Sentry with that alert. Nothing here relies on
 * breadcrumbs (as `SCRIPT_SENTRY_OPTIONS` for the scripts).
 */
export const SERVICE_SENTRY_OPTIONS = {
  sendDefaultPii: false,
  maxBreadcrumbs: 0,
  beforeBreadcrumb: () => null,
  beforeSend: scrubRequestEvent,
} as const;

export function initSentry(dsn: string | undefined, environment: string): void {
  if (!dsn) return;
  Sentry.init({ dsn, environment, ...SERVICE_SENTRY_OPTIONS });
}

/** Wait, two seconds at most, until what was captured is sent: for just before the process exits. */
export async function flushSentry(): Promise<void> {
  await Sentry.flush(2_000);
}

/** One Sentry event (plus a log line with the same fields). */
export function sendFailedSignInAlert(alert: FailedSignInAlert): void {
  console.warn(FAILED_SIGN_IN_MESSAGE, alert);
  Sentry.captureMessage(FAILED_SIGN_IN_MESSAGE, {
    level: 'warning',
    tags: { alert: 'auth-failed-sign-ins' },
    extra: { ...alert },
  });
}

/** One Sentry event (plus a log line with the same fields). */
export function sendCodeVolumeAlert(alert: CodeVolumeAlert): void {
  console.warn(CODE_VOLUME_MESSAGE, alert);
  Sentry.captureMessage(CODE_VOLUME_MESSAGE, {
    level: 'warning',
    tags: { alert: 'auth-code-volume' },
    extra: { ...alert },
  });
}

/** One Sentry event (plus a log line with the same fields). */
export function sendListWalkAlert(alert: ListWalkAlert): void {
  console.warn(LIST_WALK_MESSAGE, alert);
  Sentry.captureMessage(LIST_WALK_MESSAGE, {
    level: 'warning',
    tags: { alert: 'auth-list-walk' },
    extra: { ...alert },
  });
}

/**
 * Every exchange alert, as Sentry receives it: key ids, counts, thresholds and
 * windows only. The fire-once kinds (`key-refused`, `unauthorized-volume`,
 * `ineligible-user`, `service-user-unresolvable`) mark the first occurrence (or
 * the threshold crossing) in their window and carry no count of their own: a
 * count read at the moment of firing is always 1 or the threshold.
 */
export type ExchangeAlert =
  /** A key's exchanges in its current rate-limit window reached WHATSAPP_EXCHANGE_KEY_ALERT. */
  | { kind: 'key-window-volume'; keyId: string; requests: number; windowSeconds: number; threshold: number }
  /** A key's exchanges since its last daily refill reached WHATSAPP_EXCHANGE_DAILY_ALERT. */
  | { kind: 'key-daily-volume'; keyId: string; requests: number; threshold: number }
  /** The plugin refused a key for its budget (USAGE_EXCEEDED) or its window (RATE_LIMITED); the caller saw the route's refusal, or a limited answer where the service discloses its limits. */
  | { kind: 'key-refused'; code: KeyRefusalCode; windowSeconds: number }
  /** 401s reached EXCHANGE_UNAUTHORIZED_ALERT in one window. */
  | { kind: 'unauthorized-volume'; windowSeconds: number; threshold: number }
  /** A user behind a `whatsapp` row may not get a token; the user id is in the server log only. */
  | { kind: 'ineligible-user'; windowSeconds: number }
  /** The WhatsApp service user is missing or not unique: every exchange is a 500. */
  | { kind: 'service-user-unresolvable'; serviceUsers: number; windowSeconds: number };

export type KeyRefusalCode = 'USAGE_EXCEEDED' | 'RATE_LIMITED';

/** The kinds every key-holding route raises: the exchange's, less `ineligible-user`. */
export type KeyAlert = Exclude<ExchangeAlert, { kind: 'ineligible-user' }>;

/**
 * Every alert the key verify route raises for one service (#314, #441), on the
 * same terms as the exchange's, with that service's thresholds: a refusal is a
 * `valid: false` answer, and the service user is that service's.
 * `client-id-invalid` is a key the plugin accepted whose `client_id` is missing
 * or off the service's rule (a key created outside the script); the caller saw
 * `valid: false`. It names the first such key in its window.
 */
export type VerifyAlert = KeyAlert | { kind: 'client-id-invalid'; keyId: string; windowSeconds: number };

/** The MCP instance's alerts: the same kinds (the name predates the second service). */
export type McpVerifyAlert = VerifyAlert;

export const EXCHANGE_ALERT_MESSAGE = 'auth: WhatsApp exchange alert';
export const MCP_VERIFY_ALERT_MESSAGE = 'auth: MCP key verify alert';
export const API_VERIFY_ALERT_MESSAGE = 'auth: api key verify alert';

/**
 * The Sentry message and tag prefix of each service the verify route serves.
 * Exhaustive by type: a new verifiable entry in SERVICES does not compile
 * until it has labels here (its thresholds are in the entry itself).
 */
export const VERIFY_ALERT_LABELS: Record<serviceUsers.VerifiableServiceName, { message: string; tagPrefix: string }> = {
  'ansari-mcp': { message: MCP_VERIFY_ALERT_MESSAGE, tagPrefix: 'mcp-verify' },
  api: { message: API_VERIFY_ALERT_MESSAGE, tagPrefix: 'api-verify' },
};

/** One Sentry event per alert (plus a log line with the same fields), under `message` and the tag `<tagPrefix>-<kind>`. */
export function keyAlertSender<A extends { kind: string }>(message: string, tagPrefix: string): (alert: A) => void {
  return (alert) => {
    console.warn(message, alert);
    Sentry.captureMessage(`${message}: ${alert.kind}`, {
      level: 'warning',
      tags: { alert: `${tagPrefix}-${alert.kind}` },
      extra: { ...alert },
    });
  };
}

/** One Sentry event (plus a log line with the same fields). */
export const sendExchangeAlert: (alert: ExchangeAlert) => void = keyAlertSender(EXCHANGE_ALERT_MESSAGE, 'whatsapp-exchange');

/** A service's verify alerts: one Sentry event each (plus a log line), under its message and `<tagPrefix>-<kind>`. */
export function verifyAlertSender(service: serviceUsers.VerifiableServiceName): (alert: VerifyAlert) => void {
  const { message, tagPrefix } = VERIFY_ALERT_LABELS[service];
  return keyAlertSender(message, tagPrefix);
}

/** One Sentry event (plus a log line with the same fields). */
export const sendMcpVerifyAlert: (alert: McpVerifyAlert) => void = verifyAlertSender('ansari-mcp');

/** The fields of a verified key the per-key alerts read, as `verifyApiKey` returns them. */
export type VerifiedKeyUsage = {
  id: string;
  requestCount: number;
  rateLimitTimeWindow: number | null;
  remaining: number | null;
  refillAmount: number | null;
  lastRefillAt: Date | string | null;
  createdAt: Date | string;
};

/** What a key-holding route reports; each call is one request, the alerts decide when to send. */
export type KeyAlerts = {
  keyVerified(key: VerifiedKeyUsage): void;
  keyRefused(code: KeyRefusalCode): void;
  unauthorized(): void;
  serviceUserUnresolvable(serviceUsers: number): void;
};

/** A service's alert thresholds: per key per rate-limit window, per key per refill period, and refusals per EXCHANGE_ALERT_WINDOW. */
export type KeyAlertThresholds = { keyWindow: number; daily: number; unauthorized: number };

export type KeyAlertOptions<A extends { kind: string }> = {
  thresholds: KeyAlertThresholds;
  /**
   * The shortest gap between two window-volume alerts for one key, in ms. A
   * key's alert otherwise repeats once per its own rate-limit window; the MCP
   * route sets EXCHANGE_ALERT_WINDOW so every MCP kind fires at most once per
   * alert window (spec 314 §1). 0 keeps the exchange's behaviour (spec 329).
   */
  keyWindowFloorMs?: number;
  send: (alert: A) => void;
  now?: () => number;
};

// The fixed-window tally lives in @ansari/server-errors, which apps/api shares (#479).
export { createFixedWindowTally, type FixedWindowTally };

/** The shared core, plus the fixed-window tally a service's own kinds use. */
type KeyAlertCore = KeyAlerts & { tally: FixedWindowTally };

/**
 * A key-holding route's alerts, deduplicated in process. The per-key counts
 * come from the key's own row (the plugin keeps them durably and resets them
 * with the window and the refill); a key's window alert fires once per window
 * and its daily alert once per refill period. The rest count in fixed
 * EXCHANGE_ALERT_WINDOW windows and fire once per window. A restart can
 * re-fire once, which errs loud.
 */
function createKeyAlerts<A extends { kind: string }>({
  thresholds,
  keyWindowFloorMs = 0,
  send: sendAlert,
  now = Date.now,
}: KeyAlertOptions<A>): KeyAlertCore {
  // Every KeyAlert is an A for both callers; the cast keeps the core generic.
  const send = sendAlert as unknown as (alert: KeyAlert) => void;
  const windowMs = limits.EXCHANGE_ALERT_WINDOW * 1000;
  const keyWindowFiredAt = new Map<string, number>();
  const keyDailyFiredFor = new Map<string, string>();
  const tally = createFixedWindowTally(windowMs, now);

  const windowSeconds = limits.EXCHANGE_ALERT_WINDOW;

  return {
    tally,
    keyVerified(key) {
      const keyWindowMs = key.rateLimitTimeWindow ?? 0;
      const firedAt = keyWindowFiredAt.get(key.id);
      const gapMs = Math.max(keyWindowMs, keyWindowFloorMs);
      if (key.requestCount >= thresholds.keyWindow && (firedAt === undefined || now() - firedAt >= gapMs)) {
        keyWindowFiredAt.set(key.id, now());
        send({
          kind: 'key-window-volume',
          keyId: key.id,
          requests: key.requestCount,
          windowSeconds: keyWindowMs / 1000,
          threshold: thresholds.keyWindow,
        });
      }
      if (key.refillAmount === null || key.remaining === null) return;
      const used = key.refillAmount - key.remaining;
      const period = new Date(key.lastRefillAt ?? key.createdAt).toISOString();
      if (used >= thresholds.daily && keyDailyFiredFor.get(key.id) !== period) {
        keyDailyFiredFor.set(key.id, period);
        send({ kind: 'key-daily-volume', keyId: key.id, requests: used, threshold: thresholds.daily });
      }
    },
    keyRefused(code) {
      if (tally(`refused:${code}`, 1)) send({ kind: 'key-refused', code, windowSeconds });
    },
    unauthorized() {
      if (tally('unauthorized', thresholds.unauthorized)) {
        send({ kind: 'unauthorized-volume', windowSeconds, threshold: thresholds.unauthorized });
      }
    },
    serviceUserUnresolvable(serviceUsers) {
      if (tally('service-user', 1)) send({ kind: 'service-user-unresolvable', serviceUsers, windowSeconds });
    },
  };
}

/** What the exchange route reports. */
export type ExchangeAlerts = KeyAlerts & {
  ineligibleUser(userId: string, reason: string): void;
};

export const INELIGIBLE_USER_MESSAGE = 'whatsapp exchange: ineligible user refused (repair per the service-keys runbook)';

export type ExchangeAlertOptions = {
  send?: (alert: ExchangeAlert) => void;
  now?: () => number;
};

/** The WhatsApp exchange's alerts (spec 329): its thresholds, message and `whatsapp-exchange-*` tags. */
export function createExchangeAlerts({ send = sendExchangeAlert, now = Date.now }: ExchangeAlertOptions = {}): ExchangeAlerts {
  const core = createKeyAlerts<ExchangeAlert>({
    thresholds: {
      keyWindow: limits.WHATSAPP_EXCHANGE_KEY_ALERT,
      daily: limits.WHATSAPP_EXCHANGE_DAILY_ALERT,
      unauthorized: limits.EXCHANGE_UNAUTHORIZED_ALERT.max,
    },
    send,
    now,
  });
  const { tally, ...alerts } = core;
  return {
    ...alerts,
    ineligibleUser(userId, reason) {
      console.warn(INELIGIBLE_USER_MESSAGE, { userId, reason });
      if (tally('ineligible', 1)) send({ kind: 'ineligible-user', windowSeconds: limits.EXCHANGE_ALERT_WINDOW });
    },
  };
}

/** What the verify route reports for one service. */
export type VerifyAlerts = KeyAlerts & {
  /** A key the plugin accepted carries no client id the service's rule accepts; its id names it. */
  clientIdInvalid(keyId: string): void;
};

/** The MCP instance (the name predates the second service). */
export type McpVerifyAlerts = VerifyAlerts;

export type VerifyAlertOptions = {
  send?: (alert: VerifyAlert) => void;
  now?: () => number;
};

export type McpVerifyAlertOptions = VerifyAlertOptions;

/**
 * The verify route's alerts for `service` (#314, #441): the thresholds of its
 * registry entry (`verify.alerts`), its message and tags (VERIFY_ALERT_LABELS).
 * Every kind fires at most once per EXCHANGE_ALERT_WINDOW (the floor on a
 * key's window-volume alert, spec 314 §1). Each service has its own instance,
 * so one service's refusals never count toward another's.
 */
export function createVerifyAlerts(
  service: serviceUsers.VerifiableServiceName,
  { send = verifyAlertSender(service), now = Date.now }: VerifyAlertOptions = {}
): VerifyAlerts {
  const { keyWindow, daily, unauthorized } = serviceUsers.SERVICES[service].verify.alerts;
  const core = createKeyAlerts<VerifyAlert>({
    thresholds: { keyWindow, daily, unauthorized: unauthorized.max },
    keyWindowFloorMs: limits.EXCHANGE_ALERT_WINDOW * 1000,
    send,
    now,
  });
  const { tally, ...alerts } = core;
  return {
    ...alerts,
    clientIdInvalid(keyId) {
      if (tally('client-id-invalid', 1)) {
        send({ kind: 'client-id-invalid', keyId, windowSeconds: limits.EXCHANGE_ALERT_WINDOW });
      }
    },
  };
}

/** The MCP instance (#314): MCP thresholds, its message and `mcp-verify-*` tags. */
export function createMcpVerifyAlerts(options: McpVerifyAlertOptions = {}): McpVerifyAlerts {
  return createVerifyAlerts('ansari-mcp', options);
}

// Disconnecting Apple at account deletion (#466, S10): Apple unreachable or
// refusing, at either stage. Raised by the revoke handler itself, at most once
// per EXCHANGE_ALERT_WINDOW, on a tally of its own, so it neither suppresses
// nor is suppressed by the other kinds that share the window length. Its
// fields are these and nothing else: no code, token, client secret, Apple
// `sub`, email or user id.
export type AppleRevokeAlert = {
  kind: 'apple-revoke-failed';
  stage: 'token' | 'revoke';
  /** Apple's HTTP status; 0 when Apple was unreachable. */
  appleStatus: number;
  windowSeconds: number;
};

export const APPLE_REVOKE_ALERT_MESSAGE = 'auth: Apple revocation failed';

export function sendAppleRevokeAlert(alert: AppleRevokeAlert): void {
  console.warn(APPLE_REVOKE_ALERT_MESSAGE, alert);
  Sentry.captureMessage(`${APPLE_REVOKE_ALERT_MESSAGE}: ${alert.kind}`, {
    level: 'warning',
    tags: { alert: 'apple-revoke' },
    extra: { ...alert },
  });
}

export type AppleRevokeAlertOptions = {
  send?: (alert: AppleRevokeAlert) => void;
  now?: () => number;
};

/** Report one failure; the first in each window sends the alert. */
export function createAppleRevokeAlerts({ send = sendAppleRevokeAlert, now = Date.now }: AppleRevokeAlertOptions = {}) {
  const tally = createFixedWindowTally(limits.EXCHANGE_ALERT_WINDOW * 1000, now);
  return (stage: AppleRevokeAlert['stage'], appleStatus: number): void => {
    if (!tally('apple-revoke-failed', 1)) return;
    send({ kind: 'apple-revoke-failed', stage, appleStatus, windowSeconds: limits.EXCHANGE_ALERT_WINDOW });
  };
}
