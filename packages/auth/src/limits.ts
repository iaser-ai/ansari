// Every rate-limit number for the auth service (spec 300, plan P-2), and the
// only place they are written down. createAuth() builds better-auth's router
// rules from ROUTER_RULES; apps/auth's own limiters (sign-in, sign-up and reset
// per email, the global ceilings, the session-token and account budgets) read
// the rest. Tests import these constants rather than repeating numbers, so
// amending a number after the production baselines (B-1 to B-4) touches this
// file alone.
//
// No limit on a path apps/api's /v2/users layer calls is keyed by client IP
// (owner amendment, 2026-10-17). The layer reaches apps/auth anonymously over
// the public domain, so apps/auth sees apps/api's egress IP on every legacy
// call: a per-IP rule there would put every mobile user in one bucket. Those
// paths are limited per email, per session token, per user or globally here,
// and per client IP by apps/api itself (apps/api `lib/auth-service/limits.ts`).
// This is TEMPORARY, until the legacy system is replaced.
//
// Windows are in seconds, as better-auth's `customRules` expects.

import { SERVER_ERROR_EVENT_WINDOW_SECONDS } from '@ansari/server-errors';

export type LimitRule = { readonly window: number; readonly max: number };

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * better-auth's global default, per client IP, for any router path without a
 * rule. It never applies to a path the layer calls (each is `false` below).
 * apps/api's JWKS fetch falls under it, at most one fetch per 30 s cooldown.
 */
export const DEFAULT_RULE: LimitRule = { window: MINUTE, max: 100 };

/** Reset request, per normalized email (stored hashed), every request, unknown emails included. */
export const RESET_REQUEST_PER_EMAIL: LimitRule = { window: HOUR, max: 3 };

/**
 * Reset request, every caller together: max(30/min, 10 × B-3 peak per minute).
 * 30 until B-3 is measured; it must never bind on real traffic.
 */
export const RESET_REQUEST_GLOBAL: LimitRule = { window: MINUTE, max: 30 };

/**
 * Reset consume (`/reset-password`), every caller together. Tokens are random,
 * so this only stops hammering; it must never bind on real traffic.
 */
export const RESET_CONSUME_GLOBAL: LimitRule = { window: MINUTE, max: 30 };

/**
 * Session → JWT exchange (`/token`), per session token (stored hashed), counted
 * only for a bearer shaped like a session token. The released mobile client
 * refreshes concurrently with no single-flight guard, so bursts must pass.
 */
export const TOKEN_EXCHANGE_PER_SESSION: LimitRule = { window: MINUTE, max: 60 };

/** Each account endpoint (`/api/account`: me, revoke-sessions, delete), per user. */
export const ACCOUNT_ENDPOINT: LimitRule = { window: MINUTE, max: 60 };

/** Sign-in per normalized email, FAILED attempts only; locks the email for the window. */
export const SIGN_IN_PER_EMAIL: LimitRule = { window: MINUTE, max: 5 };

/** Sign-up per normalized email, every request. */
export const SIGN_UP_PER_EMAIL: LimitRule = { window: MINUTE, max: 3 };

/**
 * The global sign-up ceiling, max(30/min, 10 × B-1 peak per minute). 30 until
 * B-1 is measured; it must never bind on real traffic.
 */
export const SIGN_UP_GLOBAL: LimitRule = { window: MINUTE, max: 30 };

/**
 * An ALERT, never a cap (security review, batch 5, H): when this many sign-ins
 * fail in the window, every email together, apps/auth sends one Sentry event
 * per window (counts, the rate, distinct emails, hash prefixes; ids only) and
 * refuses nothing. It catches a sprayer that stays under SIGN_IN_PER_EMAIL for
 * each email, which no limit and not the list-walk alert would see. 30 per
 * minute until B-4 is measured; the owner sets the number from it.
 *
 * OWNER OPTION, NOT BUILT: a refusal ceiling on failed sign-ins could be added
 * beside it at a much higher floor (max(600 per minute, 10 x the B-4 peak)).
 * The trade-off: once tripped it refuses every sign-in, the right password
 * included, so anyone able to send that many wrong passwords can switch sign-in
 * off for every user, and it does not slow a sprayer (an attempt's outcome is
 * unknown until the password is checked). The per-email lock stays the primary
 * control.
 */
