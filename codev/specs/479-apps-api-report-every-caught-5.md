# Specification: apps/api: report every caught 5xx to Sentry, with one scrubbed shape for logs and events

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

## Problem Statement

`apps/api` tells its operators about failures in two unrelated ways, and neither
follows a rule.

- **Reporting.** An error that escapes a route reaches Sentry through
  `src/instrumentation.ts` (`Sentry.captureRequestError`). A few routes also call
  `Sentry.captureException` themselves. Most route handlers do neither: they
  catch their own errors, answer a 5xx, and no event is sent. An operator
  learns of those failures only by reading logs.
- **Shape.** What a log line or an event carries for an error is decided at each
  call. `lib/log.ts` (`safeErrorMeta`) gives the house shape, an error's type
  name and code, and some log lines use it; the rest, and every capture call,
  do not go through it. The backend rule is "no user content in logs or Sentry"
  (`apps/api/CLAUDE.md`), and today nothing enforces it at the point where an
  error leaves the process.
- **Volume.** Once every 5xx is reported, an outage (the database, apps/auth,
  the model provider) makes every request an event. Without a limit the outage
  floods the Sentry project and spends its quota.

`apps/auth` had the same three problems and got one answer in #470 (PR #477):
one call per 5xx, one scrubbed shape, a per-place floor on events. This spec
brings `apps/api` to that shape.

Affected: the operators (who miss failures today), the owner (who answers for
what leaves the service), and every later change to `apps/api`, which today has
no single place to report from.

## Current State

- `src/instrumentation.ts` exports `onRequestError = Sentry.captureRequestError`.
  It receives the error as thrown.
