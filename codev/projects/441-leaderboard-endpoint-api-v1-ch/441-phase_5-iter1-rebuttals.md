# Phase 5, iteration 1: responses to the reviews

Reviews: Claude APPROVE, Codex REQUEST_CHANGES, Gemini skipped (`agy` CLI not installed).

## Codex

### 1. The removal scan could be replayed stale for files outside the turbo inputs — accepted, fixed

Every file the scan reads is now in the hash of both `ansari-api#test` and
`ansari-api#test:coverage` (`apps/api/turbo.json`; the two lists stay pinned equal by
`tests/turbo-coverage-inputs.test.ts`).

- Measured with `turbo run test test:coverage --filter ansari-api --dry=json`: 1,559 scanned
  files, none missing from either task's inputs.
- `tests/source-scan/removed-variable.test.ts` has a new case that fails, naming the file, when
  a scanned file is covered by no input glob. Its matcher is tested on both glob forms and on
  two files in directories no glob names.
- The globs follow tracked files (by extension, name and source directory) and are not `**`
  over whole apps, because a turbo input glob also hashes git-ignored files: `apps/*/*` took in
  `tsconfig.tsbuildinfo`, and `.claude/**` a developer's local settings. The comment in
  `apps/api/turbo.json` records this.

### 2. `/api/health` 200 was not shown — accepted, done

The machine has no Postgres server, so the first run used an unreachable database (503). The
check now runs against a reachable one: pglite served over TCP by `@electric-sql/pglite-socket`,
installed in the scratchpad only. apps/api rebuilt from a removed `.next`, `next start` under
`NODE_ENV=production` with an explicit environment:

| Case | `/api/health` | `GET /api/v1/chat/completions` | `POST` without a key |
|---|---|---|---|
| variable absent | 200 | 200 | 401 `invalid_api_key` |
| variable set (not deleted yet) | 200 | 200 | 401 |
| variable set to a value the old schema refused | 200 | 200 | 401 |
| control: `ENVIRONMENT=development` | 500 | 500 | 500 |

Recorded in `codev/state/spir-441_thread.md`; it goes into the review document.

## Claude (approve; comments)

1. `/api/health` 200: now shown (above).
2. The 190-character `RELEASE.md` line: wrapped. The allowance is the step's first line, the
   only one naming the variable.
3. The variable is named in one current place only: intended; no change.
4. File-count floors as plain numbers: left; the new per-file coverage case is the stronger
   check.
