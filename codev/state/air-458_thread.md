# air-458: move repo-wide source scans out of apps/api's cached test tasks

## 2026-12-02 implement

Decision (the issue left it open between an uncached root task, a dedicated package and
a narrower scope): a dedicated workspace package, `apps/repo-scans` (`ansari-repo-scans`),
whose `test` task is `cache: false`. A root task would have needed vitest and typescript
at the root; a narrower scope would have weakened scan 7, whose point is "nowhere".
It sits under `apps/` like `apps/eval` (never deployed), not under `packages/`, because
every service image copies `packages/` and every Railway watch path includes it.

Moved: scan 7 (removed leaderboard variable, every tracked file) and scan 6 (RAILWAY_*
reads, every app and package). Scan 6 is the "similar scan": #377 had put
`apps/*/src/**`, `apps/*/lib/**` and `packages/**` in apps/api's inputs for it, which is
why a frontend edit moved apps/api's hash even before #441.

apps/api's inputs go from 81 entries to 21: the pre-#377 list (recovered from git, where
each entry was verified at the time), plus `skills/**` (#409) and
`apps/eval/lib/score.ts` (facilitator-model-pin asserts it exists; it was covered only by
`apps/*/lib/**`). `apps/auth/src/**` is back by name: the auth suites boot it.

Scan 7's "every scanned file is in the hash" assertion is gone with the need for it.
Replaced by `tests/task-config.test.ts`: the scans' task must be `cache: false`, and
apps/api's test tasks must hold no tree-wide glob.

Surprise: `pnpm install` rewrote unrelated lockfile entries (an `@types/estree` bump and
the eslint-import peer keys). Restored the lockfile and added only the new importer;
`pnpm install --frozen-lockfile` accepts it.

Verified by probe (hash of ansari-api#test and #test:coverage, `--dry=json`): unchanged
after an edit under apps/frontend/src, apps/frontend/app, codev/resources, apps/mcp/src,
apps/whatsapp, apps/repo-scans; changed after an edit to apps/auth/src, docs/,
apps/eval/lib/score.ts, apps/auth/railway.toml. Mutations of the new package (cache
flipped to true, variable planted in a frontend file, RAILWAY read planted in
apps/whatsapp/src, `apps/*/src/**` put back in apps/api) each fail the suite and pass on
restore; turbo reports "cache bypass" on every run.

Not done here, needs the owner: the new CI job `repo scans (lint, typecheck, test)` is
not a required check until branch protection names it.

## 2026-12-02 porch's tests check: worktree-only serial override (architect main, 02:26Z)

`porch done 458` failed five times on the default tests check (root `npm test`, seven
packages in parallel on 4 cores, load near 20). One load timeout each time, in a test
this change does not touch: `apps/frontend/lib/worklets.test.ts` (5 s, twice),
`apps/frontend/lib/auth/reset-token.test.ts` (5 s), and
`packages/auth/tests/config/rate-limit.test.ts` (30 s, three times counting a hand run).
The run with `ansari-repo-scans` filtered out failed the same way, so the new package is
not what tips it. I should have read the lesson first ("porch's `tests` check runs each
app with its own env file, serially") instead of rerunning: reruns two to five were
wasted.

Asked the architect; option (a) approved as a ruling on how the check runs.
`.codev/config.local.json` in this worktree only (untracked, never staged; `.codev/` did
not exist here, so no symlink): spir-441's command plus a sixth leg, each
`pnpm exec turbo run test --concurrency=1 --filter ansari-<app>... -- --maxWorkers=2`
under that app's own `.env.ci`: api, auth, whatsapp, eval, frontend, repo-scans.
Coverage by `turbo --dry=json`: the same seven test tasks as the root command, none
missing, none twice.

One hand run of the six legs on a quiet machine, all passed: api 1759 passed and 3
skipped; apps/auth 741; packages/auth 335; whatsapp 1086; eval 145; frontend 813;
repo-scans 16. `porch done` then passed in one run (build 43.7 s, tests 6.7 s): its six
legs are the same commands on the same tree, so turbo replayed five from that hand run
and executed repo-scans, which is never cached.

## 2026-12-02 PR #460, review round 1

CI on the first push: all nine jobs pass, the new `repo scans` job included (39 s).

CMAP: codex REQUEST_CHANGES, claude REQUEST_CHANGES, same finding; gemini lane not run.
The trimmed apps/api list dropped files its remaining tests still read (scan 4's config
files, the legacy web files cutover-docs reads, paths the doc tests existence-check).
They were right, and my grep had missed them. The pre-#377 list I restored had those
gaps already; #441's wide globs had closed them by accident.

Fix: traced every file the apps/api suite opens outside its package (an fs hook loaded
through NODE_OPTIONS, full suite): 112 real files. 14 inputs added by name; all 112 are
now covered by an input or a global dependency, and an edit to each of the 14 moves both
hashes. The list is 35 entries, down from 81. The guard's notion of "tree-wide" is now a
rule (a `*` directory followed by another wildcard, or `**` over a top-level tree)
instead of the five globs I had removed.

Known limit, in the PR body: the doc tests check that every path a document names
exists, so their read set follows the documents' text. A doc that names a new path
outside the inputs is not hashed until the path is added.
