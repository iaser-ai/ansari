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
