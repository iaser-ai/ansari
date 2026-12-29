# spir-479 thread

Issue #479: apps/api reports every caught 5xx to Sentry, one scrubbed shape for logs and events.

## 2026-12-12 — specify

- Read PR #477's `apps/auth/src/server-errors.ts`, the tally in `apps/auth/src/alerts.ts`
  and its test before writing. Architect brief received (reuse #477, no client-visible
  change, public repo so no inventory of call sites, tell the architect before the PR
  for the security review of `lib/auth-service/` and `src/middleware.ts`, no migration,
  no AI attribution).
- Spec drafted: `codev/specs/479-apps-api-report-every-caught-5.md`.
- Decisions taken in the draft, each open to the owner at the gate:
  - Shared workspace package for the pure parts of #477 (tally, call sites, scrubbed
    error, floor) instead of a copy in apps/api. apps/auth changes imports only.
  - Scope is `apps/api/src` and `apps/api/lib` (the issue says `src/`, but the engine
    it names lives in `lib/`), and every `console` method.
  - The place that answers reports; the facilitator hands its failure up.
  - Every route handler wrapped so an escaped error is rethrown scrubbed; `beforeSend`
    backstop for events the module did not build.
- PR #446 (open) touches the facilitator and adds a route: rebase expected.

## 2026-12-12 — spec review round

- Reviews: Codex and Claude both asked for changes; the Gemini lane was skipped (its CLI
  is not installed on this machine). Answers are in
  `codev/projects/479-apps-api-report-every-caught-5/479-specify-iter1-rebuttals.md`.
