# bugfix-548: the release label carries no commit

**2026-12-25, investigate.** Railway supplies the commit per deployment, only when a container
builds or starts. A dashboard variable that refers to it renders as an empty string, so
`EXPO_PUBLIC_RELEASE` and `ANSARI_RELEASE` were always empty and both apps fell back to their
version. No code was wrong; the documented mapping could not work.

What Railway's documentation says, checked before writing the fix:

- Dockerfiles page: Railway-provided variables reach a Dockerfile build when declared with `ARG`, in the stage that uses them.
- Variables reference: `RAILWAY_GIT_COMMIT_SHA` is listed under the Railway-provided variables, given to all builds and deployments; the git ones only when the deploy came from a GitHub trigger.
- It does not name the commit variable on the Dockerfiles page. A Railway employee says on its forum that the commit is available only "on container build and start".
- Open: a forum post (2026-08, unanswered by Railway) says the dashboard's "Deploy Latest" does not pass the commit as a build argument. If so, a web image built that way has a release without a commit. mcp is not affected: it maps at start.

**Fix.** The web image maps at build, on the export line, below the install so the layer cache
survives. The mcp image maps in its start command, so an `ANSARI_RELEASE` left empty in the
dashboard does not shadow the commit, as it would shadow an image `ENV`. `exec` keeps node as
the process that receives SIGTERM.

**Scan 6** now states the two Dockerfiles, and the one name each may use, as the exception. It
also reads more: every tracked source file of every app, where it used to miss `apps/frontend/app`,
`components` and `hooks`, and the scripts of three apps. No new hits.

**Checked.** Both images built locally. With only Railway's variable, the web bundle carries the
commit; with an explicit release, that one and not the commit. mcp's container check passes with
its release arriving under Railway's name. The new tests fail with the two Dockerfiles reverted.
Staging is still to be proven after the merge, by the architect.

**Checks.** Porch's test check failed twice for reasons outside the change, then passed. First,
`NODE_ENV=test` had leaked from the shell that ran it: mcp's packaging test then fails every time,
because the card is built with React's development bundle. Do not export the `.env.ci` files before
`porch done`; the check loads them itself. Second, 20 tests of `apps/auth/tests/client-ip.test.ts`
got an answer (`not found`) that apps/auth does not send. It passed three times alone and in the
next full run. Likely another local process on the same port: the test server listens on every
address, and the requests go to 127.0.0.1. Not proven.

Merged develop at `570f41fa` (#544, #545, #547) before opening the PR.

**Evidence from a running service (from the architect, 2026-12-25).** The auth service's Sentry
events carry the full commit, though our code sets no release. Checked in the SDK's source:
`getSentryRelease` in `@sentry/node-core` 10.69.0 (apps/auth) and 10.78.2 (apps/api) reads
`SENTRY_RELEASE`, then a list of hosting variables that includes `RAILWAY_GIT_COMMIT_SHA`. So Railway
does give the commit to a running container, which is what mcp's start command relies on. It does
not show that a Dockerfile build gets it; the web image rests on Railway's documentation until staging.

**The web's release format stays** `ansari-web@<version>+<12 characters of the commit>`, though the
servers report the bare commit. Spec 468 set it on purpose; the servers' is only the SDK's default.
The web version means something to people, and Sentry shares release names across an organization's
projects, so the prefix keeps the web's apart. The commit's first 12 characters match one to the other.

**Review.** gemini, codex and claude all approve. Four of claude's small points taken: a comment that
still said the commit maps through the dashboard, the reference check now reads every tracked file
type, its own path filter, and exact assertions for the planted reads. Not changed: scan 6 leaves
out app test files, on purpose, since tests name the variables to prove that nothing reads them.
A deploy without a commit still reports as `ansari-web@<version>`; that is expected, not a regression.

**Integration review (three lanes, all approve), 2026-12-25.** Four fixes and all four optional ones:

- RELEASE.md has an owner section, "The release label release (#548)": what to delete, no custom start command on mcp, a deploy that GitHub triggers, and the checks. Its bundle command was run as written against a real image. The bundle holds the full commit; `ansari-web@…+<12>` exists only in an event, because the app builds it at run time.
- Scan 6 now reads shell scripts too, and `verify-container.sh` is a stated exception, so the written rule and the enforced one are the same.
- The container check runs twice: Railway's commit alone, and with an explicit `ANSARI_RELEASE`, which wins.
- The two tests that run a Dockerfile's shell line skip on Windows, with the reason in CONTRIBUTING.md, as #517 proposes for such tests. The skips were tried with the platform simulated, not on Windows.
- Optional: the reference test's title, shared names for the record and `legacy/` directories, one reader (latin1) for both whole-tree scans, and a comment on distinct names against occurrences.

**2026-12-26, develop merged at `af7b02a8` (#552, #559, #565).** One conflict, in RELEASE.md, step 3 of
the web error reporting release. Kept both: #546's rule that production first passes the location
proof, and this fix's instruction to leave `EXPO_PUBLIC_RELEASE` unset. Develop's side still
prescribed the empty reference; that part is gone.

**Develop merged again, at `dcda9c22` (#551).** RELEASE.md: both new sections kept whole, the release
label (#548), then the API source maps (#469). `railway-env.test.ts`: develop had only dropped a
deleted file from the hand-written list, which this branch replaced with every tracked file; the
API's new upload script is now named in the coverage check. `docs/self-hosting.md` merged by itself.
The release document test now reads the #548 section alone, not everything up to Rollback.

**2026-12-26, approved and merging.** The owner approved the `pr` gate at 04:43 UTC, relayed by the
architect. Develop was merged once more, at `4fd08d0c` (#522, #564, #569, #571): clean, with no
change of this branch's own, and the scan passes over the new shell script. Left for after the merge,
with the architect: the staging proof in RELEASE.md, "The release label release (#548)". It is the
first evidence that Railway gives the commit to the web build.