export const SIGN_IN_FAILED_ALERT: LimitRule = { window: MINUTE, max: 30 };

/** List-walk alert when this many distinct emails hit a per-email limit in the window. */
export const LIST_WALK_ALERT = { window: 10 * MINUTE, distinctEmails: 20 } as const;

/**
 * WhatsApp token exchange (spec 329), per user (keyed by the user id, never the
 * BSUID), spent on the pool before the lock. Normal use is about one exchange
 * per 15-minute token, plus one after a restart; a looping client for one user
 * hits 429 at once.
 */
export const WHATSAPP_EXCHANGE_PER_USER: LimitRule = { window: 15 * MINUTE, max: 6 };

/**
 * Google and Apple ID-token sign-in (#466, S6), every request per client IP: a
 * ceiling, counted by apps/auth on every request to the path (its own edge
 * answers included) and again by the router for those that reach it. A per-IP
 * rule on apps/auth's router is safe here, as on the verify route
 * (VERIFY_EMAIL_PER_IP), and not on the others: apps/api's /v2/users layer never calls
 * `/sign-in/social`; the app calls it directly, so the IP is the person's.
 * Many phones can share one public address behind a mobile carrier, so it is
 * high; the refusal limit below is the one that bounds guessing. It replaces
 * better-auth's built-in 3 per 10 s for `/sign-in*` (`customRules` is applied
 * after the special rules, better-auth 1.7.29
 * `dist/api/rate-limiter/index.mjs:262-278`).
 */
export const SIGN_IN_SOCIAL_PER_IP: LimitRule = { window: MINUTE, max: 60 };

/**
 * `/sign-in/social`, REFUSED attempts per client IP (#466, S6), counted by
 * apps/auth on the final answer: only a 4xx other than 429. At the limit the
 * route answers 429 for the rest of the window. Each refusal is counted
 * atomically as it is answered, and one over the limit is answered 429
 * instead, so concurrent refusals cannot pass it. A successful sign-in, a 503
 * (a database or key-endpoint outage) and a 429 never count, so a person who
 * signs in, or an outage, never spends it.
 */
export const SIGN_IN_SOCIAL_REFUSED_PER_IP: LimitRule = { window: MINUTE, max: 10 };

/**
 * `POST /api/account/apple/revoke` (#466, S10), per user, every request
 * counted, on top of ACCOUNT_ENDPOINT. Each request can cost two outbound calls
 * to Apple; a person needs one, or two after choosing the wrong Apple ID.
 */
export const APPLE_REVOKE_PER_USER: LimitRule = { window: HOUR, max: 5 };

/**
 * The most apps/auth reads of an Apple revoke body, in bytes: `{code, client}`,
 * a code of at most APPLE_REVOKE_CODE_MAX_LENGTH, is far under it.
 */
export const APPLE_REVOKE_BODY_LIMIT = 2 * 1024;
/** Apple's authorization code is far shorter; anything longer is not one. */
export const APPLE_REVOKE_CODE_MAX_LENGTH = 512;

// One-time codes (#483). At a limit on codes nobody is refused: the sign-up or
// sign-in answers as usual, nothing is issued, and a live code goes on working.

/** Codes issued per normalized email (stored hashed). All three hold. */
export const CODE_PER_EMAIL_MINUTE: LimitRule = { window: MINUTE, max: 1 };
export const CODE_PER_EMAIL_HOUR: LimitRule = { window: HOUR, max: 5 };
export const CODE_PER_EMAIL_DAY: LimitRule = { window: DAY, max: 10 };

/**
 * Codes caused per client IP. Those caused through apps/api's layer all count
 * against its one address, so some may be held back; nobody is refused for it.
 */
export const CODE_PER_IP: LimitRule = { window: HOUR, max: 60 };

/** An ALERT, never a cap: codes sent by the whole service. */
export const CODE_VOLUME_ALERT: LimitRule = { window: MINUTE, max: 30 };

