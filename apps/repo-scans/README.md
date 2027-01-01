# Repo-wide source scans

Invariants over the whole repository, as tests. Workspace package `ansari-repo-scans`;
never deployed, in no image.

| Scan | Reads | Rule |
|---|---|---|
| `tests/railway-env.test.ts` (scan 6, #314, #377, #548) | every tracked source file, shell script and Dockerfile under `apps/` and `packages/`, app tests aside; for the reference, every current tracked file | no code reads a `RAILWAY_*` variable; three files name one, the commit: the web and mcp Dockerfiles, to map it to our name, and `apps/mcp/scripts/verify-container.sh`, which sets it to stand in for Railway; no file prescribes a dashboard reference to a git variable, which Railway leaves empty |
| `tests/removed-variable.test.ts` (scan 7, #441) | every file git tracks outside `legacy/` | the removed leaderboard secret's variable is named nowhere current |
| `tests/codev-media.test.ts` (scan 8, #507) | the size of every file git tracks under `codev/` | no image or video (`png` `jpg` `jpeg` `gif` `webp` `mp4` `mov` `webm`) over 300 KiB, and 2 MiB at most in all; evidence screenshots go on a never-merged branch, linked from the PR |
| `tests/terms-version.test.ts` (scan 9, #484) | the terms' text and date in `apps/frontend/constants/`, and `apps/api/lib/terms/version.ts` | the version people agree to is the date on the terms, and its recorded SHA-256 is that of the text |
| `tests/playwright-image.test.ts` (scan 10, #608) | `.github/workflows/frontend-e2e.yml` and `pnpm-lock.yaml` | the end-to-end job runs in Playwright's image for exactly the `@playwright/test` that apps/frontend installs, and installs no browser or system package itself |
| `tests/vulnerable-versions.test.ts` (scan 11, #610) | `pnpm-lock.yaml` | the lockfile holds no version of undici, ws, node-forge, es-toolkit or hono in the vulnerable ranges listed in `scan.ts` (`VULNERABLE`) |
| `tests/stand-in-routes.test.ts` (scan 12, #588) | `apps/frontend/e2e/servers/backend.ts`, the `route.ts` files under `apps/api/src/app/api/`, and for apps/auth the four files named in `stand-in-routes.ts` (`AUTH_SOURCES`) | the stand-in of the web app's end-to-end tests answers only methods and paths the services serve; a route written in a form the scan cannot read fails it too |

The scan numbers continue those of `apps/api/tests/source-scan/`, where scans 1 to 5
(and these two, until issue #458) live. A scan belongs **there** when it reads apps/api
and a short, fixed list of other files that `apps/api/turbo.json` can name as inputs. It
belongs **here** when it reads a tree nobody can list: everything tracked, or every app.
Scan 9 reads three named files, but in two apps, and is here because it must never be
replayed from a cache.
Scans 10 and 11 are here because their files belong to no one app, and because this
package's CI job runs on every pull request, a version bump's included.
Scan 12 is here because its files are in three apps and a package, and a change to a
service has to run it even when no file of the web app changed.

The routes of `/api/auth/*` are the sign-in library's and in no file of ours. Scan 12
takes their methods from `INVENTORY` in `packages/auth/tests/config/routes.test.ts`, which
that test holds to the installed library, and only the paths in `USED_AUTH_PATHS`: apps/auth
refuses the others, but for `/get-session`, which no client calls. What the stand-in's
answers hold is not checked here; the app's wire schemas parse them in the tests.

## Why a package of its own

Turbo replays a cached test unless a file the test read is in the task's hash. For a
scan of the whole tree that means the whole tree, which made apps/api's test tasks miss
their cache on nearly every pull request and fail whenever a tracked file appeared in a
directory no input glob named (#458). Here `test` is declared `cache: false` in
`turbo.json`: it always runs, against the tree as it is, and takes a few seconds.

## Running

```bash
pnpm --filter ansari-repo-scans test
```

The root `pnpm test` runs it too. CI runs it in the `repo scans` job. Scans 7 and 8 ask git
for the tracked files, so it needs a checkout, not an exported tarball.

## Adding a scan

Prove it on planted lines (a known-bad line and a near-miss) before trusting it on the
tree, assert a file floor so an empty walk cannot pass, and print the hit count.
A scan's reader goes in `scan.ts`; it gets a module of its own, as scan 12's has, when it
parses several kinds of source and nothing else would use its helpers.
