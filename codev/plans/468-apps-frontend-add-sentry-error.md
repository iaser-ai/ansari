# Plan: Sentry error reporting in apps/frontend

**Specification**: [codev/specs/468-apps-frontend-add-sentry-error.md](../specs/468-apps-frontend-add-sentry-error.md)

## Executive Summary

The spec's Approach 2: `@sentry/browser` on the web, `@sentry/react-native` on the phones, one shared scrub. Two pull requests: **Part A, web**, which blocks the web launch, then **Part B, phones**.

The phases are Part A only. Part B is issue #534, a porch project of its own that reuses this spec and plan. The web PR closes #468.

The architects agreed to the exact lines below on 2026-12-24, so the stop before code is lifted.

### Measured before planning

| Question | Result |
|---|---|
| Does `expo export --platform web --source-maps external` write usable maps? | Yes: one bundle and an indexed map |
| Do events carry Expo's own debug id? | No. Expo writes only a comment, and `sentry-cli sourcemaps inject` skips the file. After removing the comment and the map's id first, inject adds the runtime code, and a known position still resolves to `lib/auth/reset-token.ts:51` |
| Does `sentry-cli` 3.8.0 exit non-zero on a rejected upload, and without a token? | Yes, 1 in both cases |
| How large is the SDK without tree shaking? | About 195 kB compressed; the app is about 1,080 kB |
| Does an `import()` become its own file in this export? | Yes |
| Does `sentry-cli` run on Alpine? | Its Linux binary is statically linked, so it needs no glibc |
| Does `build:web --source-maps external` reach `expo export` through the script chain? | Yes, run here; `prepare` fails if no map was written |
| What moves the native fingerprint? | Native packages, the Expo config, and also `package.json` `scripts` and `.gitignore` |

## The exact lines (agreed)

**`turbo.json`: no change.** `globalEnv` already has `EXPO_PUBLIC_*` and `SENTRY_AUTH_TOKEN`.

**`.github/`: no change on this branch.** One temporary workflow on a branch that is never merged (*The image build*, below).

**`app/_layout.tsx`: no change.** Reporting starts from `index.ts` (one import after `strip-reset-token`), and `ErrorBoundary` reports from inside itself.

**`apps/frontend/.eas/workflows/update.yml`** (Part B only): the comment goes, and the parameter comes.

```diff
       platform: ${{ inputs.platform }}
-      # Once Sentry exists on the frontend (it does not today), enable:
-      #   upload_sentry_sourcemaps: true
-      # so a failed sourcemap upload fails this job instead of being swallowed.
+      # A failed source-map upload fails this job. Unset, EAS would only print
+      # the error (#468). Needs SENTRY_AUTH_TOKEN in the EAS environment.
+      upload_sentry_sourcemaps: true
```

**`apps/frontend/Dockerfile.web`** (Part A):

```diff
+# --- Upload token check ---
+# With a Sentry DSN the image must be able to upload its source maps (#468).
+# The token is declared here and in the `maps` stage only: an ARG is in the
+# environment of every later RUN of its stage, so the install and the export
+# must never share a stage with it. Railway has no secret mounts for
+# Dockerfile builds.
+FROM node:22-alpine AS token-check
+ARG EXPO_PUBLIC_SENTRY_DSN
+ARG SENTRY_AUTH_TOKEN
+COPY apps/frontend/scripts/check-upload-token.mjs /tmp/check-upload-token.mjs
+RUN node /tmp/check-upload-token.mjs && touch /tmp/token-checked
+
 # --- Build stage ---
 FROM node:22-alpine AS builder
@@
 ARG EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID
 ARG EXPO_PUBLIC_APPLE_SERVICES_ID
+# Error reporting (#468), optional: no DSN, no reporting and no upload. With a
+# DSN the guard below also requires EXPO_PUBLIC_ENVIRONMENT.
+ARG EXPO_PUBLIC_SENTRY_DSN
+ARG EXPO_PUBLIC_ENVIRONMENT
+# Copied so the check stage always runs (an unused stage is skipped).
+COPY --from=token-check /tmp/token-checked /tmp/token-checked
+# The install and the export must not see the upload token.
+RUN if [ -n "$SENTRY_AUTH_TOKEN" ]; then echo "SENTRY_AUTH_TOKEN reached the build stage." >&2; exit 1; fi
 COPY apps/frontend/scripts/check-web-env.mjs /tmp/check-web-env.mjs
 RUN node /tmp/check-web-env.mjs
@@
+# The commit, for the release name. Below the install on purpose: it changes
+# on every deploy, and an ARG is part of the cache key of each later RUN.
+ARG EXPO_PUBLIC_RELEASE
-RUN pnpm --filter ansari-frontend run build:web
+RUN pnpm --filter ansari-frontend run build:web --source-maps external
+RUN node apps/frontend/scripts/web-source-maps.mjs prepare apps/frontend/dist
+
+# --- Source map stage ---
+# Uploads the maps when there is a DSN, then deletes them, DSN or not.
+FROM builder AS maps
+ARG EXPO_PUBLIC_SENTRY_DSN
+ARG SENTRY_AUTH_TOKEN
+# Self-hosters only; unset, the committed organization, project and address.
+ARG SENTRY_ORG
+ARG SENTRY_PROJECT
+ARG SENTRY_URL
+RUN node apps/frontend/scripts/web-source-maps.mjs upload apps/frontend/dist
 
 # --- Serve stage ---
@@
-COPY --from=builder /repo/apps/frontend/dist /usr/share/caddy
+COPY --from=maps /repo/apps/frontend/dist /usr/share/caddy
```

