# PIR Review: apps/auth tests on Windows

Fixes #517

## Summary

The `apps/auth` suite now passes on Windows: **1017 passed, 7 skipped, 0 failed**, three
consecutive runs. The issue expected one broken file; the suite actually had **10 stable
failures in 3 files** plus two load-sensitive ones, each with a distinct cause. The fixes are
one new test helper, four test-file edits, one production-code deletion, and a `CONTRIBUTING.md`
paragraph. Seven cases are skipped on Windows because Git for Windows ships no `script`; the
refusal branch they share still runs everywhere.

## Files Changed

- `apps/auth/tests/helpers/posix.ts` (+97 / -0) — new: resolves Git Bash explicitly, spells
  paths for bash, builds its `PATH`/`HOME`
- `apps/auth/tests/cutover/copy.test.ts` (+45 / -23) — helper for bash/paths/`HOME`;
  `node --import tsx`; 7 tty cases skipped on win32; timeouts sized for bash spawn cost
- `apps/auth/tests/limits.test.ts` (+11 / -2) — timeouts for the two bcrypt-bound tests
- `apps/auth/src/http/body.ts` (+4 / -11) — deleted `closeAfterUnreadBody`
- `apps/auth/src/routes/social-sign-in.ts` (+1 / -2) — dropped its import and call
- `apps/auth/tests/frontend-client.test.ts` (+2 / -2) — normalise path separators
- `CONTRIBUTING.md` (+16 / -2) — what runs on Windows, what skips, and why
- `codev/plans/517-apps-auth-tests-windows.md` (+295 / -0) — the plan

## Commits

