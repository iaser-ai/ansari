# bugfix-462 thread

## 2026-12-02 investigate

Reproduced. `gh api repos/iaser-ai/ansari/branches/develop/protection/required_status_checks`
returns six contexts: gitleaks, api, auth, frontend, eval, repo scans. `ci.yml` emits eight job
names; the two not required are `whatsapp (lint, format, test)` and
`whatsapp service (lint, typecheck, test, build)`.

Where the docs disagree:

- `CONTRIBUTING.md` (Pull requests): says five required, counts `whatsapp` in and `eval` and
  `repo scans` out.
- `RELEASE.md` (Deployment model): names `backend (lint, typecheck, test, build)`, a check no
  workflow has emitted since commit 046428fa renamed it to `api (...)`, says only two checks are
  required, and carries a "naming note" about a rename that already happened.
- `README.md`, `codev/resources/arch.md`, `apps/repo-scans/README.md`, `ci.yml` comments: none
  states which checks are required. Nothing to correct.

Root cause: the test "names required CI checks that the workflow actually emits" only asserts that
each emitted job name appears somewhere in CONTRIBUTING.md. It never checks which side of the
required / not-required split a name sits on, so the paragraph could say anything about the split.
RELEASE.md's paragraph has no test at all.

Scope: two doc paragraphs and one test. Well inside BUGFIX.

Architect instruction (owner, workspace-wide): no AI attribution on commits, PR bodies or comments.
If porch's root tests check times out in a test I did not touch, report it, do not rerun.

## 2026-12-02 fix

- `CONTRIBUTING.md` and `RELEASE.md` now both name the six required checks and the two whatsapp
  jobs that run without being required. RELEASE.md's stale "naming note" (about the `backend` name,
  renamed long ago) became a short rule on renaming a job or changing the rule.
- `apps/api/tests/contributor-docs.test.ts` holds the recorded split (`REQUIRED_ON_DEVELOP`,
  `RUN_BUT_NOT_REQUIRED`) with a comment that the list is the record, and checks both documents
  against it. Seen failing on the unfixed docs (2 failures) and passing after.
- No turbo input change needed: both documents and `.github/workflows/**` were already inputs of
  `ansari-api#test` and `#test:coverage`.

## 2026-12-02 scope added by the owner (architect main, issue comment)

"No checks run on legacy/*." Done in this PR (item 1): the CI job `whatsapp (lint, format, test)`
(working directory `legacy/whatsapp`) is removed from `ci.yml`; the comment on the
`whatsapp-service` job, `CONTRIBUTING.md`, `RELEASE.md`, `codev/resources/arch.md` and
`apps/whatsapp/tests/repoWiring.test.ts` (which asserted the job's name) follow. The recorded
split is now six required, one not required (`whatsapp service`). A new test in
`contributor-docs.test.ts` fails if any workflow names a `legacy/` path outside a comment.
The removed job was not a required check, so no branch protection change is needed.

Item 2 (other checks that read `legacy/`): surveyed and listed in the PR body with a
recommendation each; nothing beyond item 1 removed, per "report the list in the PR before
removing anything beyond item 1". Nothing under `legacy/` and no deploy config was touched.

## 2026-12-02 second owner decision (architect main, issue comment)

`whatsapp service (lint, typecheck, test, build)` is now required; branch protection re-read and
shows seven contexts. Record, CONTRIBUTING.md and RELEASE.md say seven, which is every job of
`ci.yml`. The one check that runs and is not required is `MCP application` (`mcp.yml`, path
filtered); the test now takes job names from every workflow with a `pull_request` trigger, so it
is on the recorded not-required side. (This supersedes "six required, one not" above.)

Mutation checks: dropping `eval` from RELEASE.md's list fails the RELEASE.md test; adding
`ls legacy/whatsapp` to a ci.yml step fails the legacy test. Both restored, 16/16 pass.

## 2026-12-02 PR #463, review round 1

- gemini: skipped (the `agy` CLI is not installed on this machine), no review.
- codex: REQUEST_CHANGES. Real: `arch.md` line 81 still said "the job named `whatsapp` is still the
  Python one"; fixed. Not acted on: the three commits without the `[Bugfix #462]` prefix are porch's
  own `chore(porch)` state commits.
- claude: COMMENT. Taken: the stated count ("seven") is now checked against the record's length,
  and the "every job of ci.yml" clause is checked in both documents; `.yaml` workflows are read
  too. Not taken: handling `on:` written as a string or list, and YAML-aware comment stripping
  (neither form exists in the workflows). Its "repository moved" warning is my own arch.md commit,
  made while it was reading.
- After round 1 only `contributor-docs.test.ts` changed; that file was rerun alone (16 pass, count
  mutation fails as it should). The full serial run was on the commit before.