/**
 * Tries at the verify route per normalized email, right or wrong, each counted
 * before its code is checked. They count only on a code that was mailed and
 * still lives: with none there is nothing to guess. Past it every try is
 * refused, the right code included, and no code is issued. Only a completed
 * password reset clears it. Three tries on each of 10 codes a day would be 900
 * a month; this leaves a guesser about 1 chance in 10,000.
 */
export const CODE_TRIES_PER_EMAIL: LimitRule = { window: 30 * DAY, max: 100 };

/**
 * Requests to the verify route per client IP, by better-auth's router. Safe
 * as a per-IP rule for the reason SIGN_IN_SOCIAL_PER_IP is: the layer never
 * calls the route.
 */
export const VERIFY_EMAIL_PER_IP: LimitRule = { window: MINUTE, max: 10 };

/**
 * The longest window of the rules below: how long better-auth's pruner keeps a
 * row after its `last_request`. Its own rows hold client IPs, so this stays at
 * an hour. CODE_PER_EMAIL_DAY and CODE_TRIES_PER_EMAIL are longer and are left
 * out on purpose: `consumeWindow` stamps a longer window's row so that the same
 * pruner deletes it when its window is over.
 */
export const LONGEST_WINDOW = Math.max(
  ...[
    DEFAULT_RULE,
    RESET_REQUEST_PER_EMAIL,
    RESET_REQUEST_GLOBAL,
    RESET_CONSUME_GLOBAL,
    TOKEN_EXCHANGE_PER_SESSION,
    ACCOUNT_ENDPOINT,
    SIGN_IN_PER_EMAIL,
    SIGN_UP_PER_EMAIL,
    SIGN_UP_GLOBAL,
    SIGN_IN_FAILED_ALERT,
    LIST_WALK_ALERT,
    WHATSAPP_EXCHANGE_PER_USER,
    SIGN_IN_SOCIAL_PER_IP,
    SIGN_IN_SOCIAL_REFUSED_PER_IP,
    APPLE_REVOKE_PER_USER,
    CODE_PER_EMAIL_MINUTE,
    CODE_PER_EMAIL_HOUR,
    CODE_PER_IP,
    CODE_VOLUME_ALERT,
    VERIFY_EMAIL_PER_IP,
  ].map((rule) => rule.window)
);

/**
 * The most apps/auth reads of a `/sign-in/social` body before it checks S2
 * (#466), in bytes. The body is an ID token (a Google or Apple JWT, about 1 to
 * 2 KB), a nonce of at most 128 characters and two names of at most 100 each:
 * under 3 KB. 16 KB is generous and still bounds what one request can make the
 * service buffer. Larger, or a stream that never ends, is the fixed 400.
 */
export const SIGN_IN_SOCIAL_BODY_LIMIT = 16 * 1024;

/**
 * better-auth router rules, keyed by the path the router sees (basePath
 * stripped). `false` switches the router's per-IP limiter off for that path,
 * the global default included (better-auth returns before choosing a bucket);
 * apps/auth's own limiters enforce the rules above instead. Absent would fall
 * back to better-auth's built-in per-IP rules (sign-in/sign-up 3 per 10 s,
 * reset request 3 per 60 s) or the default.
 *
 * The five `false` entries are exactly the better-auth paths apps/api's layer
 * calls (`lib/auth-service/legacy.ts`). The two rules, `/sign-in/social`
 * (#466) and the verify route (#483), are for paths only the app calls,
 * directly, so their per-IP limits see the person's own IP. Every other path, `/get-session` included, keeps the
 * per-IP default.
 *
 * PROPOSAL for the owner, after the baselines (security review, batch 4, D; see
 * also SIGN_IN_FAILED_ALERT's owner option):
 * with the per-IP rules gone, a client calling these paths directly from one IP
 * is bounded only by the per-email, per-session and global rules. A HIGH per-IP
 * ceiling on each would bound it again, if it is sized so the layer's aggregate
 * from apps/api's one egress IP never binds: max(600 per minute, 10 x the B-4
 * peak) for sign-in and /token, 10 x the B-1 peak for sign-up, as the global
 * ceilings are sized. A rule here would be `{ window: 60, max: N }` in place of
 * `false`. No number is chosen without B-1 and B-4.
 */
