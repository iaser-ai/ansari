# Specification: End-to-end tests for the web app (`apps/frontend`)

## Problem Statement

`apps/frontend` has a large vitest suite, but nothing opens the built web app in a browser and does what a reader does. A change can pass every unit test and still leave the shipped site unable to answer a question: a bundling fault, a request sent with no token, a stream that never paints, a sheet that opens off the screen. Those are found by hand today, or by readers.

## Current State

- The unit suite aliases `react-native` to `react-native-web` and runs in Node or jsdom. It has no real layout, no real network and no production bundle.
- CI exports the app and checks what is in the bundle, but never loads it.
- The README has a written "walk to verify", done by hand.
- The keyboard shim (#202) and the sign-in sheet's `fitToShell` (#245) depend on real layout, which jsdom cannot give.

**The issue's flow list predates two changes, and this spec follows the app as it is now:**

- *"fresh browser → auto-guest"*: since #484, opening the app makes no account. The first question brings the agreement card, and "I agree" makes the guest.
- *"log out returns to the guest"*: a log-out leaves the app signed out. The device's guest is signed back in when the next question is asked.

## Desired State

One command, `pnpm exec turbo run test:e2e --filter ansari-frontend...`, exports the app, serves the export statically, answers its API calls from invented data on the same machine, and walks the flows below in real browsers. A CI job of its own runs it. It needs no secret, no staging access and no `.env` file.

### Scope

**In this change**

1. A Playwright harness under `apps/frontend/e2e/`, a `test:e2e` script, and one turbo task, `test:e2e`, declared in a new `apps/frontend/turbo.json` that extends the root one. The root `turbo.json` is not touched.
2. The suite runs against a production web export (`expo export`, as `Dockerfile.web` runs it) served as static files with the SPA fallback. It is never the dev server.
3. The API and auth services are replaced by a local HTTP mock with invented data, covering every request the flows make: guest sign-up, sign-in, token, sign-out, terms acceptance, thread list, thread create, thread GET, `/documents`, the SSE chat stream and app-check.
4. **Desktop project** (Chromium), the flows:
   - **Open**: a fresh browser shows home, no card and no auth screen, and sends no request that needs or makes an account.
   - **Ask**: question → agreement card → "Not now" keeps the question in the composer → send again and agree → the answer paints while the stream is still open → it finishes with citation chips and source pills → a citation opens the source panel.
   - **Past thread**: opened from the sidebar, with its answer and sources.
   - **Sign-in sheet**: opens from the account corner and from `/login`.
   - **Log in and out**: signing in shows the account's name and its threads. Logging out shows "Log in" again with none of the account's threads. The next question goes from the device's own guest, without a second sign-up.
   - **Reading pages**: About, Terms and Privacy render when opened by address.
5. **Mobile-web project** (WebKit, iPhone viewport with touch):
   - Tapping the composer in a thread keeps the field focused and the newest lines in view (#202).
   - Focusing the composer shortens the shell, and leaving it gives the height back.
   - The sign-in sheet stands inside the shell while one of its fields has focus (`fitToShell`, #245).
   - **What these three do not show:** this is WebKit at an iPhone's size, not Safari on a phone. No keyboard exists there, so the test focuses the field by touch and fakes the smaller visible area a keyboard would leave. They guard our own code (it makes room, keeps focus, keeps the newest lines and the sheet in view). They cannot show that iOS holds still, how the change looks, or how smooth it is. The Simulator and device checks are still needed.
   - The Ask flow and opening a past thread from the drawer also run here.
6. **Every flow is proven able to fail.** For each one, the suite runs it against a deliberately broken mock and requires it to fail at the named step. This runs every time, not once by hand.
7. A CI job in a workflow file of its own, **not a required check** and not inside `frontend (lint, typecheck)`. Browsers are installed only there.

**Not in this change**

- The nightly run against staging (architect's decision, 2026-12-26).
- Maestro on iOS and Android (later issue).
- Provider sign-in (Google, Apple), password reset, sharing, deletion, maintenance, other languages, and visual comparison.
- Any change to the app's behaviour. If a flow exposes a bug, it is reported to the architect.

### Contracts

| Thing | Shape |
|---|---|
| `pnpm --filter ansari-frontend test:e2e` | Makes the export, checks it was built for the harness, then runs Playwright. Exits non-zero if any of the three fails. |
| The export | The production web export into `apps/frontend/dist-e2e/` (gitignored), with the API and auth addresses set to two fixed local ports, every other `EXPO_PUBLIC_*` removed and `.env*` files not read. |
| turbo `test:e2e` | Depends on `gen:types`; default inputs; `CI` is in its key, and the browsers' location is passed through. The only task in `apps/frontend/turbo.json`. |
| App, API and auth origins | Three different `localhost` ports, so requests are cross-origin as in production and the mock answers CORS. |

**Why `dist-e2e/` and not `dist/`.** The two addresses are baked in at export time. `dist/` carries whatever the last build was given: staging by default, or a developer's own `.env.local`. The suite would then depend on who built it, and an unmatched request could reach a live service. `dist-e2e/` is the same export command with dummy addresses, just as the image is that command with its own addresses.

**Edges**

- A request to any origin but those three is blocked, and fails the test that made it.
- A request the mock has no answer for gets a 501, and fails the test that made it. So does an uncaught page error.
- A port already in use fails the run with a message naming the port. Nothing is reused, so a stale server cannot answer.
- Each test starts with a fresh browser context and fresh mock state. Tests run one at a time, because the baked ports are shared.
- No automatic retry: a flaky test shows as a failure.

## Success Criteria

- [ ] `pnpm exec turbo run test:e2e --filter ansari-frontend...` passes locally and in CI from a cold checkout with the browsers installed.
- [ ] Every flow in scope items 4 and 5 passes in its project.
- [ ] Every flow has a broken-mock counterpart that fails at the named step; for Ask, this includes an SSE stream that ends without `done` and one that stays open.
- [ ] A test proves a request to an outside origin is blocked and reported, and one that an unmocked path is reported.
- [ ] With staging unreachable the suite still passes: no request leaves the machine.
- [ ] `apps/frontend/turbo.json` declares the task; editing an app source file changes the `test:e2e` hash. No new environment variable is read by the app or needed by the suite.
- [ ] The CI job is in its own workflow, installs the browsers itself, is not required, and no other job waits on it. `ci.yml` is unchanged.
- [ ] The full suite is run 20 times in a row locally before the PR; the number of failures and the CI job's time are reported in the PR.
- [ ] The repository's secret scan passes on the branch's commits before the first push.
- [ ] The lockfile diff holds only Playwright's own entries.
- [ ] Existing lint, typecheck, unit and bundle checks still pass.

## Constraints

- `@playwright/test` is a devDependency of `apps/frontend` only, at one exact version. If pnpm wants to move any other package, stop and ask.
- If the crash reporting change merges first, the lockfile is regenerated from `develop`, never merged by hand.
- The lockfile diff, the workflow file and the turbo configuration are each a commit of their own, shown to the architect before the PR goes to the owner.
- Untouched: `app.config.ts`, `eas.json`, the plugins folder, `RELEASE.md`, `lib/sentry` and the Sentry packages, root `turbo.json`, everything under `legacy/`.
- No real data in any fixture: invented threads and people, addresses at `example.com`, and tokens built at run time from parts, so no token-shaped constant is in the source. Scripture shown in an answer is real published text, since inventing it would be wrong.
- `apps/frontend/turbo.json` is also being added by the crash reporting change; whichever merges second folds the two together.
- No images, traces or other binaries are committed.

## Assumptions

- `expo export` lets the shell's `EXPO_PUBLIC_*` values win and skips `.env*` files under `EXPO_NO_DOTENV=1` (checked on this branch: the exported bundle carries the dummy addresses and none from the local env file).
- GitHub's Ubuntu runners can install Playwright's Chromium and WebKit with their system packages.

## Solution Approaches

### Approach 1: A local mock server, addresses baked into an export of its own (recommended)

The harness runs two small Node servers for API and auth, beside a static server for the export.

- **For:** the SSE stream is a real one. A test can send two deltas, check they are on the page, and only then send the rest, or never send `done`. CORS and preflights are exercised as in production, and it behaves the same in Chromium and WebKit.
- **Against:** a second export output, fixed ports, and tests run one at a time.
- **Complexity:** low to moderate, about one file of server code.

### Approach 2: `page.route()` over `dist/`

- **For:** no server, no ports, and exactly the file CI already builds.
- **Against:** `route.fulfill` delivers a body whole, so "the answer streams" cannot be shown and a stream left open cannot be made. The outcome depends on the addresses and ids baked into whatever `dist/` is there.
- **Verdict:** rejected for the API. Interception is still used for one thing: blocking every other origin.

### Approach 3: The real `apps/api` and `apps/auth` with a test database

- **For:** the truest path.
- **Against:** needs a database, migrations and a fake model. It tests three apps, and the issue asks for a mocked API.
- **Verdict:** out of scope.

## Open Questions

- **Critical:** none.
- **Important:** none open. The nightly job, root `turbo.json` and the lockfile were settled by the architect on 2026-12-26.
- **Nice-to-know:** whether the job should become a required check once it has a record of being stable. That is the owner's decision, after this change.

## Test Scenarios

1. **Happy paths:** the flows in scope items 4 and 5.
2. **Broken mock, one or more per flow:** stream ends without `done`; stream stays open; no documents for the answer; thread GET fails; sign-in refused; an account's threads still served after log-out; an account request at launch; the shell not shortened; the reading page missing.
3. **Harness:** blocked outside origin reported; unmocked path reported; export missing or built for other addresses refused.
4. **Task graph:** a cold run, a warm run (cached), and a source edit (not cached).

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Read as proof of iOS keyboard behaviour | Medium | High | Stated in the scope, the README and the PR: these guard our code only. The README says a real device or Simulator is still needed for #202-type changes. |
| Mock drifts from the real API | Medium | Medium | The app validates every response with its zod schemas, so a mock of the wrong shape fails. A server change the mock does not know about is not caught; the README says so. |
| Flakiness from animation and timing | Medium | Medium | Wait on what is visible, never on fixed sleeps; tests control the stream; no retries, so flakiness is seen. 20 full runs before the PR. |
| A broken-mock test passes for the wrong reason | Medium | Medium | Each must fail at a named step, not merely fail. |
| Lockfile conflict with the change in flight | High | Low | Regenerate from `develop`, whichever merges second. |
| Browser install slows CI | Low | Low | Only in the new, non-required job. |

## References

- Issue #263; #262 (the port), #484 (agreement step), #535 (sessions), #202 (composer tap), #245 (sign-in sheet), #168 (documents endpoints)
- `apps/frontend/README.md`, "The walk to verify"
- `codev/resources/arch.md`: "The web keyboard", "Sign-in sheet"
