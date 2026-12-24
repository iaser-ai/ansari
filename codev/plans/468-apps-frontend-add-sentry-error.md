# Plan: Sentry error reporting in apps/frontend

**Specification**: [codev/specs/468-apps-frontend-add-sentry-error.md](../specs/468-apps-frontend-add-sentry-error.md)

## Executive Summary

The spec's Approach 2: `@sentry/browser` on the web, `@sentry/react-native` on the phones, one shared scrub. Two pull requests: **Part A, web**, which blocks the web launch, then **Part B, phones**.

The machine-readable phases are Part A only. Porch gives one `pr` gate and one merge task per project, and nothing may merge before porch's merge task. With Part A alone in the phases, the launch-blocking PR gets the full review, the gate and the merge task. Part B is planned below and carried out as the architect decides (see *Decisions asked of the architect*).

**Nothing is implemented until the architect answers on the exact lines below.**

### Measured before planning

| Question | Result |
|---|---|
| Does `expo export --platform web --source-maps external` write usable maps? | Yes: one bundle and an indexed map |
| Do events carry Expo's own debug id? | No. Expo writes only a comment, and `sentry-cli sourcemaps inject` skips the file. After removing the comment and the map's id first, inject adds the runtime code, and a known position still resolves to `lib/auth/reset-token.ts:51` |
| Does `sentry-cli` 3.8.0 exit non-zero on a rejected upload, and without a token? | Yes, 1 in both cases |
| How large is the SDK without tree shaking? | About 195 kB compressed; the app is about 1,080 kB |
| Does an `import()` become its own file in this export? | Yes |
| What moves the native fingerprint? | Native packages, the Expo config, and also `package.json` `scripts` and `.gitignore` |

## The exact lines (for the architect)

**`turbo.json`: no change.** `globalEnv` already has `EXPO_PUBLIC_*` and `SENTRY_AUTH_TOKEN`.

**`.github/`: no change.**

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
+RUN if [ -n "$EXPO_PUBLIC_SENTRY_DSN" ] && [ -z "$SENTRY_AUTH_TOKEN" ]; then \
+      echo "SENTRY_AUTH_TOKEN is unset: EXPO_PUBLIC_SENTRY_DSN is set, so the source maps must be uploaded." >&2; exit 1; \
+    fi; touch /tmp/token-checked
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
+ARG EXPO_PUBLIC_RELEASE
+# Copied so the check stage always runs (an unused stage is skipped).
+COPY --from=token-check /tmp/token-checked /tmp/token-checked
+# The install and the export must not see the upload token.
+RUN if [ -n "$SENTRY_AUTH_TOKEN" ]; then echo "SENTRY_AUTH_TOKEN reached the build stage." >&2; exit 1; fi
 COPY apps/frontend/scripts/check-web-env.mjs /tmp/check-web-env.mjs
 RUN node /tmp/check-web-env.mjs
@@
-RUN pnpm --filter ansari-frontend run build:web
+RUN pnpm --filter ansari-frontend run build:web --source-maps external
+RUN node apps/frontend/scripts/web-source-maps.mjs prepare apps/frontend/dist
+
+# --- Source map stage ---
+# Uploads the maps when there is a DSN, then deletes them, DSN or not.
+FROM builder AS maps
+ARG SENTRY_AUTH_TOKEN
+RUN node apps/frontend/scripts/web-source-maps.mjs upload apps/frontend/dist
 
 # --- Serve stage ---
@@
-COPY --from=builder /repo/apps/frontend/dist /usr/share/caddy
+COPY --from=maps /repo/apps/frontend/dist /usr/share/caddy
```

**Outside `apps/frontend`, documentation and comments only**, in Part A: `docs/self-hosting.md`, `RELEASE.md`, `codev/resources/arch.md` and `lessons-learned.md`, and two comments that say `apps/frontend` has no environment variable (`packages/types/src/environment.ts`, `apps/api/sentry.server.config.ts`). `pnpm-lock.yaml` changes with the dependencies.

### Decisions asked of the architect

1. **How Part B runs.** Recommended: Part A finishes this porch project, and Part B becomes its own porch project that reuses this spec and plan, so the riskier native work gets its own reviews and gate. The alternative is a follow-on PR here, which has no porch gate.
2. **The SDK file on the web.** Recommended: download it when the page is idle. The alternative is only at the first failure, which saves about 195 kB per new visitor but loses failures in tabs left open across a deployment.
3. **A real image build before staging.** This Mac has no Docker. Recommended: one run on GitHub's own runner from a `review/468-image` branch that is never merged, with a temporary workflow, dummy values and an upload address that refuses. Without it, the first real image build is the staging deployment.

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

- [ ] Event types are declared locally, so this phase needs no dependency
- [ ] Every rule of *What an event may contain*, native fields included, so Part B adds none
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] W4: a UUID, an Apple-style code and a reset-token-shaped value, in `code` and `name`, are left out; `INVALID_TOKEN`, 401 and `React #418` stay
- [ ] An unknown field at every level of an event is left out
- [ ] Every screen file under `app/` has a route pattern, and removing one entry fails the test