**Outside `apps/frontend`, documentation and comments only**, in Part A: `docs/self-hosting.md`, `RELEASE.md`, `codev/resources/arch.md` and `lessons-learned.md`, and two comments that say `apps/frontend` has no environment variable (`packages/types/src/environment.ts`, `apps/api/sentry.server.config.ts`). `pnpm-lock.yaml` changes with the dependencies.

### Changed after the plan was agreed (2026-12-24, by the owner)

- The Sentry project is `ansari-app`, the new app's own. It replaces the legacy app's `ansari-frontend`, which this plan assumed. `ansari-frontend` in the commands above is the pnpm package and stays.
- The privacy page gets its entry: the answer was *add*, with the owner's exact words.

### Decided by the architects

1. The phones are issue #534, a porch project of its own.
2. The SDK file loads when the page is idle, or at the first failure if that is sooner.
3. One real image build on GitHub's runner, from `review/468-image`, on the terms in Phase 3.
4. The two comment-only edits outside `apps/frontend` are agreed.
5. The commit stays a service variable of ours, mapped in the dashboard. Railway would allow reading its own variable in a Dockerfile, but the owner's directive (#314, #377) is that our code reads only our own names.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "event_scrub", "title": "The event allowlist: scrub, route pattern, limits, configuration"},
    {"id": "web_reporting", "title": "Web reporting: early listeners, the SDK in its own file, ErrorBoundary"},
    {"id": "web_image", "title": "Web image: guard, debug ids, upload stage, deleted maps"},
    {"id": "web_proof", "title": "Proof in a real browser, measurements and documents"}
  ]
}
```

## Phase Breakdown

### Phase 1: The event allowlist

**Dependencies**: None

#### Objective

Plain functions that decide what may leave the app, usable by both parts, with no SDK and no React Native import.

#### Files to Create / Modify

- `apps/frontend/lib/sentry/scrub.ts`: rebuilds an event from the allowlist; code, name, address and path rules; returns null when it throws
- `apps/frontend/lib/sentry/route.ts`: address to route pattern
- `apps/frontend/lib/sentry/limits.ts`: one per minute per failure, 20 per load, bounded memory
- `apps/frontend/lib/sentry/config.ts`: reads `EXPO_PUBLIC_SENTRY_DSN`, `EXPO_PUBLIC_ENVIRONMENT`, `EXPO_PUBLIC_RELEASE` and `__DEV__`; returns the configuration, or null when reporting is off or a value is wrong; builds the web release from `app.json`
- Tests beside each: `scrub.test.ts`, `route.test.ts`, `limits.test.ts`, `config.test.ts`
- `apps/frontend/tests/no-test-switch.test.ts`: the new reads in the list and the count

#### Deliverables

- [ ] The scrub takes `unknown` and reads it defensively: an allowlist must not trust a declared shape. No dependency is needed
- [ ] The code comes from the original error in the event's hint, since the SDK does not copy `code` or `status`; causes are walked to five; `React #<number>` is taken from the message before the message is dropped
- [ ] Every rule of *What an event may contain*, native fields included, so Part B adds none
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] W4: a UUID, an Apple-style code and a reset-token-shaped value, in `code` and `name`, are left out; `INVALID_TOKEN`, 401 and `React #418` stay
- [ ] Volume: 100 repeats in a minute give one event and use one of the twenty; 30 different failures give 20; a repeat after the minute is sent; nothing is remembered after the twentieth. The clock is passed in
- [ ] An error with causes, a thrown string, a thrown object and `undefined` each give a valid event
- [ ] An unknown field at every level of an event is left out
- [ ] Every screen file under `app/` has a route pattern, and removing one entry fails the test

