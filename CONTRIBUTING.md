# Contributing to Ansari

Thank you for wanting to improve Ansari. Contributions of all kinds are welcome —
bug reports, fixes, tests, documentation, and translations.

## Filing an issue

You don't need to write code to help — a clear report is a real contribution.
[Open an issue](https://github.com/iaser-ai/ansari/issues/new/choose) and pick the
form that fits:

- **Bug report** — what happened, what you expected, the steps to reproduce it,
  where you saw it (askansari.ai, the mobile app, the API, or a self-hosted
  instance), and roughly when, with your timezone, so we can find the matching logs.
- **Feature request** — start with the problem you are trying to solve and who it
  affects, then any alternatives you considered. A proposed solution is welcome
  but optional.

If neither form fits, a blank issue is fine. For general questions, email
`info@iaser.ai`.

**Answer-accuracy issues should cite sources.** Ansari is an Islamic Q&A
assistant, so accuracy and sourcing are the heart of the project. If an answer is
wrong or misleading, include the exact question you asked and the evidence for
what it should have said — the Qur'an ayah, hadith reference, or scholarly work.

**Security vulnerabilities never go in a public issue** — see
[Reporting security issues](#reporting-security-issues) below.

## Development setup

You need **Node 22** (22.18 or newer; `.nvmrc` pins the major for `nvm use`).
[`docs/self-hosting.md`](docs/self-hosting.md) covers prerequisites and the full
environment contract, and [`apps/api/README.md`](apps/api/README.md) covers the
backend in more depth.

This is a **pnpm workspace** (`apps/api/`, `apps/auth/`, `apps/frontend/`, `apps/mcp/`, the
model evaluation harness `apps/eval/`, and the shared `packages/*`) driven by **[Turborepo](https://turborepo.com)**: install once at the
repo root, then run tasks from the root — `pnpm dev` brings up the whole stack (api, auth,
frontend and the MCP server) at once.

```bash
corepack enable         # provides pnpm (version pinned in package.json)
pnpm install            # at the repo root

# One-time backend setup — from the repo root
cd apps/api
cp .env.example .env    # see docs/self-hosting.md for the full env contract
pnpm db:migrate         # needs a local Postgres and DATABASE_URL
cd ../..

# One-time auth setup: a SECOND local database, never the app's
createdb ansari_auth
cd apps/auth
cp .env.example .env    # DATABASE_URL = the ansari_auth owner URL; the service's
                        # startup error names any variable still missing
pnpm db:migrate         # applies packages/auth/drizzle/ to that DATABASE_URL
cd ../..

# Then, from the repo root: starts api (:3000), auth (:3100), the frontend and the
# MCP server (:3001) together
pnpm dev
```

Both `.env` files need `ENVIRONMENT=development`. It has no default in any process
(#314); the `.env.example` files set it, but a `.env` copied before then lacks it, and
then api fails at its first config read and auth refuses to start, each naming
`ENVIRONMENT`.

`pnpm dev` includes `apps/auth`. Without its `.env`, auth's pane shows the
env-validation error naming the missing variables and the other apps keep
running; `pnpm dev:no-auth` starts api + frontend only.

`pnpm dev` also starts the MCP server (`apps/mcp`) on `:3001`, after a cached build
that shows as its own `ansari-mcp#build` row. A local api refuses MCP calls without
an `ansari-mcp` key, as a deployed one does: issue a development key and put
`ANSARI_API_AUTHORIZATION=Bearer <key>` in `apps/mcp/.env`, or run api with
`MCP_COMPLETE_KEY_MODE=log-only`. `pnpm mcp inspect` opens the MCP Inspector on it. The
steps are in [`apps/mcp/README.md`](apps/mcp/README.md), under "Local development". The frontend talks to
**staging** unless `EXPO_PUBLIC_API_URL=http://localhost:3000` and
`EXPO_PUBLIC_AUTH_URL=http://localhost:3100` are set in `apps/frontend/.env.local`
(since SDK 58 a dev bundle lets that file win over the shell; see the frontend README).

**Two databases.** Development and CI use two: the app database (`apps/api`,
e.g. `ansari`) and the auth database (`apps/auth`, e.g. `ansari_auth`), each
with its own owner URL. `apps/api` never reads the auth database; it reaches
`apps/auth` over HTTP at its origin, like any client, so set its
`AUTH_URL=http://localhost:3100` (apps/auth serves `:3100`). No secret is
shared between the two. An auth database you set up earlier by
applying `0000_auth_schema.sql` with psql has no drizzle journal row, so
`db:migrate` re-runs `0000` against it and fails (drizzle-kit prints no
reason); drop and recreate `ansari_auth`
(local data only) and migrate again. **If you applied the old `packages/auth`
`0000` migration** (before spec 300), drop and recreate your local auth
database and apply the new `0000`: the journal was replaced, not extended.
The test suites need neither database (they run on pglite).

`pnpm dev` needs a real terminal: it runs Turbo's interactive UI so the Expo dev
server keeps its keypress shortcuts (`i`, `a`, `w`, `r`) while sharing a console
with the API and auth. To run one app on its own — or in a script or non-TTY shell — use
`pnpm api dev`, `pnpm auth dev`, `pnpm frontend start` or, for the MCP server,
`pnpm mcp build && pnpm mcp dev` (`pnpm dev:mcp` does both, in a real terminal).

**Use pnpm, not npm or yarn.** The single authoritative lockfile is the root
`pnpm-lock.yaml`; there are deliberately no per-package lockfiles. Shared
toolchain versions (e.g. TypeScript) live in the `catalog:` section of
`pnpm-workspace.yaml`.

## Checks

Before opening a PR, make sure these pass. Run them **from the repo root** —
[Turborepo](https://turborepo.com) fans each task out across every package that
defines it, and caches the results:

```bash
pnpm lint          # both apps
pnpm typecheck     # both apps (regenerates the frontend's uniwind types first)
pnpm test          # api only — the frontend has no test suite yet
pnpm build         # both apps
```

Turbo prints which packages each task ran in, so the scope is always visible
rather than implied. A second identical run is a cache hit, except for the
repo-wide source scans (`apps/repo-scans`), which read the whole tree and so run
every time; they take a few seconds.

CI runs the same tasks (with `test:coverage` for the api) using the dummy env in
`apps/api/.env.ci` — no secrets needed. Locally, neither `pnpm build` nor the api
tests need any env loaded. `apps/api` Zod-validates its configuration on first
use, and its `vitest.config.ts` supplies the values in `.env.ci` for the variables
your shell has not set (#514); a variable you export wins, and `apps/api/.env` is
not read by the tests. The build never touches the config (the database handle is
created lazily, #260).

You can still target one package directly — `pnpm api lint`, `pnpm frontend web`,
`pnpm api db:migrate` — which is the right thing for scripts Turbo does not model.

### Windows

The suite runs on Windows as it does on Linux, with no machine-wide Git setting to
change. The root `.gitattributes` pins every text file to LF in the working tree
(`* text=auto eol=lf`), so a `core.autocrlf=true` checkout still gives the suites
the bytes they hash and match.

If you cloned before that file existed, the checked-in files stay CRLF and the
contract and documentation tests fail on line endings alone (#449). `git status`
shows nothing wrong, because the index is already LF; `git ls-files --eol` shows
`w/crlf` on the affected files. To repair, commit or `git stash -u` your work
first, then re-check out once:

```bash
git rm --cached -r . && git reset --hard
```

That discards uncommitted changes to tracked files, so the commit or stash is not
optional. Cloning afresh works too. `git add --renormalize .` does not: it leaves
the working tree CRLF and stages your local edits.

The CORS suite boots a real Next dev server on a temporary copy of `apps/api`.
The copy is made beside the app, not in `%TEMP%`, because Next cannot load its
own client entry points from a copy on another drive (#449).

Verified on Windows for `apps/api`, `apps/auth` and `apps/repo-scans`.

`apps/auth`'s cutover tests run the real scripts in `apps/auth/scripts/cutover` through
**Git Bash**, never through a bare `bash`: on a stock Windows machine `bash` on `PATH` is WSL,
which cannot see `C:\` paths at all. The bash is resolved from `ANSARI_TEST_BASH`, then
`windows.gitBashPath` in `.codev/config.json`, then Git for Windows' default install path
(`C:\Program Files\Git\bin\bash.exe`) — so a fresh clone with Git for Windows installed needs
no setup, and the config file is only for unusual installs. A bash that is WSL is refused with
a message naming the fix, and so is an `ANSARI_TEST_BASH` that names a file that does not exist.
`ANSARI_TEST_BASH` reaches the tests under `pnpm test` (it is a `passThroughEnv` of the test task
in `apps/auth/turbo.json`) but is not part of the cache key: after changing it, run with
`--force`, or Turborepo may replay the earlier result.

Seven cases in `tests/cutover/copy.test.ts` are skipped on Windows: they need a real terminal
(`script`), which Git for Windows does not ship, and `winpty` cannot give a Node child a pty.
The refusal branch they share — "stdout redirected" — is covered by the non-tty cases in the
same file, which run everywhere. The positive branch is exercised by the operator on the real
machine at cutover time, which is the only place it matters.

Two tests skip on Windows, because they run a shell line taken from a Linux image's
Dockerfile (#548): `apps/mcp/test/container-release.test.ts` and the release case in
`apps/frontend/tests/web-image.test.ts`. CI runs both on Linux.

## Pull requests

- **Branch from `develop` and target `develop`** — not `main`. `main` is
  production and is only ever fast-forwarded to `develop` during a release (see
  [RELEASE.md](RELEASE.md)), so PRs against it can't be merged.
- CI must be green before a PR can merge. `develop` requires seven checks,
  which are every job of `.github/workflows/ci.yml`: `gitleaks (secret scan)`,
  `api (lint, typecheck, test, build)`, `auth (lint, typecheck, test, build)`,
  `frontend (lint, typecheck)`, `eval (lint, typecheck, test)` (the model
  evaluation harness, `apps/eval/`), `repo scans (lint, typecheck, test)` (the
  repo-wide source scans, `apps/repo-scans/`) and
  `whatsapp service (lint, typecheck, test, build)` (`apps/whatsapp/`). Three
  more checks are not required: `MCP application`, which runs only when a pull
  request touches `apps/mcp/` or the shared files its workflow lists,
  `API image (upload stage reaches Sentry)`, which runs only when one touches
  the API image's upload of its source maps, and
  `frontend end-to-end (Playwright)`, which runs only when one touches
  `apps/frontend/`, `packages/` or the workspace's own files. Fix a
  failure in any of them all the same; the branch protection rule just does not block
  the merge on it. No CI job builds, lints or tests the old projects under
  `legacy/`. The
  [Checks](#checks) above are the same tasks, so passing them locally is a good
  predictor. If the secret scan fails, see [Secret scanning](#secret-scanning).
- Stage files explicitly (`git add path/to/file`). Please don't use `git add -A`
  or `git add .` — that is how stray files and secrets end up in commits.
- Keep PRs focused: one change per PR.
- Add or update tests for any behavior change. The Vitest suite
  (`tests/*.test.ts`) is the regression net.
- Never commit real credentials or `.env` files. `apps/api/.env.ci` contains
  deliberately fake placeholder values only.
- Islamic-content changes (prompts, citations, source handling) get extra
  scrutiny: accuracy and proper sourcing are the core of this project. Cite the
  basis for any change to `lib/ai/prompts/`.

### Developing with Codev (strongly recommended)

We strongly recommend developing with [Codev](https://github.com/cluesmith/codev),
the human-agent software development methodology this project is built with:
spawn a builder with Agent Farm (`afx spawn <issue>`) and let porch drive it
through the protocol. If you work from a fork, a few notes save the usual
papercuts:

- The [CLI reference](https://github.com/cluesmith/codev/blob/main/codev/resources/commands/overview.md)
  covers `codev`, `afx`, `porch` and `consult`. Protocol docs
  (`codev/protocols/<name>/`) ship with the installed `@cluesmith/codev`
  package and resolve from there when absent from this repo.
- Commit the generated `codev/projects/<id>/status.yaml` and
  `codev/state/<id>_thread.md` with your PR. They are expected, not noise:
  builder thread files are versioned on purpose.
- In a fresh worktree, porch's `build` check passes with no env loaded
  ([#260](https://github.com/iaser-ai/ansari/issues/260)), and so do the api
  tests ([#514](https://github.com/iaser-ai/ansari/issues/514)).
- Porch gate approvals recorded in your fork are your own state, not maintainer
  approval. Maintainers review and merge (with merge commits, never squash).
- Sync your fork's `develop` with upstream before branching. A stale base means
  CI tests an old merge, and the review has to re-verify against current
  `develop`.
- A first-time fork PR shows "no checks reported" until a maintainer approves the
  workflow run. That is normal; there is nothing for you to do.

## Secret scanning

Every PR is scanned for credentials by [gitleaks](https://github.com/gitleaks/gitleaks).
On a PR the scan covers **only the PR's own commits** (`origin/develop..HEAD`), so
a hit is in a commit on your branch. (Pushes to `develop` and `main` scan the
branch's full history.) If it flags something:

- **A real credential** — rotate it immediately, then remove it from your
  branch's history by rewriting the commit. An allowlist entry is not a fix: the
  secret is already exposed.
- **A test fixture** (a fake key or token in a test) — prefer changing the
  fixture to a value that doesn't trip the scanner. If that is genuinely
  impossible, add an allowlist entry with a written justification beside it:
  either a `.gitleaksignore` fingerprint (`commit:file:rule:line`, which pins one
  adjudicated finding) or a `.gitleaks.toml` regex (wider, so it needs a stronger
  reason).

Changes to `.gitleaksignore` and `.gitleaks.toml` always get extra scrutiny — a
maintainer reviews the entry itself, not just the PR around it.

## Reporting security issues

**Please never report a vulnerability in a public issue, PR, or comment.** Use
GitHub's [private vulnerability reporting](https://github.com/iaser-ai/ansari/security/advisories/new)
("Report a vulnerability" under the repository's Security tab) so it can be fixed
before it is disclosed. [SECURITY.md](SECURITY.md) has the full policy.
