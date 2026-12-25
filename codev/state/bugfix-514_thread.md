# bugfix-514 thread

## Investigate (2026-12-25): the failures are real, the leak is not

No code changed. Full `apps/api` suite on the branch base (2228 tests, 5 skipped),
vitest 5.1.1. `ENVIRONMENT=development` was in `apps/api/.env` throughout.
"Shuffled" means shuffled file order.

| Shell environment | Order | Failed |
|---|---|---|
| nothing exported | default | 214, 215 |
| nothing exported | shuffled (seeds 514, 514, 99) | 240, 214, 214 |
| `.env.ci` exported | default | 0 |
| `.env.ci` exported | shuffled (seeds 514, 99) | 0, 0 |
| `.env.ci` without `ENVIRONMENT` | default, shuffled (99) | 214, 214 |

**Cause:** vitest does not load `.env` into `process.env`, so `ENVIRONMENT` in that
file never reaches the tests. 18 files need the variables and do not set them.
Unsetting `ENVIRONMENT` alone gives the same 214 failures in the same 18 files.
`apps/api/AGENTS.md` already says to export `.env.ci` first, as CI does.

**No file poisons another:** `isolate` is `true` by default. 17 of the 18 files,
each run alone, fail exactly as many tests as in the full run (the 18th,
`tests/cors/cors.test.ts`, was not run alone). The direct assignments are in files
that set the value for themselves.

**Not reproduced:** the two `apps/auth` `service-verify.test.ts` failures. That file
passes 86/86 with nothing exported, with `.env.ci`, and with it minus `ENVIRONMENT`.

**Intermittent, cause not found:** `apps/api/tests/auth/layer.test.ts` accounts for the
runs above 214 (26 failures once, 1 once; 503 or 401 where 200 was expected). Both
were in runs sharing the machine with two other suites. Seed 514 failed once and
passed once, so it is not file order alone.

The architect was asked what, if anything, to change.

## Fix (2026-12-25)

The architect chose to supply the variables from the test config.
`apps/api/vitest.config.ts` parses `.env.ci` and gives the tests only the variables
the shell has not set. `apps/api/tests/vitest-env.test.ts` loads the config itself,
because in CI the variables are already exported and a check of `process.env` would
pass with the loading removed. Removing the loading fails 4 of its 4 tests; dropping
the "shell wins" filter fails 3.

Plain shell, 2232 tests, 5 skipped: 0 failed in default order and in two shuffled
file orders (seeds 514, 99). `tests/cors/cors.test.ts` alone, before the fix, failed
the same 66 as in the full run, so all 18 files are accounted for.

**Tests that need one of these variables absent:** `boot-check`, `config`,
`db-lazy-init` and `gemini` tests. Each deletes the variable itself, so none depends
on the shell lacking it.

**Other apps, not changed:** `apps/auth` (1024) and `apps/whatsapp` (860) pass from a
plain shell. The two `service-verify.test.ts` failures in the issue appear when
`ENVIRONMENT=staging` is exported: `here` is read while tests are collected, before
the setup sets `development`.

## PR (2026-12-25)

PR #543. Review verdicts: gemini, codex and claude all APPROVE. Two of claude's
non-blocking notes were taken: `apps/api/AGENTS.md` now says a test that needs one of
the `.env.ci` variables absent must unset it itself, and the `.env.ci` header says to
keep values plain. Gemini and claude both note that merging closes the issue while the
`apps/auth` `service-verify.test.ts` fault stays; the architect was asked where it
should go.

The owner approved the merge (ruling main-22, 2026-12-25 03:08 UTC). No issue was
opened for the `apps/auth` fault: the architect passes it on, and the PR body has the
cause and the reproduction.
