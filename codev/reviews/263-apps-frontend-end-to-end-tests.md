# Review: End-to-end tests for the web app (`apps/frontend`)

Closes #263. Spec: `codev/specs/263-apps-frontend-end-to-end-tests.md`. Plan: `codev/plans/263-apps-frontend-end-to-end-tests.md`.

## Summary

One command exports the web app, serves it with a mock API and auth service on the same machine, and uses it in Chromium and WebKit as a reader would. It was built in four phases: 36 tests, of which 11 walk the flows, 16 run a flow against a deliberate fault, and 9 test the harness itself. (Run counts below that say 32 are from before the PR review added four.) No app source file changed. The suite found two bugs in the app: #583, which is filed and not fixed here, and #568, which was already known and has a fix of its own in PR #578.

## Spec Compliance

- [x] **One command passes from a cold checkout** (Phase 4). Locally, from a cold turbo cache, in 1 min 49 s. In CI on Linux, 5 runs of 5 on `0b09959b`, the job about 4 minutes; the runs before them found #568 and a mistake in one fault test ("Challenges Encountered").
- [x] **Every flow passes in its project** (Phases 1 to 3): `open`, `ask`, `past-thread`, `sign-in-sheet`, `session` and `reading-pages` on the desktop, `phone` in WebKit.
- [x] **Every row of the fault table is a test that passes only on the assertion it names** (Phases 1 to 3). 16 faults, 16 tests, through `App.stopsAt`: the table's 14 and the two the PR review led to.
- [x] **No token, or another account's, gets no data; the question after a log-out comes from the first guest** (Phases 1 and 2): `harness.spec.ts`, `session.spec.ts`.
- [x] **An outside request is blocked and reported, and an unmocked path is reported** (Phase 1): `harness.spec.ts`.
- [x] **No request leaves the machine** (Phase 1): checked at the end of every test.
- [x] **`apps/frontend/turbo.json` declares the task, and an edit to an app file changes its hash** (Phase 4). Unchanged: a cache hit. An app file or a spec edited: a miss, and the suite ran. Both put back: a hit again. No new environment variable.
- [x] **The CI job is in its own workflow, installs the browsers, is not required, and nothing waits on it** (Phase 4). `ci.yml` is unchanged.
- [x] **20 full runs in a row** (Phase 4): 20 passed, 0 failed, about 97 s each. On macOS only.
- [x] **The secret scan passes before the first push.** Run over every commit of the branch.
- [x] **The lockfile diff holds only Playwright's entries** (Phase 1): three lines.
- [x] **Lint, typecheck, unit and bundle checks still pass** (Phase 4).

## Deviations from Plan

- **Harness:** the lockfile's three lines were written by hand, because `pnpm add` also rewrote entries of unrelated packages. The main architect decided this. `pnpm install --frozen-lockfile` accepts the file.
- **Desktop flows:** the session flow goes to the home page before it logs in. Logging in over the guest's own open question meets #583. The step has a comment that says to remove it when #583 is fixed.
- **Task, CI and docs:** the workflow's path filter also lists `.nvmrc`, since the Node version can change a result.

The issue's list of flows was older than two changes, so the spec follows the app as it is now: opening the app makes no guest (#484), and a log-out leaves the app signed out until the next question (#535). The issue's optional nightly run against staging is out, by the architect's decision.

## Consultation Feedback

All six reviews asked for changes. The full answers are in `codev/projects/263-apps-frontend-end-to-end-tests/`.

### Specify Phase (Round 1)

#### Gemini
- **Concern**: the keyboard checks depend on a coarse pointer and on the app's 0.7 s limit. → **Addressed**: both were checked in WebKit, and the spec asks for the hold past the limit.
- **Concern**: some flows have no mock to break, and the sign-in sheet had no fault. → **Addressed**: a table names each flow's fault and where it comes from.
- **Concern**: ignores, turbo outputs and the CI workflow were not specified. → **Addressed**.
- **Concern**: 20 runs should not export 20 times. → **Addressed**: exported once.

#### Codex
- **Concern**: a mock alone cannot cause every failure, and a fault test must name its assertion. → **Addressed**.
- **Concern**: the keyboard criteria depend on timing. → **Addressed**: a faked visible area, measured past the limit.
- **Concern**: the mock must check who is asking. → **Addressed**.
- **Suggestion**: fewer fault tests for the reading pages. → **Rebutted**: the architect asked for every flow to be shown able to fail, and it is one quick test.