#### Test Plan

Unit tests in Vitest. Negative controls: each marker is shown to be present in the input. Values just inside and just outside each allowed shape. Getters that throw. A frame on `/share/<id>`, `/auth/apple/?code=…`, a bundle file with a query, and an inline script; frame and image names still match after mapping.

### Phase 2: Web reporting

**Dependencies**: Phase 1

#### Objective

The three web failures reach Sentry's transport once each, and nothing happens without a DSN.

#### Files to Create / Modify

- `apps/frontend/package.json`, `pnpm-lock.yaml`: `@sentry/browser` at exactly 10.75.2, the version `@sentry/react-native` 8.28.1 depends on. `scripts` is not touched
- `apps/frontend/lib/sentry/start.ts` (phones: does nothing in Part A) and `start.web.ts`: listens for `error` and `unhandledrejection`, keeps at most 20 failures, loads the client when idle or at the first failure
- `apps/frontend/lib/sentry/client.web.ts`: the SDK, reached only by `import()`: a `BrowserClient` with the linked-errors integration only, breadcrumbs, sessions and client reports off, and `beforeSend` set to the scrub
- `apps/frontend/index.ts`: one import, after `strip-reset-token` and before the router
- `apps/frontend/components/ErrorBoundary.tsx`: reports in `componentDidCatch`; `onError` still works
- `apps/frontend/lib/sentry/start.web.test.ts`, `client.web.test.ts`, `apps/frontend/components/ErrorBoundary.test.tsx`
- `apps/frontend/tests/apple-return-page.test.ts`: the last assertion becomes the stronger one
- `apps/frontend/lib/auth/reset-token.test.ts`: the entry's order, with the new import
- `apps/frontend/tests/sentry-imports.test.ts`: the SDK is named in one file only, and that file is loaded only by `import()`

#### Deliverables

- [ ] Starting never throws into the app
- [ ] The route and the time are taken when the failure happens, not when the SDK arrives
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] W2 and W3 in jsdom: the shipped start code runs with only `fetch` replaced, and the assertions read the bytes given to `fetch`
- [ ] W5: with no DSN, no listener is added, no file is requested and `fetch` is not called
- [ ] The three failures arrive once each, those before the SDK arrives included
- [ ] An SDK file that fails to load is tried again at the next failure

#### Test Plan

Vitest with jsdom. The marker list is one shared file, `apps/frontend/tests/fixtures/sentry-markers.ts`, used by this phase and the browser check. Negative control: with `beforeSend` replaced by the identity, the same assertions find the markers.

### Phase 3: Web image

**Dependencies**: Phase 2

#### Objective

An image build with a DSN uploads maps that match events, fails when it cannot, and never serves a map or shows the token to the install.

#### Files to Create / Modify

- `apps/frontend/Dockerfile.web`: the lines above
- `apps/frontend/scripts/check-web-env.mjs` and its test: with a DSN, the DSN's shape, the environment, and its agreement with the API host
- `apps/frontend/scripts/web-source-maps.mjs` and `web-source-maps.test.mjs`. `prepare`: removes Expo's debug id from each file and map, runs `sentry-cli sourcemaps inject`, and fails unless every file then carries the runtime code and the same id as its map. `upload`: with a DSN, runs `sentry-cli sourcemaps upload`; then deletes every map, and fails if one is left or if any file contains the token
- `apps/frontend/package.json`, `pnpm-lock.yaml`: `@sentry/cli` 3.8.0 as a development dependency (already in `onlyBuiltDependencies`)
- `apps/frontend/tests/web-image.test.ts`: the exact argument list, and a small reader of stages
- `apps/frontend/railway.toml`: the recorded variables (comments)

#### Deliverables

- [ ] Organization and project slugs committed in the script, overridable by `SENTRY_ORG` and `SENTRY_PROJECT` for self-hosters
- [ ] The order inside `upload` is upload, then delete: a failed upload stops the build before anything is deleted or served
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] W6: every failing case, run as real processes, against a local server that rejects and one that accepts
- [ ] The stage test finds the token's `ARG` in `token-check` and `maps` only, the refusal in `builder` before the install, and the served files copied from `maps`. It fails on a planted `ARG` in `builder` and on `ENV SENTRY_AUTH_TOKEN`
- [ ] With no DSN, both commands succeed without a token or network, and no map is left

#### Test Plan

Real `sentry-cli` over a small fixture export written to a temporary folder. If the architect agrees to decision 3, a real image build from the review branch, recorded in the thread.

### Phase 4: Proof in a real browser, measurements and documents

**Dependencies**: Phase 3

#### Objective

Evidence from the real export in a real browser, and correct documents.

