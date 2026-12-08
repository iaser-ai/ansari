# air-470 thread — apps/auth 5xx to Sentry

## 2026-12-08 — reproduction on parent (c8ad218a), before any change
Failing adapter (pglite query/exec/transaction reject with a planted message), routes hit through the app:
- Paths with a `false` ROUTER_RULE (sign-in/email, sign-up/email, request-password-reset): error inside the endpoint
  -> better-call `router.mjs:94` prints `# SERVER_ERROR:` raw (drizzle "Failed query ... params ..."), empty 500, no content-type.
- Every other router path (get-session, jwks, sign-out, ...): better-auth's rate limiter runs in the router's `onRequest`
  (`api/index.mjs:166-175`, `rate-limiter/index.mjs:292-304`), outside better-call's try, so the error escapes
  `auth.handler` and Express's finalhandler (2.1.1) answers: 500 text/html page; logs `err.stack` raw unless env=test.
- `onAPIError.throw: true` makes both shapes reject `auth.handler` identically, so one wrapper cannot keep both bodies.
Escalated to the architect with options; waiting.

## 2026-12-08 — architect chose option 1; implemented
- `onAPIError: { throw: true }` in createAuth; `authHandler` (apps/auth/src/server-errors.ts, exported for #466) wraps
  auth.handler: a throw -> log {name, code}, one scrubbed Sentry event, better-call's empty 500. A 5xx Response
  (APIError) passes through, logged by status and reported once. `unhandledError` is the last Express middleware.
- account / service-verify / whatsapp keep their JSON 500s and report from fail() (and the exchange's direct 500s).
- Surprise: Sentry's ContextLines integration sends source lines around frames, so test fixtures written as literals
  in the test file showed up in events. Fixtures are joined at run time. In production the lines are service source.
- Surprise: setAuthEnv forces NODE_ENV=test; the production-shaped app is built separately with NODE_ENV=production.
- Revert run (parent src, new test, expect.soft): 21 assertions fail; '# SERVER_ERROR' cannot fail for (A) by nature.
- tests/service-verify.test.ts needs apps/auth/.env.ci loaded (getEnv at collection), pre-existing.

## 2026-12-08 — PR #477, CMAP iteration 1
- gemini: skipped (agy CLI not installed). codex: REQUEST_CHANGES. claude: findings, no blocking defect in the mechanism.
- Fixed: /health's 503 now reported (`health`); call sites read only after the stack's exact `String(err)` header (a
  message line shaped like a frame could pass the old filter; V8 formats `stack` lazily, so a stale header = no frames);
  direct tests for `unhandledError` (4xx passes through, 5xx scrubbed with status); whatsapp outcome 500s tagged by
  kind (a report carries no message, so `new Error('label')` labels were dropped); `onAPIError` pinned in
  packages/auth options.test.ts. Each new check mutation-tested.
- Open for the architect: /health 503s are one event per probe during a DB outage (no fire-once window).

## 2026-12-08 — architect review at ac8c9a57: three changes
- Floor: per `where`, first 5xx in SERVER_ERROR_EVENT_WINDOW (60 s, limits.ts) is sent, the rest counted, the next
  event carries `extra.suppressed`. Log line stays per 5xx. createApp builds one reporter and threads it to every
  route/handler (an AppOptions override for tests). `createFixedWindowTally(windowMs, now)` extracted from
  createKeyAlerts unchanged (#466 will reuse it).
- Exchange `ineligible`: report removed, its alert is its report. user-gone / unhandled outcome keep theirs.
- Real driver errors: V8 formats `stack` on first read, so pg-protocol's DatabaseError (name set after super) and
  drizzle's DrizzleQueryError both have header === String(err) and keep frames; tests use the installed classes.
  No 'Error: ' + message fallback added, since nothing here needs it.
- Mutations: always-send, no suppressed count, one tally key for all places, ineligible re-reported: each caught.

## 2026-12-09 — owner: one helper for log + report
- The reporter now logs too: `report(where, err, logAs?)` writes `<logAs> {name, code}` for every 5xx (default
  `<where> failed:`), then floors the Sentry event. Every route and handler makes one call; the routes keep their
  existing log text through `logAs`. No route calls console.error for a 5xx any more. The exchange's user-gone and
  unhandled-outcome 500s now get a log line they lacked.
- Direct authHandler tests for its 5xx-Response pass-through (untested until now) and the empty 500 on a throw.
- Mutation: dropping the helper's log line fails 10 tests.
- limits.test.ts's two 30 s timeouts in a full local run are load: both take ~9.8 s alone, the same on the parent.
- Owner asked whether apps/api needs the same: yes, as its own issue; details sent to the architect privately.