#### Claude
- **Concern**: three flows cannot be broken by a mock, and the keyboard scope rests on unchecked facts. → **Addressed**, as above.
- **Concern**: `?kb=` is not mentioned. → **Addressed**: the spec says why it is not used.
- **Concern**: a shell assignment cannot remove a developer's own variables. → **Addressed**: `export.mjs` builds the environment.
- **Concern**: `testID` policy, git ignores, Caddy and draft languages were unstated. → **Addressed**.
- **Suggestion**: drop Ask from the phone project. → **Rebutted**: reading a streamed response is browser code, and iPhone readers use WebKit.

### Plan Phase (Round 1)

#### Gemini
- **Concern**: `RELEASE.md` had to change and was not allowed to. → **Addressed**: the main architect allowed one sentence.
- **Concern**: `gen:types` was skipped outside turbo; `keyboard.ts`, the turbo fields, the static server's faults and app-check were underspecified. → **Addressed**.
- **Concern**: ESLint's hooks rule would flag Playwright's `use`. → **Rebutted**: the callback has another name, and lint passes.
- **Suggestion**: assert that staging's addresses are not in the export. → **Rebutted**: they are constants of `lib/api/config.ts` and always there. The check asks for the mock's addresses, and a request elsewhere fails the test.

#### Codex
- **Concern**: `RELEASE.md`, `gen:types`, turbo and workflow details, loopback, the ordinary bundle check. → **Addressed**.
- **Concern**: the keyboard test did not prove the 0.7 s limit. → **Addressed**: it waits on the page's own clock.

#### Claude
- **Concern**: `RELEASE.md`, `gen:types`, `keyboard.ts`, and the 0.7 s limit. → **Addressed**.
- **Suggestion**: move the workflow to the end of the first phase, for an early look at Linux. → **Rebutted**: it runs on pull requests, and the PR opens last.

### Implement Phases

No consultation: this protocol runs none per plan phase.

### Review Phase (Round 1)

Gemini and Claude approved. Codex asked for changes.

#### Gemini
- **Concern**: the static server could read outside its folder, and breaks on a malformed address. → **Addressed**.
- **Concern**: an error in the mock is an unhandled rejection. → **Addressed**: it answers 500 and fails the test, with a harness test for it.
- **Concern**: a reset does not close streams still open. → **N/A**: closing the page ends them, as the review says itself.

#### Codex
- **Concern**: web sockets do not go through the block on other origins. → **Addressed**: every web socket is blocked and fails the test, with a harness test for it.
- **Concern**: the submitted question is never checked, and the mock accepts an empty one. → **Addressed**: the flow checks it, a fault proves that, and the mock refuses a question that is missing or empty.
- **Concern**: the agreement could go unrecorded. → **Addressed**: the flow checks it, and a fault proves that.

#### Claude
- **Concern**: an error in the mock kills the run. → **Addressed**, as above.
- **Concern**: "Not now makes no account" is asked too early to see much. → **Addressed**: it is asked after the question was sent again and the card came back.
- **Concern**: `.prettierignore` lacks the generated folders. → **Addressed**.
- **Concern**: the workflow's YAML anchor is unproven for pushes. → **Rebutted**: GitHub reads the whole file for every event, so a bad alias would have failed the pull request's runs too.
- **Concern**: the sheet is found by its title, and one helper uses `elementHandle`. → **Rebutted**: the spec allows accessible names, and the handle is how the test knows that a page was replaced.
- **Concern**: the port test keeps no closer. → **N/A**: the port is always taken while it runs.

### Integration review by the architect (at `73e11714`)

Gemini approved; Codex and Claude commented; nothing blocking. All nine points taken: the lost focus above; the agreement is read when the question arrives, with a fault that records it only afterwards; `tests/arabic-room.test.ts` and the root `.dockerignore` skip what the suite writes; the README names error reporting as not shown, and says what to run after a Playwright upgrade; the header of `export.mjs` says how the image's export differs; the Open flow names the maintenance check's route; and the lint exemption covers only the specs and `e2e/test.ts`, whose fixture needs it too.

## Lessons Learned

### What Went Well

- Flows as plain functions of the page and the mock: the same code is the happy test and the fault test, so a fault test cannot drift from its flow.
- A real server for the mock. The test holds the stream open, checks the first words are on the page, then lets it finish.
- End-of-test checks that every test gets without asking: outside requests, unmocked paths, refused tokens and page errors.

### Challenges Encountered

