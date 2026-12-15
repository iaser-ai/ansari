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
