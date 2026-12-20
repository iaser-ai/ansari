# PIR Plan: apps/auth tests on Windows

## Understanding

Issue #517 asks for one of two outcomes: the `apps/auth` suite passes on Windows, or the
cutover tests skip on win32 with the reason recorded in `CONTRIBUTING.md`.

The issue was written from a single file (`tests/cutover/copy.test.ts`) and a guess ("those
tests presumably fail"). I ran the whole suite on this machine five times before planning, so
the scope below is measured, not inferred.

### What the suite actually does on Windows

`pnpm exec vitest run` in `apps/auth`, with `apps/auth/.env.ci` loaded the way CI loads it:

| Run | Result |
|---|---|
| 1 | 11 failed / 1013 passed (4 files) |
| 2 | 12 failed / 1012 passed (5 files) |
| 3 | 11 failed / 1013 passed (4 files) |
| 4 (`--maxWorkers=4`) | 10 failed / 1014 passed (3 files) |
| 5 (`--maxWorkers=4`, `HOME` set) | 10 failed / 1014 passed (3 files) |

`packages/auth` is clean on Windows: **480/480**. `apps/auth` `lint`, `typecheck` and `build`
all pass. So the breakage is confined to the test files, not the service.

The stable failure set is **10 tests in 3 files**. Two more files (`limits.test.ts`,
`account.test.ts`) fail only in some runs — see "Flakes" below.

### Root causes, each reproduced in isolation

**1. `script -qec` is handed a Windows path** — 6 tests in `copy.test.ts`
(`copy.test.ts:1042-1044`, `:1068-1070`, `:1093-1095`).

The linux branch builds `script -qec "bash ${target} /dev/null"` where `target` is
`C:\Users\...\copy.sh`. Bash consumes the backslashes as escapes, so the child sees
`C:UsersashraAppDataLocalTemp...copy.sh`:

```
bash: C:UsersashraAppDataLocalTempcutover-checkout-RGpOifcutovercopy.sh: No such file or directory
```

With a POSIX path (`cygpath -u`) the identical call works, and `test -t 1` is genuinely true
inside it (`/dev/pty0`). So the mechanism is sound; only the path spelling is wrong.

**2. `script` does not exist in Git for Windows** — the same 6 tests.

`C:\Program Files\Git\usr\bin` holds 268 executables and **no `script.exe`**. It resolves on
this machine only because `C:\msys64\usr\bin` happens to be on `PATH` — a personal install,
not something the repo can require. `winpty` *is* shipped by Git for Windows, but driven from
Node with piped stdio it exits 58 and prints nothing (`-Xallow-non-tty`), or `stdin is not a
tty` without it. There is no pty available to a Node test process on a stock Windows checkout.

**3. `resolve(here, '../../node_modules/.bin/tsx')`** — 1 test (`copy.test.ts:770`).

On Windows `.bin/tsx` is an extensionless `sh` script; `spawnSync` returns
`ENOENT` with `status: null`, which is the `expected null to be 2` in the failure. The
`.CMD` shim next to it is not executable by `spawnSync` without a shell either.
`node --import tsx <script>` works and returns the expected exit 2.

**4. `HOME: process.env.HOME ?? ''`** — 1 test (`copy.test.ts:932`, `:1046`, `:1072`, `:1098`).

`HOME` is unset on Windows, so every bash spawn inherits `HOME=""`. Measured cost of one
`bash copy.sh` spawn with the test's exact env:

| `HOME` | ms per spawn |
|---|---|
| `""` (what the test passes today) | **5874** |
| `USERPROFILE` | 813 |
| `/tmp` | 627 |

The 22-case loop in "refuses each condition" therefore needs ~130 s and dies on vitest's 30 s
timeout. With `HOME` set it passes in 21 s. This is the one failure that looks like a hang
rather than an assertion.

**5. `path.relative()` returns backslashes** — 1 test in `frontend-client.test.ts:576`.

`importGraph()` maps files through `relative(root, file)`, giving
`apps\frontend\vendor\api-client-react\custom-fetch.ts`, then compares against `turbo.json`'s
forward-slash inputs. `toContain` never matches. Reproduced standalone: the graph is correct,
only the separators differ.

**6. `Connection: close` + `req.destroy()` discards the answer** — 1 test in
`social-sign-in.test.ts` (`a body over the bound…`).

`closeAfterUnreadBody` (`apps/auth/src/http/body.ts:73-78`) sets `Connection: close` and
destroys the request on `finish`. On Windows that produces an RST which discards the 400 that
was already written, so the client sees `ECONNRESET` instead of the body. Probed directly:

| server behaviour | `fetch` (1 MB, with length) | chunked stream | endless upload |
|---|---|---|---|
| `Connection: close` + destroy on finish (today) | `fetch failed` | `ECONNRESET` | 400, closed |
| no header, destroy on finish | 400 | `ECONNRESET` | 400, closed |
| **no header, drain then destroy** | **400** | **400** | **400, closed** |

The third row is what `destroyUnreadOnFinish` (`body.ts:92-107`) already does — it drains up to
64 KB / 1 s after the answer, then destroys. It is registered first on both routes
(`social-sign-in.ts:195`, `account.ts:296`), so `closeAfterUnreadBody` is redundant *and* is
what breaks the answer on Windows.

**7. Bare `bash` on a stock Windows PATH is WSL.**

`C:\Users\<user>\AppData\Local\Microsoft\WindowsApps\bash.exe` is on the default user PATH and
is WSL2. `spawnSync('bash', …)` resolves to it, and it cannot see `C:\` paths at all
(`ls /c/Users` → no such directory). Today the tests only work because a Git/MSYS `bash`
happens to come first on this machine's PATH. Any helper must therefore resolve bash
**explicitly**, never by bare name.

### Flakes (not Windows-specific)

`limits.test.ts` (1 test) and `account.test.ts` (3 tests) fail in some full runs and pass
alone (`limits` 30/30 in 71 s; `account` 41/41 in 23 s). A 4-file run of
`account + limits + social-sign-in + service-keys` passed 327/328 with only the `body.ts`
failure. `lessons-learned.md` already records this class: *"The pglite suites also cross
vitest's 30 s limit when the machine's load is several times its core count. Treat such a
timeout as evidence about the machine: report it and rerun once when it is quiet, not until
green."* This machine has 16 logical cores and the suite runs 37 files in parallel.

**Decision (owner):** investigate; fix only if Windows-related, otherwise report as
pre-existing. The plan treats them as pre-existing unless the implement phase finds a Windows
cause.

## Proposed Change

Make the suite pass on Windows **without weakening the Linux path**, and skip only what
genuinely cannot run.

1. **One helper** (`apps/auth/tests/helpers/posix.ts`) that owns every platform difference:
   which bash, how to spell a path for it, how to build its `PATH`, and what `HOME` is.
2. **`copy.test.ts`** uses the helper; the 6 tty cases become `it.skipIf(isWindows)` with the
   reason inline, because `script` is not part of Git for Windows.
3. **`frontend-client.test.ts`** normalises the separator — one line.
4. **`body.ts`** drops the `Connection: close` + `req.destroy()` from `closeAfterUnreadBody`,
   leaving `destroyUnreadOnFinish` as the single mechanism. This is the only production-code
   change, and it is platform-neutral.
5. **`CONTRIBUTING.md`** records what runs, what skips, and why.
6. **`.codev/config.json`** (local, gitignored) points `porch.checks.tests` at `apps/auth`.

### Why skip rather than add a pty

The 6 skipped cases assert the `[ -t 1 ]` branch of `operator-env.sh`: "stdout redirected" is
refused, and a real terminal passes. That branch is *already* covered on every platform by the
non-tty cases in the same file, which assert the refusal. What the tty cases add is the
positive path — and that path is exercised by the operator on the real machine at cutover
time, which is the only place it matters. Adding `node-pty` (a native module, rebuilt per Node
version, needing a compiler on Windows) to test a shell script's tty detection is a poor
trade. The skip is recorded in the test and in `CONTRIBUTING.md`, so it cannot be mistaken for
coverage.

## Files to Change

### `apps/auth/tests/helpers/posix.ts` — new

The single place that knows about platforms. Exports:

- `isWindows` — `process.platform === 'win32'`.
- `bashPath()` — on POSIX it returns `'bash'`. On win32, resolution order:
  1. `ANSARI_TEST_BASH` env override (explicit, per-run);
  2. `.codev/config.json` `windows.gitBashPath` (per-machine override — **optional**, the file is
     gitignored and a fresh clone does not have it);
  3. `C:\Program Files\Git\bin\bash.exe` (Git for Windows' default install location — this is what
     makes the suite work on a fresh clone with **no setup at all**);
  4. nothing found → **throw**, naming both fixes (`ANSARI_TEST_BASH`, or install Git for Windows).

  **Never falls back to bare `bash` on `PATH`.** On a stock Windows machine that resolves to
  `WindowsApps\bash.exe`, which is WSL and cannot see `C:\` paths at all — the failure it produces
  is baffling rather than informative. If a resolved bash is WSL (path under `WindowsApps`, or
  `uname -r` contains `microsoft`), throw with the same message. So the config file is a
  convenience, never a requirement, and the only hard failure is "no usable bash exists".
- `toPosixPath(p)` — `p.split(path.sep).join('/')` on win32, identity elsewhere. Used for
  paths handed to bash, and for the `turbo.json` comparison.
- `posixPathEnv(prefix)` — joins with `path.delimiter` (`;` on Windows, `:` elsewhere) and
  converts each entry to a POSIX path on win32, so bash's own `PATH` lookup finds the fake
  `psql`.
- `homeDir()` — `process.env.HOME ?? process.env.USERPROFILE ?? os.homedir()`. Never `''`.

Each export gets a short comment saying *why* it exists, not what it does.

### `apps/auth/tests/cutover/copy.test.ts`

- `:770` — replace `resolve(here, '../../node_modules/.bin/tsx')` with
  `process.execPath` + `['--import', 'tsx', script(...)]`. Works on both platforms; removes a
  shim dependency rather than adding a Windows branch.
- `:931` — `spawnSync(bashPath(), [toPosixPath(resolve(repo, 'cutover', name)), ...args], …)`.
- `:932`, `:1046`, `:1072`, `:1098` — `PATH: posixPathEnv(bin)`, `HOME: homeDir()`.
- `:1042-1044`, `:1068-1070`, `:1093-1095` — the three `process.platform === 'darwin' ? … : …`
  ternaries become one `ttyRun(target, args)` helper in the same file that returns
  `['script', ['-q', '/dev/null', 'bash', posixTarget, ...args]]` on darwin and
  `['script', ['-qec', `bash '${posixTarget}' ${args.join(' ')}`, '/dev/null']]` elsewhere.
  The three `it`/`it.each` blocks that use it get `it.skipIf(isWindows)` (and
  `it.each(...).skipIf`), with a one-line comment: *Git for Windows ships no `script`; the
  refusal branch is covered by the non-tty cases above.*
- The fake `psql` script and `chmodSync(…, 0o755)` stay as they are: Git Bash executes a
  `#!/usr/bin/env bash` file with the exec bit set, and `chmod` is a no-op-but-harmless on
  NTFS. Verified: the fake `psql` is found and called (`log: "called 8"`).

### `apps/auth/tests/frontend-client.test.ts:565`

`return [...found].map((file) => relative(root, file));` →
`return [...found].map((file) => relative(root, file).split(path.sep).join('/'));`
(import `sep` from `node:path`, already imported as `dirname, relative, resolve`).

### `apps/auth/src/http/body.ts:73-78`

`closeAfterUnreadBody` loses the `Connection: close` header and the `req.destroy()`:

```ts
export function closeAfterUnreadBody(req: Request, res: Response): void {
  if (req.readableEnded) return;
  res.set('Connection', 'close');
  res.on('finish', () => req.destroy());
}
```

becomes a no-op that documents why, or is deleted with its call site. **Preferred: delete it**
and its import/call at `social-sign-in.ts:228`, because `destroyUnreadOnFinish` already
guarantees the socket is closed after the answer (drain 64 KB / 1 s, then destroy) and is
registered first on the route. Deleting removes the second, conflicting mechanism instead of
leaving a function that does nothing.

The doc comment on `destroyUnreadOnFinish` gains one sentence: on Windows a `Connection: close`
answer with an unread body is reset before the client reads it, so the drain-then-destroy is
the only close that keeps the answer.

### `CONTRIBUTING.md:169-171`

Replace:

> Verified on Windows for `apps/api` and `apps/repo-scans`. `apps/auth` also spawns bash in its
> tests (`tests/cutover/copy.test.ts`, which uses the Unix-only `script`), and has not been
> checked on Windows.

with a paragraph stating: `apps/auth` is verified on Windows too; its cutover tests run the
real scripts through **Git Bash**, resolved from `windows.gitBashPath` in `.codev/config.json`
(or `ANSARI_TEST_BASH`), never from a bare `bash` — on a stock Windows PATH that is WSL, which
cannot see `C:\` paths. Six cases that need a real terminal are skipped on Windows because Git
for Windows ships no `script`; the refusal branch they share is covered by the non-tty cases.
`packages/auth` needs nothing.

### `.codev/config.json` (local, gitignored)

`porch.checks.tests` → `{ "command": "pnpm exec vitest run", "cwd": "apps/auth" }`, and the
`_comment` updated to say why (the old `legacy/whatsapp` path no longer exists).

### CI — no change

The `auth` job (`ubuntu-latest`) is the regression check for the `body.ts` edit. Per the
owner's decision, no Windows job is added; the local run is the evidence, and the plan's Test
Plan records exactly what was run.

## Risks & Alternatives Considered

- **Risk: the `body.ts` change weakens the Linux path.** It removes a `Connection: close`
  header, so a client that pipelines a second request on the same socket could now reuse it
  after a 400. Mitigation: `destroyUnreadOnFinish` still destroys the socket after the answer
  (drain 64 KB / 1 s), so the connection does not stay usable; the existing
  `endlessTo` test asserts `closed: true` and must keep passing. CI on Linux is the check.
  This is the one change I cannot verify locally on Linux — the PR will say so.
- **Risk: skipping 6 tests hides a real regression.** Mitigation: the skip is per-platform and
  visible in the test name and in `CONTRIBUTING.md`; the same assertions still run on Linux CI.
- **Risk: `bashPath()` picks the wrong bash on a machine with several.** Mitigation: explicit
  order, an env override, Git's default install path as the no-setup fallback, and a hard refusal for
  WSL rather than a silent wrong answer. The `.codev/config.json` entry is an override, not a
  requirement — a fresh clone with Git for Windows installed works with no configuration.
- **Alternative: require `.codev/config.json` to name bash.** Rejected — that file is gitignored, so it
  would make the suite fail on every fresh clone until the contributor discovered and wrote it. Git's
  default install path covers the normal case; the config file only helps unusual installs.
- **Alternative: add `node-pty`.** Rejected — a native module, per-Node rebuild, needs a
  compiler on Windows, to test a shell script's tty detection.
- **Alternative: skip the whole `copy.test.ts` on win32.** Rejected — 58 of its 66 tests pass
  on Windows and cover the copy, the audits, the preflight and the rollback. Skipping them
  would be the "quiet check" the lessons file warns about.
- **Alternative: run the suite under WSL.** Rejected — the repo lives on `D:`, and WSL over
  `/mnt/d` is slow and has its own line-ending behaviour; it also would not test Windows.

## Test Plan

Every step below is a command I will run in the implement phase and paste into the review.

1. **The suite, Windows, cold**: `pnpm exec vitest run` in `apps/auth` with `.env.ci` loaded.
   Expect **0 failed**, 6 skipped, and the skip names visible.
2. **The suite, Windows, CI-shaped**: `pnpm exec vitest run --maxWorkers=4`. Same expectation.
3. **`packages/auth`**: `pnpm exec vitest run` — must stay 480/480.
4. **`apps/auth` lint / typecheck / build** — must stay green.
5. **Prove each new test can fail**: temporarily revert each fix (the `toPosixPath` call, the
   `HOME` fallback, the `--import tsx` change, the `body.ts` deletion) and confirm the
   corresponding test fails, then restore and confirm byte-identical.
6. **Prove the WSL guard fires**: run with `ANSARI_TEST_BASH` pointed at
   `WindowsApps\bash.exe` and confirm the helper throws with the named fix, rather than the
   suite failing obscurely.
7. **Prove no config is needed**: run the suite with `.codev/config.json` temporarily moved aside
   and confirm `bashPath()` still resolves Git's default install path and the cutover tests pass. This
   is the check that the config file is a convenience, not a requirement.
7. **Linux path**: cannot be run here. The PR states that the `body.ts` change is verified by
   CI's `auth` job only, and labels it as such.
8. **Flakes**: run the full suite twice more; if `limits`/`account` fail, rerun those files
   alone and record the result as pre-existing (with the timings above as evidence).

## Out of Scope

- A Windows CI job (owner decision: option 1).
- `apps/api`, `apps/frontend`, `apps/whatsapp` — already verified or not part of this issue.
- Rewriting `operator-env.sh` or the cutover scripts themselves; they are correct, and the
  tests were calling them wrongly.