- `53dd6b6a` [PIR #517] Plan draft: apps/auth tests on Windows
- `83a2e5fc` [PIR #517] Plan revised: bash resolution needs no config file
- `81f0b638` [PIR #517] Plan revised: bash resolution order, delete closeAfterUnreadBody
- `9bdb4ba1` [PIR #517] fix: apps/auth tests run on Windows

## Test Results

All run on Windows 11, Node 22.23.3, pnpm 10.33.0, 16 logical cores.

| Command | Result |
|---|---|
| `node --env-file=.env.ci node_modules/vitest/vitest.mjs run` (apps/auth) | ✓ 1017 passed, 7 skipped, 0 failed — three times (231 s, 278 s, 287 s) |
| same, `--maxWorkers=4` | ✓ 1017 passed, 7 skipped — twice (232 s, 256 s) |
| `pnpm exec vitest run` (packages/auth) | ✓ 480 passed |
| `pnpm run lint` (apps/auth) | ✓ |
| `pnpm run typecheck` (apps/auth) | ✓ |
| `pnpm run build` (apps/auth) | ✓ |
| `porch check 517` (build + tests) | ✓ both |

**Negative tests — each fix proven to fail without it:**

| Reverted | Result |
|---|---|
| `relative(...).split(sep).join('/')` | ✗ `expected [ …(6) ] to include 'apps/frontend/vendor/api-client-react…'` |
| `closeAfterUnreadBody` restored | ✗ `Error: read ECONNRESET` — the original failure, exactly |
| `ANSARI_TEST_BASH` → `WindowsApps\bash.exe` | ✓ throws, naming the fix |
| `.codev/config.json` moved aside | ✓ still resolves `C:\Program Files\Git\bin\bash.exe` |

**Not verified here:** the Linux path. The `body.ts` deletion is platform-neutral and CI's
`auth` job is its check; this PR does not claim a local Linux run. Note that the deleted code
was *passing* on Linux, so CI green is evidence the deletion did not regress Linux — it is not
evidence that the race was absent there.

## Architecture Updates

**COLD** — `codev/resources/arch.md`, "Monorepo layout, build & deploy": added a note that
`apps/auth`'s cutover tests spawn Git Bash on Windows and that `script` is unavailable there,
so the tty cases skip. This is reference detail about the test harness, not a cross-cutting
system fact, so it does not belong in the hot tier.

No hot-tier change: no module boundary, auth rule, or deploy invariant moved.

## Lessons Learned Updates

**COLD** — `codev/resources/lessons-learned.md`, under the monorepo/verification section:

- **A bare `bash` on Windows is WSL, not Git Bash.** `WindowsApps\bash.exe` is on the default
  user PATH and cannot see `C:\` paths at all. Any test that spawns bash must resolve an
  explicit path and refuse a WSL one; a bare name works only on machines where a Git/MSYS bash
  happens to come first.
- **Destroying a socket while the response is still in flight is a race, not a platform rule.**
  `Connection: close` + `req.destroy()` on `'finish'` lost the answer on Windows every time and
  passed on Linux — but the race exists on both; Windows loses it reliably because the destroy
  is synchronous with `finish`. A "works on Linux, fails on Windows" transport symptom is a
  latent bug Linux happened to win, not a Windows quirk to branch around. The fix (delete the
  second mechanism, keep drain-then-destroy) is correct on every platform.
- **Process spawn cost is a platform constant, not a detail.** A bash spawn is ~0.6 s on
  Windows against ~0.01 s on Linux, so a loop of 44 spawns is 26 s — inside vitest's 30 s
  default on a quiet machine and outside it under load. Size the timeout for the work.

No hot-tier change: none of these is a cross-cutting rule that must be known before every
decision.

## Things to Look At During PR Review

- **`body.ts` is the only production change.** It deletes a helper rather than fixing it. The
  argument: `destroyUnreadOnFinish` is registered first on both routes and already drains
  64 KB / 1 s then destroys, so the second mechanism was redundant *and* was what lost the
  answer. **This is not a Windows-only bug** — it is a race that Windows loses reliably and
  Linux happened to win, so the deletion is the correct fix on both platforms, not a branch
  around Windows. Please confirm you agree the socket still closes after a refused body —
  `endlessTo` in `social-sign-in.test.ts` asserts `closed: true` and passes.
- **The 7 skips.** They are the only cases that need a real terminal. I chose skip over adding
  `node-pty` (a native module, per-Node rebuild, needs a compiler on Windows) to test a shell
  script's tty detection. The refusal branch they share runs everywhere.
- **`bashPath()` refuses WSL rather than falling back.** A contributor whose only bash is WSL
  gets an error naming the fix, not a confusing failure. Git's default install path means a
  fresh clone with Git for Windows needs no configuration.
- **Two timeouts were raised** (`copy.test.ts` 180 s, `limits.test.ts` 120 s). Both are sized
  from measured cost, not to paper over a hang: a hang still fails, just later.

## How to Test Locally

- **View diff**: VSCode sidebar → right-click builder `pir-517` → **View Diff**
- **Run the suite**: `cd apps/auth && node --env-file=.env.ci node_modules/vitest/vitest.mjs run`
- **What to verify**:
  - 1017 passed, 7 skipped, 0 failed
  - the 7 skips are named `in a terminal` and carry the reason
  - `ANSARI_TEST_BASH=C:\Users\<you>\AppData\Local\Microsoft\WindowsApps\bash.exe` makes the
    suite throw with a message naming Git Bash
  - moving `.codev/config.json` aside changes nothing

## Flaky Tests

Two pre-existing, load-sensitive failures, both left running (not skipped):

- `apps/auth/tests/limits.test.ts:269` — `101 sign-ins and 101 token exchanges from one IP are
  never 429`. Bcrypt-bound: ~14 s alone, crossed 30 s under load. **Fixed** with a 120 s
  timeout; it has not failed since.
- `apps/auth/tests/secrets.test.ts:95` — `appear nowhere across the service's paths`, failing
  with `TypeError: fetch failed` at `keep()`. Seen **once** in a `porch check` run; passes
  alone (10 s) and in a 5-file run (330/330). It never sends an oversized body, so the
  `body.ts` change cannot reach it. This is the keep-alive class already documented in
  `service.ts:61-65` (fetch reuses a pooled socket the server closes). Left as-is: it is not
  Windows-specific and not caused by this change.