#### Test Plan

Unit tests in Vitest. Negative controls: each marker is shown to be present in the input. Values just inside and just outside each allowed shape. Getters that throw. A frame on `/share/<id>`, `/auth/apple/?code=…`, a bundle file with a query, and an inline script; frame and image names still match after mapping.

### Phase 2: Web reporting

**Dependencies**: Phase 1

#### Objective

The three web failures reach Sentry's transport once each, and nothing happens without a DSN.

#### Files to Create / Modify

- `apps/frontend/package.json`, `pnpm-lock.yaml`: `@sentry/browser` at exactly 10.75.2, the version `@sentry/react-native` 8.28.1 depends on (changed to 11.29.0 on 2026-12-24, by the owner). `scripts` is not touched
- `apps/frontend/lib/sentry/report.ts`: platform-neutral; holds the active reporter, which each platform's start registers. `ErrorBoundary` imports this one, because Vitest does not resolve `.web.ts` files and would test the wrong half
- `apps/frontend/lib/sentry/start.ts` (phones: does nothing in Part A) and `start.web.ts`: listens for `error` and `unhandledrejection`, applies the limits before keeping a failure, so a loop cannot fill the twenty places, and records its time, route and mechanism. Loads the client when idle (`requestIdleCallback`, or a timer where it does not exist) or at the first failure. An event without an error object is ignored
- `apps/frontend/lib/sentry/client.web.ts`: the SDK, reached only by `import()`: a `BrowserClient` with `defaultStackParser`, the linked-errors integration only, breadcrumbs, sessions and client reports off, and `beforeSend` set to the scrub. The kept time and route are put on the event; the mechanism goes in the hint
- `apps/frontend/lib/sentry/transport.ts`: wraps the SDK's fetch transport and rebuilds each envelope: allowed headers only, `event` items only. `beforeSend` cannot reach the envelope
- `apps/frontend/index.ts`: one import, after `strip-reset-token` and before the router
- `apps/frontend/components/ErrorBoundary.tsx`: reports in `componentDidCatch`; `onError` still works
- `apps/frontend/lib/sentry/start.web.test.ts`, `client.web.test.ts`, `transport.test.ts`, `apps/frontend/components/ErrorBoundary.test.tsx`
- `apps/frontend/tests/apple-return-page.test.ts`: the last assertion becomes the stronger one
- `apps/frontend/lib/auth/reset-token.test.ts`: the entry's order, with the new import
- `apps/frontend/tests/sentry-imports.test.ts`: the SDK is named in one file only, and that file is loaded only by `import()` (the pattern of `tests/native-lazy-imports.test.ts`)

#### Deliverables

- [ ] Starting never throws into the app
- [ ] The route and the time are taken when the failure happens, not when the SDK arrives
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] W2 and W3 in jsdom: the shipped start code runs with only `fetch` replaced, and the assertions read the bytes given to `fetch`
- [ ] W5: with no DSN, no listener is added, no file is requested and `fetch` is not called
- [ ] The three failures arrive once each, those before the SDK arrives included, with stack frames, the right mechanism, and the time and route of the failure
- [ ] Both ways of loading are tested: idle, with and without `requestIdleCallback`, and first failure
- [ ] An attachment, a session, a client report and an unknown header given to the transport are not sent
- [ ] An SDK file that fails to load is tried again at the next failure

#### Test Plan

Vitest with jsdom. The marker list is one shared file, `apps/frontend/tests/fixtures/sentry-markers.ts`, used by this phase and the browser check. Negative controls: with the scrub replaced by the identity, the same assertions find the markers in messages, names, codes, causes and frames. Markers in `console` calls, request headers and navigation are never recorded at all, so their control is a made-up event that carries them as breadcrumbs and request, given to the scrub.

