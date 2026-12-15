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
