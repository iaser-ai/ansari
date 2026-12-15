# Plan: apps/api: report every caught 5xx to Sentry, with one scrubbed shape for logs and events

**Specification**: [codev/specs/479-apps-api-report-every-caught-5.md](../specs/479-apps-api-report-every-caught-5.md)

## Executive Summary

The spec's Approach 1, as the owner decided (2026-12-15): the pure parts of
#477 move to a shared workspace package, and `apps/api` gets one reporting
module that owns `console`, Sentry capture and failure answers.

The order is chosen so that each step can be read and reverted on its own, and
so that nothing a client sees can move unnoticed:

1. Pin every failure answer first, before any other change.
2. Extract the shared package and point `apps/auth` at it (imports only).
3. Build the `apps/api` reporting module, with no caller yet.
4. Move the routes onto it, then the engine, then the two security-reviewed
   areas, each as its own commit.
5. Turn on the checks that hold the rule for later code (scan, guards), and
   update the docs.
6. Apply the fixed wording (R7, #489) last, as its own small commit, with
   every test of an answer's text in that same commit.

**Order of steps.** The order was changed after review. Phase 1 pins status,
content type and shape; every assertion about an answer's *text* arrives with
the wording phase, which is the last code step so that the pull request
follows it directly. Between the two, the text of an answer that is already
fixed wording is held by the tests that assert it today: the existing route
tests and the frozen contract suite (`tests/contract/`), none of which this
work edits in that respect. A phase that moves an existing test's `console`
or Sentry assertion leaves its assertions on the response as they are; that
is an acceptance criterion of phases 4 to 7.

This departs from the timing in one spec criterion (the response pin of an
unchanged answer "passes on the commit before any other change" with its
text): for text, that pin now starts at phase 9. Status, content type and
shape are pinned from phase 1 as the spec says. The departure is the
architect's instruction after review; the spec's criterion is otherwise met
in full at the final commit.

The four parts that get a security review are each a phase of their own: the
`apps/auth` import change (phase 2), `lib/auth-service/` and
`src/middleware.ts` (phase 7), and the R7 wording (phase 9).

Facts this plan rests on, each checked in the tree at `17956014` (after PR #446 merged):

- `apps/api` has 24 `route.ts` files exporting 33 handlers, all as
  `export [async] function <METHOD>`.
- `apps/api/Dockerfile` and `apps/auth/Dockerfile` both `COPY packages
  packages`; `apps/auth` bundles every `@ansari/*` package with tsdown
  (`alwaysBundle: [/@ansari\/.*/]`); `apps/api` compiles `@ansari/types` through
  `transpilePackages`.
- `turbo.json` `globalDependencies` lists `packages/auth/src/**` and
  `packages/types/src/**`; `apps/api/turbo.json` lists the `tsconfig.json` of
  each workspace package vite transforms.
- CI's `api` and `auth` jobs run `turbo run … --filter ansari-api...` and
  `--filter ansari-auth...`, which include workspace dependencies. The `auth`
  job runs `test`; the `api` job runs `test:coverage`. The new package
  therefore defines both scripts, so its tests run in each.
- `apps/api/tsconfig.json` excludes `tests/**` (and its ESLint config ignores
  them), so nothing typechecks an `apps/api` test file. A compile-time
  assertion therefore lives under `lib/`, where `tsc --noEmit` reads it.
  `apps/eval/tsconfig.json` includes its tests, so they are typechecked.
- Route tests mock `lib/facilitator/agent` with `runFacilitator` alone, and a
  source scan counts literal `runFacilitator(` calls under `src`
  (`lessons-learned.md`, issue #400). So nothing new is exported from the
  facilitator module for routes to use, and no route's `runFacilitator(` call
  is wrapped away.
- `apps/eval` replaces `console.warn` / `console.error` at run time
  (`apps/eval/lib/capture.ts`), counts four fixed phrases
  (`apps/eval/lib/score.ts`), and mirrors the engine's stream event type
  (`apps/eval/lib/runner.ts`).
- 46 test files in `apps/api/tests` mock `@sentry/nextjs`; 47 name a capture
  function.
- Docker is not installed on the machine this is built on (see Risks).

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Failure answer pins"},
    {"id": "phase_2", "title": "Shared server-errors package, adopted by apps/auth"},
    {"id": "phase_3", "title": "apps/api reporting module"},
    {"id": "phase_4", "title": "Route wrapper and answer helper, adopted by the user and account routes"},
    {"id": "phase_5", "title": "Thread, share and service-key routes report through the module"},
    {"id": "phase_6", "title": "Engine and lib report through the module"},
    {"id": "phase_7", "title": "Auth-service layer and middleware"},
    {"id": "phase_8", "title": "Standing checks, eval guard and docs"},
    {"id": "phase_9", "title": "Fixed wording for failure answers"}
  ]
}
```

## Names used throughout

| Name | What | Where |
|---|---|---|
| `@ansari/server-errors` | the shared package | `packages/server-errors/` |
| the module | `apps/api`'s reporting module | `apps/api/lib/report/` |
| `PLACES` | the table of place constants | `apps/api/lib/report/places.ts` |
| `FAILURE_TEXTS`, `FailureText` | the table of wordings and its type | `apps/api/lib/report/failure-texts.ts` |
| `report`, `logLine`, `diagnostic` | the three outputs (R1, R2) | `apps/api/lib/report/index.ts` |
| `failureAnswer` | the one helper (R7); its `as` argument names the shape | `apps/api/lib/report/answers.ts` |
| `withReporting` | the route wrapper | `apps/api/lib/report/route.ts` |

The module is its own directory so that no existing test mock reaches it.

## Phase Breakdown

### Phase 1: Failure answer pins

**Dependencies**: None

#### Objective

Record what a client receives today for every failure answer, before anything
changes, so every later phase is checked against it.

#### Files to Create / Modify

- `apps/api/tests/failure-answers/harness.ts` (new): builds a request for a
  route, plants a failure at a named dependency, returns status, content type,
  parsed body or collected stream.
- `apps/api/tests/failure-answers/*.pins.test.ts` (new), one file per route
  group: `users`, `threads`, `chat-streams`, `share`, `account-misc`
  (preferences, feedback, app-check, admin stats, password reset), `service-key`
  (chat completions, mcp-complete), `chat-complete` (the non-streaming answer
  route), `health`, `shared-helpers`.
- `apps/api/tests/failure-answers/answers.ts` (new): the list the pin files
  iterate, one entry per failure answer: route, method, how the failure is
  planted, and the expected status, content type and shape.

#### Deliverables

- [ ] One pin per failure answer (every 5xx answer and every stream failure
      signal), found by reading each handler and each shared helper.
- [ ] Each pin asserts status, content type and shape, for every answer
      alike. No pin in this phase asserts a text (see *Order of steps* below).
- [ ] Every `route.ts` appears in the list, including a route that answers no
      5xx of its own (it is listed with no entries and a note; it is still
      wrapped in phase 4).
- [ ] The frozen contract files are not touched.

#### Acceptance Criteria

- [ ] All pins pass on this commit, which changes no source file.
- [ ] `git diff --stat` for the commit shows only files under
      `apps/api/tests/failure-answers/`.
- [ ] Build and tests pass.

#### Test Plan

The pins are the tests. Failures are planted by mocking the handler's own
dependency (the db helper, the auth-service client, the facilitator), the way
the existing route tests do; no network, no real database beyond pglite where a
route already uses it in tests. Stream answers are read to the end with a
bounded reader.

### Phase 2: Shared server-errors package, adopted by apps/auth

**Dependencies**: None (independent of phase 1; ordered here so the security
review of the `apps/auth` change can start early)

#### Objective

One implementation of the fixed-window tally, the call-site reader, the
scrubbed error and the floor, used by both services. `apps/auth` behaves
exactly as before.

#### Files to Create / Modify

- `packages/server-errors/package.json`, `tsconfig.json`, `eslint.config.mjs`,
  `vitest.config.ts` (new), modelled on `packages/types` (source-only, `exports`
  pointing at `./src/index.ts`, no runtime dependency), with `test` and
  `test:coverage` scripts.
- `packages/server-errors/src/index.ts` (new) exporting, moved verbatim from
  `apps/auth`:
  - `createFixedWindowTally`, `FixedWindowTally`
  - `callSites`, `scrubbedError(where, err, errorMeta)`
  - `createServerErrorFloor({ windowMs, now, send, log, errorMeta })`, the body
    of `createServerErrorReporter` with `errorMeta`, `send` and the log writer
    as parameters
  - `SERVER_ERROR_EVENT_WINDOW_SECONDS = 60`
- `packages/server-errors/tests/*.test.ts` (new): the unit cases for these
  functions, moved or mirrored from `apps/auth`'s suite.
- `apps/auth/src/alerts.ts`: `createFixedWindowTally` and its type become a
  re-export.
- `apps/auth/src/server-errors.ts`: `scrubbedError` and
  `createServerErrorReporter` keep their names and signatures and delegate to
  the package, passing `errorMeta` and `sendServerErrorEvent`.
- `packages/auth/src/limits.ts`: `SERVER_ERROR_EVENT_WINDOW` takes its value
  from the package. `packages/auth/package.json`, `apps/auth/package.json`:
  add the dependency.
- `turbo.json`: `packages/server-errors/src/**` in `globalDependencies`, with
  the comment the neighbouring entries carry.
- `pnpm-lock.yaml`.
- `packages/README.md`: one line for the package.

#### Deliverables

- [ ] The package, with its own lint, typecheck and tests.
- [ ] `apps/auth` importing it; no other line of `apps/auth/src` changes.
- [ ] Cache-key proof, both directions: with the `globalDependencies` entry an
      edit under `packages/server-errors/src` moves `ansari-auth#typecheck`'s
      hash (`turbo run typecheck --filter ansari-auth --dry=json`); with the
      entry removed it does not. Recorded in the thread.

#### Acceptance Criteria

- [ ] `apps/auth`'s suites pass with no test file edited
      (`apps/auth/tests/server-errors-sentry.test.ts` above all).
- [ ] `git diff` for `apps/auth` and `packages/auth` is imports, re-exports and
      delegation only.
- [ ] `turbo run build --filter ansari-auth... --force` passes, and the built
      `apps/auth/dist/index.mjs` contains the package's code (tsdown bundled
      it): checked by searching the bundle for a string unique to the package.
- [ ] Build and tests pass.

#### Test Plan

Unit tests in the package (tally windows, floor: first sent, rest counted,
`suppressed` on the next, places independent, stacks that do not start with
their header give no frames). `apps/auth`'s production-shaped suite unchanged
as the integration proof. Revert check, done last and undone before the commit; the commit is made
only when `git status` shows nothing but the intended staged files and
`git diff` (unstaged) is empty: make `apps/auth/src/server-errors.ts` delegate to
a stub that sends the raw error, and the existing suite fails.

### Phase 3: apps/api reporting module

**Dependencies**: Phase 2

#### Objective

The one place `apps/api` logs, reports and sends diagnostics from, complete
and tested, with no caller yet.

#### Files to Create / Modify

- `apps/api/lib/report/index.ts` (new):
  - `report(place, err, opts?)`: R1, R3, R4. One log line through the live
    `console.error`, then the package's floor with `@sentry/nextjs`
    `captureException` as `send`. Marks the error; a marked error is a no-op.
    Never throws: a failing send writes `report send failed:` and returns.
  - `reportCondition(place, name, code?)`: the same for a named condition with
    no error value.
  - `logLine(level, text, fields?)` and `diagnostic(message, level, fields?)`:
    R2. Input fields may hold `Error` values; output has each replaced by its
    error shape, at any depth.
  - `errorShape(err)`: `safeErrorMeta` plus the token rule for name and code.
  - `isReported(err)`, the mark (two `WeakSet`s).
  - `createReporter(options)` for tests (clock, send), and the process-wide
    default instance.
- `apps/api/lib/report/places.ts` (new): `PLACES`, a frozen table, and the
  `Place` type: a value of `PLACES`, or an `UncaughtPlace`. The latter is a
  branded string that only `uncaughtPlace(routePath)` in this file produces;
  it accepts a route pattern as Next supplies it (leading `/`, no `?`, no
  `#`) and returns `uncaught <pattern>`, and for anything else returns the
  constant `uncaught (unknown route)`. No cast and no bare `string` place
  elsewhere.
- Constraint on imports: `lib/report/index.ts`, `places.ts` and (phase 9)
  `failure-texts.ts` import nothing from `next`. They are reached from the
  engine, which `apps/eval` typechecks and runs; the `NextResponse` builders
  stay in `answers.ts` and `route.ts`.
- `apps/api/lib/report/backstop.ts` (new): `stripUnbuiltExceptionMessages(event,
  hint)`.
- `apps/api/lib/sentry-scrub.ts`: `SENTRY_REQUEST_PRIVACY.beforeSend` becomes
  `scrubRequestEvent` followed by the backstop. `scrubRequestEvent` itself is
  unchanged.
- `apps/api/lib/log.ts`: unchanged (`safeErrorMeta` stays; the module calls it).
- `apps/api/src/instrumentation.ts`: `onRequestError` becomes the module's
  handler: place `uncaught <routePath>` from Next's context argument, no-op for
  a marked error. It keeps the request on the event, as R4 requires: like
  `Sentry.captureRequestError`, it opens an isolation scope and sets the
  normalized request (method, path, headers) from Next's second argument
  before it reports, so `scrubRequestEvent` has the same request to scrub as
  today.
- `apps/api/turbo.json`: `packages/server-errors/tsconfig.json` beside the
  other package tsconfigs, in both lists (`tests/turbo-coverage-inputs.test.ts`
  holds them equal).
- `apps/api/package.json`: `@ansari/server-errors` dependency.
  `apps/api/next.config.ts`: add it to `transpilePackages`.
  `apps/api/vitest.config.ts` and `apps/eval/vitest.config.ts`: nothing unless
  resolution needs an alias (checked when the phase is built).
- Tests (new):
  - `apps/api/tests/report/report.test.ts`: shape of the log line; the token
    rule; fields with nested `Error`; the mark; the floor through the module;
    send failure; Sentry off; live `console` (replace `console.error` after
    import and see the line arrive).
  - `apps/api/tests/sentry/report-events.test.ts`: production-shaped (its own
    file and its own `Sentry.init`, enabled, the service's options, transport
    replaced, using `tests/sentry/request-envelopes.ts`): the R4 event shape,
    no marker in the event, `suppressed`, and `onRequestError` with a raw
    error and with a marked one.
  - `apps/api/tests/sentry/report-backstop.test.ts`: a raw
    `Sentry.captureException` leaves with no message; a module-built one keeps
    its value.
- Existing: the #333 suites (`apps/api/tests/sentry/*`) drive `onRequestError`
  through `tests/sentry/request-envelopes.ts` and assert the request on each
  event and the number of envelope items. They must pass with their
  assertions unedited; that is the test that the request context above is
  kept. Two things about them are checked when the phase is built, and
  stated in the thread: that no file reports the same place twice inside one
  window (the floor would hold the second back and change an item count; if
  one does, that file gets a fresh reporter, not a changed assertion), and
  that the negative-control file still sees every fixture it expects.

#### Deliverables

- [ ] The module and its tests. No route or engine file changes.
- [ ] `apps/api` builds with the package (`next build`).

#### Acceptance Criteria

- [ ] Spec criteria covered here: the event has the R4 shape; markers in
      message, cause and properties reach neither log nor event; the token
      rule; fields; the floor; reporter failure; Sentry off; the backstop;
      the uncaught path.
- [ ] Reverts, each red then green: the scrub (send the raw error), the
      backstop (remove it from `beforeSend`), the mark (always report), the
      floor (always send).
- [ ] No existing test's assertion on a response status, body or stream is
      edited.
- [ ] Phase 1 pins pass unmodified. Build and tests pass.

#### Test Plan

As listed. Markers are assembled at run time. The clock and `send` are
injected for the floor cases; the production-shaped files use the real pipeline.

### Phase 4: Route wrapper and answer helper, adopted by the user and account routes

**Dependencies**: Phases 1, 3

#### Objective

Every route handler is wrapped, and every 5xx a route answers from its own
`catch` is reported once at its place. Responses do not change.

#### Files to Create / Modify

- `apps/api/lib/report/answers.ts` (new): `failureAnswer(place, failure, as,
  text)`, the one exported function that builds a failure answer (R7). `as` is
  a discriminated argument naming the shape; the return type follows it: a
  `NextResponse` (marked helper-built) for the JSON shapes and the textless
  answer, encoded bytes for the two stream shapes (used from phase 6). It
  calls `report` itself. The per-shape builders are private to the file. In
  this phase `text` is a plain `string` (phase 9 narrows it).
- `apps/api/lib/report/unreported.ts` (new): the unreported-5xx counter, a
  leaf file that imports nothing (not the reporter, not `@sentry/nextjs`), so
  the suite guard of phase 8 can read it without loading Sentry ahead of a
  test file's own mock.
- `apps/api/lib/report/route.ts` (new): `withReporting(place, handler)`. An
  error escaping the handler is reported and rethrown scrubbed and marked. A
  5xx answer that is not helper-built and was not reported in this request is
  reported as `UnreportedServerError` and counted (`unreportedCount()`).
  Per-request state is an `AsyncLocalStorage` store. The answer is returned
  as it is; streams are never read or buffered.
- `apps/api/lib/error-response.ts`: unchanged (4xx answers keep using it).
- The `route.ts` files of the groups `users`, `account-misc` and `health`
  from phase 1 (`v2/users/*`, `v2/preferences`, `v2/feedback`, `v2/app-check`,
  `v2/admin/stats`, `v2/request_password_reset`, `v2/reset_password`,
  `health`, and the diagnostic route `v2/_diag/client-ip`). The remaining
  groups follow in phase 5, the same way:
  - each export becomes `export const <METHOD> = withReporting(PLACES.x, async
    function <METHOD>(…) { … })`, the body unchanged;
  - each `catch` that answers a 5xx calls `failureAnswer` with its place and
    the text it answers today; its `console.*` and `Sentry.capture*` lines go;
  - every other `console.*` in the file becomes `logLine`, every
    `Sentry.captureMessage` becomes `diagnostic`, with the same text.
  The stream bodies of the two streamed chat routes and the engine failure
  handling in the routes that run the facilitator are left for phase 6.
- `apps/api/lib/report/places.ts`: the route places.
- `apps/api/tests/failure-answers/*.pins.test.ts`: each pin gains one
  assertion, that the reporter was called once with that answer's place (the
  module's `send` is injected; nothing else in the pin changes).
- `apps/api/tests/report/route.test.ts` (new): escaped error (reported once,
  rethrown scrubbed, `onRequestError` then sends nothing); unreported 5xx
  (reported by the wrapper, counter moves); a helper-built 5xx (one event, not
  two); a streamed 200 passes through untouched.
- Existing route tests that assert on `console` or `@sentry/nextjs` calls move
  to assert on the module's call with the same intent. None is deleted.
- Source scans that read route exports or count calls
  (`tests/source-scan/*.test.ts`): run, and adjusted only where the export
  form is what they match.

#### Deliverables

- [ ] Every handler of these groups wrapped; their `catch` answers through
      `failureAnswer`.
- [ ] Count of existing test files changed, recorded in the thread for the
      review.

#### Acceptance Criteria

- [ ] No existing test's assertion on a response status, body or stream is
      edited.
- [ ] Phase 1 pins pass with only the added place assertion.
- [ ] `PLACES` values are unique (test).
- [ ] Reverts: remove one `failureAnswer` call's report (pin's place assertion
      fails); unwrap one handler (its escaped-error test fails).
- [ ] `tests/contract/` passes; `contract-frozen.test.ts` hashes untouched.
- [ ] Build and tests pass.

#### Test Plan

Pins plus `route.test.ts`. The wrapper's typing is proven by `tsc` over the
handlers of both this phase and the next (context parameter shapes differ per
route).

### Phase 5: Thread, share and service-key routes report through the module

**Dependencies**: Phase 4

#### Objective

The remaining route handlers are wrapped and answer their 5xx through the
helper, completing all 24 route files (33 handlers). Responses do not change.

#### Files to Create / Modify

- The `route.ts` files of the groups `threads`, `chat-streams`, `share` and
  `service-key` from phase 1 (`v2/threads/**`, `v2/share/**`,
  `v1/chat/completions`, `v2/mcp-complete`), and the group `chat-complete`
  (`v2/chat/complete`, from PR #446), changed exactly as phase 4
  changes its groups. The stream bodies of the two streamed chat routes and
  the engine failure handling stay for phase 6.
- `apps/api/lib/report/places.ts`: their places.
- `apps/api/tests/failure-answers/*.pins.test.ts` for these groups: the place
  assertion.
- Existing tests of these routes that assert on `console` or `@sentry/nextjs`
  calls move to the module's call, same intent.

#### Deliverables

- [ ] Every remaining handler wrapped; every route `catch` answer through
      `failureAnswer`.
- [ ] Count of existing test files changed across phases 4 and 5, in the
      thread.

#### Acceptance Criteria

- [ ] No existing test's assertion on a response status, body or stream is
      edited.
- [ ] Phase 1 pins pass with only the added place assertion.
- [ ] A count test: the number of `withReporting(` exports equals the number
      of handlers (33 today), read from source.
- [ ] `tests/contract/` passes; `contract-frozen.test.ts` hashes untouched.
- [ ] The scans that count `runFacilitator(` calls and pinned models pass.
- [ ] Build and tests pass.

#### Test Plan

The pins, and the existing suites of these routes.

### Phase 6: Engine and lib report through the module

**Dependencies**: Phase 5

#### Objective

The facilitator hands its failure to the place that answers; nothing in
`lib/` outside the two security-reviewed areas writes to `console` or Sentry
itself. Mid-stream failures are reported at the stream's place (R5).

#### Files to Create / Modify

- `apps/api/lib/facilitator/agent.ts`: `FacilitatorStreamEvent` becomes a union
  by `type`. The `error` kind gains `failure: { error: unknown } | { condition:
  string }`, required in the type. Every place in `lib/` that builds an
  `error` event supplies it (`history-limit.ts`'s synthesized one included).
  A consumer still tolerates its absence at run time, reporting the named
  condition `FacilitatorErrorWithoutCause`, because test fixtures are not
  typechecked; the fixtures that build `error` events
  (`tests/history-limit.test.ts`, `tests/facilitator-toolcalls.test.ts` and
  any other found by search) are updated to carry it. The facilitator's own `console.error` + `captureException` for a
  failure it yields are removed (the consumer reports). Its other log lines and
  diagnostic events go through `logLine` / `diagnostic` with the same text.
  `Sentry.addBreadcrumb` calls are removed. A type alias `FacilitatorUsage`
  is exported for the `done` kind's `usage` (a type only, so no test mock of
  this file is affected).
- `apps/api/src/app/api/v1/chat/completions/route.ts` and
  `apps/api/src/app/api/v2/mcp-complete/route.ts`: their
  `FacilitatorStreamEvent['usage']` types (five places) become
  `FacilitatorUsage`; indexed access no longer compiles on a union.
- `apps/api/lib/facilitator/index.ts`, `history-limit.ts`: output through the
  module.
- `apps/api/lib/ai/gemini-client.ts`, `inkling-client.ts`, `thread-naming.ts`;
  `apps/api/lib/tools/resilience.ts`; `apps/api/lib/db/index.ts`, `threads.ts`,
  `citable-documents.ts`; `apps/api/lib/attribution.ts`;
  `apps/api/lib/auth/require-admin.ts`, `require-user.ts`, `resolve-user.ts`;
  `apps/api/lib/ip-rate-limit.ts`, `rate-limit.ts`: every `console.*` and
  capture call through the module. A field that held text from an error holds
  the error (reduced by the module). The four phrases `apps/eval` counts stay
  byte for byte, and stay inside the line's first string argument: eval's
  capture keeps only string and `Error` arguments, so a phrase moved into a
  fields object would not be counted.
- Caught failures that answer no 5xx (R1): each gets a place in `PLACES` and
  calls `report`.
- The shared helpers that answer a 5xx for many routes (`lib/auth/`): answer
  through `failureAnswer` at their own place.
- The five routes that consume the facilitator stream
  (`v1/chat/completions`, `v2/mcp-complete`, `v2/chat/complete`,
  `v2/threads/[id]`, `v2/threads/[id]/chat`): each failure signalled to the client is one
  `failureAnswer` call and nothing else. On an `error` event it is called
  with the route's place and `event.failure`; in an in-stream `catch`, with
  the stream's place and the caught error. The helper reports and builds
  what is written; no route calls `report` beside it, and nothing relies on
  the mark to remove a second report. What is written to the client has the
  shape it has today.
- `apps/api/lib/report/answers.ts`: the two stream shapes of `failureAnswer`
  (the `error` event and appended text) come into use.
- `apps/eval/lib/runner.ts`: no change to its `FacilitatorEvent`. It is a
  flat interface with every kind-specific field optional, and each member of
  the new union is assignable to it; a comment there records that it stays
  flat on purpose. (`apps/eval/tests/run.test.ts` indexes that type and is
  typechecked, which is the reason not to turn it into a union.)
- Tests:
  - `apps/api/tests/sentry/report-paths.test.ts` (new, production-shaped): one
    event, right place, no marker, for each path: a route's own `catch`, a
    shared helper, `/health`, the engine beneath a route, mid-stream, an
    escaped error; and a caught failure that answers no 5xx (one event, second
    in window counted).
  - `apps/api/tests/failure-answers/chat-streams.pins.test.ts`: place
    assertions for the stream failures; the pins themselves unmodified.
  - `apps/api/tests/report/engine-failure.test.ts` (new): the `failure` field
    is never in any serialized stream or body (marker in the planted error;
    full response bytes searched).
  - Existing facilitator and client tests that assert on `console` /
    `@sentry/nextjs` move to the module's calls, same intent.

#### Deliverables

- [ ] No double report: one event per facilitator failure, per consuming route.
- [ ] `apps/eval` typechecks and its tests pass.

#### Acceptance Criteria

- [ ] Spec criteria covered here: each path sends exactly one event; a
      facilitator failure beneath each route yields one; mid-stream failure
      reported with today's shape; non-5xx caught failures placed and floored.
- [ ] Reverts: restore the facilitator's own capture (two events: red); drop a
      route's report of the `error` event (zero events: red).
- [ ] No existing test's assertion on a response status, body or stream is
      edited.
- [ ] Phase 1 pins pass. Build and tests pass.

#### Test Plan

As listed; the facilitator is driven by the scripted model the existing
facilitator tests use.

**PR #446** merged on 2026-12-15 and is in this branch (`17956014`). What it
brings into this plan:

- `finalText` on the `done` event becomes a field of the `done` kind of the
  union (this phase).
- The route `v2/chat/complete` is one more handler and one more consumer of
  the facilitator stream. It is pinned in phase 1 (its own group), wrapped
  and moved onto the helper in phase 5, and its engine failure handling and
  its own local error-logging helper are replaced by the module in this
  phase. Its existing suites (`tests/whatsapp-chat-complete*.test.ts`) keep
  their assertions on responses.
- The source scan that keeps the word for the WhatsApp source out of
  `apps/api` has an allow-list of two files. Nothing under `lib/report/`
  names that source: the route's place is its path, and its diagnostic
  messages stay in the route file.
- `lib/db/threads.ts`, `lib/ai/gemini-client.ts` and
  `lib/facilitator/history-limit.ts` changed; their output calls are moved in
  this phase as already planned.
- The `apps/whatsapp` service reads only the status of a failure answer, not
  its text (`apps/whatsapp/src/services/ansariClient.ts`), so the spec's
  assumption about clients in this repository still holds.

### Phase 7: Auth-service layer and middleware

**Dependencies**: Phase 6

#### Objective

The two security-reviewed areas follow the same rule, in one small commit that
contains nothing else.

#### Files to Create / Modify

- `apps/api/lib/auth-service/api-key-gate.ts`, and any other file in
  `apps/api/lib/auth-service/` with a `console.*` or capture call: through the
  module, same texts, same fields. The 5xx answers built here go through
  `failureAnswer` at their own place.
- `apps/api/src/middleware.ts`: the exported `middleware` is wrapped so an
  error escaping it is reported and rethrown scrubbed. `middleware` is
  synchronous and stays so: it gets a synchronous form of the wrapper
  (`withReportingSync`, in `lib/report/route.ts`), not the async one. Its
  limiter call, return type and `config` export are unchanged.
- `apps/api/lib/report/places.ts`: the places for both.
- Tests: the existing `tests/contract/api-key.test.ts`, the key-gate and
  middleware tests move their `console` / Sentry assertions to the module's
  calls; one new case each in `apps/api/tests/report/route.test.ts` for the
  middleware wrapper.

#### Deliverables

- [ ] A diff confined to those two areas, their places and their tests.

#### Acceptance Criteria

- [ ] No change to what the key gate decides or what the limiter counts: their
      existing behaviour tests pass with only assertion targets moved.
- [ ] Nothing the module is given here can carry a caller's key: the fields
      passed are the ones passed today (reviewed line by line; a marker test
      plants the key in the planted error and finds it in no line or event).
- [ ] No existing test's assertion on a response status, body or stream is
      edited.
- [ ] Phase 1 pins pass. Build and tests pass.

#### Test Plan

Existing suites plus the marker case above.

### Phase 8: Standing checks, eval guard and docs

**Dependencies**: Phases 4 to 7

#### Objective

A later route or log line either goes through the module or fails a check;
the docs say how.

#### Files to Create / Modify

- `apps/api/tests/source-scan/reporting-scan.test.ts` (new), on the existing
  parser-based `scan.ts`:
  1. no server file under `apps/api/src` or `apps/api/lib` outside
     `lib/report/` calls `console.*`, `Sentry.capture*` or
     `Sentry.addBreadcrumb` (client components, marked `'use client'`, are
     skipped and counted);
  2. every `route.ts` export named for an HTTP method is a `withReporting(…)`
     call, and `src/middleware.ts`'s `middleware` is wrapped;
  3. (this rule does not need the table of phase 9: since phases 4 to 7 every
     failure answer is built by the helper, whatever its text) no server file
     outside `lib/report/` builds a 5xx answer (a numeric
     status literal from 500 to 599 in a response constructor or
     `createErrorResponse`) or writes a stream failure itself.
  Each scan runs first against a known-bad snippet and a known-good near-miss
  (the word in a comment, a string, a 4xx) and prints its hit counts.
- `apps/api/tests/setup/unreported-guard.ts` (new) and
  `apps/api/vitest.config.ts` (`setupFiles`): after each test, fail if the
  counter in `lib/report/unreported.ts` moved, unless the test declared it
  expects that. The setup file imports only that leaf. A test proves the
  isolation: a file that mocks `@sentry/nextjs` with a partial factory still
  gets its mock (the guard did not load the real one first).
- `apps/eval/tests/log-phrases.test.ts` (new): drives the real code paths that
  log each of the four phrases through `installLogCapture` and asserts
  `requestEvents` counts each. `apps/eval/turbo.json` or the root inputs: any
  path this test reads outside its package.
- `apps/api/turbo.json`: any input the new tests read outside `apps/api`.
- Docs:
  - `codev/resources/arch.md`: a section on error reporting in `apps/api` (the
    module, places, the floor, the wrapper), and the apps/auth
    section's pointer to the shared package.
  - `codev/resources/arch-critical.md` / `lessons-critical.md` /
    `lessons-learned.md`: by the `update-arch-docs` skill's routing, in the
    review phase.
  - `apps/api/CLAUDE.md` and `apps/api/AGENTS.md` (twins): the convention line
    "No user content in logs or Sentry" gains how: through `lib/report/`.
  - `apps/api/README.md`, `docs/self-hosting.md`: only where they describe
    logging or Sentry behaviour that changed (checked by search; doc tests
    `self-hosting-docs.test.ts`, `contributor-docs.test.ts` must pass).

#### Deliverables

- [ ] The three scans, the suite guard, the eval phrase test, the docs.
- [ ] Cold-cache proof: `pnpm install --frozen-lockfile`, then `lint`,
      `typecheck`, `test` and `build`, each as its own `turbo run … --force`
      command, one after the other (`turbo.json` warns that `ansari-api`'s
      typecheck and build race over `.next/types` when run together), for
      `ansari-api...`, `ansari-auth...` and `ansari-eval`; results in the
      thread.
- [ ] Image proof for both services (see Risks for how, without Docker here).

#### Acceptance Criteria

- [ ] Each scan fails on its bad snippet and on a real planted line (a
      `console.error` in a route; an unwrapped handler; a 5xx built in a
      route), passes on the near-miss, and passes on the tree.
- [ ] A test handler answering a 5xx without the helper trips the suite guard.
- [ ] Rewording one of the four phrases fails the eval test.
- [ ] Every guard's revert so far is recorded for the review: scrub, backstop,
      report-once, floor, wrapper fallback, scan.
- [ ] Build and tests pass from a cold cache. No migration, no new
      environment variable.

#### Test Plan

As listed.

### Phase 9: Fixed wording for failure answers

**Dependencies**: Phases 4 to 8

#### Objective

Failure answers carry fixed wording instead of an error's own text (R7, #489).
This is the last code step. It carries the table, the type that enforces it,
the changed answers and every test of an answer's text, in one commit.

Why nothing of it comes earlier: until this phase the helper's `text` is a
plain string, so the type-level check, the marker test on bodies and the text
pins have nothing to hold before the table exists. The standing checks of
phase 8 do not depend on the table.

#### Files to Create / Modify

- `apps/api/lib/report/failure-texts.ts` (new): `FAILURE_TEXTS`, every wording
  in use plus the default `Something went wrong. Please try again.`;
  `FailureText`, a branded type only this file produces.
- `apps/api/lib/report/answers.ts`: `text` narrows from `string` to
  `FailureText` (default when omitted). `withReporting`'s unreported-5xx case
  now also covers a 5xx not built by the helper.
- `apps/api/lib/facilitator/agent.ts`: the `error` kind's text is a
  `FailureText`. The function that words a terminal model error returns the
  existing wordings where they apply and the default otherwise.
- The call sites of `failureAnswer`: each passes a table
  entry. Where the text was not fixed wording, it becomes the default.
- `apps/api/tests/failure-answers/answers.ts`: every entry gains its expected
  text, a member of `FAILURE_TEXTS`; the pin files assert it. Status, content
  type and shape expectations are not edited.
- `apps/api/tests/failure-answers/wording-kind.test.ts` (new): each answer is
  run with two different planted failures and must return the same text both
  times.
- `apps/api/tests/source-scan/reporting-scan.test.ts`: nothing to change (rule
  3 already holds); listed so the reviewer knows it was checked.
- `codev/resources/arch.md`: the error-reporting section gains the failure
  texts.
- Tests (new):
  - `apps/api/tests/failure-answers/no-error-text.test.ts`: for every entry,
    a planted failure whose message, cause and properties carry markers, in the
    handler, in the facilitator beneath it and mid-stream; no marker in any
    body, `error` event or appended text; every text is a member of
    `FAILURE_TEXTS`; entries unique.
  - `apps/api/lib/report/failure-texts.type-check.ts` (new, a source file, not
    a test: `apps/api`'s tests are not typechecked): `@ts-expect-error` on a
    plain string and on `error.message` passed as text, for each shape of the
    helper and for the engine's `error` kind. It exports nothing and nothing
    imports it; `tsc --noEmit` (the `typecheck` task, already in CI's `api`
    job) reads it, and an unused `@ts-expect-error` is itself an error.

#### Deliverables

- [ ] The table, the narrowed type, the changed answers, and the text pins.
- [ ] An answer that was fixed wording keeps it byte for byte: shown by the
      existing route tests and the frozen contract suite passing unedited,
      and from this commit on by its text pin.

#### Acceptance Criteria

- [ ] Status, content type and shape pins from phase 1 pass unmodified; every
      answer's text is a table entry.
- [ ] `wording-kind.test.ts`: with the wording change reverted it fails;
      restored it passes (recorded).
- [ ] The marker test passes; with the helper's use reverted at one answer it
      fails, restored it passes (recorded).
- [ ] With the brand removed from `FailureText` (so any string is accepted),
      `pnpm api typecheck` fails on `failure-texts.type-check.ts`; restored,
      it passes (recorded). `ansari-eval#typecheck` passes.
- [ ] `tests/contract/` untouched; `contract-frozen.test.ts` passes.
- [ ] The standing checks of phase 8 pass unchanged, and the sequenced cold
      run (`lint`, `typecheck`, `test`, `build`, each `--force`, one after the
      other) is repeated on this commit, since it is the head the pull request
      carries.
- [ ] Full spec Success Criteria walked one by one, each mapped to its test in
      the review document.
- [ ] Build and tests pass.

#### Test Plan

As listed. The commit is kept to the table, the type and the call-site
arguments so it can be reviewed on its own.

## Spec criteria to tests

| Spec criterion | Test |
|---|---|
| Reporter called once per place | `tests/failure-answers/*.pins.test.ts` (phases 4 to 6) |
| One event per path, real pipeline | `tests/sentry/report-paths.test.ts` |
| No marker in logs or events; fields | `tests/report/report.test.ts`, `tests/sentry/report-events.test.ts`, `report-paths.test.ts` |
| Token rule for name and code | `tests/report/report.test.ts` |
| Non-5xx caught failures placed and floored | `tests/sentry/report-paths.test.ts` |
| `apps/eval` phrases | `apps/eval/tests/log-phrases.test.ts` |
| R4 event shape | `tests/sentry/report-events.test.ts` |
| Floor | `packages/server-errors/tests/`, `tests/report/report.test.ts` |
| One event per facilitator failure | `tests/sentry/report-paths.test.ts` |
| Mid-stream reported, shape kept | `report-paths.test.ts`, `chat-streams.pins.test.ts` |
| Response pins | `tests/failure-answers/*.pins.test.ts` (status, type, shape: phase 1; text: phase 9) |
| R7 marker test, table membership | `tests/failure-answers/no-error-text.test.ts`, `wording-kind.test.ts` (phase 9) |
| R7's three checks | `lib/report/failure-texts.type-check.ts` (by `typecheck`), `tests/source-scan/reporting-scan.test.ts`, `tests/report/route.test.ts` + suite guard |
| Frozen contract untouched | `tests/contract/contract-frozen.test.ts` |
| Source scan | `tests/source-scan/reporting-scan.test.ts` |
| Unreported 5xx caught by wrapper | `tests/report/route.test.ts`, `tests/setup/unreported-guard.ts` |
| Reverts | recorded per phase, collected in the review |
| `apps/auth` suites unchanged | `apps/auth/tests/` (phase 2) |
| Cold cache, package in key and images | phase 2 and phase 8 proofs, repeated at the phase 9 head |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Docker is not installed on the build machine, so neither image can be built here | Certain | Medium | Reproduce each Dockerfile's steps in a clean clone (`pnpm install --frozen-lockfile --filter …`, then the build command) and, for `apps/auth`, check the bundle contains the package; a real build of both images is run by the owner (or on a machine he gives access to) at a commit the architect names, before the PR gate. Stated in the PR, not passed over |
| The wrapper changes a handler's type or breaks a scan that reads route exports | Medium | Medium | `tsc` over all handlers; existing scans run in phase 4; `runFacilitator(` calls stay literal in the routes |
| `AsyncLocalStorage` state does not reach the catch of a streamed body (it runs after the handler returned) | Medium | Medium | Stream failures report explicitly at the stream's place and do not rely on the per-request store; covered by `report-paths.test.ts` |
| Moving ~46 test files' assertions hides a weakened test | Medium | Medium | Assertion targets only; count and list in the review; no test deleted |
| Something of PR #446 (merged before the work began) is missed | Low | Low | Its route and `done` field are named in phases 1, 5 and 6; the phase 8 scans name anything else |
| Porch's root `tests` check exceeds its time limit on this machine under load | Medium | Low | Report and rerun once when quiet (lessons-learned, #400); never bypass |
| A source-only package is resolved differently by vite, Next and tsdown | Low | High | Phase 2 proves tsdown and vitest; phase 3 proves `next build` and vitest in `apps/api`, before any caller exists |
| Between phase 1 and phase 9 an existing wording changes unnoticed | Low | Medium | Existing route tests and the frozen contract suite assert those texts and are not edited in that respect (criterion of phases 4 to 7); phase 9 pins them all |
| A new place is forgotten in `PLACES` documentation | Low | Low | The type makes an unknown place a compile error |

## Documentation Updates

- `codev/resources/arch.md`: new section for `apps/api` error reporting;
  apps/auth section points at the shared package.
- `codev/resources/arch-critical.md`, `lessons-critical.md`,
  `lessons-learned.md`: in the review phase, by the hot/cold routing.
- `apps/api/CLAUDE.md` and `apps/api/AGENTS.md`: the logging convention names
  the module.
- `packages/README.md`: the new package.
- `apps/api/README.md`, `docs/self-hosting.md`: only if a search shows they
  describe behaviour that changed.