export const ROUTER_RULES: Readonly<Record<string, false | LimitRule>> = {
  '/sign-in/email': false,
  '/sign-up/email': false,
  '/request-password-reset': false,
  '/reset-password': false,
  '/token': false,
  '/sign-in/social': SIGN_IN_SOCIAL_PER_IP,
  '/email-otp/verify-email': VERIFY_EMAIL_PER_IP,
};

// Service keys (spec 329). These limits live in each key's own row (the
// api-key plugin enforces them at verify), not in `rate_limit`, and are set by
// the operator through apps/auth's service-keys script. Unlike the rules above,
// windows here are in MILLISECONDS, as the plugin stores them.

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;

/** A service key's limits, in the plugin's field names and units. */
export type KeyLimits = {
  /** Requests allowed per window. */
  readonly rateLimitMax: number;
  /** The window, in milliseconds. */
  readonly rateLimitTimeWindow: number;
  /** The daily budget: `remaining` is refilled to this every `refillInterval`. */
  readonly refillAmount: number;
  /** Always KEY_REFILL_INTERVAL: the budget is daily. */
  readonly refillInterval: number;
};

/** A key's budget refills once a day (spec 329: a daily budget). */
export const KEY_REFILL_INTERVAL = DAY_MS;

/**
 * The WhatsApp key's initial values (owner decision 3, sized by judgement in
 * plan 329): 60 per minute bounds a leaked key or a looping client within a
 * minute; 3,000 a day is hundreds of conversations at one exchange per 15
 * minutes, with headroom. The runbook's issuance command passes these.
 */
export const WHATSAPP_KEY_INITIAL: KeyLimits = {
  rateLimitMax: 60,
  rateLimitTimeWindow: 60 * SECOND_MS,
  refillAmount: 3000,
  refillInterval: KEY_REFILL_INTERVAL,
};

/**
 * What the service-keys script accepts for a key (inclusive). Wide on purpose:
 * raising a key's values never needs these to change.
 */
export const WHATSAPP_KEY_BOUNDS = {
  rateLimitMax: { min: 1, max: 100_000 },
  rateLimitTimeWindow: { min: SECOND_MS, max: DAY_MS },
  refillAmount: { min: 1, max: 10_000_000 },
} as const;

// The WhatsApp exchange's session and transaction (spec 329), in MILLISECONDS.

/** A session the exchange signs from must outlive the token's `exp` by at least this much. */
export const SESSION_MARGIN = 5 * 60 * SECOND_MS;

/**
 * The exchange's `lock_timeout`: a held user row fails one request, not the pool.
 * Owned by `apps/auth/scripts/probes/exchange-outage-probe.ts` (real Postgres):
 * pglite has one connection and cannot hold a lock from another.
 */
export const EXCHANGE_LOCK_TIMEOUT = 2 * SECOND_MS;

/** The exchange's `statement_timeout`, for any slow statement in its transaction. */
export const EXCHANGE_STATEMENT_TIMEOUT = 5 * SECOND_MS;

// The WhatsApp exchange route (spec 329). The alert numbers are ALERTS, never
// caps: each sends one Sentry event (key ids, counts, windows) and
// refuses nothing. They sit well below the key's own caps, so a surge is seen
// before anything is refused.

/**
 * How long a successful `auth.apikey` relation check is trusted, in ms. Every
 * plugin refusal runs the check, so an outage the plugin reports as an unknown
 * key is a 500, not a 401; this bounds that cost under an unknown-key flood,
 * and is also the length of the misclassification residual. Its outage
 * behaviour is owned by `apps/auth/scripts/probes/exchange-outage-probe.ts`
 * (database stopped under a production-mode service).
 */
export const APIKEY_RELATION_CHECK_TTL = 5 * SECOND_MS;

/**
 * The exchange's request body limit, in bytes: `bsuid` ≤ 256 plus JSON, with room
 * for the `phone_number` the consumer may still send (accepted and ignored).
 */