- Spec revised: the package is decided (copy is the owner's fallback), a marked error is a
  full no-op, the facilitator's error event carries the original error internally and
  consumers report it, the backstop joins the existing `beforeSend`, reverts are required
  for guards only, full-pipeline tests are per path and not per place.
- From the architect (PR #446): a later route is covered by a check, not a list.
- The raw review outputs are left uncommitted on purpose: one of them enumerates call
  sites, which the public-repo rule excludes.

## 2026-12-15 — spec widened at the gate

- Still at `spec-approval`; not approved. The owner widened the issue (#489): failure
  answers carry fixed wording instead of an error's own text. Spec revised: R6 now says
  nothing changes except R7's wording (marked as a departure from the earlier version),
  R7 added (one table of failure texts, one helper that reports and answers, type + scan
  + run-time checks so a later route is covered without a list).
- Checked `tests/contract/`: every failure text the frozen contract pins is already fixed
  wording, so nothing frozen moves.
- Reading taken: existing fixed wordings stay; only an answer without fixed wording
  changes, to the default.
- Package-or-copy stays open for the owner. Reviewers re-run on the revised spec; raw
  review outputs stay uncommitted.
- Second review of the revised spec: Codex and Claude both asked for changes, Gemini
  skipped again. Answers in `479-specify-iter2-rebuttals.md`. Notable correction:
  `apps/eval` reads this service's log lines by fixed phrase, so those phrases are kept
  byte for byte and the module writes through the live `console`. Also: caught failures
  that answer no 5xx get a place and the floor; name and code are passed only as tokens.

## 2026-12-15 — merged develop (77adc145, #478 Google and Apple sign-in)

- Clean merge, no conflicts. Checked against the spec: `apps/api/src`, `apps/api/lib` and
  `apps/eval` are untouched; `apps/auth/src/server-errors.ts` is untouched and
  `SERVER_ERROR_EVENT_WINDOW` is still one minute. apps/auth gained more callers of the
  reporter (the social sign-in route) and one more user of the fixed-window tally, all
  importing from the same two files, so the shared-package move stays imports-only there.
  No spec change needed.

## 2026-12-15 — spec approved

- Owner's ruling relayed by the architect: the widened spec is approved, with the shared
  package (Approach 1). Recorded with porch (`1d84756f`). Moving to the plan.
- For the plan, from the architect: the package in `globalDependencies` and
  `transpilePackages` and in both images, proven by a cold-cache build; the security-reviewed
  parts (apps/auth imports, `lib/auth-service/`, `src/middleware.ts`, the R7 wording) small
  and in their own commits; PR #446's `done` event field and new route accounted for.

## 2026-12-15 — plan drafted

- Eight phases: pins first; the shared package and the apps/auth import change; the
  apps/api module; routes; engine and lib; auth-service and middleware; the fixed wording;
  standing checks and docs. Each security-reviewed part is a phase (one commit) of its own.
- New package is `@ansari/server-errors` (`packages/server-errors/`).
- Found while planning: Docker is not installed on this machine, so the image proof needs
  another route (clean-clone reproduction of the Dockerfile steps here, plus an image build
  elsewhere before the PR gate). Raised with the architect.
- Plan review: Codex and Claude asked for changes, Gemini skipped. Answers in
  `479-plan-iter1-rebuttals.md`. Main changes: the uncaught path keeps the request on the
  event (the #333 suites must pass unedited); one answer helper, not two; the route phase
  split in two (nine phases); fixed-or-not wording decided by running each answer twice.

## 2026-12-15 — plan reordered at the gate

- Still at `plan-approval`, not approved, no code. The order of steps was changed after
  review: phase 1 pins status, content type and shape only; every test of an answer's text
  arrives with the wording phase, which is now the last code step (phase 9), after the
  standing checks (phase 8). Meanwhile existing wordings are held by the existing route
  tests and the frozen contract suite, whose response assertions are not edited.
- Porch's plan round limit (1) is used, so the revision was not re-reviewed.
- Docker: the real build of both images is the owner's, at a commit the architect names.
- Second plan review (hand-run): both asked for changes. A fact in the plan was wrong:
  `apps/api` does not typecheck its tests, so the type-level check now lives in a source
  file under `lib/report/`. Also: eval's mirror type stays flat; places built from a route
  go through one branded builder; one `failureAnswer` call per failure signalled.
  Answers in `479-plan-iter2-rebuttals.md`.

## 2026-12-15 — merged develop (dbe3145a, PR #446) and checked the plan

- Clean merge, no conflicts (the branch has no code yet). PR #446 is now in the tree:
  24 route files and 33 handlers, five consumers of the facilitator stream, `finalText`
  on the `done` event. Plan updated: the new route has its own pin group, is wrapped in
  phase 5 and its engine handling moves in phase 6; counts corrected; the "if #446 merges"
  text replaced by what it actually brought.
- Checked: the `apps/whatsapp` service reads only the status of a failure answer, so the
  spec's assumption about clients in this repository holds. The spec's "23 route files" is
  now one short; left as written (approved text), the plan carries the current count.

## 2026-12-15 — plan approved

- Owner's ruling relayed by the architect: the plan at `cbc4351c` is approved. Recorded
  with porch. Implementing phase by phase in the plan's order, the wording phase last.

## 2026-12-15 — phase 1 built; porch's tests check blocked

- Phase 1 committed (`956f7cf1`): 59 pins in nine groups plus an inventory test, status,
  content type and shape only. 71 tests pass; the commit touches only
  `apps/api/tests/failure-answers/`.
- `porch done` did not advance: its root `tests` check fails in `apps/repo-scans`, three
  tests (`railway-env.test.ts`, `removed-variable.test.ts`), the same three on a rerun of
  that package alone. They compare repository paths written with `/` against paths this
  Windows machine produces with `\`. Nothing in this phase touches what they read. Turbo
  stops at the first failed task, so the other packages' tests did not finish under porch.
- Blocked on the check, not on the work. Told the architect; not bypassing it.

## 2026-12-15 — the tests check on this machine

- The architect authorised an untracked, worktree-only `.codev/config.local.json` for
  porch's `tests` check (every package the root check runs, each under its own env file,
  to the end; only `apps/repo-scans` left out, run by hand; its three Windows failures are
  issue #491). The file is never committed.
- A hand run of that override does not pass either: 37 tests fail in 14 files across
  apps/api, apps/eval, `@ansari/auth` and apps/frontend, none of them a file this work
  touches. The causes read as this machine's platform: files checked out with CRLF line
  endings (git `core.autocrlf=true` in the user's global config) against tests that compare
  bytes or hashes, `\` path separators, a symlink the OS refuses, and two `spawn` lookups.
  The 71 phase 1 tests pass. apps/whatsapp passes whole.
- Stopped and told the architect; `porch done` for phase 1 not run again.

## 2026-12-15 — LF checkout, and what still fails on this machine

- By the decision relayed by the architect, this worktree has its own git settings
  (`core.autocrlf=false`, `core.eol=lf`, in `config.worktree`) and was checked out again
  from a clean tree: 2425 tracked text files are LF in index and working tree, the head is
  unchanged, `git status` is clean. Separately, the owner told me directly to turn the
  conversion off for the whole machine; I ran `git config --global core.autocrlf false`
  and told the architect. The main checkout was not touched.
- The local check (`.codev/`, untracked, never committed) now runs seven legs to the end
  (api, eval, auth, auth-lib, whatsapp, frontend, repo-scans), each under its own env
  file, and compares every failing test with a baseline file. It fails on a failure
  outside the baseline, on a leg with no readable result, and on a leg with zero tests.
- Run on the LF checkout at the phase 1 commit: 5569 tests, 19 failing (37 before the LF
  checkout, plus 3 in repo-scans). Phase 1 changed no source file, so these are what fails
  here before this work. By cause, as read from each assertion message:
  - path separators (`\` where the test expects `/`), 5:
    `apps/api/tests/auth/layer.test.ts` (1), `apps/auth/tests/frontend-client.test.ts` (1),
    `apps/frontend/lib/no-classname.test.ts` (1),
    `apps/frontend/tests/no-test-switch.test.ts` (1),
    `apps/repo-scans/tests/railway-env.test.ts` (1; the two others of #491 were line endings).
  - a symlink the OS refuses (EPERM), 2 files that do not run:
    `apps/api/tests/cors/cors.test.ts`, `apps/frontend/app.config.test.ts`.
  - a program that cannot be started by name on Windows, 3:
    `apps/eval/tests/run-command.test.ts` (2, `tsx`),
    `apps/frontend/tests/bundle-providers.test.ts` (file, `npx`).
  - shell scripts run from a test, 8: `apps/auth/tests/cutover/copy.test.ts`.
  - a connection reset while a large upload is refused, 1:
    `apps/auth/tests/social-sign-in.test.ts` (the same result three times alone).
- Check on the baseline, as the architect required: no entry may come from
  `apps/api/tests/failure-answers/`. Result: the api leg's result holds 71 tests from that
  directory, all passed; none of the 19 names a file there.
- 19 is more than the short list expected, and two of the causes were not among those
  named, so I stopped and sent the list to the architect before making it the baseline.

## 2026-12-15 — baseline accepted; the check proven

- The architect re-ran the 19 on plain `develop` (`dbe3145a`) without this branch and got
  the same 16 failing tests and 3 files that do not run, so they predate this work. They
  are the baseline of the local check: exact entries (leg, file, full test name; for a
  file that does not run, the file and its error class, `symlink EPERM` or
  `spawn ENOENT`). A new failing test in a baselined file, or a baselined file failing for
  another reason, is not covered. The list only shrinks and never gains a test from a file
  this work adds or changes. None of the 19 is fixed in this branch (issues #491, #492).
- Proofs of the check, run by hand:
  1. a planted failing test (`apps/repo-scans/tests/planted-479.test.ts`): the check
     failed, naming it as failing and not in the baseline (exit 1);
  2. the planted test removed: the check passed (exit 0), 19 failing, 19 in the baseline;
  3. one leg's result emptied: failed, "no readable result"; the same file deleted:
     failed, "no readable result"; a result reporting zero tests: failed, "reported zero
     tests". Restored: passed.
  Nothing was left behind: no planted file, no tracked change.
- Blind spots of the local run, to carry into the pull request: on this machine nothing
  runs `apps/api/tests/cors/cors.test.ts`, and the guarded-handler case of
  `apps/api/tests/auth/layer.test.ts` fails before it reaches its assertions. Phases 4 to
  7 wrap every handler, which is what those two would catch. For those phases each phase
  note here says how the wrapper keeps what they assert (401 with no bearer, the CORS
  headers), from reading both tests; CI on Linux runs them.
- An early draft pull request is allowed after phase 2, so CI runs on every push. It is
  never marked ready; the pull request approval stays the owner's.

## 2026-12-15 — phase 2: the shared package, adopted by apps/auth

- `packages/server-errors` (`@ansari/server-errors`) holds the fixed-window tally, the
  call-site reader, the scrubbed error and the floor, moved from `apps/auth` unchanged in
  logic. It is source-only with no runtime dependency; the service passes in how it sends,
  how it logs and how it reduces an error to `{name, code}`. Its window constant is
  `SERVER_ERROR_EVENT_WINDOW_SECONDS = 60`.
- `apps/auth`: `alerts.ts` re-exports the tally and its type; `server-errors.ts` keeps
  `scrubbedError` and `createServerErrorReporter` with their names and signatures and
  delegates, passing `errorMeta`, `sendServerErrorEvent` and a writer that calls the live
  `console.error`. `packages/auth/src/limits.ts` takes `SERVER_ERROR_EVENT_WINDOW` from
  the package. No test file of `apps/auth` or `packages/auth` is edited.
- Checks, run by hand on this machine:
  - the package: lint, typecheck, 19 tests, 100% of `src/index.ts` covered. Lint and
    typecheck were shown to read it: a planted unused `var` and a wrong type failed both
    (exit 1, exit 2), and both pass with it removed;
  - `turbo run lint typecheck --filter ansari-auth... --force`: 8 tasks, all pass;
  - `packages/auth` suites: 25 files, 480 tests pass. `apps/auth` suites: the only two
    failures are the two `auth` entries of the local baseline that are not in
    `cutover/copy.test.ts` (`frontend-client.test.ts` import graph,
    `social-sign-in.test.ts` body bound); `server-errors-sentry.test.ts` passes, 23 of 23;
  - `turbo run build --filter ansari-auth... --force` passes, and
    `apps/auth/dist/index.mjs` holds `function createFixedWindowTally`,
    `function callSites` and `function createServerErrorFloor`, with no import of
    `@ansari/server-errors` left in it (tsdown bundled it).
- Cache-key proof, `turbo run typecheck --filter ansari-auth --dry=json`, hash of
  `ansari-auth#typecheck`:
  - with the `globalDependencies` entry: `dd17f6ef5fe9b43d` clean, `a360a26a781fb6b1`
    after appending a comment line to `packages/server-errors/src/index.ts`,
    `dd17f6ef5fe9b43d` again once removed;
  - with the entry removed: `58a7416ff7270977` clean and `58a7416ff7270977` after the
    same edit. The entry is what moves the hash.
- Revert check: with `createServerErrorReporter` replaced by a stub that sends the error
  it was given, `apps/auth/tests/server-errors-sentry.test.ts` fails 9 of 23; restored, 23
  of 23 pass. Nothing of the stub is left (`git diff` checked before the commit).
- `pnpm-lock.yaml`: a plain `pnpm install` also re-resolved peers of packages this change
  does not touch. Those lines were dropped; the lockfile gains only the three importer
  entries (30 lines), and `pnpm install --frozen-lockfile` accepts it.
- The local check gained a leg for the new package's tests, so they run in every porch
  check here. In CI they run in the `auth` job (`--filter ansari-auth...`), and in the
  `api` job once `apps/api` depends on the package (phase 3).
- Left for the docs phase, noted for the architect: the comment in
  `.github/workflows/ci.yml` on the shared-packages step counts four packages in scope;
  there are five now. The step itself needs no change (`--filter './packages/*'`).

## 2026-12-15 — draft PR #493; CI on phase 2

- Draft pull request #493 against `develop`, opened after phase 2 was pushed. It is never
  marked ready from here.
- CI on head `b4b6aa46` (run 49492157174): all eight checks pass. From its log, the tests
  this machine cannot run did run there and passed: `apps/api/tests/cors/cors.test.ts`
  (71 tests), `apps/api/tests/auth/layer.test.ts` (35), and the other baselined files
  (`apps/auth` `cutover/copy.test.ts` 66, `frontend-client.test.ts` 49,
  `social-sign-in.test.ts` 82; eval `run-command.test.ts` 4; repo-scans
  `railway-env.test.ts` 5; frontend 90 files, 1143 tests).
- The new package's tests ran in the `auth` job (19 passed), beside `packages/auth`
  (480) and `apps/auth` (36 files, 1020, `server-errors-sentry.test.ts` 23 of 23). The
  `api` job: 122 files, 1902 passed, 3 skipped.

## 2026-12-15 — phase 3: the apps/api reporting module

- `apps/api/lib/report/`: `index.ts` (`report`, `reportCondition`, `logLine`,
  `diagnostic`, `errorShape`, `loggedValue`, `scrubbed`, `isReported`, `isBuiltHere`,
  `createReporter`), `places.ts` (`PLACES`, empty until the code that reports at a place
  adds it; `uncaughtPlace`), `backstop.ts`. No route or engine file calls it yet.
  `lib/sentry-scrub.ts` runs the backstop after `scrubRequestEvent`;
  `src/instrumentation.ts`'s `onRequestError` reports through the module.
- Choices made while building, none of them a departure from the plan:
  - `diagnostic` takes an optional fourth argument, `tags`: several of today's message
    events carry tags, and keeping them as tags keeps their search in Sentry.
  - `logLine`'s fields may be an `Error` itself, so a line that today prints
    `{name, code}` after its text prints the same.
  - A value a field may not hold (a function, a class instance, a cycle, nesting past 8)
    is written as the word `[unsupported]`.
  - The module writes the log line itself, with the caller's fields, and gives the
    package's floor a writer that does nothing; the floor decides the event only.
  - `onRequestError` sets on the scope what `Sentry.captureRequestError` set (method,
    headers, the `nextjs` context, the transaction name), with one difference: the route
    it names is the place's, so a route path that is not a pattern reaches no field. It
    does not call Sentry's flush-on-response helper (internal to the SDK); the service is
    a long-lived process and the transport sends on its own.
  - `@sentry/nextjs` does not export `headersToDict`; the header values are joined here.
  - No vitest alias was needed in `apps/api` or `apps/eval`.
- The #333 suites pass with their assertions unedited (`tests/sentry/request-envelopes.ts`
  gained one exported reader of sent events for the new files; nothing it asserted
  moved). Checked as the plan asks: each of the three files calls `onRequestError` once,
  at one place, so the floor holds nothing back and the item counts stand; the second
  event in them is a raw capture, which the backstop leaves in place without its message;
  the negative-control file still finds every fixture.
- Tests: `tests/report/report.test.ts` (46), `tests/sentry/report-events.test.ts` (8),
  `tests/sentry/report-backstop.test.ts` (5). With the three existing Sentry files: 7
  files, 65 tests pass.
- Reverts, each red then green (the 7 files above):
  - the scrub (the raw error sent in place of the scrubbed one): 11 failed;
  - the backstop (taken out of `beforeSend`): 2 failed;
  - the mark (always report): 5 failed;
  - the floor (always send): 6 failed;
  - restored: 65 of 65 pass. Nothing of a revert is left.
- Also run: `tsc --noEmit` and `eslint .` in `apps/api` (0 errors), the turbo inputs test,
  the source scans, the phase 1 pins (15 files, 116 tests pass), `next build` with the
  package in `transpilePackages` (compiled), `ansari-eval` typecheck.
- `pnpm-lock.yaml`: one importer entry for `apps/api` (3 lines), accepted by
  `pnpm install --frozen-lockfile`.
- CI on the head before this phase (`3f45c8b5`): all eight checks pass.

## 2026-12-15 — phase 3 check: a flaky timeout, rerun passed

- Porch's first full check of phase 3 failed on two cases of
  `apps/auth/tests/limits.test.ts`, each at vitest's 30 s timeout under the load of the
  whole run: "101 sign-ins and 101 token exchanges from one IP are never 429" and "the
  list-walk alert fires once at 20 distinct emails, with no raw email". Phase 3 changes
  nothing under `apps/auth` or `packages/`; both passed in the phase 2 check and in CI.
- Not added to the baseline, not skipped. The check was run again unchanged and passed
  (build, tests). The architect was told. To be named under Flaky Tests in the review.

## 2026-12-15 — phase 4: the route wrapper and the answer helper

- New in `apps/api/lib/report/`: `route.ts` (`withReporting`), `answers.ts`
  (`failureAnswer`, `isFailureAnswer`), `unreported.ts` (the counter, a leaf). `index.ts`
  gained a per-request tally of reports (`countingReports`, an `AsyncLocalStorage`), which
  the wrapper reads when the answer leaves.
- Adopted by 13 route files, 15 handlers: `health`, `v2/_diag/client-ip`,
  `v2/admin/stats`, `v2/app-check`, `v2/feedback`, `v2/preferences` (2),
  `v2/request_password_reset`, `v2/reset_password`, `v2/users/login`, `logout`, `me` (2),
  `refresh_token`, `register`. No `console.*` and no `safeErrorMeta` call is left in them.
- `PLACES`: 15 route places, one shared place (`auth-service`), one place for a caught
  failure that answers no 5xx (`account-delete auth-pending`).
- Choices made while building:
  - `failureAnswer(place, failure, as, text)`: `failure` is `{ error }` or
    `{ condition, code? }`, and carries the log line's fixed text and fields (`logAs`,
    `fields`), so each route's line keeps the text it has. `as` names the shape with the
    pins' own words (`detail`, `error-string`, `openai-error`, `status-only`,
    `sse-error-event`, `appended-text`); a status is one of 500, 502, 503.
  - The 503 a `/v2/users` layer route answers when apps/auth cannot answer is reported at
    the one shared place `auth-service`, by every route alike, so an outage is one event
    in a window. The routes call the helper with `LEGACY_DETAIL.unavailable`;
    `lib/auth-service/legacy.ts` is not touched in this phase (it is phase 7's), so its
    `unavailableResponse` has no caller among these routes now. Phase 7 decides what it
    becomes; said to the architect.
  - Login's 503 for a profile that could not be resolved has no error value in the route
    today; it is reported as the named condition `ProfileUnavailable` at the same place.
  - Two caught failures that answer no 5xx are in these files and report now: the auth
    half of an account deletion (its own place), and a reset request that failed for a
    reason other than an outage (the route's place; the answer is still success).
  - The wrapper keeps a handler that answers without a promise as it is: the diagnostic
    route is synchronous and its existing test calls it so.
  - Next's own thrown control flow (redirect, not-found, a bail-out of static rendering)
    passes through the wrapper untouched, by Next's `unstable_rethrow`.
  - The pins see the event through a spy on Sentry's `captureException`
    (`tests/failure-answers/sentry-spy.ts`), with the clock moved past the window before
    each test. A pin with a place also asserts the wrapper's fallback did not fire.
- Existing test files changed: 0 for a moved `console` or Sentry assertion (none of the
  suites of these routes needed one: `tests/api/feedback.test.ts` reads the code off the
  line, which is still there). Changed otherwise: the three pin files of these groups (one
  mock line each), the pins' `harness.ts`, `answers.ts` and `inventory.pins.test.ts` (the
  place), and `tests/report/report.test.ts` (the places test now also requires entries).
  No assertion on a status, body or stream was edited.
- Tests: `tests/report/route.test.ts` (new, 40). With the module's suite and the pins: 12
  files, 158 tests pass. Also green: the suites of these routes, the source scans,
  `tests/contract/` (hashes untouched), the Sentry suites, `tsc --noEmit`, `eslint .`
  (0 errors), `ansari-eval` typecheck, `next build`.
- Reverts, each red then green (those 12 files):
  - the helper does not report: 32 failed;
  - login answers its 500 by hand, not through the helper: 1 failed (its pin: the
    wrapper's fallback fired);
  - the admin statistics handler unwrapped: 1 failed (its escaped-error test);
  - restored: 158 of 158 pass. Nothing of a revert is left.
- The two tests this machine cannot run, and how the wrapper keeps what they assert:
  - `tests/cors/cors.test.ts` finds each route's methods by the text
    `export (async function|function|const) <METHOD>`, which `export const GET =
    withReporting(…)` matches; the CORS headers come from `next.config.ts`, and the wrapper
    returns the handler's own response object, adding and removing nothing.
  - The guarded-handler case of `tests/auth/layer.test.ts` finds guarded files by the text
    `requireUser(request)` / `requireAdmin(request)` (the bodies are unchanged) and calls
    each export with a request and a context; the wrapper passes both through and returns
    the helper's 401 as it is. Run here from a temporary copy with the path separator
    normalised (deleted after): it passes, with the wrapped handlers in it.

## 2026-12-15 — phase 5: the remaining routes

- The other 11 route files (18 handlers) are exported through `withReporting`: `v2/threads`
  (2), `v2/threads/[id]` (4), `.../chat`, `.../documents`, `.../name`, `.../share`,
  `v2/share/[id]` (2), `v2/share/[id]/documents`, `v2/chat/complete`,
  `v1/chat/completions` (2), `v2/mcp-complete` (2). All 24 route files, 33 handlers.
- Every `catch` of a handler that answers a 5xx answers through `failureAnswer`, with the
  text it answers today. Also through the helper now, each a named condition or the caught
  error at its place: the 503 of a model that is not configured (`v1/chat/completions`),
  and the 503 both service-key routes answer when apps/auth cannot verify a key, at one
  shared place, `service-key verify`.
- Left for phase 6, as planned: the bodies of the two streams, and what a route does with
  the engine's outcome (an `error` event, an empty answer, an answer of the wrong form, a
  stream that ends early). Those still log and capture as before; a 5xx among them trips
  the wrapper's fallback until then.
- Two caught failures that answer no 5xx report at places of their own: the two writes of
  a chat-completions request's record.
- `PLACES`: 18 route places more, `service-key verify`, and those two.
- Other output in these files moved with the same text: `logLine` for the history-limit
  and key-verdict lines, `diagnostic` for mcp-complete's two message events (client
  mismatch: tags `client`, `header_client`; key unverified in log-only mode: tag
  `mcp_key_verdict`, extra `status`), with exactly the fields they sent. Their existing
  tests (`tests/mcp-complete-key.test.ts`) assert each call with the whole options object,
  so a key added or dropped fails them.
- Existing test files with a moved assertion, phases 4 and 5 together: 2.
  - `tests/mcp-complete-key.test.ts`: the key-verify outage line is the reporter's now (an
    error line with the error's name, the status as its field), asserted on that.
  - `tests/chat-completions-key.test.ts`: the same outage asserted "no exception captured";
    it is now reported as a named condition, so the test asserts the line and that every
    event sent for it is that condition at that place. This is a change in what is
    reported, not in the answer.
  No assertion on a status, body or stream was edited.
- What is reported that was not before, for the review and the pull request: login's 503
  when the profile cannot be resolved (phase 4), and the 503 of both service-key routes
  when a key cannot be verified (logged before, now also an event under the floor).
- Tests: the inventory gained a count test read from source (every exported handler is a
  `withReporting` export at the place named for its own method and route; 33 handlers, 33
  places). Unwrapping one handler fails it; so does giving a handler another's place.
  Pins: 23 more answers carry a place (43 of 59; the rest are phase 6 and 7).
- Run here: `apps/api` whole suite 1929 passed, 76 skipped, with only the two cases this
  machine cannot run failing (below); `tsc --noEmit`; `eslint .` (0 errors);
  `ansari-eval` typecheck; `tests/contract/` with hashes untouched; the scans that count
  `runFacilitator(` calls and pinned models.
- The two tests this machine cannot run: as in phase 4. `cors.test.ts` finds the methods
  of these files by the same text and the wrapper returns each handler's own response,
  streams included, unread. The guarded-handler case of `layer.test.ts` was run again from
  a temporary copy with the path separator normalised (deleted after) and passes with all
  33 handlers wrapped.

## Phase 5 follow-up: exact counts for the key-verify outage (2026-12-15)

Asked by security and the architect after reading phase 5; commit `462fdde7`.

- One name for the place `service-key verify`: both routes report the condition
  `KeyVerifyUnavailable` (`KEY_VERIFY_UNAVAILABLE` in `lib/report/places.ts`).
  mcp-complete reported the caught error under its own name before, so one outage made
  two groups of events. Its line keeps its text and its `status` field. Status, shape
  and text of both answers are unchanged.
- `resetReportFloor()` in `lib/report/index.ts` starts the service's floor again. The
  two key test files call it before each test, so an event count is the test's own and
  does not depend on what an earlier test left in a window.
- Assertions that could pass with no event, found and fixed:
  - `tests/chat-completions-key.test.ts`, scenario 15 (12 cases): a loop over the
    calls, which passed with none. Now exactly one event, with its name, message and
    whole hint (`suppressed: 0`), and exactly one error line. A new case shows a second
    outage inside the window sends nothing and is still logged, and the next window's
    event carries `suppressed: 1`.
  - the same file, "any other failure of the check" and "not configured": each asserted
    one exception and passed only because an earlier test had used the window. Alone
    they see two events: the key gate's own and the 503's at its place. They assert
    both now. The gate's own goes when the gate hands its failure to the reporter
    (phase 7), and the count there becomes one.
  - `tests/mcp-complete-key.test.ts`, enforce mode (8 cases and the network error, for
    POST and GET): asserted the line only. Now exactly one event with its whole hint.
    The route-catch 500 case asserts the event's place as well as its count.
  - `tests/report/route.test.ts`: two cases that assert nothing was reported (a
    streamed 200, a non-response) now assert no line was written either, which no
    window can hide. Its other "nothing reported" cases already did, and each has a
    positive control in the same file. The pins assert the exact list of places.
- Revert check: with the report call taken out of `failureAnswer`, 35 cases of the two
  key files fail; restored, 149 pass.
- Run here: `tests/report`, `tests/failure-answers`, both key files,
  `tests/mcp-complete.test.ts`, `tests/source-scan`: 365 passed, 3 skipped;
  `tsc --noEmit`; `eslint .` (0 errors).

## Phase 6: the engine and lib report through the module (2026-12-15)

Commit `e4a62d6d`.

- The engine's stream event is a union by `type`. Its `error` kind carries `failure`,
  the caught error or a named condition (`NoUserMessage`, `SynthesisIncomplete`,
  `EmptyFinalCompletion`, `SafetyBlocked`, `MaxIterations`). The engine no longer logs
  or captures a failure it yields. `FacilitatorUsage` and `FacilitatorFailure` are
  exported as types. `apps/eval`'s mirror of the event stays flat, with a comment
  saying why; it typechecks and its tests pass (but for the two this machine cannot run).
- The five routes that read the stream answer each failure with one `failureAnswer`
  call: the engine's `error` event at the route's place with `event.failure`, a failure
  inside a stream (an empty answer, a throw) at the stream's place
  (`POST /api/v2/threads/[id] stream`, `POST /api/v2/threads/[id]/chat stream`).
  `engineFailure()` in `lib/report/answers.ts` gives the named condition
  `FacilitatorErrorWithoutCause` to an event built without the field. Status, shape and
  text of every answer are what they were; the pins hold that, and one caught a wrong
  shape of mine before it was committed (mcp-complete's 502).
- chat-completions and mcp-complete no longer turn the engine's event into a thrown
  `Error` to reach their catch: the collector returns it and the route answers it.
- Events that changed kind, for the review and the pull request. Each was a message
  event (or a log line only) and is now a report, floored, named for its place:
  the empty answer of the four routes that check for one, chat/complete's unparsable
  and wrongly shaped answers and its engine failure, the lost tool records of a failed
  turn (`tool-calls orphan-persist`), the thread title job (`thread-naming`, was an
  unfloored exception), a lost idle database connection (`db idle-client`, was a log
  line only), an account deletion whose auth half is still owed (was a log line only).
  The 503 of `requireUser` and `requireAdmin` are reported at `require-user` and
  `require-admin` (were a warning line only).
- `resolveUser`'s `unavailable` result carries the error and logs nothing itself; its
  two callers (`requireUser`, login) report it where they answer. Login reports the
  error now, not a condition, so every report at `auth-service` has one name.
- Lines whose text held an error's message carry its name and code as a field: the
  Gemini client's two retry lines and the engine's rescue line and event. The four
  phrases `apps/eval` counts are unchanged and still in the line's first string.
- Breadcrumb calls are gone (breadcrumbs are off service-wide, so they sent nothing).
  The one that flagged a repaired tool history in the Inkling client is a warning line.
- Diagnostics moved unchanged onto `diagnostic()`: resolve-user's "auth user has no app
  row" (pinned whole: level, `extra {sub, holderId}`, `tags {reason}`), the attribution
  warning (`extra {rawTruncated}`, `tags {client}`; its key set is pinned), the
  degraded search tool, the engine's own.
- NOT done here, moved to phase 7: `lib/ip-rate-limit.ts`'s one warning line.
  `tests/auth/layer.test.ts` pins that file's exact import list as part of the
  middleware's, so the import of the module belongs with the middleware change that
  security reads. `lib/rate-limit.ts` writes nothing and needed no change.
- New tests: `tests/sentry/report-paths.test.ts` (production-shaped, real routes,
  helpers and engine: one event at the right place for a route's catch, a shared
  helper, the health probe, the engine beneath a route, a failure inside a stream, an
  escaped error handed on to `onRequestError`, and a caught failure with no 5xx whose
  second in a window is counted); `tests/report/engine-failure.test.ts` (the six
  handlers that read the stream: no byte of `failure` is sent, and an event without
  the field is still reported); `tests/report/caught-failures.test.ts`.
- Revert checks, each run and restored: the engine capturing its failure again gives
  two events (report-paths red); a route answering the engine's event without the
  helper gives none (report-paths and its pin red).
- Existing tests with a moved assertion in this phase, each asserting an exact count or
  an exact line in a window of its own (`resetReportFloor()` before each test):
  - `facilitator-budget`, `facilitator-prompt-too-large`: "the engine captured the
    exception" became "the event hands the error on, and the engine captured nothing".
  - `facilitator-inkling-rung`: three breadcrumb assertions became assertions on the
    message event and line that say the same thing; the rescue's is asserted whole.
  - `gemini.test`: the retry line is matched whole, with the error's name as its field.
  - `inkling-client`: the breadcrumb became the warning line.
  - `whatsapp-chat-complete`: one message event became one report with its place, and
    the "recovered turn alerts nobody" case also asserts no exception and no error line.
  - `auth/resolve-user`: the pending-delete warning became the report line and event,
    asserted whole; the unavailable case asserts the error is handed on and nothing is
    logged or sent.
  - Fixtures only (an `error` event now built with `failure`, or an `unavailable`
    result with its error): `history-limit`, `mcp-complete`, `toolcalls-routes`, four
    pin files.
  No assertion on a status, body or stream was edited.
- Pins: every listed answer but one carries a place; the last
  (`legacy-unavailable-503`) is phase 7.
- Run here: `apps/api` whole suite 1961 passed, 76 skipped, failing only the two cases
  this machine cannot run; `tsc --noEmit` and `eslint .` in `apps/api` and `apps/eval`;
  `pnpm build`.
- The two tests this machine cannot run: nothing they assert is touched. Every handler
  is exported through the wrapper as before, `requireUser`'s 401 answers are unchanged
  (only its 503 goes through the helper), and no response gained or lost a header. CI
  is the proof; a red result there stops the next phase.

## Phase 7: auth-service layer and middleware (2026-12-15)

- CI on the phase 6 push (head `ccaa4e82`): all 8 checks green; `cors.test.ts` 71 and
  `auth/layer.test.ts` 35 passed there. Phase 7 was started only after that.
- Code: `570034a8`, one commit, security-read.
- Key gate (`lib/auth-service/api-key-gate.ts`): it reports nothing itself any more.
  An `unverified` verdict carries a `failure`, and the one route that uses the gate
  reports it with its 503 at `service-key verify`:
  - apps/auth gave no usable answer: condition `KeyVerifyUnavailable`, line
    `[api-key] <route> key verify unavailable` with `{ status }`. Before: a warning line
    from the gate plus an error line from the route. Now one error line.
  - any other failure of the check (not configured included): the error is handed
    over, line `[api-key] <route> key check failed…` with the error's name, as before.
    Before: two events (the gate's raw capture, then the 503's). Now one, scrubbed.
  - The verdict line and the client-mismatch event go through `logLine` and
    `diagnostic` with the text, level and tags they had; `Sentry.setTag` stays.
  - What the gate decides is unchanged: no verdict, memory or call to apps/auth moved.
- `unavailableResponse(failure)` (`lib/auth-service/legacy.ts`): the argument is
  required; it answers through `failureAnswer` at `auth-service`, shape detail, 503,
  `LEGACY_DETAIL.unavailable`. The six layer routes (seven call sites) call it again,
  with the same `logAs` and `fields` each passed in phase 4 to 6.
- `lib/ip-rate-limit.ts`: the refusal line goes through `logLine('warn', …)`, same text
  and fields. What the limiter counts is untouched.
- `src/middleware.ts`: exported through `withReportingSync(PLACES.middleware, …)`
  (new, in `lib/report/route.ts`; it shares the escaped-error step with
  `withReporting`). Synchronous as before; the limiter call, the return type and
  `config` are unchanged.
- The import pin in `tests/auth/layer.test.ts` was changed on purpose, with the reason
  written in the test: the middleware's list gains `@/lib/report/places` and
  `@/lib/report/route`, the limiter's gains `./report`. The pin now also lists the
  imports of every file of the report module the middleware reaches (`route`,
  `answers`, `index`, `places`, `unreported`) and holds them to the same "no fetch, no
  token library, no key verify" scan, so the rule covers what was added.
- Tests:
  - `tests/chat-completions-key.test.ts`: the outage cases assert the one line whole
    (and that the gate wrote no warning); the two cases that asserted two events assert
    one, with its name, message and hint; the two mismatch cases assert the whole call
    list strictly (message, level, exactly the two tags). New case: a failure of the
    check that carries the caller's key in its message, cause and a property of its
    own; the key is in no line, no event and no answer. Mutation check: passing the
    error's text as a field makes that case fail; restored.
  - `tests/report/route.test.ts`: three cases for `withReportingSync`, two for the real
    middleware (answers as before without a promise; a fault planted in the limiter is
    reported at `middleware` and leaves scrubbed).
  - Pins: `legacy-unavailable-503` has its place; every listed answer now has one.
  - `tests/contract/api-key.test.ts`, `tests/ip-rate-limit.test.ts`,
    `tests/mcp-complete-key.test.ts`, `tests/cutover-docs.test.ts`: pass unchanged.
  No assertion on a status, body or stream was edited.
- The two tests this machine cannot run: the wrapper adds or removes no header and
  answers nothing itself, so CORS headers are as before; `requireUser`'s 401 path is
  not touched in this phase. The import-pin case of `layer.test.ts` does run here and
  passes. CI is the proof.

## Phase 7 follow-up: the import pin's closure, and the built middleware (2026-12-15)

Asked by security through the architect, after phase 7 (`570034a8`) was accepted.

**The import pin (`4990eefc`, `apps/api/tests/auth/layer.test.ts` only).** The pin listed
by hand the files the middleware loads and stopped at `lib/report`: `lib/log.ts` and
`lib/error-response.ts`, which the report module imports, were neither pinned nor
scanned. The test now walks the imports from `src/middleware.ts` itself (`from`, a bare
`import`, `import()`, `require()`; `./`, `@/`, and the two source-only workspace modules)
and fails when the set of files it reaches is not exactly the listed set. Fourteen
files are listed, each with its exact imports and each held to the no-call scan: the
eight from before, plus `lib/config.ts`, `lib/cors-headers.ts` (pinned before, now
scanned too), `lib/log.ts`, `lib/error-response.ts`,
`packages/server-errors/src/index.ts` and `packages/types/src/environment.ts`. The
modules from outside the repository are pinned as one list (`@sentry/nextjs`,
`next/navigation`, `next/server`, `node:async_hooks`, `node:crypto`, `node:net`, `zod`).
Shown to fail, then restored: an import of `./db` added to `lib/log.ts` (24 files
reached against 14 listed); a `fetch(` added to `lib/log.ts` (that file named as not
clean). No source file changed.

**The built middleware loads and limits.** The tests import source, so this was run on
the build, on `4990eefc` (source identical to `570034a8`), on this Windows machine.

- Runtime: **node**, not edge. `src/middleware.ts` declares `runtime: 'nodejs'`; the
  build wrote `.next/server/middleware.js`, `functions-config-manifest.json` has
  `"/_middleware": { "runtime": "nodejs", matchers: /api/:path* }`, and
  `middleware-manifest.json` (the edge one) is empty. So `node:async_hooks`,
  `node:crypto` and `node:net` load in the runtime that has them.
- Build, from a cold cache (`.next` removed first), with the CI env:
  `rm -rf .next && set -a && . ./.env.ci && set +a && NODE_ENV=production npx next build`
  → `✓ Compiled successfully`, exit 0, all 26 API routes listed.
- Start, production-shaped (boot check on; `ENVIRONMENT=staging`; the three auth
  settings and `AUTH_LAYER_ORIGIN` set to an unused local address; the cap lowered so a
  burst reaches it):
  `NODE_ENV=production ENVIRONMENT=staging DATABASE_URL=postgresql://…@127.0.0.1:54329/postgres AUTH_URL=http://127.0.0.1:9 AUTH_JWT_ISSUER=http://127.0.0.1:9 AUTH_JWT_AUDIENCE=ansari-api AUTH_LAYER_ORIGIN=http://127.0.0.1:3479 API_IP_RATE_LIMIT_PER_MINUTE=20 npx next start -p 3479`
  → `✓ Ready in 3.3s`.
- The database behind the health probe: there is no Postgres and no Docker on this
  machine, so it was pglite served over the Postgres wire protocol
  (`@electric-sql/pglite-socket`'s `pglite-server --port=54329`, installed outside the
  repository). The probe's `SELECT 1` ran through the real `pg` pool against it. It is
  not a Postgres server; nothing else in this check depends on the database.
- `curl -i /api/health -H 'X-Real-IP: 203.0.113.7'` → `200`,
  `{"status":"ok","service":"ansari-backend",…}`, with the three CORS headers.
- 25 × `GET /api/v2/threads`, no bearer, same `X-Real-IP` →
  `401` × 20, then `429` × 5. The 429: `retry-after: 59`, the three CORS headers,
  `{"detail":"Too many requests. Please try again later."}`.
- After the burst: `/api/health` from the same IP → `200` (exempt); `/api/v2/threads`
  from another IP → `401` (its own bucket).
- The server's log held one line for the burst, written through the report module:
  `[ip-rate-limit] refused { rule: 'anon', path: '/api/v2/threads' }`.

What this does not show: the Linux image (the owner's Docker builds in phase 8 do), and
Railway's edge in front of it.

## Phase 8: standing checks, the eval phrase test and the docs (2026-12-15)

Code `75b9b49f`. Porch's build and tests checks passed on it.

**The three scans** (`apps/api/tests/source-scan/reporting-scan.test.ts`, on the
TypeScript parser, so a word in a comment or a string is not a hit). Hit counts on the
tree, as the test prints them:

- files: 82 server files (76 outside `lib/report`), 2 client components skipped (named
  exactly in the test: the two admin analytics files);
- scan 1, `console` and Sentry's sending calls outside `lib/report`: 0 hits in 76 files
  (3 inside `lib/report/index.ts`, where they belong, which shows the scan sees them);
- scan 2, handlers not exported through `withReporting`: 0 hits in 24 route files, 33
  wrapped handlers; the middleware is `withReportingSync`;
- scan 3, a 5xx answer or a stream failure built outside `lib/report`: 0 hits in 76
  files (2 in `lib/report/answers.ts`, the builder).

Scan 1 allows `Sentry.setTag`, `setUser` and `withScope`: they put context on the scope
and send nothing (the plan's rule names `console.*`, `capture*` and `addBreadcrumb`).
It also catches a send imported by name, an alias of the namespace, and `console` taken
as a value. Scan 2 requires the wrapper to be imported under its own name from
`@/lib/report/route`. Scan 3's limit is stated in the file: a status held in a variable
is not text the scan can read; the wrapper sees that at run time and the suite guard
fails the test.

Each scan: 15, 12 and 14 planted lines caught; 12, 6 and 17 near-misses passed. On the
real tree, one line planted in `health/route.ts` per scan, each red, then restored:
a `console.error` (scan 1), an unwrapped `export async function POST` (scan 2), a
`NextResponse.json(…, { status: 503 })` (scan 3).

**The suite guard** (`apps/api/tests/setup/unreported-guard.ts`, in `setupFiles`). After
each test it fails when the count in `lib/report/unreported.ts` moved by another number
than the test declared with `expectUnreportedAnswers(n)` (none declared means 0). It
loads only that leaf, by a dynamic import in each hook, so a test that resets the
modules is still read (12 files do). Stated limit: two resets in one test with the 5xx
between them.

- First full run of the api suite with the guard: it failed exactly seven cases, all
  in `tests/report/route.test.ts`, the ones that make a wrapped handler answer a 5xx
  without the helper on purpose. Each now declares its number. No other test in the
  suite makes such an answer.
- Its own test (`tests/setup/unreported-guard.test.ts`) runs a fixture file in a nested
  run through the suite's own configuration: a hand-built 5xx fails; the same declared
  passes; a helper-built 5xx passes; one declared and none made fails; a declaration
  does not carry to the next test; a 5xx after a module reset fails.
- Reverts, each red then green: the `setupFiles` line removed (two cases fail); the
  comparison blunted (the nested case fails); the guard made to load the report module
  itself (the isolation case fails: the test's partial `@sentry/nextjs` mock is no
  longer what the module calls). A bare import of `@sentry/nextjs` in the guard does
  NOT fail that case on this vitest: the mock still applies. The rule that the guard
  imports only the leaf is kept all the same.

**The eval phrase test** (`apps/eval/tests/log-phrases.test.ts`): apps/api's real
`runFacilitator` and real Gemini client over a scripted SDK, inside `withLogCapture`,
counted by `requestEvents`. Five cases: nothing to report, an empty final retried, a
503 before the first token retried, a repetition cut, a budget synthesis; each asserts
the whole `RequestEvents` value and the number of streams opened. Only the SDK and the
search tools are replaced. Reverts: each of the four phrases reworded in turn in
`agent.ts` / `gemini-client.ts` made its own case fail, and only that one; restored.
No turbo input was added: the test reads `apps/api/lib`, already an input of
`ansari-eval#test`, and the pin in `layer.test.ts` reads two package sources that are
in the root `globalDependencies`.

**Docs**: `codev/resources/arch.md` has a section "Error reporting (apps/api)" and a
pointer in the auth section to the shared package; `apps/api/CLAUDE.md` and `AGENTS.md`
say how the "no user content" convention is kept; `README.md` and
`docs/self-hosting.md` describe nothing that changed (searched; their doc tests pass).
The comment on CI's shared-packages step now says five packages and six tasks, which
is what `turbo run lint typecheck --filter './packages/*' --dry=json` lists.
`arch-critical.md` and the lessons files are for the review phase, as planned: the new
arch.md section has no entry in the hot map until then.

**Cold cache**, on `75b9b49f`, after `pnpm install --frozen-lockfile`, each its own
command, one after the other, all `0 cached`:

| `turbo run … --force` | `ansari-api...` | `ansari-auth...` | `ansari-eval` |
|---|---|---|---|
| lint | 3 of 3 | 4 of 4 | 1 of 1 |
| typecheck | 3 of 3 | 4 of 4 | 1 of 1 |
| build | 1 of 1 | 1 of 1 | (none) |
| test (porch's check, forced, per leg) | 2059 tests | 1020 + 480 (`@ansari/auth`) + 19 (`@ansari/server-errors`) | 150 |

The test legs pass against this machine's baseline of known Windows failures (#491,
#492), which did not grow; CI is the proof for those files.

**Image steps without Docker** (Docker is not installed here). For each service, a new
directory holding exactly what its Dockerfile copies before the install (`git archive
75b9b49f` of the three root files, the app's `package.json` and `packages/`), then the
Dockerfile's commands:

- api: `pnpm install --frozen-lockfile --filter ansari-api` exit 0;
  `apps/api/node_modules/@ansari/server-errors` links to `packages/server-errors`; then
  `apps/api` added and `pnpm --filter ansari-api build` under `.env.ci`: compiled, exit
  0, the middleware built for the Node runtime.
- auth: `pnpm install --frozen-lockfile --filter ansari-auth...` exit 0; then
  `apps/auth` added and `pnpm --filter ansari-auth build` exit 0. `dist/index.mjs` holds
  the package's code (`createServerErrorFloor`, `createFixedWindowTally`) and imports no
  `@ansari/*` module.

This is Windows and Node on the host, not `node:22-slim`. The real builds of both
images are the owner's, at `75b9b49f` or a later head.

**Where each guard's revert is recorded**, for the review: scrub and floor (phase 2
"Revert check", phase 3 "Reverts"); backstop and report-once (phase 3 and phase 4
"Reverts"); the wrapper fallback (phase 4, and the helper's report in the phase 5
follow-up); the engine and the key gate (phases 6 and 7); the scans, the suite guard,
the phrase test and the import pin (this entry and the one before).

**One timeout under load**: in the first full run with the guard,
`tests/cutover-docs.test.ts` ("the web flag ON and OFF checks …, run as written in
bash") hit the 30 s limit while two other suites ran beside it on this machine. It
passed alone and in porch's check. Named for the review's flaky list.

CI on the head before this phase (`d3ff27d2`, which holds the pin commit): all 8
checks green.

## Phase 9: fixed wording for failure answers (2026-12-15)

CI on the phase 8 push (head `37435421`): all 8 checks green; the architect was told
before this phase began.

Code: `7c8432b1`, one commit.

**What it is.** `apps/api/lib/report/failure-texts.ts` holds `FAILURE_TEXTS`, the one
table of every wording a client can be given for a failure (36 entries with the default
`Something went wrong. Please try again.`), and `FailureText`, a type only that file
produces. `failureAnswer` takes a `FailureText` (the default when left out); the engine's
`error` event carries one. Every call site passes a table entry. An answer whose text was
fixed wording keeps it byte for byte; an answer with no wording of its own carries the
default (#489).

**Beyond the plan's wording, for the reviewers:**

- *A run-time check as well as the type.* The helper answers any value that is not an
  entry of the table with the default. The type holds typed code; this holds what the
  type cannot see (a cast, untyped code, a test fixture). Tests of the routes that fed a
  made-up engine text through a route now feed one of the engine's own wordings.
- *The wrapper's unreported case.* A 5xx the helper did not build is now reported and
  counted whether or not the handler reported a failure itself (the plan's line on
  `withReporting`). The per-request tally that the old condition needed had no reader
  left, so it is removed from `lib/report/index.ts`, and with it the module's use of
  `node:async_hooks`. The middleware's pinned import closure in
  `tests/auth/layer.test.ts` changes in the same commit, with the reason written there:
  `lib/report/failure-texts.ts` is added (it imports nothing), and `node:async_hooks`
  leaves `lib/report/index.ts` and the list of outside modules.
- *`lib/auth-service/legacy.ts`*: `LEGACY_DETAIL.unavailable` is now the table's entry
  (same bytes), so `unavailableResponse` passes a `FailureText`. Nothing else there moved.
- *Where the per-answer checks run.* The plan names `wording-kind.test.ts` and
  `no-error-text.test.ts` as the place each answer is run with planted failures. Each
  answer's mocks live in its own pin file, and one test file cannot load the nine pin
  files' mocks together, so the per-answer runs are in `pinGroup` (`harness.ts`), which
  every pin file goes through: three tests per answer (status, type, shape, text and
  place; the same text for two failures of different kinds; no trace of either failure
  and the text an entry of the table). The two named files hold what those stand on:
  the table byte for byte, unique entries, the list's texts, that every pin file goes
  through `pinGroup`, and the real engine on its own with a failing model.
- *The engine beneath the routes.* The three pin files whose routes run the engine now
  keep the real engine module and replace the model client instead; twelve runs put the
  real engine back under the six handlers, with the model failing at once and after
  some text, each with three kinds of failure.
- *One wording had no way to be reached* once the engine's text is typed (the fallback
  beside the engine's text in `v2/chat/complete`); it is not in the table.

**Tests whose assertions moved** (none deleted): `tests/report/route.test.ts` (helper
texts are table entries; the case "not reported again when the handler reported itself"
is now "reported and counted also when…"; the case of two requests side by side went
with the tally; two cases added), `tests/report/engine-failure.test.ts`,
`tests/toolcalls-routes.test.ts`, `tests/mcp-complete.test.ts` (the stand-in engine
yields an engine wording), and the engine's own tests, which now assert the default as
the user's text and read the error from the event's `failure` field:
`facilitator-budget`, `facilitator-inkling-rung` (4), `facilitator-pinned-model`,
`facilitator-prompt-too-large` (2), `facilitator-toolcalls`, `inkling-client`,
`primary-backend`. `tests/contract/` is untouched and `contract-frozen.test.ts` passes.

**Reverts** (each red, then green when restored; counts are of
`tests/failure-answers/`, 216 tests when green):

| Reverted | Result |
|---|---|
| The brand removed from `FailureText` | `tsc --noEmit`: 14 unused `@ts-expect-error`, all in `failure-texts.type-check.ts`; restored, exit 0 |
| The helper takes any string, and one stream's catch passes the error's text | 4 failed: that answer's three pins and the helper's own case |
| The helper takes any string, and the engine passes the error's text on | 19 failed: all twelve runs through the engine, the engine's own cases |
| The engine passes the error's text on, the helper still checking | 6 failed: the engine's own cases (the routes are held by the helper) |
| One route answers a 500 it builds itself, with the error's text | 4 failed: that answer's three pins, and scan 3 of `reporting-scan.test.ts` |

**Phase 8's standing checks**, unchanged, on this commit: the three scans, the suite
guard, the import pin (changed as said above) and `apps/eval`'s typecheck pass.

**One timeout under load**: in the first full local run of this phase,
`tests/migration/window-migration.test.ts` ("0009 scaffold cleanup (scenario 15) aborts
on a row in any single scaffold table") hit the 30 s limit; it passed alone. Named for
the review's flaky list.

## Phase 9: after the push (2026-12-15)

Security accepted `7c8432b1`. One blocker, fixed: the secret scan flagged two lines of
`apps/api/tests/failure-answers/answers.ts` (rule `generic-api-key`). Security
adjudicated both as false positives (each value is a reference to a wording constant);
their fingerprints, copied from the failing job's log, are in `.gitleaksignore` under a
group of their own: commit `c2676661`. The scan is green on that head.

Accepted by the architect as built, and named in the PR body: four wordings that were
sent only in a fallback case are no longer sent; those answers carry the default. Each
can be restored as a table entry at one call site.

**Proofs repeated at this head.**

- Cold cache, at `f6890994`, after `pnpm install --frozen-lockfile`, one command after
  the other, each `0 cached`: `turbo run lint|typecheck|build --force` for
  `ansari-api...` (3, 3, 1 tasks), `ansari-auth...` (4, 4, 1) and `ansari-eval` (lint
  and typecheck, 1 each), all passing. The forced test legs are porch's check on
  `7c8432b1`, passed against this machine's baseline.
- The built middleware (asked for again, because this phase changes what it loads):
  `apps/api/.next` removed, `next build` under `.env.ci` exit 0, then `next start` with
  `NODE_ENV=production` against a local pglite socket server. `/api/health` 200; 25
  `GET /api/v2/threads` with one `X-Real-IP`: 20 × 401, then 5 × 429 with `retry-after`.
  Runtime: nodejs. The built `middleware.js` still names `node:async_hooks` twice, both
  inside the bundled Sentry SDK; the report module no longer imports it.
- Image steps without Docker, at `c2676661`, as in phase 8: api install and build exit
  0, `@ansari/server-errors` linked to `packages/server-errors`; auth install and build
  exit 0, `dist/index.mjs` holds `createServerErrorFloor` and imports no `@ansari/*`
  module. The real builds of both images remain the owner's, at the final head.

## Review phase: the review document and the governance docs (2026-12-15)

- `codev/reviews/479-apps-api-report-every-caught-5.md` written: every success
  criterion of the spec mapped to its test, the index of guard reverts, the behaviour
  changes, the departures table, what is not tested, the existing tests whose
  assertions moved (17 files and one helper; four assertions on a body or stream, all
  in phase 9; none deleted), the flaky list.
- Docs: `arch-critical.md` has a map entry for arch.md's "Error reporting (apps/api)"
  (no fact added, none demoted); `lessons-learned.md` has a section for this work, and
  the hot map's server-side line names it. `packages/README.md` named `apps/auth` as
  the shared package's only user; corrected.
- No source or test file changed in this phase, so the proofs recorded at the phase 9
  head stand for the code. The real Docker builds stay the owner's, at the final head.

## Review phase: the pull request review, round 1 (2026-12-15)

- CI on `e9f40c75` (the review document): all eight checks pass.
- Reviews: Codex asked for changes, Claude approved, Gemini skipped (CLI not installed).
  Answers in `479-review-iter1-rebuttals.md`.
- One code change, `51e18340`: `callSites` in `packages/server-errors` does not throw
  for an error whose `stack` or `toString` throws when read; it gives no frames. The
  wrapper would otherwise have thrown the accessor's own error in place of the scrubbed
  one. Red with the fix reverted (one case in the package's tests, one in
  `apps/api/tests/report/route.test.ts`), green restored; the package stays at 100%.
  The package is in the middleware's import closure and in `apps/auth`'s bundle, so the
  build proofs are repeated at this head (next entry). Hash sent to the architect.
- Named in the review document after Claude's notes: the engine's `error` event inside
  a stream is reported at the route's place (a departure from one criterion's wording,
  kept); the scans' scope.

## Review phase: proofs repeated after the fix (2026-12-15)

Run on `70e0ccb3` (source identical to `51e18340`, the fix to `callSites`), on this
Windows machine.

- Forced, one command after the other, each `0 cached`:
  `turbo run lint|typecheck|build --force` for `ansari-api...` (3, 3, 1 tasks) and
  `ansari-auth...` (4, 4, 1), and lint and typecheck for `ansari-eval` (1 each). All
  pass. `turbo run lint typecheck --filter './packages/*' --filter ansari-api --force`:
  8 of 8.
- `apps/auth/dist/index.mjs` from that build holds `createServerErrorFloor` and
  `callSites` and imports no `@ansari/*` module (the one line that names `@ansari/` is
  the text of an error message).
- The built middleware, from that build: `functions-config-manifest.json` says
  `"runtime": "nodejs"`. `next start` with `NODE_ENV=production`, the CI env file and
  the same overrides as before, against the local pglite socket server:
  `/api/health` 200; 25 `GET /api/v2/threads` with one `X-Real-IP`: 20 x 401, then
  5 x 429 with `retry-after: 59` and the fixed detail; health from the same IP after
  the burst 200; another IP 401. The server's log held the one refusal line.
  (`.next` was rebuilt by the forced build, not removed first.)
- Not repeated: the clean-directory reproduction of each Dockerfile's install step.
  The fix changes one source file of the package; no manifest and no lockfile moved
  since `c2676661`, where that step was last run. The real builds of both images
  remain the owner's, at the final head.
- Porch requested the `pr` gate. The pull request stays a draft; the gate is the
  owner's.

## Verify: the head running, before the merge (2026-12-15)

The owner approved the `pr` gate at head `a16ba185` (ruling relayed by the architect,
21:18 UTC); recorded with porch. The owner's Docker builds of both images passed at
`51e18340`; the only paths changed since are under `codev/`.

Run on this Windows machine, on the production build made at `70e0ccb3` (source
identical to `51e18340` and to the approved head): `next start` with
`NODE_ENV=production`, the CI env file, `ENVIRONMENT=staging`, apps/auth's address set
to one nothing listens on, and the local pglite socket server as the database.

- `GET /api/health` → 200, `{"status":"ok","service":"ansari-backend",…}`.
- `GET /api/v2/threads`, no bearer → 401 `{"detail":"Not authenticated"}`.
- `GET /api/v2/threads`, a bearer that is not a valid token → 401
  `{"detail":"Invalid or expired token"}` (twice).
- `POST /api/v2/users/login` with apps/auth unreachable → 503
  `{"detail":"Authentication service unavailable"}`: the fixed wording, through the
  helper. The server's log held exactly one line for it, from the report module:
  `Login: apps/auth unavailable { name: 'i' } { status: null }`. No Sentry DSN was set,
  so no event was sent.
- Both servers stopped afterwards.

Seen here and worth a follow-up, not a change in this pull request: in the production
build the name on that line is `i`. An error class defined in the service's own code
has its name shortened by the build, and the name is read from the class. The log line
and the event carry that short name for such a class; built-in and driver error names
are not affected. The source maps of #469 do not restore it; a class that should keep
its name needs it set as a string.
