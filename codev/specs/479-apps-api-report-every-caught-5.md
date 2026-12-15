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

- **Failure answers** (added 2026-12-15 by the owner's word, #489). Failure
  answers carry fixed wording instead of an error's own text.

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

Each place in `apps/api` that builds a 5xx answer (any status from 500 to
599; today 500, 502 and 503 are in use) calls one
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
- **Once.** One failure is one report: one log line and at most one event.
  Where the engine fails beneath a route, the place that answers reports it
  and the engine does not. Today the facilitator reports its own failure and
  yields an `error` event that carries only the text for the user, so this is
  a change to an internal contract, set out in R4 (*The engine's error event*).
  The mark in R4 makes a second report of the same error a no-op.
- **A route added later is covered without being listed.** The rule does not
  rest on an inventory. The wrapper every handler must have (R2) sees each
  answer on its way out: a 5xx that the reporter was not told about during
  that request is reported by the wrapper itself, under the handler's place,
  and the test suite treats that fallback firing as a failure. A handler that
  is not wrapped fails the source scan. Together: a new handler either goes
  through the reporter or fails a check.
- **The wrapper's own report.** When the wrapper reports a 5xx it was not told
  about, it has an answer and no error value. It reports the named condition
  `UnreportedServerError` with the status as its code: the event's type is
  that name, its value `<place> (code <status>)`, and it has no frames; the
  log line is `<place> failed: { name: 'UnreportedServerError', code: '<status>' }`.
- **A caught failure that answers no 5xx is reported the same way.** Some
  failures are caught and the request still succeeds, or there is no request
  (a background job, a write that is allowed to fail). Each such catch is a
  place of its own, named for what failed (`thread-naming`, for example), and
  goes through the reporter and under the floor (R3) like any other. A
  recovery that is itself the designed path (a retry, a fallback model) is a
  diagnostic event, not a report.
- 4xx answers are not reported by this work. Diagnostic events that exist today
  for conditions that are not a 5xx keep existing (R2 gives them their shape).

### R2. One shape for what is logged and what is sent

One module in `apps/api` is the only code that writes to `console` or calls a
Sentry capture function. Everything else calls it.

- **An error** is logged and sent as: its type name, its code, and its call
  sites. Never its message, its cause, or its own properties. The name and code
  are `safeErrorMeta`'s (`lib/log.ts`: `constructor.name`, and the string `code`
  found on the error or down its `cause` chain), each passed only if it has
  the form of a token: a name that is an identifier of at most 64 characters
  (otherwise `Error`), a code of at most 64 characters from letters, digits
  and `_ . : -` (otherwise no code). The guarantee is that bound, not more: a
  name or code is short and cannot hold spaces, quotes or an address, but a
  value of that form set on an error is passed as it is. The event is #477's
  `scrubbedError`: a fresh `Error` named for the original, whose message is the
  place and code, whose stack is the original's call-site lines only, and with
  no cause.
- **A log line** is a fixed text plus that error shape and, optionally, named
  fields. Fields are ids, counts, statuses, durations and fixed vocabulary. A
  field whose value is an `Error`, at any depth, is reduced to the error shape
  by the module itself; text taken from an error's message is not a field.
  What enforces this: what a caller may pass is strings, numbers, booleans,
  null, `Error` values, and arrays and plain objects of those; what the module
  writes is the same with every `Error` replaced by its error shape. Two
  types, input and output. A string field's *content* is the caller's
  responsibility and is checked by review of each call in this work, not by a
  mechanism.
- **A diagnostic event** (today's `captureMessage` calls: a degraded search
  tool, a history desync, an empty model answer, and the like) is a message, a
  level, and fields under the same rule. Its message is fixed text, or fixed
  text with a word from a closed vocabulary the code defines (a tool's name, a
  reason, a route), as several are today; those messages keep their text, so
  their grouping in Sentry is unchanged. It never contains request data or
  text from an error.
- **Log texts another package reads stay as they are.** `apps/eval` captures
  this service's `console.warn` and `console.error` lines by replacing those
  functions at run time and counts lines by fixed phrases
  (`apps/eval/lib/score.ts`). So the module writes through the live
  `console` at each call, never a reference taken at load, and every phrase
  `apps/eval` matches is kept byte for byte as the fixed text of its line
  (what follows it may change shape under this rule).
- **The uncaught path.** `onRequestError` in `src/instrumentation.ts` stops
  being `Sentry.captureRequestError` and becomes the reporter, under the place
  `uncaught <route pattern>` (the pattern Next supplies; never the request
  path). The request scrub of #333 keeps applying to every event.
- **Route handlers hand on only scrubbed errors.** Every exported route handler
  is wrapped once: an error that escapes it is reported and rethrown as its
  scrubbed form, already marked as reported. Next then answers exactly as it
  does today, and what Next itself logs for that error is the scrubbed shape.
  `src/middleware.ts` follows the same rule.
- **Backstop.** Every outgoing event is checked before it is sent: an
  exception on it that the module did not build has its message removed (type
  and frames stay). So an exception captured by the SDK itself or by a
  dependency does not carry its error's message. The backstop covers
  exceptions only: a message event or extra data that a dependency might
  send is not rewritten by it. This service's own code cannot send either
  except through the module (the scan). The check
  is added to `SENTRY_REQUEST_PRIVACY.beforeSend` in `lib/sentry-scrub.ts`,
  running after `scrubRequestEvent`, which stays as it is. The server config
  and the #333 suites both spread that object, so both get it.

Request tagging that is not a capture (`Sentry.setTag`, `Sentry.setUser` with
the user id) is unchanged. Breadcrumbs are off service-wide (#333), so the
`Sentry.addBreadcrumb` calls in `lib/` send nothing today; they are removed,
and the scan covers that call too.

The rule covers server code. A client component (`'use client'`, the admin
pages) cannot import the module and is outside the rule; none writes to
`console` today.

**What is lost, stated once.** Any log line, event message or field that today
carries text taken from an error carries its name and code instead. That
includes diagnostic events whose fields quote a provider's error text.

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
`{ name, code? }` and any fields. One line per report. If sending the event
throws, one more line follows, `report send failed: { place, name, code? }`
for the send's own error; nothing about it is sent to Sentry, and it is not
floored (it can occur at most once per event attempted, which the floor
already bounds).

**The mark.** The module remembers each error it has reported and each scrubbed
error it has built (by object identity, held weakly). Reporting a marked error
does nothing: no log line, no event, no count against the floor. So an error
the wrapper reported and rethrew is not reported again by `onRequestError`.
The backstop recognises a module-built exception by the same mark.

**The engine's error event.** The facilitator's `error` stream event gains one
internal field holding the original error, or a named condition where there is
no error value (for example the iteration limit). The engine's stream event
type, one interface with a single string today, becomes a union by event
kind so that the `error` kind can carry that field and a failure text (R7)
while the other kinds keep plain strings; `apps/eval`'s runner, which
mirrors the type, follows. The facilitator stops
logging and capturing its failures itself; each consumer of the stream reports
the event at its own place. The field never reaches a client: routes build
what they send from named fields, and the response pins (R6) prove it.

**The window constant.** The shared package owns the 60 second window.
`@ansari/auth`'s `limits.SERVER_ERROR_EVENT_WINDOW` keeps its name and takes
its value from the package, so both services read one number.

**Where the shared code lives.** The framework-free parts of #477 (the
fixed-window tally, the call-site reader, `scrubbedError`, and the floor) move
to one workspace package that both services import, each passing its own
`errorMeta` and its own `send`. `apps/auth` keeps its exports and behaviour;
its existing #470 suite is the proof. The `apps/api` module (in `lib/`, beside
`log.ts` and `sentry-scrub.ts`) supplies `safeErrorMeta` and the
`@sentry/nextjs` send. The package is source-only, like `@ansari/types`: it
is added to `transpilePackages` in `apps/api/next.config.ts` and to
`globalDependencies` in `turbo.json`. This spec decides for the package
(Approach 1); the first open question records the fallback the owner may
choose at the gate.