- **The app reaches the "keyboard open" height in two ways**: at the touch, and later by following the viewport. A check of the final height passes with the first one broken. The test reads the height in the first frame.
- **pnpm rewrote unrelated lockfile entries** for one devDependency. Resolved by hand, as above.
- **The first Linux run failed twice, on a bug in the app.** Two WebKit tests stopped at signing in, with one field empty. A sheet moved the focus to its first control two frames after it opened, even from a field already in use, and on a slower machine that fell between a field's focus and its text. This is #568. 20 clean runs on a Mac had not shown it. The tests were not changed to avoid it: PR #578 changes the app.
- **A fault that started too early.** With #568 fixed, one of five Linux runs failed: the fault that scrolls the answer away 800 ms after the composer is touched was started by any focus, the drawer's included, and on a slow run it went off before the composer was touched. `App.stopsAt` reported it, since the flow stopped at another assertion. Now only the composer's focus starts it. The other faults were read for the same mistake, and one with a like race was missed: the lost focus was on a timer, and a flow that looked first went on to a later assertion. The integration review found it. The focus is now lost inside the focus event itself; with the old timer 100 ms late the flow stopped in the wrong place, and with the new one it stops at the named assertion.
- **A new pull-request check has to be named in three places**, which the docs test enforces. The spec had ruled one of them out, and the plan review caught it.

### What Would Be Done Differently

Open a draft pull request with only the workflow and the first flow, to see Linux early. The first Linux run came at the end, and it was the one that found #568.

### Methodology Improvements

Each spec and plan review ran while the author went on working in the same worktree, and all six reports carry a warning that the repository or its files had moved. Starting edits only after the reviews end, or reviewing a copy, would avoid it.

## What a pass does not show

- **Safari on a phone.** The phone tests are desktop WebKit at an iPhone's size, with touch and a faked keyboard. They show that our code makes room at once, keeps focus, and keeps the last line and the sign-in sheet in view. They do not show that iOS holds still, how the change looks, or how smooth it is.
- **The real API.** The mock is written by hand and can drift from `apps/api` and `apps/auth`.
- **Error reporting.** The export has no `EXPO_PUBLIC_*` value but its two addresses, so the Sentry client never loads.
- **Caddy's own rules, Google and Apple sign-in, password reset, sharing, deletion, maintenance, other languages, and the iOS and Android apps.**

## Architecture Updates

- Routed: cold — `arch.md`, "Monorepo layout, build & deploy": how the suite is put together, why it has an export and a turbo file of its own, and why its check is not required.
- Routed: hot — `arch-critical.md`: the map's line for that section now names the end-to-end suite. No fact was added, so none was demoted.

## Lessons Learned Updates

A new section in `lessons-learned.md`, "End-to-end tests of the web app (issue #263)", and its name in the map of `lessons-critical.md`. No hot lesson was added.

- Routed: cold — testing — [From 263] An intercepted route cannot show streaming.
  - Applies when: a test is about what shows before a response ends; does not apply when: the answer is plain JSON
  - Came from: something that went right
- Routed: cold — testing — [From 263] A fault test must name the assertion it stops at.
  - Applies when: proving that an end-to-end flow can fail; does not apply when: a unit test has one assertion
  - Came from: something that went right
- Routed: cold — testing — [From 263] The end state can hide the behaviour under test.
  - Applies when: two mechanisms reach the same state at different times; does not apply when: only one can
  - Came from: something that went right
- Routed: cold — build — [From 263] A shell prefix can set a variable for a build but not remove one.
  - Applies when: a tool inlines the environment at build time; does not apply when: values are read at run time
  - Came from: something that went right
- Routed: cold — testing — [From 263] Text lost while a test types can be the app taking the focus.
  - Applies when: a filled field turns up empty on a slower machine; does not apply when: the text arrives and is changed later
  - Came from: something that went wrong

## Flaky Tests

No flaky tests encountered. `apps/auth`'s body-size test fails on macOS every time (#512) and is not related.

## Follow-up Items

- A scan that ties the mock's routes to the API's own (the architect's suggestion).
- #568 is fixed on `develop` by PR #578, which this branch has taken.
- #583: a guest who logs in while their own question is open. When it is fixed, remove the step around it in `e2e/flows/session.ts`.
- Maestro flows on iOS and Android, once there are development builds. #263 already names it as a separate issue.
- Whether the check should become required, once it has a record. The owner's decision; it would need the path filters removed.