#### Files to Create / Modify

- `apps/frontend/scripts/check-sentry-web.mjs`: exports with a DSN that points at a local collector, serves the result, drives Chrome, and reads the bytes received. Run by hand: CI has no step for it
- `apps/frontend/package.json`, `pnpm-lock.yaml`: `playwright-core` as a development dependency, using the installed Chrome
- `apps/frontend/README.md`, `apps/frontend/.env.local.example`
- `docs/self-hosting.md`, `RELEASE.md`: the variables, the owner's steps, the staging check
- `codev/resources/arch.md`: the section on error reporting in `apps/frontend`
- `packages/types/src/environment.ts`, `apps/api/sentry.server.config.ts`: comments only

#### Deliverables

- [ ] The browser check fails, and does not skip, when Chrome is missing
- [ ] The staging recipe below, tried locally first

#### Acceptance Criteria

- [ ] W1, W2, W3 and W5 in Chrome, with the negative control
- [ ] W8: a captured frame resolves through the exported map to the original file and line
- [ ] W7: both fingerprints equal those of the merge base, computed on this Mac the same way
- [ ] Sizes recorded: at most 10 kB more for the first screen, SDK file at most 220 kB, compressed
- [ ] B1, B2: a repository-wide search for the old statements finds none

#### Test Plan

**The staging check after the merge (W9), with no trigger in the app.** In the browser's console on staging, a built-in function that the shipped code calls is replaced by one that throws. The error then starts inside our own bundle, so its stack shows whether the maps work:

1. Unhandled error: `history.pushState = () => { throw new TypeError('468 staging check') }`, then open About from the menu.
2. Rejection and `ErrorBoundary`: two more built-ins, one used in an asynchronous handler and one while rendering. They are chosen by trying them in the local browser check, and the exact lines are written into `RELEASE.md`.
3. In Sentry: three events, environment `staging`, release `ansari-web@…`, frames that name our files, the route as a pattern, and the text "468 staging check" nowhere.

A reload removes the replacement. It affects only that tab.

### The privacy page (a separate step of the web PR)

Not a phase, so it cannot block the others. Nothing is touched until the architect relays the owner's answer. If it is *add* or *reword*: one commit that changes `constants/legal.ts` and the privacy fixture, gives the privacy page its own effective date, and adds to `constants/legal.test.ts` that the terms date is still 2026-10-06. The terms text and `terms.md` stay. If it is *leave*: nothing.

## Part B: phones (second PR)

Planned here, not in the phases above. Each step is one commit.

1. **SDK and JavaScript reporting.** `@sentry/react-native` `~8.28.0`; `lib/sentry/start.ts` starts it with the shared scrub, automatic native start off, and every switch in *What is reported* off. `metro.config.js` uses `getSentryExpoConfig`, with web replay and feedback left out, and the web's debug ids are checked again. Tests read the bytes given to the native bridge (P1). A test pins that `@sentry/browser` equals the version the phone SDK depends on.
2. **Native start and scrub.** `apps/frontend/plugins/with-sentry-native.ts`, listed in the config with the DSN and environment as its properties, so both are in the fingerprint. It writes the `RNSentrySDK` start, every switch and the native allowlist into the Swift app delegate and the Kotlin application class, and throws if it cannot. `app.config.ts` adds it and the SDK's own plugin only with a DSN. Prebuild tests join `app.config.test.ts` (P3).
3. **Source maps for builds and updates.** The workflow lines above; a test that nothing sets `SENTRY_ALLOW_FAILURE` (P5).
4. **Proof and documents.** An iOS Simulator release build against a local collector: JavaScript errors, a native crash with a marker and a relaunch, and no DSN (P1, P2, P4). `RELEASE.md`: a new build before any update. The deliberate failures come from a `review/468-*` branch.

After the merge (P6): the owner's phones, from a `preview` build, both crash kinds on Android.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Expo changes how it writes debug ids, and traces become unreadable | Medium | Medium | `prepare` fails unless each file carries the runtime code and its map's id |
| The web PR moves the fingerprint and cuts off updates | Low | High | `scripts` and `.gitignore` untouched; W7 compares both platforms |
| The Dockerfile is wrong in a way no test here can see | Medium | Medium | Decision 3; otherwise staging is the first real build, and Railway keeps the old deployment when a build fails |
| `sentry-cli` does not run in the Alpine image | Low | Medium | `prepare` runs it in every build, DSN or not, so the first real build shows it |
| The SDK file is blocked or late, and early failures are lost | Medium | Low | Kept in memory and retried at the next failure; stated in the spec |
| #484 merges first | Medium | Low | No line in `_layout.tsx` or the sign-in sheet; rebase |

## Documentation Updates

`docs/self-hosting.md`, `RELEASE.md`, `apps/frontend/README.md`, `.env.local.example`, `railway.toml` comments, `arch.md` and `lessons-learned.md`, and the two source comments named above.