**Failure of the reporter itself.** The reporter never throws into a request:
with Sentry disabled or no DSN (tests, a self-hosted install) it still writes
the log line and sends no event; if sending throws, the failure is logged in the same shape and the
answer is unaffected.

### R5. The streamed chat routes keep reporting mid-stream failures

After a streamed answer has begun (status 200 already sent), a failure is
still reported, at the stream's own place, through the reporter and under the
floor. The `error` event the client receives on the stream keeps its shape;
its text follows R7. What
counts as a failure today (and what does not, such as the client going away)
is unchanged.

### R6. No response changes, except the wording of R7

> **Departure from the earlier version of this spec, by the owner's word
> (2026-12-15, #489).** The earlier version froze every failure body as it
> was. That no longer holds for the text of a failure answer: R7 sets it.
> Everything else in this section stands.

Every status, header, content type and body *shape* a client receives today
for a failure is the same after this work, on every route, including the
shape of the streamed `error` events. Every body *text* is also the same,
except where R7 replaces it with fixed wording. Nothing else a client sees
changes. If the work shows that some other response *should* change, that is
a separate issue, raised with the architect and not made here.

### R7. Failure answers carry fixed wording (#489)

Failure answers carry fixed wording instead of an error's own text.

- **The rule.** The text a client receives for a failure is one of a fixed set
  of wordings, the **failure texts**, held in one table in the reporting
  module's directory. The table is the list of every wording in use, each
  used where it is used today, plus the default; it is not a smaller
  vocabulary that routes are moved onto. It is never built from a caught error, in whole or in
  part. This covers every 5xx answer and every failure signalled inside a
  streamed answer (the `error` event, and failure text appended to a streamed
  body).
- **The default wording** is `Something went wrong. Please try again.`
- **Wordings that exist today stay.** A failure answer whose text is already
  fixed wording keeps it, byte for byte, and its wording becomes an entry in
  the table. That includes the texts the frozen legacy contract pins
  (`tests/contract/`, unchanged by this work) and the engine's existing
  wordings written for people (conversation too long, empty answer, blocked by
  the provider, taking too long, and the like). Only an answer whose text is
  not fixed wording today changes, and it changes to the default.
- **One helper.** One function builds every failure answer: given the place,
  the error and a failure text (the default when none is named), it reports
  (R1) and returns the answer in the shape that place already uses. Every
  shape in use today is kept and pinned, and no new one is added: the JSON
  error bodies (the `{ detail }` body, the OpenAI-style body, and any other
  JSON error body a route answers with), the streamed `error` event, the
  text appended to a streamed body, and an answer that carries no text at
  all (`/api/health`'s status body). A textless answer goes through the same
  helper, which reports it and adds no text. Reporting and answering are
  therefore one call, and a route cannot do one without the other.
- **A later route is covered by a check, not a list.** Three mechanisms, each
  tested:
  1. *Type.* The helper's text parameter, and the text field of the engine's
     `error` event, have a type that only the table produces. Passing any
     other string, an error's message included, fails the typecheck. A
     type-level test holds this.
  2. *Scan.* The source scan (R2) also fails when a server file outside the
     module builds a 5xx answer or writes a stream failure itself.
  3. *Run time.* The wrapper (R2) sees each answer leave. A 5xx answer that
     the helper did not build is reported under the handler's place, and the
     test suite fails when that happens.
- **4xx answers** whose text describes the request's own input (validation,
  authentication, limits) are outside this rule and unchanged. If the work
  finds a 4xx that carries a caught error's text, it comes under the rule.
- **Status and shape never change** (R6). A client that shows the text shows
  the new wording; a client that reads the status, the error code or the
  event type sees no difference.

## Success Criteria

- [ ] Every place that answers a 5xx calls the reporter exactly once with its
      own place: asserted per place in the same test that pins its response.
      The places are one table of constants, asserted unique.
- [ ] Each distinct **path** sends exactly one event for the first failure in
      a window, tagged `server-error: <place>`, through Sentry's real pipeline
      (only the transport replaced): a route's own `catch`, a shared helper,
      `/health`, the engine beneath a route, mid-stream, and an escaped error
      (wrapper, then `onRequestError`).
- [ ] A planted failure whose message, cause and properties carry marker
      strings produces no log line and no event containing any marker, on every
      path: a route's own `catch`, a shared helper, the facilitator beneath a
      route, a mid-stream failure, an escaped error (wrapper and
      `onRequestError`), and an event not built by the module (the backstop).
      The same holds for a marker inside an `Error` passed as a field, nested
      or not.
- [ ] A name or code that is not a token (too long, or holding a space, a
      quote or `@`) does not appear in any log line or event: the name is
      `Error`, the code is absent.
- [ ] A caught failure that answers no 5xx (a background job, a write allowed
      to fail) sends one event at its own place, and a second inside the
      window is counted, not sent.
- [ ] Every phrase `apps/eval` counts is produced by the real code path that
      logs it, through `apps/eval`'s own capture: a test fails if a phrase is
      reworded or a line bypasses the capture.
- [ ] The event has the R4 shape: type, value, call-site frames from the
      original error, `suppressed`, no cause.
- [ ] Floor: at one place, a second failure inside the window sends nothing
      and is logged; the first failure after the window carries
      `suppressed: <n>`; two places do not share a window.
- [ ] A facilitator failure beneath each route that runs it yields exactly one
      event.
- [ ] A mid-stream failure on each streamed chat route yields one event at the
      stream's place, and the stream's failure signal has today's shape and
      a failure text (R7).
- [ ] Response pin: for every failure answer, a test asserting status, content
      type, shape and text (or, for a textless answer, that it has none)
      exists. For an answer R7 does not change, it passes
      on the commit *before* any other change and passes unmodified on the
      final commit. For an answer R7 changes, status, content type and shape
      are pinned the same way, and the text is asserted equal to the default
      wording on the final commit.
- [ ] Marker test (R7): a planted failure whose message, cause and properties
      carry marker strings yields no marker in any failure body, any streamed
      `error` event or any text appended to a streamed body, on every failure
      answer and through the facilitator beneath each route that runs it.
- [ ] Every failure text a client can receive is an entry of the table: the
      pins assert membership, and the table's entries are asserted unique.
- [ ] R7's three checks each fail when they should: a string that is not a
      failure text fails the typecheck (type-level test); a planted line that
      builds a 5xx answer outside the module fails the scan, and a near-miss
      passes; a test handler that answers a 5xx without the helper trips the
      wrapper's guard.
- [ ] The frozen contract files under `tests/contract/` are unchanged, and
      `contract-frozen.test.ts` passes with its hashes untouched.
- [ ] A source scan fails if any server file under `apps/api/src` or
      `apps/api/lib` other than the module calls `console.*`,
      `Sentry.capture*` or `Sentry.addBreadcrumb`, and fails
      if a `route.ts` exports a handler that is not wrapped. The scan is itself
      tested against a known-bad line and a known-good near-miss, and reports
      hit counts.
- [ ] A handler written for the test that answers a 5xx without calling the
      reporter is still reported once (by the wrapper, under its place), and
      the suite's guard fails on it; the same handler calling the reporter
      passes and sends one event, not two.
- [ ] Each guard is shown to fail when its fix is reverted and to pass when
      restored, and the review records each revert and its result. The guards
      are: the scrub of logs and events, the backstop, report-once (the mark
      and the engine contract), the floor, the wrapper's fallback, the
      source scan, and the fixed wording (with the helper's use reverted at
      one answer, the marker test fails; restored, it passes). Pins of
      unchanged answers need no revert: they pass before and after by design.
- [ ] `apps/auth`'s existing suites pass unchanged after it imports the shared
      package (if the owner chooses the copy instead, this criterion is
      replaced by a test that holds the two copies equal).
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass from a
      cold cache; the shared package is in `turbo.json` `globalDependencies`
      and reaches every image that needs it.
- [ ] No database migration, no new environment variable.

## Constraints

- **No response changes other than R7's wording** (R6): every status, shape,
  header and unchanged text a client sees today is pinned before and after.
  R7 is the owner's widening of the issue (2026-12-15, #489) and this part of
  the PR gets a security review.
- **The frozen contract is not touched.** No file under `tests/contract/` and
  no text it pins changes. Checked on 2026-12-15: every failure text the
  frozen contract pins is already fixed wording, so R7 leaves it as it is.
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
- `apps/eval` imports `lib/` through `@/`, mirrors the engine's stream event
  type, and reads this service's log lines (R2). It must still typecheck,
  run, and count the same lines, with no Sentry requirement of its own.
- Community PR #446 (open, fork content: nothing from it is run here) changes
  the facilitator, a model client and a database helper in `apps/api` and adds
  one route. Whichever merges second rebases. If it merges first, its route
  and its log and capture calls come under R1 and R2 in this work; the checks
  of R1 are what find them, not a list.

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

- R7 reads the owner's ruling as: an answer that already carries fixed wording
  keeps it, and only an answer that does not changes, to the default. It does
  not replace every failure text with the default (that would move texts the
  frozen contract pins).
- Clients show a failure text or ignore it; none in this repository
  (`apps/frontend`, `apps/mcp`, `apps/whatsapp`) decides anything by matching
  it. The released mobile and legacy web clients are outside this repository;
  the routes their frozen contract covers keep their texts.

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

1. **Shared package or copy?** *Decided by the owner, 2026-12-15: the shared
   package (Approach 1).* The question as it stood: Approach 1 edits `apps/auth` imports. If the
   owner prefers `apps/auth` untouched so soon after #477, Approach 2 with an
   equality test is the fallback. The spec is written for Approach 1; under
   the fallback the event, log and floor contracts are unchanged, the window
   constant is declared in `apps/api` and tested equal to apps/auth's, and
   the one criterion that names the package changes as marked there.
2. **Scope of the scan.** `apps/api/lib` and all `console` methods are
   assumed in scope (see Assumptions). If the owner wants only `src/` and only
   `error`/`warn`, R2 narrows accordingly.

3. **The default wording.** `Something went wrong. Please try again.` is the
   suggested text. It is one table entry, so a different wording is a one-line
   change before or after merge.

**Nice-to-know**

4. Whether the 60 second window should be configurable per service. Assumed
   no: one constant, as in apps/auth.
5. Whether diagnostic events should be floored too. Assumed no (unchanged
   frequency); it can follow once their volume is seen.

## Test Scenarios

Production-shaped where the behaviour depends on it (Sentry's default
integrations on, the service's own options, only the transport replaced;
`NODE_ENV=production` for the escaped-error path), following
`apps/auth/tests/server-errors-sentry.test.ts` and `apps/api/tests/sentry/`.
The server config disables Sentry under the test runner, so each of these
files initialises it enabled, with the service's own options.
Markers are assembled at run time so source context lines cannot satisfy or
break a check.

1. **Caught 5xx.** Per place: plant a failure; expect the pinned response and
   one reporter call with that place. Per path (see Success Criteria), through
   the real pipeline: plant a driver-shaped error (query text and a marker in
   the message, a code on its cause); expect one log line with
   `{ name, code }`, one event with the R4 shape, and no marker in any log
   line or event.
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
10. **Fields.** A log line or diagnostic event given an `Error` as a field,
    directly or nested, carries `{ name, code }` for it and none of its
    message.
11. **Reporter failure.** `send` throws: the response is the pinned one; the
    failure is logged in shape.
12. **Sentry off.** No DSN: log line written, nothing sent, no throw.
13. **Stacks that lie.** An error whose message was changed after
    construction, or whose message itself looks like a call site: no message
    text in the frames (as #477).
14. **Scan.** Fails on a planted `console.error` in a route and on an
    unwrapped handler; passes on a near-miss (the word in a comment or
    string); prints hit counts.
15. **Fixed wording, each failure answer.** Plant a marker-carrying failure:
    the body (or stream failure signal) has today's status and shape, its text
    is an entry of the table, and no marker appears in it. Covers a failure
    in the handler, in the facilitator beneath it, and mid-stream.
16. **Unchanged wordings.** Each failure answer whose text was already fixed
    returns the same bytes as before, the frozen contract's among them.
17. **R7's checks.** Type-level: a plain string where a failure text is
    required does not compile. Scan: a planted 5xx built outside the module
    fails, a near-miss passes, hit counts printed. Run time: a test handler
    answering a 5xx without the helper trips the wrapper's guard.
18. **Reverts.** Each guard named in Success Criteria is run with its fix
    reverted (red) and restored (green).
19. **Neighbours.** `apps/auth` suites, `tests/contract/`, the #333 Sentry
    suites and `apps/eval` typecheck all pass.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A response changes by accident while a `catch` is rewritten | Medium | High | Pin tests land first and pass unmodified at the end (R6) |
| A client depends on the old text of an answer R7 changes | Low | Medium | Status, shape, error code and event type are unchanged; no client in this repository matches on the text; the frozen contract's texts do not move |
| A wording written for people is replaced by the default by mistake | Low | Medium | Existing wordings become table entries and are pinned byte for byte (scenario 16) |
| A later route builds its own failure answer | Medium | High | R7's type, scan and run-time checks, each shown to fail when it should |
| Less diagnostic detail: an event no longer carries the error's message | Certain | Medium | Type, code, place and original call sites remain; fields carry ids and counts; accepted, as in #470 |
| A place is missed, or a later route bypasses the module | Medium | Medium | Source scan for `console`/capture calls and unwrapped handlers; `beforeSend` backstop for shape |
| The floor hides a second, different failure at the same place | Medium | Low | Every failure is logged with name and code; `suppressed` shows that more happened |
| Moving shared code changes apps/auth behaviour | Low | High | Imports only; its production-shaped suite must pass unchanged; fallback is Approach 2 |
| New package missing from the cache key or an image | Low | High | `globalDependencies` entry; cold-cache build of every image that imports it |
| Double events from the SDK's own instrumentation plus the reporter | Medium | Low | The mark (R4), tested per path (scenarios 5, 7) |
| Several dozen existing test files mock `@sentry/nextjs` and assert on direct capture calls; they break when calls move to the module | Certain | Medium | Expected, not a regression: each is moved to assert on the module's calls with the same intent; none is deleted or weakened, and the review lists the count |
| The engine's new internal field reaches a client | Low | High | Routes serialize named fields only; response pins on every stream and answer |
| A reworded log line silently zeroes a metric in `apps/eval` | Medium | Medium | Matched phrases kept byte for byte; a test drives the real lines through eval's capture |
| PR #446 lands mid-work with new log and capture calls | Medium | Low | Rebase; the scan names anything new |
| The wrapper alters streaming or handler typing | Low | High | Wrapper only observes a rejection and rethrows; streaming pin (scenario 6) and typecheck |

## References

- Issue #479; #470 and PR #477 (the same work in `apps/auth`):
  `apps/auth/src/server-errors.ts`, `apps/auth/src/alerts.ts`
  (`createFixedWindowTally`), `apps/auth/tests/server-errors-sentry.test.ts`.
- Issue #333: `apps/api/lib/sentry-scrub.ts`, `apps/api/tests/sentry/`.
- Issue #19: `apps/api/lib/log.ts` (`safeErrorMeta`).
- Issue #489: fixed wording for failure answers (R7).
- Related: #469 (source maps), #472 (release on events).
- `codev/resources/lessons-critical.md`: never log a raw driver error; loud
  failures over quiet checks; negative-test every scan; production-shaped
  tests for production-only rules.
