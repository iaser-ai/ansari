# aspir-263: end-to-end tests for the web app

**2026-12-26, specify.** The issue's flows predate #484 and #535 (no guest on open, log-out leaves the app signed out), so the spec follows the app as it is. Chosen: a local mock server with a production export of its own (`dist-e2e/`), because `page.route` delivers a body whole and cannot show an answer streaming. Turbo tasks go in a package-level `apps/frontend/turbo.json`, so the root file stays untouched. The nightly staging run is out, by the architect's decision.

**2026-12-26, plan and harness.** Playwright is pinned at 1.64.0, as in `apps/mcp`. pnpm wanted to rewrite unrelated lockfile entries, so the three lines are written by hand (main architect's decision). A new pull-request check has to be named in `CONTRIBUTING.md`, `RELEASE.md` and the docs test: allowed, one sentence.

Checked before relying on it: Playwright's WebKit with an iPhone profile reports a coarse pointer, so the keyboard shim listens. With no viewport change the shim lets go by itself after 0.7 s, so the tests fake one. The shim also follows a viewport change without a touch pointer, so "the height ends up right" proves little: the test reads the height in the first frame after the touch.

Found in the app, not changed: a guest who signs in while their own just-asked question is open sees that question in the new account's list (its title comes from the address) and "This conversation didn't load" on the page, until they go elsewhere.

**2026-12-26, turbo task, CI and docs.** From a cold cache the one command takes 1 min 49 s on a Mac, and a rerun is a cache hit; an edit to an app file changes the hash. The suite then ran 20 times in a row, 32 tests each: 20 passed, 0 failed, about 97 s a run. That is macOS only. The CI run on the pull request is the first on Linux.

**2026-12-26, review.** The review document is written and the pull request follows. No app source file changed on this branch. The bug above is #583, filed and not fixed here; the session flow steps around it.

**2026-12-26, the first Linux run.** 30 passed, 2 failed, both WebKit at signing in, with one field empty. It is #568: a sheet moved the focus to its first control two frames after opening, even from a field in use. Reproduced on a Mac by running the app's own step between a field's focus and its text: without the fix the email was lost 4 times of 4 and the password 4 of 4; with PR #578 merged into a scratch copy, neither was lost in as many tries, and the full suite passed. The tests are unchanged. This branch waits for #578, then takes `develop` and runs its CI job several times.

**2026-12-26, five Linux runs with #568 fixed.** Four passed, one failed on a mistake in a fault test: any focus started its 800 ms timer, so opening the drawer did, and on a slow run it ended before the composer was touched. One condition fixes it (architect's word); no assertion, timeout or retry changed. The other 13 faults were read for the same mistake and have none. Five new runs follow.

**2026-12-26, five new Linux runs.** All passed, 32 tests each, the job about 4 minutes. The three-way review follows.

**2026-12-26, the three-way review.** Gemini and Claude approved, Codex asked for changes. Taken: web sockets are blocked too, the Ask flow checks the question and the agreement as the mock received them (a fault each), and an error in the mock is a red test. 36 tests now. On the merge with develop at b17634dc, before these fixes, Linux passed 3 of 3.

**2026-12-26, the architect's integration review.** Nothing blocking, nine small points, all taken. The main one corrects the entry above: another fault had a race after all. The lost focus was on a timer; with it 100 ms late the flow stopped at a later assertion than the one named. The focus is now lost inside the focus event. The agreement is read as the question arrives, and not afterwards.

**2026-12-27, approved, and verified before the merge.** The owner approved the merge (app-33). On the approved head, with only porch's records on top, I ran `pnpm exec turbo run test:e2e --force --filter ansari-frontend...` on a Mac: nothing from the cache, 36 passed, 1 min 48 s. Then I looked at two of the pages. On the desktop: the question, the answer with its citation, the source pill, and the panel open on the verse in Arabic and English, with the question in the sidebar. At an iPhone's size with the keyboard faked: the sign-in sheet stands whole in the shorter page, the email field focused, the rest of the card a scroll away.

Linux passed 3 of 3 on `dd5ac65c`, the last commit with code. Left for later: #583, a scan that ties the mock's routes to the API's, and Maestro for the phone apps. The merge is the last step.
