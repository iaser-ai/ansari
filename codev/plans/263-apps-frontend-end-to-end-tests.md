# Plan: End-to-end tests for the web app (`apps/frontend`)

**Specification**: [codev/specs/263-apps-frontend-end-to-end-tests.md](../specs/263-apps-frontend-end-to-end-tests.md)

## Executive Summary

Approach 1 of the spec: a production export of its own with dummy local addresses, served by the test process, with a mock API and auth service beside it that a test controls while it runs. Each flow is a function of the page and the mock. The happy test calls it; the fault test calls the same function with one fault and requires the named assertion to be the one that stops it.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "harness", "title": "Harness: export, servers, mock, guards and the Open flow"},
    {"id": "desktop_flows", "title": "Desktop flows and their faults"},
    {"id": "mobile_flows", "title": "Mobile-web flows and their faults"},
    {"id": "task_ci_docs", "title": "Turbo task, CI workflow and documentation"}
  ]
}
```

## Phase Breakdown

### Phase 1: Harness

**Dependencies**: None

#### Objective

A browser opens the exported app against the mock, and nothing can pass unseen: no outside request, no unmocked path, no page error.

#### Files to Create / Modify

- `apps/frontend/package.json`: devDependency `@playwright/test` at exactly `1.64.0`; script `test:e2e`: `pnpm run gen:types && node e2e/export.mjs && playwright test` (the types first, as `build:web` does, so it also works without turbo)
- `pnpm-lock.yaml`: a commit of its own: Playwright's three lines, written by hand because pnpm also rewrites unrelated entries (main architect's decision). `pnpm install --frozen-lockfile` must accept it
- `apps/frontend/playwright.config.ts`: one worker, no retries, `forbidOnly` in CI, report never opened by itself, traces kept on failure, two projects
- `apps/frontend/e2e/addresses.mjs`: the three fixed ports and origins
- `apps/frontend/e2e/export.mjs`: builds the clean environment (drops `EXPO_PUBLIC_*` and `SENTRY_*`, sets the two addresses, `EXPO_NO_DOTENV=1`) and runs `expo export` into `dist-e2e/`
- `apps/frontend/e2e/check-export.ts`: the export exists and carries both addresses; run by Playwright's global setup, so `playwright test` alone also refuses a wrong export
- `apps/frontend/e2e/servers/listen.ts`: loopback only, and a taken port is named
- `apps/frontend/e2e/servers/site.ts`: static files, byte ranges (WebKit asks for them for video), `index.html` for other paths, and addresses a test can take away
- `apps/frontend/e2e/servers/backend.ts`: the API and auth mock, a listener each, with CORS and preflights: app-check, accounts, sessions, tokens built at run time, threads, documents, terms (the version read from `constants/legal.ts`), the SSE stream a test drives, a record of requests, and named faults
- `apps/frontend/e2e/fixtures/content.ts`: invented threads and people; the verse is the one the unit tests already use (Qur'an 20:14)
- `apps/frontend/e2e/test.ts`: Playwright's `test` with the servers, fresh state per test, the outside-origin block, the end-of-test checks, and `expectStopsAt`
- `apps/frontend/e2e/flows/open.ts`, `apps/frontend/e2e/open.spec.ts`, `apps/frontend/e2e/harness.spec.ts`
- `apps/frontend/.gitignore`, `apps/frontend/eslint.config.mjs`: `dist-e2e/`, `playwright-report/`, `test-results/`; Node globals for `e2e/**/*.mjs`

#### Deliverables

- [ ] Lockfile commit, then the harness commit
- [ ] Open flow, its fault, and the harness's own tests

#### Acceptance Criteria

- [ ] `pnpm --filter ansari-frontend test:e2e` passes with `.env.local` present and Google and Sentry variables set in the shell
- [ ] `git diff` of the lockfile shows Playwright's importer entry only
- [ ] Lint, typecheck and unit tests pass, also with `dist-e2e/` on disk

#### Test Plan

`harness.spec.ts`: an outside request is blocked and reported; an unmocked path answers 501 and is reported; a page error is reported; no token, a made-up token and another account's thread give 401 or 404 and no data; a missing export and one for other addresses are refused (temporary folders); `expectStopsAt` rejects a flow that passes and one that stops elsewhere. By hand: a taken port gives a message naming it.

### Phase 2: Desktop flows and their faults

**Dependencies**: Phase 1

#### Objective

The README's walk, done by Chromium.

#### Files to Create / Modify

- `apps/frontend/e2e/flows/{ask,past-thread,sign-in-sheet,session,reading-pages}.ts`
- `apps/frontend/e2e/{ask,past-thread,sign-in-sheet,session,reading-pages}.spec.ts`

#### Deliverables

- [ ] Each flow of scope item 4, and each of its rows in the fault table

#### Acceptance Criteria

- [ ] Ask: the first words are on the page while the mock still holds the stream open; one POST to the chat route; chip, pill and source panel show the verse
- [ ] Log out then ask: the recorded question belongs to the first guest, and there was one sign-up
- [ ] Every fault test passes, and removing its fault turns it red (checked once per row while writing)

#### Test Plan

The specs themselves, in the `desktop` project. Both the happy tests and the fault tests run every time.

### Phase 3: Mobile-web flows and their faults

**Dependencies**: Phase 2 (reuses Ask and Past thread)

#### Objective

The app's own answer to a touched field, held in WebKit at an iPhone's size.

#### Files to Create / Modify

- `apps/frontend/e2e/keyboard.ts`: an init script, so it is there before the app reads the page. When a field takes focus, `visualViewport.height` becomes 380 two frames later and a `resize` is sent; when it lets go, both are undone. `innerHeight` stays 659. It also holds the faults: a `matchMedia` that reports a mouse, and a body that measures full height
- `apps/frontend/e2e/flows/phone.ts`, `apps/frontend/e2e/phone.spec.ts`
- `apps/frontend/playwright.config.ts`: which specs each project runs

#### Deliverables

- [ ] Composer tap, shell, and sheet in the shell, with their faults
- [ ] Ask, and Past thread from the drawer, on the phone project

#### Acceptance Criteria

- [ ] The shell is still short after the app's own 0.7 s limit, shown by waiting until the page's own clock is 1 s past the focus, then reading the height
- [ ] The room is made in the first frame after the touch, before any keyboard could have come
- [ ] The restore happens only after the field is left
- [ ] The sheet's box lies inside the shortened shell

#### Test Plan

`phone.spec.ts` in the `phone` project. The comments and README say what these do not show.

### Phase 4: Turbo task, CI workflow and documentation

**Dependencies**: Phase 3

#### Objective

One command from a cold checkout, and a CI job that cannot hold up the required ones.

#### Files to Create / Modify

- `apps/frontend/turbo.json` (new, own commit): `extends` the root; `test:e2e` only, with `dependsOn: ["gen:types"]`, the default inputs, `env: ["CI"]`, `passThroughEnv: ["PLAYWRIGHT_BROWSERS_PATH"]`, `outputs: []`
- `.github/workflows/frontend-e2e.yml` (new, own commit), job `frontend end-to-end (Playwright)`, as the spec's contract says, with every action pinned by commit. In the same commit, what the docs test requires: `CONTRIBUTING.md`, `RUN_BUT_NOT_REQUIRED` in `apps/api/tests/contributor-docs.test.ts`, and one sentence of `RELEASE.md` (allowed)
- `apps/frontend/README.md`, `codev/resources/arch.md`, `codev/resources/lessons-learned.md`

#### Deliverables

- [ ] The three commits the architect reviews (lockfile, turbo, workflow), sent to them
- [ ] 20 full runs in a row, with the failure count

#### Acceptance Criteria

- [ ] `turbo run test:e2e --filter ansari-frontend...` passes cold and is a cache hit when repeated; an edit to an app file changes its hash
- [ ] `build:web` and `scripts/check-web-bundle.mjs` still pass
- [ ] The secret scan and the private-text scan pass before the first push
- [ ] The docs test and the API suite's other workflow scans pass
- [ ] The CI job is green on the PR, and its time is reported

#### Test Plan

`turbo run --dry=json` before and after a source edit; a cold run with `--force`. The 20 runs export once and call `playwright test` 20 times. The CI run on the PR is the Linux check.

## Where each success criterion is shown

| Criterion | Shown by |
|---|---|
| One command, cold | Phase 4, locally and in CI |
| Every flow | `open`, `ask`, `past-thread`, `sign-in-sheet`, `session`, `reading-pages`, `phone` specs |
| Fault table | the fault tests in the same specs |
| Mock authorization, first guest after log-out | `harness.spec.ts`, `session.spec.ts` |
| Outside origin and unmocked path | `harness.spec.ts`; every other test through the end-of-test checks |
| Task hash | Phase 4 dry runs |
| Own CI job, `ci.yml` unchanged | the PR's diff |
| 20 runs, secret scan | Phase 4 and before each push |
| Lockfile | Phase 1 diff |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Linux WebKit behaves differently from macOS | Medium | Medium | The CI run on the PR is read before review is asked for |
| pnpm moves another package | Low | High | Stop and ask the architect |
| `apps/frontend/turbo.json` or the lockfile lands first from the other change | High | Low | Fold the task in; regenerate the lockfile from `develop` |
| A shared fixed port is taken on a developer's machine | Low | Low | A message naming the port |

## Documentation Updates

`apps/frontend/README.md` (how to run it, what it does and does not show), `CONTRIBUTING.md` and `RELEASE.md` (the list of checks), `arch.md` and `lessons-learned.md`.
