# Review: apps/api: report every caught 5xx to Sentry, with one scrubbed shape for logs and events

## Summary

`apps/api` now writes to `console` and sends to Sentry from one module,
`apps/api/lib/report/`. Every 5xx answer and every failure signalled inside a
streamed answer is built by one helper that reports it at a named place, in one
scrubbed shape, under a floor of one event a minute per place; failure answers
carry fixed wording instead of an error's own text (#489). Nine plan phases,
one pull request (#493), 129 files changed against `develop` (`dbe3145a`). The
pure parts of #477 moved to a shared package, `@ansari/server-errors`, that
`apps/auth`, `packages/auth` and `apps/api` import. No migration, no new
environment variable.

## Spec Compliance

Each success criterion of the spec, in its order, with the test that holds it
and the phase that delivered it. Paths are under `apps/api/` unless they start
with another package.

- [x] **Every place that answers a 5xx calls the reporter once with its own
      place; the places are one table, asserted unique.** Each pin in
      `tests/failure-answers/*.pins.test.ts` asserts the exact list of places
      reported and that the wrapper's fallback did not fire; 58 listed answers,
      every one with a place. `tests/failure-answers/inventory.pins.test.ts`
      reads the source and holds 33 exported handlers to 33 places, each named
      for its own method and route. Uniqueness of `PLACES`:
      `tests/report/report.test.ts`. (Phases 4 to 7.)
- [x] **Each distinct path sends one event for the first failure in a window,
      through Sentry's real pipeline.** `tests/sentry/report-paths.test.ts`,
      production-shaped, transport replaced only: a route's own `catch`, a
      shared helper, `/health`, the engine beneath a route, a failure inside a
      stream, and an escaped error (wrapper, then `onRequestError`). (Phase 6.)
- [x] **A planted failure with markers in its message, cause and properties
      leaves no marker in any log line or event, on every path; the same for
      an `Error` passed as a field.** `tests/report/report.test.ts` (the
      shape, fields nested or not), `tests/sentry/report-events.test.ts`,
      `tests/sentry/report-backstop.test.ts` (an event the module did not
      build), `tests/sentry/report-paths.test.ts` (the paths). One more case
      in `tests/chat-completions-key.test.ts`: a failure of the key check that
      carries the caller's key is in no line, event or answer. (Phases 3, 6, 7.)
- [x] **A name or code that is not a token does not appear.**
      `tests/report/report.test.ts`. (Phase 3.)
- [x] **A caught failure that answers no 5xx sends one event at its own
      place, and a second in the window is counted.**
      `tests/sentry/report-paths.test.ts`, `tests/report/caught-failures.test.ts`.
      (Phase 6.)
- [x] **Every phrase `apps/eval` counts is produced by the real code path,
      through `apps/eval`'s own capture.** `apps/eval/tests/log-phrases.test.ts`:
      the real `runFacilitator` and the real Gemini client over a scripted SDK,
      inside `withLogCapture`, counted by `requestEvents`. Each of the four
      phrases was reworded in turn; only its own case failed. (Phase 8.)
- [x] **The event has the R4 shape.** `tests/sentry/report-events.test.ts`;
      the package's own `packages/server-errors/tests/`. (Phases 2, 3.)
- [x] **Floor.** `packages/server-errors/tests/` (19 tests, 100% of
      `src/index.ts`), `tests/report/report.test.ts`, and the key-verify
      outage case in `tests/chat-completions-key.test.ts` (a second outage in
      the window sends nothing and is logged; the next window's event carries
      `suppressed: 1`). (Phases 2, 3, 5.)
- [x] **A facilitator failure beneath each route that runs it yields exactly
      one event.** `tests/sentry/report-paths.test.ts`;
      `tests/report/engine-failure.test.ts` (the six handlers that read the
      stream). (Phase 6.)
- [x] **A failure inside a stream yields one event at the stream's place, and
      the stream's failure signal has its shape and a failure text.**
      `tests/sentry/report-paths.test.ts`,
      `tests/failure-answers/chat-streams.pins.test.ts`. (Phases 6, 9.)
- [x] **Response pin for every failure answer.** `tests/failure-answers/`:
      status, content type and shape were pinned in phase 1, on a commit that
      changes no source file, and those expectations are unedited at the head.
      Text was pinned in phase 9. See "Deviations from Plan" for the timing of
      the text pins, which the plan states as a departure from this
      criterion's wording. (Phases 1, 9.)
- [x] **Marker test (R7).** `pinGroup` in `tests/failure-answers/harness.ts`
      runs, for each of the 58 answers, a test that no trace of either planted
      failure is in the body, the `error` event or the appended text. Twelve
      more runs put the real engine under the six handlers, with the model
      failing at once and after some text, each with three kinds of failure.
      `tests/failure-answers/no-error-text.test.ts` and `wording-kind.test.ts`
      hold the real engine on its own, and the helper given an error's text by
      untyped code. (Phase 9.)
- [x] **Every failure text a client can receive is an entry of the table;
      entries unique.** The pins assert membership per answer;
      `tests/failure-answers/no-error-text.test.ts` holds the table byte for
      byte (36 entries with the default) and its uniqueness. (Phase 9.)
- [x] **R7's three checks each fail when they should.** Type:
      `lib/report/failure-texts.type-check.ts`, read by `typecheck` (with the
      brand removed, 14 unused `@ts-expect-error`). Scan: scan 3 of
      `tests/source-scan/reporting-scan.test.ts` (14 planted lines caught, 17
      near-misses passed). Run time: `tests/report/route.test.ts` and the
      suite guard, `tests/setup/unreported-guard.ts`, with its own test.
      (Phases 8, 9.)
- [x] **The frozen contract files are unchanged.** No file under
      `tests/contract/` is in the diff; `contract-frozen.test.ts` passes with
      its hashes untouched. (All phases.)
- [x] **Source scan.** `tests/source-scan/reporting-scan.test.ts`, on the
      TypeScript parser: scan 1 (`console`, Sentry's sending calls) 0 hits in
      76 files, 15 planted lines caught, 12 near-misses passed; scan 2
      (handlers not exported through the wrapper) 0 hits in 24 route files,
      12 caught, 6 passed. It prints its hit counts. (Phase 8.)
- [x] **A handler that answers a 5xx without the reporter is still reported
      once, and the suite's guard fails on it; the same handler calling the
      reporter passes and sends one event.** `tests/report/route.test.ts`,
      `tests/setup/unreported-guard.test.ts`. (Phases 4, 8.)
- [x] **Each guard fails when its fix is reverted and passes when restored.**
      See "Guard reverts" below.
- [x] **`apps/auth`'s existing suites pass unchanged.** No test file of
      `apps/auth` or `packages/auth` is in the diff;
      `apps/auth/tests/server-errors-sentry.test.ts` passes 23 of 23. (Phase 2.)
- [x] **`pnpm lint`, `typecheck`, `test` and `build` pass from a cold cache;
      the package is in `globalDependencies` and reaches every image that
      needs it.** Run per package, one command after the other, each
      `--force` (`0 cached`), at the phase 8 and the phase 9 heads. The
      cache-key proof is in the thread (phase 2: the hash of
      `ansari-auth#typecheck` moves with an edit to the package only while the
      `globalDependencies` entry is there). For the images, see "What is not
      tested": the real Docker builds are the owner's.
- [x] **No database migration, no new environment variable.** None.

### Guard reverts

Each was run red with the fix reverted and green when restored; nothing of a
revert was left in the tree. The thread (`codev/state/spir-479_thread.md`)
holds each under its phase.

| Guard | Reverted | Result |
|---|---|---|
| Scrub, in `apps/auth` after the move (phase 2) | `createServerErrorReporter` sends the error it was given | `server-errors-sentry.test.ts` 9 of 23 failed |
| Scrub of logs and events (phase 3) | the raw error sent in place of the scrubbed one | 11 failed |
| Backstop (phase 3) | taken out of `beforeSend` | 2 failed |
| Report-once: the mark (phase 3) | always report | 5 failed |
| Floor (phase 3) | always send | 6 failed |
| The helper reports (phase 4; again in the phase 5 follow-up) | the report call taken out of `failureAnswer` | 32 failed; 35 cases of the two key files |
| Wrapper fallback (phase 4) | login answers its 500 by hand | 1 failed (its pin: the fallback fired) |
| Wrapper (phase 4) | one handler unwrapped | 1 failed (its escaped-error test) |
| Inventory (phase 5) | one handler unwrapped; one given another's place | the count test failed each time |
| Report-once: the engine contract (phase 6) | the engine captures its failure again | two events, `report-paths` failed |
| The route answers the engine's event through the helper (phase 6) | answered without it | no event; `report-paths` and its pin failed |
| No error text as a field (phase 7) | the error's text passed as a field of the key-check line | the key case failed |
| Import pin (phase 7 follow-up) | an import of `./db` added to `lib/log.ts`; a `fetch(` added there | 24 files reached against 14 listed; that file named as not clean |
| Scans 1, 2, 3 (phase 8) | one line planted in `health/route.ts` per scan | each failed |
| Suite guard (phase 8) | the `setupFiles` line removed; the comparison blunted; the guard loads the report module itself | 2 cases failed; the nested case failed; the isolation case failed |
| Eval phrases (phase 8) | each of the four phrases reworded in turn | its own case failed, and only that one |
| `FailureText` type (phase 9) | the brand removed | `tsc --noEmit`: 14 unused `@ts-expect-error` |
| Fixed wording (phase 9) | the helper takes any string and one stream's catch passes the error's text | 4 failed |
| Fixed wording through the engine (phase 9) | the helper takes any string and the engine passes the error's text on | 19 failed |
| The engine's own text (phase 9) | the engine passes the error's text on, the helper still checking | 6 failed |
| Scan 3 and the pins together (phase 9) | one route answers a 500 it builds itself, with the error's text | 4 failed |

### Behaviour changes

Statuses, shapes, error codes and event types are unchanged everywhere. What
an operator or a client can see that differs:

- Login's 503 when the account's profile cannot be resolved was answered with
  no log line and no event. It is now logged and reported.
- The 503 both service-key routes answer when a key cannot be verified was
  logged only. It is now also reported, at one shared place, under the floor.
- On `/api/v1/chat/completions`, a key that cannot be verified because
  apps/auth gave no usable answer is one error line where there was a warning
  line and an error line; any other failure of the key check is one event in
  the scrubbed shape where there were two.
- An apps/auth outage is reported at up to four places (`auth-service`,
  `require-user`, `require-admin`, `service-key verify`), one per kind of
  caller it affects, so at most four events a minute per instance. This is
  intended: each place says which callers were refused.
- Log lines and diagnostic events that quoted an error's message carry its
  name and code instead.
- A wording change a client could see (phase 9): four wordings that were sent
  only in a fallback case are no longer sent; those answers carry the default
  (`Something went wrong. Please try again.`). They are
  `Internal facilitator error.` (`/api/v1/chat/completions`),
  `Internal server error` (`/api/v2/mcp-complete`, GET and POST),
  `Unknown error` (the stream of `/api/v2/threads/[id]` and of
  `/api/v2/threads/[id]/chat`, and the engine) and
  `An error occurred while processing your message` (`/api/v2/chat/complete`).
  Each can be restored as a table entry at one call site. Status, shape, error
  code and event type are unchanged.

### Departures from the specification wording

The specification keeps existing diagnostic (message) events as they are, and names an empty model answer among them. Seven message events that were sent when a failure was answered are instead replaced by the report of that failure, so that one failure is one event. Rows 1, 2, 3 and 7 depart from that wording; rows 4, 5 and 6 answer a 5xx and are reports by the specification's own rule, and are listed because the old event is gone for them too.

For an operator: an alert or a saved search on any of the seven old titles no longer matches. Each new event is an exception event tagged `server-error: <place>`, and there is at most one a minute per place; the number held back in between rides on the next one as `suppressed`. Every failure is still logged.

| # | Old Sentry message (level) | New exception type | Place (tag `server-error`) | Now on the log line only |
|---|---|---|---|---|
| 1 | `chat empty answer` (error) | `EmptyAnswer` | `POST /api/v2/threads/[id] stream`, `POST /api/v2/threads/[id]/chat stream` | `threadId` |
| 2 | `mcp-complete empty answer` (error) | `EmptyAnswer` | `POST /api/v2/mcp-complete`, `GET /api/v2/mcp-complete` | `threadId` |
| 3 | `chat-complete empty answer` (error) | `EmptyAnswer` | `POST /api/v2/chat/complete` | |
| 4 | `chat-complete failed to parse WhatsApp response` (error) | the parse error's type (`SyntaxError`) | `POST /api/v2/chat/complete` | |
| 5 | `chat-complete invalid response format` (error) | `InvalidResponseFormat` | `POST /api/v2/chat/complete` | `issueCount` |
| 6 | `chat-complete facilitator error` (error) | the engine error's type, or the engine's named condition | `POST /api/v2/chat/complete` | |
| 7 | `tool-calls orphan persist failed` (warning) | the caught error's type; level is now error | `tool-calls orphan-persist` | `threadId`, `reason`, `recordCount` |

Each row is one call site, so the old message event can be put back for a row on its own.

The engine's own diagnostic events are unchanged in title, level, fields and frequency (among them `facilitator empty final completion` and `Search tool degraded: <tool>`).

Other failures that were a log line only, or an unfloored exception, and are
now reports under the floor: the automatic thread title job (`thread-naming`),
a lost idle database connection (`db idle-client`), an account deletion whose
auth half is still owed (`account-delete auth-pending`), and the 503 of
`requireUser` and `requireAdmin`.

### What is not tested

- **On the machine this was built on**, `tests/cors/cors.test.ts` never runs
  and the guarded-handler case of `tests/auth/layer.test.ts` fails before its
  assertions (#491, #492; both predate this work). Both are what a wrapper
  around every handler could break. CI runs both and both pass there; the
  local check runs against a baseline of 19 failures that predate this work,
  which did not grow.
- **No Docker build was run here** (Docker is not installed on that machine).
  Each Dockerfile's install and build steps were reproduced in a clean
  directory, on Windows and Node on the host. The real builds of the api and
  auth images are the owner's, at the final head of the pull request.
- **Sentry's real ingestion is not exercised.** The tests run Sentry's real
  pipeline with the service's own options and replace the transport.
- **The built middleware** was run under `next start` with
  `NODE_ENV=production` on Windows against pglite over the Postgres wire
  protocol, not in the Linux image and not behind Railway's edge.
- **The scans read `apps/api/src` and `apps/api/lib`**, the scope the spec
  sets. The Sentry config files and `apps/api/scripts/` are outside them.
- **Scan 3 cannot read a status held in a variable.** The wrapper sees such an
  answer at run time and the suite guard fails the test that makes it. The
  guard's own limit: two module resets in one test with the 5xx between them.

## Deviations from Plan

- **Phase 1 and the timing of text pins.** The spec asks that an answer whose
  text does not change be pinned, text included, before any other change. By
  the order set at the plan gate, phase 1 pins status, content type and shape
  only, and every assertion on text arrives in phase 9. Between the two,
  existing wordings were held by the existing route tests and the frozen
  contract suite. The plan states this.
- **Phase 4.** The 503 of the `/v2/users` layer routes went through the helper
  directly, leaving `unavailableResponse` without a caller among them until
  phase 7 gave it its argument. Said to the architect at the time.
- **Phase 5 follow-up (`462fdde7`, asked by security).** One name,
  `KeyVerifyUnavailable`, for the place `service-key verify`;
  `resetReportFloor()` for tests; assertions that could pass with no event
  made exact.
- **Phase 6.** `lib/ip-rate-limit.ts`'s one warning line moved to phase 7: the
  import pin of the middleware covers that file, so its import of the module
  belongs with the change security reads.
- **Phase 7 follow-up (`4990eefc`, asked by security).** The middleware's
  import pin walks the whole import closure and compares it with the listed
  set (fourteen files). No source file changed.
- **Phase 9**, each beyond the plan's wording:
  - The helper also checks at run time: a value that is not an entry of the
    table is answered with the default. The type holds typed code only.
  - The wrapper reports and counts every 5xx the helper did not build, whether
    or not the handler reported a failure itself. The per-request tally that
    the earlier condition needed is removed, and with it the module's use of
    `node:async_hooks`; the middleware's pinned import closure changed in the
    same commit.
  - The per-answer runs the plan places in `wording-kind.test.ts` and
    `no-error-text.test.ts` are in `pinGroup` (`harness.ts`), which every pin
    file goes through, because each answer's mocks live in its own pin file.
    The two named files hold the table, the uniqueness, that every pin file
    goes through `pinGroup`, and the real engine on its own.
  - One wording had no way to be reached once the engine's text is typed, and
    is not in the table (it is among the four named above).
- **Phase 6, the place of an engine failure inside a stream.** The spec asks
  that a failure inside a stream be reported at the stream's place. The
  engine's `error` event is reported at the route's place whether it comes
  before or after the first byte; the empty answer and a throw inside the
  stream are reported at the stream's place. So an engine failure before the
  stream and one inside it share a window at that route. Built so on purpose
  and pinned; named by the pull request review.
- **After phase 9 (`c2676661`).** Two fingerprints in `.gitleaksignore`: the
  secret scan flagged two lines of the pins' table (`generic-api-key`), which
  security adjudicated as false positives.
- **After the pull request review (`51e18340`).** `callSites` in the shared
  package gives no frames, and does not throw, for an error whose `stack` or
  `toString` throws when read. Without it the wrapper would have thrown the
  accessor's own error in place of the scrubbed one. With the fix reverted,
  one case of the package's tests and one of `tests/report/route.test.ts`
  fail; restored, both pass.
- **The local `tests` check.** Porch's check on this machine is an untracked,
  worktree-only override, authorised by the architect: the same legs as the
  root check, each run to the end, compared with the baseline above.
- **Spec text.** The approved spec says 23 route files; with #446 merged
  there are 24 (33 handlers). The spec is left as approved; the plan carries
  the count.

### Existing tests whose assertions moved

Seventeen existing test files and one test helper are changed; none is
deleted, and no test is removed. No file under `tests/contract/`, `apps/auth`
or `packages/auth` is among them.

- **What is logged or sent** (the assertion follows the call to the module,
  with the same intent, and asserts an exact count or an exact line in a
  window of its own): `mcp-complete-key`, `chat-completions-key`,
  `facilitator-budget`, `facilitator-prompt-too-large`,
  `facilitator-inkling-rung`, `gemini`, `inkling-client`,
  `whatsapp-chat-complete`, `auth/resolve-user`. `attribution` gained
  assertions only (the event's exact keys).
- **Fixtures only** (an `error` event built with its `failure`, or an
  `unavailable` result with its error): `history-limit`, `mcp-complete`,
  `toolcalls-routes`.
- **The import pin**, changed on purpose with the reason written in the test:
  `auth/layer` (phases 7 and 9).
- **Phase 9, the engine's text.** Eleven engine-level assertions now assert
  the default as the user's text and read the error from the event's
  `failure` field: `facilitator-budget` (1), `facilitator-inkling-rung` (4),
  `facilitator-pinned-model` (1), `facilitator-prompt-too-large` (2),
  `facilitator-toolcalls` (1), `inkling-client` (1), `primary-backend` (1).
  Four response assertions follow a stand-in engine that now yields one of
  the engine's own wordings where it yielded a made-up one: `mcp-complete`
  (1), `toolcalls-routes` (3). These four are the only assertions on a body
  or a stream that were edited; none on a status was.
- **Helper**: `tests/sentry/request-envelopes.ts` gained one exported reader
  of sent events; nothing it asserted moved, and the #333 suites pass with
  their assertions unedited.

## Consultation Feedback

The raw review outputs under `codev/projects/479-*/` are left uncommitted on
purpose; the answers (`*-rebuttals.md`) are committed. The Gemini lane was
skipped in every round (verdict COMMENT, `LANE_SKIPPED`: its CLI is not
installed on this machine). No plan phase had a consultation (the default).

### Specify Phase (Round 1)

#### Gemini
- Lane skipped → **N/A**.

#### Codex (REQUEST_CHANGES)
- **Concern**: shared package or copy left open while the criteria require the
  package → **Addressed**: the spec decides for the package; the copy is the
  owner's fallback.
- **Concern**: "Sentry disabled" reads as nothing logged → **Addressed**.
- **Concern**: an escaped error is logged twice → **Addressed**: reporting a
  marked error does nothing at all.
- **Concern**: privacy tests do not cover caller-provided fields →
  **Addressed** in part: an `Error` as a field is reduced by the module, with
  a marker test. **Rebutted**: a run-time allowlist for string content; no
  mechanism tells a safe string from an unsafe one, so string fields are
  checked by review.
- **Concern**: reverts for every scenario are excessive → **Addressed**:
  guards only.

#### Claude (REQUEST_CHANGES)
- **Concern**: how R6 and the privacy criteria read against each other →
  **Addressed** in the spec's wording; later replaced by R7 (#489).
- **Concern**: "the engine hands the failure up" is a contract change →
  **Addressed**: R4 defines it.
- **Concern**: existing tests that mock `@sentry/nextjs` → **Addressed**: a
  risk row, and the count in this review.
- **Concern**: `beforeSend` is already in use → **Addressed**: the backstop
  runs after `scrubRequestEvent`.
- **Concern**: breadcrumb calls; fields that quote error text → **Addressed**.
- **Concern**: where apps/api gets the 60 seconds → **Addressed**: the package
  owns the constant.
- **Concern**: `transpilePackages`; client components → **Addressed**.
- **Concern**: full-pipeline tests per place → **Addressed**: per path.

### Specify Phase (Round 2, after the owner widened the issue)

#### Gemini
- Lane skipped → **N/A**.

#### Codex (REQUEST_CHANGES)
- **Concern**: the list of answer shapes is incomplete → **Addressed**: every
  shape in use is kept and pinned, the textless one included.
- **Concern**: name and code pass through unchecked → **Addressed**: tokens
  only.
- **Concern**: the wrapper's fallback has no error value → **Addressed**:
  `UnreportedServerError`.
- **Concern**: "every 5xx" should mean 500 to 599 → **Addressed**.
- **Concern**: field typing contradicts itself → **Addressed**: two types.
- **Concern**: a failed send adds a log line → **Addressed**: defined in R4.
- **Concern**: drop the revert record from the spec → **Rebutted**: the
  architect's brief requires it; kept, limited to the guards.

#### Claude (REQUEST_CHANGES)
- **Concern**: `apps/eval` counts this service's log lines by phrase →
  **Addressed**: phrases kept byte for byte, the live `console`, a test.
- **Concern**: a textless failure answer → **Addressed**.
- **Concern**: caught failures that answer no 5xx → **Addressed**: a place of
  their own and the floor.
- **Concern**: the backstop's claim is wider than its mechanism →
  **Addressed**: narrowed to exceptions.
- **Concern**: diagnostic messages with a word from a closed vocabulary →
  **Addressed**.
- **Concern**: the branded text splits the engine's event type →
  **Addressed**.
- **Concern**: say which answers R7 changes → **Rebutted** for public text;
  the spec states the rule.
- **Concern**: tests run with Sentry disabled → **Addressed**.
- **Concern**: size; split R7 out → **N/A**: the architect's call; kept
  together.

### Plan Phase (Round 1)

#### Gemini
- Lane skipped → **N/A**.

#### Codex (REQUEST_CHANGES)
- **Concern**: two public builders where R7 requires one → **Addressed**:
  one `failureAnswer`.
- **Concern**: one turbo invocation races over `.next/types` → **Addressed**:
  sequential commands.
- **Concern**: the suite guard could load Sentry ahead of per-file mocks →
  **Addressed**: a leaf counter, with a test.
- **Concern**: is any phase removable → **N/A**: none.

#### Claude (REQUEST_CHANGES)
- **Concern**: replacing `captureRequestError` drops the request from the
  event → **Addressed**: the handler keeps the request context; the #333
  suites pass unedited.
- **Concern**: indexed access on a union does not compile → **Addressed**:
  `FacilitatorUsage`.
- **Concern**: the route phase is too large → **Addressed**: split; nine
  phases.
- **Concern**: fixed-or-not is decided by a reader → **Addressed**: each
  answer is run with two different failures.
- **Concern**: minor points (the diagnostic route, the synchronous
  middleware, eval's phrases in the first string) → **Addressed**.

### Plan Phase (second review, hand-run at the architect's request)

#### Codex (REQUEST_CHANGES)
- **Concern**: `apps/api` does not typecheck its tests → **Addressed**: the
  type-level check is a source file under `lib/report/`.
- **Concern**: phase 1 should pin the text of unchanged answers →
  **Rebutted**: the order was set by the architect; stated in the plan as a
  departure in timing, met at the final commit.
- **Concern**: `PLACES` against a place built from the route → **Addressed**:
  a branded `UncaughtPlace` from one builder.
- **Concern**: consumers both "report" and use the helper → **Addressed**:
  one `failureAnswer` call per failure.

#### Claude (REQUEST_CHANGES)
- **Concern**: the type-level check has no mechanism → **Addressed** (above).
- **Concern**: eval's tests index the mirrored type → **Addressed**: the
  mirror stays flat, with a comment.
- **Concern**: CI's `api` job runs `test:coverage` → **Addressed**.
- **Concern**: is `failure` required on the `error` kind → **Addressed**:
  required in the type, tolerated at run time under a named condition.
- **Concern**: keep `next` out of the files the engine reaches →
  **Addressed**.
- **Concern**: the `turbo.json` entry belongs with the dependency →
  **Addressed**.
- **Concern**: clean tree before the phase 2 commit → **Addressed**.
- **Concern**: cut the same-text-twice test → **Rebutted**: it is the only
  check that fails if wording is chosen from the failure.

### Review Phase (Round 1)

#### Gemini
- Lane skipped → **N/A**.

#### Codex (REQUEST_CHANGES)
- **Concern**: the pull request is a draft and the Docker builds have not
  been run → **Rebutted**: both are the owner's, by decision; stated under
  "What is not tested".
- **Concern**: scrubbing an escaped error can itself throw (a `stack` or
  `toString` that throws) → **Addressed**: `51e18340`, with tests.
- **Concern**: final-head CI could not be read → **N/A**: all eight checks
  pass.

#### Claude (APPROVE)
- **Concern**: the engine's `error` event inside a stream is reported at the
  route's place → **Addressed** in this document (a named departure); the
  code is kept.
- **Concern**: scan 1 does not read the Sentry config files or `scripts/` →
  **Rebutted**: the spec's scope; named under "What is not tested".
- **Concern**: the wrapper reports a 5xx the helper did not build even when
  the handler reported → **Rebutted**: deliberate (plan, phase 9).
- **Concern**: two table entries differ by a full stop → **Rebutted**: each
  is an existing wording kept byte for byte, both pinned.
- **Concern**: the type-level check is a source file; diagnostic events are
  not floored → **N/A**: as planned; a follow-up item.

### Reviews outside porch

Security read phases 7 and 9 and the two follow-ups it asked for (above);
the architect relayed each acceptance. Their two standing notes: `callSites`
is exported from the package and must never feed an answer or a stream (in
`arch.md`); an edit under `packages/server-errors` re-runs the auth tests,
which is expected.

## Lessons Learned

### What Went Well

- Pins first. The phase 1 pins caught a wrong shape of mine in phase 6 before
  it was committed.
- A draft pull request from phase 2 on. CI ran the two tests this machine
  cannot run after every push.
- One commit per reviewed area. Security could read phases 7 and 9 on their
  own.
- Reverting each guard found real gaps: two tests that asserted "one event"
  passed only because an earlier test had used the window.

### Challenges Encountered

- **The local test check.** On Windows, 40 tests failed before this work
  began. A checkout with LF line endings brought that to 19; the rest became
  an exact baseline the architect confirmed on plain `develop`.
- **Assertions that could pass with no event.** Found in the phase 5
  follow-up; fixed with a floor reset before each test and exact counts.
- **The plan's stated fact that tests are typechecked was wrong.** The second
  plan review found it; the type-level check moved to a source file.
- **The import pin stopped short.** Listed by hand, it missed two files the
  report module imports. It now walks the closure.
- **A secret-scan false positive** on the pins' table after phase 9.

### What Would Be Done Differently

- Reset the floor in every test that counts events from the first such test
  on, not after a reviewer asks.
- Walk the import closure when a pin is first changed.
- Check which directories `tsc` reads before planning a type-level test.

### Methodology Improvements

- Porch's root `tests` check stops at the first failing package. A check that
  runs every leg to the end and compares with a baseline is what made a
  Windows builder usable here; it could ship with the tooling.
- The plan's round limit (1) meant the reordered plan was re-reviewed by hand.
  A revision made at a gate could reopen one round.
- A skipped review lane (a CLI that is not installed) is reported as COMMENT.
  Every round here had two reviewers, not three; the gate message should say
  so.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md` has the section "Error reporting
  (apps/api)" (written in phase 8, failure texts added in phase 9) and a
  pointer from the auth section to the shared package. No change in this
  phase.
- Routed: hot — `codev/resources/arch-critical.md`: one map entry for that
  section (five map topics, 26 lines). No fact was added: the ten fact slots
  are full, and the rules of this section are held by checks that fail by
  name (the scans, the suite guard, the type), so none of the ten was demoted
  for it.
- Also: `packages/README.md` named `apps/auth` as the package's only user; it
  now names all three.

## Lessons Learned Updates

- Routed: cold — `codev/resources/lessons-learned.md`: a new section "Error
  reporting (issue #479)", thirteen entries (counts under a per-window limit,
  "nothing was sent", type-level tests, run-time checks beside a type, a
  package that counts another's log lines, a guard in `setupFiles`, import
  pins, replacing an SDK convenience, per-answer checks in a shared harness,
  fixed text decided by behaviour, LF on Windows, the lockfile, secret-scan
  false positives).
- Routed: hot — `codev/resources/lessons-critical.md`: the new section is
  folded into the existing server-side map line with its "consult when"
  words. The file stays at 34 lines; no lesson was added or demoted. The
  critical lessons this work leaned on (never log a raw error object, loud
  failures, negative-test every scan, production-shaped tests) already stand.

## Flaky Tests

Each was left running, not skipped and not added to the baseline; each passed
alone and in a rerun of the same check. All are 30 s timeouts under the load
of a full local run on this machine.

- `apps/auth/tests/limits.test.ts`, two cases: "101 sign-ins and 101 token
  exchanges from one IP are never 429" and "the list-walk alert fires once at
  20 distinct emails, with no raw email" (phase 3's first check).
- `apps/api/tests/cutover-docs.test.ts`: "the web flag ON and OFF checks …,
  run as written in bash" (phase 8).
- `apps/api/tests/migration/window-migration.test.ts`: "0009 scaffold cleanup
  (scenario 15) aborts on a row in any single scaffold table" (phase 9).

Also seen: a `TimeoutOverflowWarning` line in the log of the full api run. It
does not come from `tests/failure-answers/` (checked per file); its source was
not found.

## Follow-up Items

- The real Docker builds of the api and auth images, by the owner, at the
  final head.
- #491, #492: the tests that fail on Windows before this work.
- Diagnostic events are not floored (the spec's open question 5); decide once
  their volume is seen.
- The floor is per process: with N instances a place can send N events a
  window.
- #469 (source maps) and #472 (release on events) would make the call sites
  on these events more useful.
- The source of the `TimeoutOverflowWarning` line in the api test log.