### Phase 3: Web image

**Dependencies**: Phase 2

#### Objective

An image build with a DSN uploads maps that match events, fails when it cannot, and never serves a map or shows the token to the install.

#### Files to Create / Modify

- `apps/frontend/Dockerfile.web`: the lines above
- `apps/frontend/scripts/check-web-env.mjs` and its test: with a DSN, the DSN's shape, the environment, and its agreement with the API host
- `apps/frontend/scripts/check-upload-token.mjs` and its test: with a DSN, a token is required; values are trimmed, as in `check-web-env.mjs`
- `apps/frontend/scripts/web-source-maps.mjs` and `web-source-maps.test.mjs`. `prepare`: removes Expo's debug id from each file and map, runs `sentry-cli sourcemaps inject`, and fails unless every file then carries the runtime code and the same id as its map. It also records whether there was a DSN. `upload`: fails if its own view of the DSN differs from that record, so a stage that loses the variable cannot skip the upload in silence; with a DSN, runs `sentry-cli sourcemaps upload`; then deletes every map, and fails if one is left or if any file contains the token
- `apps/frontend/package.json`, `pnpm-lock.yaml`: `@sentry/cli` 3.8.0 as a development dependency (already in `onlyBuiltDependencies`)
- `apps/frontend/tests/web-image.test.ts`: the exact argument list, and a small reader of stages
- `apps/frontend/railway.toml`: the recorded variables (comments)

#### Deliverables

- [ ] Organization and project slugs committed in the script, overridable by `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_URL` for self-hosters
- [ ] A test holds the DSN and environment rules of the image guard and of `lib/sentry/config.ts` equal, since the guard runs before the install and cannot import
- [ ] The order inside `upload` is upload, then delete: a failed upload stops the build before anything is deleted or served
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] W6: every failing case, run as real processes, against a local server that rejects and one that accepts
- [ ] The stage test finds the token's `ARG` in `token-check` and `maps` only, the refusal in `builder` before the install, the served files copied from `maps`, the DSN declared in all three build stages, and the release below the install. It fails on a planted `ARG` in `builder` and on `ENV SENTRY_AUTH_TOKEN`
- [ ] With no DSN, both commands succeed without a token or network, and no map is left

#### Test Plan

Real `sentry-cli` over a small fixture export written to a temporary folder. The refusal inside `builder` is only a tripwire; the stage test is the check.

**The image build** (terms set by the architects). A temporary workflow on `review/468-image`, run by a push to that branch only, `permissions: contents: read`, actions pinned to a commit, no secret, no GitHub Environment, no pull request, dummy values, and a recognisable dummy token.

1. DSN and an address that refuses: the build fails.
2. No DSN, with the dummy token passed: the build passes.
3. DSN and a local server that accepts the upload: the build passes and the server received the maps.

For 2 and 3, the served folder and the image history are searched for the token and for `.map` files. The same search is shown to find a planted token. The run's link goes in the thread, and the workflow is then removed from the branch.

### Phase 4: Proof in a real browser, measurements and documents

**Dependencies**: Phase 3

#### Objective

Evidence from the real export in a real browser, and correct documents.

#### Files to Create / Modify

- `apps/frontend/scripts/check-sentry-web.mjs`: exports with a DSN that points at a local collector, serves the result, drives Chrome, and reads the bytes received. It runs the same `prepare` as the image. It drives the installed Chrome through its debugging port with Node's own WebSocket, so no dependency is added to the image. Run by hand: CI has no step for it
- `apps/frontend/README.md`, `apps/frontend/.env.local.example`
- `docs/self-hosting.md`, `RELEASE.md`: the variables, the owner's steps, the staging check
- `codev/resources/arch.md`: the section on error reporting in `apps/frontend`; `codev/resources/lessons-learned.md`
- `packages/types/src/environment.ts`, `apps/api/sentry.server.config.ts`: comments only

#### Deliverables

- [ ] The browser check fails, and does not skip, when Chrome is missing
- [ ] The staging recipe below, tried locally first
- [ ] The owner's answer on the privacy page is recorded in the thread and, if it asks for a change, carried out (below), before the PR is marked ready

#### Acceptance Criteria