export const EXCHANGE_BODY_LIMIT = 1024;

/**
 * Per-key alert: this many exchanges inside one of the key's rate-limit
 * windows (the plugin's `requestCount`; 60 s for WHATSAPP_KEY_INITIAL). One
 * third of WHATSAPP_KEY_INITIAL.rateLimitMax.
 */
export const WHATSAPP_EXCHANGE_KEY_ALERT = 20;

/**
 * Per-key alert: this many exchanges since the key's last daily refill
 * (`refillAmount − remaining`). One third of WHATSAPP_KEY_INITIAL.refillAmount.
 */
export const WHATSAPP_EXCHANGE_DAILY_ALERT = 1000;

/**
 * The window of the exchange's in-process alerts, in seconds: the 401 volume,
 * and once-per-window events for USAGE_EXCEEDED, RATE_LIMITED, an ineligible
 * user and an unresolvable service user.
 */
export const EXCHANGE_ALERT_WINDOW = 5 * MINUTE;

/**
 * apps/auth's floor on its unexpected-5xx Sentry events (#470), in seconds,
 * per place a 5xx is answered (the Better Auth router, each account endpoint,
 * each key route, /health): the first 5xx in a window is sent at once, the
 * rest are counted and their number rides on the next window's first event.
 * One minute: a new fault still shows within seconds, and an outage, in which
 * every request and every health probe is a 5xx, costs one event per place
 * per minute instead of one per request. Every 5xx is still logged.
 */
export const SERVER_ERROR_EVENT_WINDOW = SERVER_ERROR_EVENT_WINDOW_SECONDS;

/** 401s from the exchange in one EXCHANGE_ALERT_WINDOW. A healthy consumer sees none outside a rotation. */
export const EXCHANGE_UNAUTHORIZED_ALERT: LimitRule = { window: EXCHANGE_ALERT_WINDOW, max: 20 };

// The MCP verify route (#314): apps/api asks apps/auth whether an `ansari-mcp`
// key is good. The key's own caps (MCP_KEY_INITIAL, enforced by the plugin at
// verify) are the throttle; the alert numbers below are ALERTS, never caps,
// on the same terms as the WhatsApp exchange's, and use EXCHANGE_ALERT_WINDOW.

/**
 * The `ansari-mcp` key's initial values (plan 314, by judgement until the
 * owner's `threads.client` numbers land; changed with `update-limits`, no
 * deploy). 120 per minute equals apps/api's per-IP cap on the route; the key's
 * window is global, so it is the burst ceiling for all MCP traffic together.
 * 5,000 a day is the daily Gemini ceiling for all MCP traffic, with room.
 */
export const MCP_KEY_INITIAL: KeyLimits = {
  rateLimitMax: 120,
  rateLimitTimeWindow: 60 * SECOND_MS,
  refillAmount: 5000,
  refillInterval: KEY_REFILL_INTERVAL,
};

/**
 * What the service-keys script accepts for an `ansari-mcp` key (inclusive).
 * Its own constant, with WHATSAPP_KEY_BOUNDS's wide values: raising a key's
 * values never needs these to change, and changing one service's bounds never
 * moves the other's.
 */
export const MCP_KEY_BOUNDS = {
  rateLimitMax: { min: 1, max: 100_000 },
  rateLimitTimeWindow: { min: SECOND_MS, max: DAY_MS },
  refillAmount: { min: 1, max: 10_000_000 },
} as const;

/**
 * Per-key alert: this many verifies inside one of the key's rate-limit windows
 * (the plugin's `requestCount`). One third of MCP_KEY_INITIAL.rateLimitMax.
 */
export const MCP_VERIFY_KEY_ALERT = 40;

/**
 * Per-key alert: this many verifies since the key's last daily refill
 * (`refillAmount − remaining`). One third of MCP_KEY_INITIAL.refillAmount.
 */
export const MCP_VERIFY_DAILY_ALERT = 1666;