- `sentry.server.config.ts` initialises Sentry with `SENTRY_REQUEST_PRIVACY`
  (`lib/sentry-scrub.ts`, issue #333), which scrubs the *request* an event
  carries. Nothing scrubs the *error* an event carries.
- 23 route files under `src/app/api/`, plus the engine in `lib/` (the
  facilitator, the model clients, the search tools, auth and database helpers).
  `console.error` / `console.warn` and `Sentry.capture*` calls are spread across
  both trees, each written by hand.
- Most route handlers end in a `catch` that logs and answers
  `{ detail: "<fixed text>" }` with a 5xx, and send no event. The streamed chat
  routes, the chat-completions route, `mcp-complete`, the facilitator, the
  thread-naming job and the API-key gate capture on their own.
- The shared auth helpers answer `503 Authentication service unavailable` when
  apps/auth cannot be reached; `/api/health` answers 503 when its check fails.
  Neither sends an event.
- A failure in the facilitator can be captured in the facilitator and again by
  the route that answers it.
- Nothing limits how many events one place sends.
- `apps/auth/src/server-errors.ts` and `createFixedWindowTally` in
  `apps/auth/src/alerts.ts` (PR #477) hold the pattern: `errorMeta`,
  `scrubbedError(where, err)` (a fresh `Error` with the original's name,
  `where` and code as its message, and the original's call-site lines only),
  and `createServerErrorReporter` (always one log line; an event for the first
  5xx at `where` in a window; the count held back rides on the next event as
  `suppressed`). They live inside the `apps/auth` app, which `apps/api` cannot
  import; `apps/api` does not depend on `@ansari/auth`.

## Desired State

### R1. Every 5xx answer is reported once, named by the place it was answered

Each place in `apps/api` that builds a 5xx answer (500, 502, 503) calls one
function, the **reporter**, once, with its **place** and the error (or, where
there is no error value, a named condition). That covers the route handlers'
own `catch` answers, the shared helpers that answer for many routes (the
auth-unavailable 503s, the key-verify 503s), and `/api/health`.

- A **place** is a constant string naming where the answer is built: a route
  and method (`POST /api/v2/threads`), a route stage where one handler answers
  from several (`POST /api/v2/threads/[id]/chat stream`), or a shared helper
  (`require-user`). It is always a route *pattern*, never a path with its ids,
  and never built from request data, so the set of places is fixed and small.
- A shared helper is one place. An apps/auth outage is then one event per
  window, not one per route.
- **Once.** One failure is one report. Where the engine fails beneath a route
  (the facilitator, a model client), the engine hands the failure up and the
  place that answers reports it; the engine does not also send an event. The
  mechanism is in R4 (a reported error is marked, and a marked error is never
  sent again).
- 4xx answers are not reported by this work. Diagnostic events that exist today
  for conditions that are not a 5xx keep existing (R2 gives them their shape).

### R2. One shape for what is logged and what is sent

One module in `apps/api` is the only code that writes to `console` or calls a
Sentry capture function. Everything else calls it.

- **An error** is logged and sent as: its type name, its code, and its call
  sites. Never its message, its cause, or its own properties. The name and code
  are `safeErrorMeta`'s (`lib/log.ts`: `constructor.name`, and the string `code`
  found on the error or down its `cause` chain). The event is #477's
  `scrubbedError`: a fresh `Error` named for the original, whose message is the
  place and code, whose stack is the original's call-site lines only, and with
  no cause.
- **A log line** is a fixed text plus that error shape and, optionally, named
  fields. Fields are ids, counts, statuses, durations and fixed vocabulary. A
  field whose value is an `Error` is reduced to the error shape by the module
  itself; text taken from an error's message is not a field.
- **A diagnostic event** (today's `captureMessage` calls: a degraded search
  tool, a history desync, an empty model answer, and the like) is a fixed
  message, a level, and fields under the same rule. Its message never contains
  request data.
- **The uncaught path.** `onRequestError` in `src/instrumentation.ts` stops
  being `Sentry.captureRequestError` and becomes the reporter, under the place
  `uncaught <route pattern>` (the pattern Next supplies; never the request
  path). The request scrub of #333 keeps applying to every event.
- **Route handlers hand on only scrubbed errors.** Every exported route handler
  is wrapped once: an error that escapes it is reported and rethrown as its
  scrubbed form, already marked as reported. Next then answers exactly as it
  does today, and what Next itself logs for that error is the scrubbed shape.
  `src/middleware.ts` follows the same rule.
- **Backstop.** Sentry's `beforeSend` in `sentry.server.config.ts` checks every
  outgoing event: an exception on it that the module did not build has its
  message removed (type and frames stay). An event raised by the SDK itself or
  by a dependency therefore cannot carry an error's message, whatever path it
  took.

Request tagging that is not a capture (`Sentry.setTag`, `Sentry.setUser` with
the user id) is unchanged. Breadcrumbs are already off service-wide (#333).

### R3. A floor on events

Events that carry an error are limited **per place**, as in #477:

- A place's window opens at its first report, which is sent at once.
- Every later report at that place inside the window is logged and counted,
  not sent.
- The first report after the window ends is sent and carries the count held
  back since the last event, as the number `suppressed` (0 when none).
- The window is 60 seconds (the value of `SERVER_ERROR_EVENT_WINDOW`).
- **Every failure is always logged**, floored or not.

The floor is in process memory. Its limits, stated as they are:

- With N instances, a place can send up to N events per window.
- A restart forgets the window and the count held back: the next failure is
  sent at once, and that count is lost. This errs loud.
- A count held back is carried only by a *later* event at the same place. If
  no later failure comes, it appears in the logs only.
- Two failures at one place in the same tick: one is sent, one is counted
  (Node runs the reporter to completion; there is no interleaving).

Diagnostic events (no error value) keep the frequency they have today; the
floor does not apply to them.

### R4. Contracts

**The event** (identical to apps/auth's, so one Sentry search serves both):

| Field | Value |
|---|---|
| exception type | the original error's type name (`safeErrorMeta(err).name`) |
| exception value | `<place>` or `<place> (code <code>)` |
| stack | the original's call-site lines only; none if the stack does not start with the error's own header |
| level | `error` |
| tag `server-error` | `<place>` |
| extra `suppressed` | number of reports at this place held back since its last event |
| request | as scrubbed by `scrubRequestEvent` (#333), unchanged |

**The log line**: `<place> failed:` (or a text the caller fixes) followed by
`{ name, code? }` and any fields. One line per report.

**The mark.** The module remembers each error it has reported and each scrubbed
error it has built (by object identity, held weakly). The reporter skips the
event, not the log line, for an error already marked; `beforeSend` recognises a
module-built exception by the same mark.

**Where the shared code lives.** The framework-free parts of #477 (the
fixed-window tally, the call-site reader, `scrubbedError`, and the floor) move
to one workspace package that both services import, each passing its own
`errorMeta` and its own `send`. `apps/auth` keeps its exports and behaviour;
its existing #470 suite is the proof. The `apps/api` module (in `lib/`, beside
`log.ts` and `sentry-scrub.ts`) supplies `safeErrorMeta` and the
`@sentry/nextjs` send. See Approach 1 and the first open question.

**Failure of the reporter itself.** The reporter never throws into a request:
with Sentry disabled or no DSN (tests, a self-hosted install) it logs and sends
nothing; if sending throws, the failure is logged in the same shape and the
answer is unaffected.

### R5. The streamed chat routes keep reporting mid-stream failures

After a streamed answer has begun (status 200 already sent), a failure is
still reported, at the stream's own place, through the reporter and under the
floor. The `error` event the client receives on the stream is unchanged. What
counts as a failure today (and what does not, such as the client going away)
is unchanged.

### R6. No response changes

Every status, body and header a client receives today for a failure is the
same after this work, on every route, including the bodies of the streamed
`error` events. This spec changes what operators see, never what clients see.
If the work shows that a response *should* change, that is a separate issue,
raised with the architect and not made here.

## Success Criteria

- [ ] Every place that answers a 5xx sends exactly one event for the first
      failure in a window, tagged `server-error: <place>`; shown by a test per
      place with a planted failure and Sentry's real pipeline (only the
      transport replaced).
- [ ] A planted failure whose message, cause and properties carry marker
      strings produces no log line and no event containing any marker, on every
      path: a route's own `catch`, a shared helper, the facilitator beneath a
      route, a mid-stream failure, an escaped error (wrapper and
      `onRequestError`), and an event not built by the module (the backstop).
- [ ] The event has the R4 shape: type, value, call-site frames from the
      original error, `suppressed`, no cause.
- [ ] Floor: at one place, a second failure inside the window sends nothing
      and is logged; the first failure after the window carries
      `suppressed: <n>`; two places do not share a window.
- [ ] A facilitator failure beneath each route that runs it yields exactly one
      event.
- [ ] A mid-stream failure on each streamed chat route yields one event at the
      stream's place, and the stream's `error` event is byte-identical to
      today's.
- [ ] Response pin: for every 5xx answer site, a test asserting status, body
      and content type exists and passes on the commit *before* any reporting
      change, and passes unmodified on the final commit.
- [ ] A source scan fails if any file under `apps/api/src` or `apps/api/lib`
      other than the module calls `console.*` or `Sentry.capture*`, and fails
      if a `route.ts` exports a handler that is not wrapped. The scan is itself
      tested against a known-bad line and a known-good near-miss, and reports
      hit counts.
- [ ] Every check above is shown to fail when its fix is reverted and to pass
      when restored; the review records each revert and its result.
- [ ] `apps/auth`'s existing suites pass unchanged after it imports the shared
      package.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass from a
      cold cache; the shared package is in `turbo.json` `globalDependencies`
      and reaches every image that needs it.
- [ ] No database migration, no new environment variable.

## Constraints

- **No response changes** (R6): every status and body a client sees today is
  pinned before and after.
- **The streamed chat route keeps reporting mid-stream failures** (R5).
- **Security review:** `lib/auth-service/` and `src/middleware.ts` are reviewed
  by the auth/security owner. (The issue names the first as
  `src/lib/auth-service/`; the directory is `apps/api/lib/auth-service/`.)
  Changes there are kept to the reporting calls.
- **Public repository.** The spec, plan, commits and PR describe the work.
  None lists which calls carry what today.
- No migration is expected. If one proves necessary the work stops and the
  architect is told first. Never `db:push`.
- `apps/api` reaches apps/auth only over HTTP (arch-critical). A shared
  package of pure functions does not change that; `apps/api` must not gain a
  dependency on `@ansari/auth`.
- Turborepo strict mode: a new shared package must be listed in
  `globalDependencies`, and Railway watch paths already cover `packages/**`.
- The mobile and legacy contracts are frozen (`tests/contract/`).
- `apps/eval` imports `lib/` through `@/`; it must still typecheck and run,
  with no Sentry requirement of its own.
- Community PR #446 touches `apps/api` (including the facilitator and one new
  route) and may merge first: expect a rebase, and bring any place it adds
  under R1 and R2.

## Assumptions

- "Every `console.error`/`console.warn` and every capture call in `src/`" in
  the issue means the service's own source: `apps/api/src` **and**
  `apps/api/lib` (the issue counts the facilitator, which is in `lib/`). Tests,
  `scripts/` and `apps/eval` are outside.
- "Every caught 5xx" includes 502 and 503 answers, as #470 included
  `/health`'s 503.
- The scan covers every `console` method, not only `error` and `warn`: one
  module that owns output is simpler to hold than a rule with exceptions.
- PR #477 is merged (it is, on `develop`).
- `@sentry/nextjs` v10 and Next 15 as pinned today; `onRequestError` receives
  the route pattern in its context argument.
- Sentry's `beforeSend` receives the original exception in its hint, which is
  what the backstop reads.

## Solution Approaches

### Approach 1: A shared package for the pure parts, one reporting module in apps/api (recommended)

Move the tally, the call-site reader, `scrubbedError` and the floor out of
`apps/auth/src` into a small workspace package with no Sentry or framework
dependency; both services import it and pass their own `errorMeta` and `send`.
`apps/api` adds one module that owns `console` and capture calls, a route
wrapper, the `onRequestError` replacement and the `beforeSend` backstop.

- Pros: one implementation of the floor and the scrub, so the two services
  cannot drift; the event shape is the same by construction; #477's tests keep
  guarding the shared code.
- Cons: touches `apps/auth` (imports only) right after #477; one more package
  in the build graph, with the cache-key and image obligations that brings.
- Risk: low to medium. The apps/auth change is mechanical and its suite is
  production-shaped.

### Approach 2: Copy the helper and the tally into apps/api

Reproduce the ~80 lines in `apps/api/lib`, with their tests.

- Pros: `apps/auth` untouched; no build-graph change.
- Cons: two copies of privacy-relevant code that must stay equal, with nothing
  that makes them. A later fix to one is a silent gap in the other.
- Risk: low now, growing with time. A test comparing the two files could hold
  them equal, at which point a package is less work.

### Approach 3: Scrub centrally in `beforeSend` only, leave call sites alone

Rewrite every outgoing exception in `beforeSend`, and patch `console` to
reduce `Error` arguments.

- Pros: smallest diff; no route file changes.
- Cons: does not make the unreported 5xx answers reported (R1), gives no place
  names and no floor per place; patching `console` is a process-wide side
  effect that is hard to test and easy to bypass with a formatted string.
- Risk: meets one of three requirements. Kept only as the backstop inside
  Approach 1.

### Within Approach 1: who reports an engine failure

- **The answering place reports (recommended).** The facilitator hands its
  failure up with the error; the route reports it under its own place. One
  event, named for the route, with the original call sites.
- **The engine reports.** One `facilitator` place for every route. Simpler in
  the routes, but the event no longer says which route failed, and the route
  must know not to report again.

## Open Questions

**Critical**

- None.

**Important**

1. **Shared package or copy?** Approach 1 edits `apps/auth` imports. If the
   owner prefers `apps/auth` untouched so soon after #477, Approach 2 with an
   equality test is the fallback. Recommended: Approach 1. The spec's
   contracts are the same either way.
2. **Scope of the scan.** `apps/api/lib` and all `console` methods are
   assumed in scope (see Assumptions). If the owner wants only `src/` and only
   `error`/`warn`, R2 narrows accordingly.

**Nice-to-know**

3. Whether the 60 second window should be configurable per service. Assumed
   no: one constant, as in apps/auth.
4. Whether diagnostic events should be floored too. Assumed no (unchanged
   frequency); it can follow once their volume is seen.

## Test Scenarios

Production-shaped where the behaviour depends on it (Sentry's default
integrations on, the service's own options, only the transport replaced;
`NODE_ENV=production` for the escaped-error path), following
`apps/auth/tests/server-errors-sentry.test.ts` and `apps/api/tests/sentry/`.
Markers are assembled at run time so source context lines cannot satisfy or
break a check.

1. **Caught 5xx, each place.** Plant a driver-shaped error (query text and a
   marker in the message, a code on its cause). Expect: the pinned response;
   one log line with `{ name, code }`; one event with the R4 shape; no marker
   anywhere.
2. **Shared helper outage.** apps/auth unreachable: several routes answer 503;
   one event at the helper's place, the rest counted.
3. **Health.** A failing check answers 503 and is reported.
4. **Floor.** Three failures at one place in a window: one event, three log
   lines. Advance the clock past the window: next event carries
   `suppressed: 2`. A second place has its own window. A fresh reporter (a
   restart) sends at once.
5. **Engine beneath a route.** A facilitator failure under each route that
   runs it: one event, the route's place, original call sites.
6. **Mid-stream.** Failure after the first streamed chunk: the `error` event
   on the stream equals today's; one event at the stream's place; a second
   within the window is counted.
7. **Escaped error.** A throw outside a handler's own `catch`: the wrapper
   reports and rethrows the scrubbed error; `onRequestError` receives it and
   sends nothing more; Next's answer equals today's.
8. **Uncaught without the wrapper** (`onRequestError` called directly with a
   raw error): one scrubbed event under `uncaught <route pattern>`; the path's
   ids and query never appear.
9. **Backstop.** `Sentry.captureException(rawError)` called directly in a test:
   the event that leaves has no message.
10. **Fields.** A log line or diagnostic event given an `Error` as a field
    carries `{ name, code }` for it.
11. **Reporter failure.** `send` throws: the response is the pinned one; the
    failure is logged in shape.
12. **Sentry off.** No DSN: log line written, nothing sent, no throw.
13. **Stacks that lie.** An error whose message was changed after
    construction, or whose message itself looks like a call site: no message
    text in the frames (as #477).
14. **Scan.** Fails on a planted `console.error` in a route and on an
    unwrapped handler; passes on a near-miss (the word in a comment or
    string); prints hit counts.
15. **Reverts.** Each of 1 to 14 is run with its fix reverted (red) and
    restored (green).
16. **Neighbours.** `apps/auth` suites, `tests/contract/`, the #333 Sentry
    suites and `apps/eval` typecheck all pass.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A response changes by accident while a `catch` is rewritten | Medium | High | Pin tests land first and pass unmodified at the end (R6) |
| Less diagnostic detail: an event no longer carries the error's message | Certain | Medium | Type, code, place and original call sites remain; fields carry ids and counts; accepted, as in #470 |
| A place is missed, or a later route bypasses the module | Medium | Medium | Source scan for `console`/capture calls and unwrapped handlers; `beforeSend` backstop for shape |
| The floor hides a second, different failure at the same place | Medium | Low | Every failure is logged with name and code; `suppressed` shows that more happened |
| Moving shared code changes apps/auth behaviour | Low | High | Imports only; its production-shaped suite must pass unchanged; fallback is Approach 2 |
| New package missing from the cache key or an image | Low | High | `globalDependencies` entry; cold-cache build of every image that imports it |
| Double events from the SDK's own instrumentation plus the reporter | Medium | Low | The mark (R4), tested per path (scenarios 5, 7) |
| PR #446 lands mid-work with new log and capture calls | Medium | Low | Rebase; the scan names anything new |
| The wrapper alters streaming or handler typing | Low | High | Wrapper only observes a rejection and rethrows; streaming pin (scenario 6) and typecheck |

## References

- Issue #479; #470 and PR #477 (the same work in `apps/auth`):
  `apps/auth/src/server-errors.ts`, `apps/auth/src/alerts.ts`
  (`createFixedWindowTally`), `apps/auth/tests/server-errors-sentry.test.ts`.
- Issue #333: `apps/api/lib/sentry-scrub.ts`, `apps/api/tests/sentry/`.
- Issue #19: `apps/api/lib/log.ts` (`safeErrorMeta`).
- Related: #469 (source maps), #472 (release on events).
- `codev/resources/lessons-critical.md`: never log a raw driver error; loud
  failures over quiet checks; negative-test every scan; production-shaped
  tests for production-only rules.