- [ ] W1, W2, W3 and W5 in Chrome, with the negative control
- [ ] W8: the event captured in Chrome carries, in `debug_meta`, the same debug id as the map, and its frame resolves through that map to the original file and line
- [ ] W7: both fingerprints equal those of the merge base, computed on this Mac the same way
- [ ] The SDK is not in the entry file. Sizes recorded: at most 10 kB more for the first screen, SDK file at most 220 kB, compressed
- [ ] B1: each new variable is in the image's arguments, `railway.toml`, `.env.local.example` and `docs/self-hosting.md`. B2: a repository-wide search for the old statements finds none

#### Test Plan

**The staging check after the merge (W9), with no trigger in the app.** In the browser's console on staging, a built-in function that the shipped code calls is replaced by one that throws. The error then starts inside our own bundle, so its stack shows whether the maps work:

1. Unhandled error: `history.pushState = () => { throw new TypeError('468 staging check') }`, then open About from the menu.
2. Rejection and `ErrorBoundary`: two more built-ins, one used in an asynchronous handler and one while rendering. They are chosen by trying them in the local browser check, and the exact lines are written into `RELEASE.md`.
3. In Sentry: three events, environment `staging`, release `ansari-web@…`, frames that name our files, the route as a pattern, and the text "468 staging check" nowhere.

A reload removes the replacement. It affects only that tab.

### The privacy page (a separate step of the web PR)

Not a phase, so it cannot block the others. Nothing is touched until the architect relays the owner's answer. If it is *add* or *reword*: one commit that changes `constants/legal.ts` and the privacy fixture, gives the privacy page its own effective date, and adds to `constants/legal.test.ts` that the terms date is still 2026-10-06. The terms text and `terms.md` stay. If it is *leave*: nothing.

## Part B: phones (issue #534)

An outline for that project, which writes its own plan from the spec. Its plan must cover what this outline leaves short: exact insertion points and running prebuild twice, the native scrubs tested against the same cases as the JavaScript one, and each disabled feature by name.

1. **SDK and JavaScript reporting.** `@sentry/react-native` `~8.28.0`; `lib/sentry/start.ts` starts it with the shared scrub, automatic native start off, and every switch in *What is reported* off. `metro.config.js` uses `getSentryExpoConfig`, with web replay and feedback left out, and the web's debug ids are checked again. Tests read the bytes given to the native bridge (P1). A test pins that `@sentry/browser` equals the version the phone SDK depends on.
2. **Native start and scrub.** `apps/frontend/plugins/with-sentry-native.ts`, listed in the config with the DSN and environment as its properties, so both are in the fingerprint. It writes the `RNSentrySDK` start, every switch and the native allowlist into the Swift app delegate and the Kotlin application class, and throws if it cannot. `app.config.ts` adds it and the SDK's own plugin only with a DSN, and fails on a malformed DSN or an unknown environment. Prebuild tests join `app.config.test.ts` (P3).
3. **Source maps for builds and updates.** The workflow lines above; a test that nothing sets `SENTRY_ALLOW_FAILURE` (P5).
4. **Proof and documents.** An iOS Simulator release build against a local collector: JavaScript errors, a native crash with a marker and a relaunch, and no DSN (P1, P2, P4). `RELEASE.md`: a new build before any update. The deliberate failures come from a `review/468-*` branch.

After the merge (P6): the owner's phones, from a `preview` build, both crash kinds on Android.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Expo changes how it writes debug ids, and traces become unreadable | Medium | Medium | `prepare` fails unless each file carries the runtime code and its map's id |
| The web PR moves the fingerprint and cuts off updates | Low | High | `scripts` and `.gitignore` untouched; W7 compares both platforms |
| The Dockerfile is wrong in a way no test here can see | Medium | Medium | The image build on the review branch, before the PR is marked ready |
| `sentry-cli` does not run in the Alpine image | Low | Medium | Static binary; the image build on the review branch runs it |
| The SDK file is blocked or late, and early failures are lost | Medium | Low | Kept in memory and retried at the next failure; stated in the spec |
| #484 merges first | Medium | Low | No line in `_layout.tsx` or the sign-in sheet; rebase |

## Documentation Updates

`docs/self-hosting.md`, `RELEASE.md`, `apps/frontend/README.md`, `.env.local.example`, `railway.toml` comments, `arch.md` and `lessons-learned.md`, and the two source comments named above.