/** `valid: false` answers from the verify route in one EXCHANGE_ALERT_WINDOW. A healthy MCP server sees none outside a rotation. */
export const MCP_VERIFY_UNAUTHORIZED_ALERT: LimitRule = { window: EXCHANGE_ALERT_WINDOW, max: 20 };

// The `api` key (#441): apps/api's `/v1/chat/completions` asks the same
// verify route about an `api` key, once per request. Its first client is the
// leaderboard harness, and a benchmark run is
// a planned burst of 10,000 or more requests, so these numbers are sized for a
// run and not by the one-third rule above: an alert that fired on every run
// would be ignored.

/**
 * An `api` key's initial values (spec 441 §2, approved by the owner
 * 2026-11-30; changed with `update-limits`, no deploy). 300 per minute lets a
 * harness with many parallel workers run, and bounds a leaked key to 300
 * facilitator runs a minute. 50,000 a day is two full runs of a
 * 10,000-question benchmark on each of the two served model ids (40,000),
 * with 10,000 for retries and for the refused attempts that reach apps/auth:
 * the plugin spends one unit of budget on a verify it then refuses for the
 * window.
 */
export const API_KEY_INITIAL: KeyLimits = {
  rateLimitMax: 300,
  rateLimitTimeWindow: 60 * SECOND_MS,
  refillAmount: 50_000,
  refillInterval: KEY_REFILL_INTERVAL,
};

/**
 * What the service-keys script accepts for an `api` key (inclusive).
 * Its own constant, with the other services' wide values, on MCP_KEY_BOUNDS's
 * terms.
 */
export const API_KEY_BOUNDS = {
  rateLimitMax: { min: 1, max: 100_000 },
  rateLimitTimeWindow: { min: SECOND_MS, max: DAY_MS },
  refillAmount: { min: 1, max: 10_000_000 },
} as const;

/**
 * Per-key alert: this many verifies inside one of the key's rate-limit windows.
 * Two thirds of API_KEY_INITIAL.rateLimitMax: a healthy run is expected
 * to stay below it.
 */
export const API_VERIFY_KEY_ALERT = 200;

/**
 * Per-key alert: this many verifies since the key's last daily refill. Above
 * one day's expected use (two runs), so an ordinary run raises nothing.
 */
export const API_VERIFY_DAILY_ALERT = 30_000;

/**
 * The default of apps/api's service-wide per-IP cap, requests per minute
 * (`API_IP_RATE_LIMIT_PER_MINUTE` there; a test in apps/api pins the two
 * equal). apps/auth cannot read apps/api's variable, so the service-keys
 * script compares a key's rate with this default and says so.
 */
export const API_IP_CAP_DEFAULT_PER_MINUTE = 600;

/**
 * The most requests a key's rate limit lets through in any one minute. The
 * per-IP cap is per minute and a key's window is 1 second to 24 hours, so the
 * two are compared as rates and never as `--rate-max` alone: 500 per 5 s is
 * 6,000 a minute, and 500 per hour can still all arrive in one minute.
 */
export function maxPerMinute(l: { rateLimitMax: number; rateLimitTimeWindow: number }): number {
  const MINUTE_MS = 60 * SECOND_MS;
  return l.rateLimitTimeWindow >= MINUTE_MS ? l.rateLimitMax : l.rateLimitMax * Math.ceil(MINUTE_MS / l.rateLimitTimeWindow);
}

/**
 * Plain `valid: false` answers to `api` key requests in one
 * EXCHANGE_ALERT_WINDOW. A disclosed limit answer is not counted: a burst at
 * the key's window is expected and is not a sign of guessing.
 */
export const API_VERIFY_UNAUTHORIZED_ALERT: LimitRule = { window: EXCHANGE_ALERT_WINDOW, max: 20 };

/** The verify route's request body limit, in bytes: a key ≤ VERIFY_KEY_MAX_LENGTH and the permissions, as JSON. */
export const VERIFY_BODY_LIMIT = 1024;

/**
 * The longest key the verify route passes to the plugin. A real key is its
 * prefix and 64 letters; anything longer is answered `valid: false` unread.
 */
export const VERIFY_KEY_MAX_LENGTH = 256;
