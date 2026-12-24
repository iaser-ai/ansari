# Specification: Sentry error reporting in apps/frontend (web, iOS, Android)

## Problem Statement

`apps/frontend` (Expo SDK 58: web, iOS, Android) reports no failure anywhere. A crash on a person's phone or in their browser is invisible to us. The app it replaces, `legacy/frontend-app`, reported to Sentry, so this is a loss of coverage. The owner made it a must-do before the web launch.

The app carries religious questions and their answers, email addresses, tokens, and links whose id opens a shared conversation. An error report must be useful without carrying any of that.

## Current State

- There is no Sentry dependency, init or source-map upload. `components/ErrorBoundary.tsx` catches render errors, shows a fallback and reports to no one; its `onError` prop is unused.
- `.eas/workflows/update.yml` holds a commented note to turn on `upload_sentry_sourcemaps` once Sentry exists.
- `legacy/frontend-app` reports to the Sentry project `ansari-frontend` (organization slug `ansari-project-llc`, both committed in its `app.json`). It reads `EXPO_PUBLIC_SENTRY_DSN` and `EXPO_PUBLIC_ENVIRONMENT`. It records session replays, console errors and traces, and has no scrubbing. It shares the EAS project, bundle id and package name with `apps/frontend`; its version is 3.5.0, the new app's is 4.0.0.
- The backend's rule (#333, #479): an event carries an error's type, code and call sites, never its message, and no request data or breadcrumbs. `packages/server-errors` parses V8 stack text and `apps/api/lib/sentry-scrub.ts` removes fields of a Node request.
- With no Sentry key, nothing in the repository or its CI needs one.

Facts read from the installed Expo and the published SDK source, not from memory:

- Expo SDK 58's own version table (`bundledNativeModules.json`) names `@sentry/react-native` `~8.28.0`. npm's `latest` (8.41.0) is not the version for this SDK. 8.28.1 depends on `@sentry/browser` and `@sentry/core` 10.75.2.
- **The JavaScript `beforeSend` does not see native crashes.** The SDK removes `beforeSend` and `beforeBreadcrumb` from the options before starting the native SDK. A scrub written only in JavaScript would leave native crashes unscrubbed.
- The native SDKs already drop their own copy of a JavaScript error.
- By default the native SDKs attach an installation id as the user, and record network breadcrumbs.
- A native release build whose upload fails, a missing token included, fails the build unless `SENTRY_ALLOW_FAILURE` is set. EAS's update job fails on a failed upload only with `upload_sentry_sourcemaps: true`; unset, it prints the error and passes.

## Desired State

### What is reported

| Failure | Web | iOS, Android |
|---|---|---|
| Unhandled JavaScript error | yes | yes |
| Unhandled promise rejection | yes | yes |
| Error caught by `ErrorBoundary` | yes | yes |
| Native crash | n/a | yes |

Errors the app handles itself (a failed request with an error state, a failed sign-in) are not reported. Also off: tracing, profiling, session replay, screenshots, view hierarchy, logs, release-health sessions, failed-request capture, app-hang, ANR and watchdog reports, and the feedback widget.

### What an event may contain

The rule is an **allowlist**: the outgoing event is rebuilt from the fields below and everything else is left out, so a field a later SDK version adds is not sent by default.

- event id, timestamp, platform, level, SDK name and version;
- `release`, `dist`, `environment`;
- for each exception (causes included, at most five): its type, its code, how it was caught, and its stack frames: function, file, line, column, module, in-app flag, and for native frames the addresses and image names symbolication needs;
- `debug_meta` images (needed to apply source maps and native symbols);
- tags: `route` (web), the running update's id, channel and runtime version, the event origin, `suppressed`;
- contexts: device model, manufacturer, brand, family, architecture and simulator flag; OS name, version and build; browser name and version; app id, version and build.

Rules within it:

1. **No message is ever sent.** An exception's value is replaced by its code, or is empty. The code is a numeric HTTP status, an error `code` matching `[A-Za-z0-9_.-]{1,40}`, or `React #<number>` for a minified React error (whose own text can carry page text in its arguments). JavaScript engines quote content in messages: a `JSON.parse` failure quotes the text it was parsing.
2. **A type name must look like one** (`[A-Za-z_$][A-Za-z0-9_$.]{0,63}`); otherwise it is `Error`.
3. **No page address.** A frame's file is kept only when it is one of the app's own bundle files, without query or fragment. Any other address becomes `<page>`; an error in an inline script would otherwise name `/share/<id>`. `debug_meta` file names follow the same mapping, so they still match.
4. **`route` is a pattern** from a fixed list, such as `/chat/[id]`; an address matching none is `unknown`. It is set on web only.
5. **No breadcrumbs, no user, no installation id, no request, no extra data, no component stack.** Breadcrumbs are off at the source, and the allowlist also leaves them out.
6. **Nothing is sent if the scrub fails.** An event whose rebuild throws is dropped.

Sentry necessarily sees the connecting IP address, as any server does. The SDK is told not to infer one (`sendDefaultPii` off); the project setting that prevents storing it is on the owner's list.

### Where the scrub runs

- JavaScript errors, all platforms: in `beforeSend`, the last step before sending. On the phones this is after the SDK has merged native data in.
- Native crashes: inside the native SDK. The app starts it from native code at launch, before JavaScript, through the SDK's supported entry point (`RNSentrySDK`), with a native `beforeSend` applying rules 1, 5 and the context and tag allowlist. JavaScript is told not to start it a second time, because that would replace those options with unscrubbed ones. Starting early also captures crashes before JavaScript loads.
- A crash is written by the native SDK to the app's private storage on the phone and scrubbed at the next launch, before upload. The raw report on the phone itself is not scrubbed.

### Volume

One event per minute for the same failure (type, code and top frame), and at most 20 events per app launch or page load. Held-back repeats are counted, and the count goes on the next event sent for that failure as `suppressed`. The limits are in memory, so a reload starts them again. They apply to JavaScript events only.

### Release and environment

- `environment` is `development`, `staging` or `production`, from `EXPO_PUBLIC_ENVIRONMENT`. The EAS environment and channel named `preview` is `staging`.
- Native release: the SDK's default, `chat.ansari.app@<version>+<build>`, with the build number as `dist`. An over-the-air update runs inside a build, so its events keep that release and carry the update's id as a tag.
- Web release: `ansari-web@<app version>+<first 12 characters of the commit>`, or without the `+…` part when the commit is unknown.

### Source maps

Maps match events by debug id, so matching does not depend on the release name.

| Artifact | Uploaded | A failed upload |
|---|---|---|
| Web image | during the image build; the maps are then deleted, so the served site never contains one | fails the image build |
| Native build | by the SDK's build steps, with native symbols | fails the build |
| EAS update | by the update job, with `upload_sentry_sourcemaps: true` | fails the job; the update is already published by then, and a re-run publishes and uploads again |

`SENTRY_ALLOW_FAILURE` is set nowhere.

### When values are missing or wrong

| Situation | Result |
|---|---|
| No DSN | Sentry is not started and sends nothing; the app runs as today. No upload is attempted for a web or native build, and no token is needed |
| No DSN, EAS update | The update job still tries to upload, and fails without a token. A project that publishes updates needs the token, or removes that line |
| DSN set, `EXPO_PUBLIC_ENVIRONMENT` missing or not one of the three | The web image and native builds fail, naming the variable |
| DSN set, token missing | The web image fails before the install; a native release build fails at upload |
| Web: `production` with a non-production API host, or the reverse | The image build fails |
| DSN malformed | The web image and native builds fail |
| Sentry unreachable or blocked by the browser | Web: the event is lost. Phone: it is stored and retried later. The app is unaffected |
| Starting Sentry throws | Caught; the app runs without reporting |
| Metro development server (`__DEV__`) | JavaScript reporting is off, even with a DSN. A native crash of a development build with a DSN is reported as `development` |

### One project, and which one

**Reuse the existing project `ansari-frontend`, for all three platforms.**

One project rather than three: the platforms run the same code, so one fault is one issue; one DSN and one token to provision; platform, release and environment already separate events in search and alerts.

The existing project rather than a new one:

- The new app is the next version of the same store app, with the same bundle id and EAS project. Continuity from 3.x to 4.x is wanted.
- Old and new are told apart by release: `chat.ansari.app@3.…` for the old, `chat.ansari.app@4.…` and `ansari-web@…` for the new.
- The EAS environments are shared, so `EXPO_PUBLIC_SENTRY_DSN` can have one value only. A new project would need a second variable name, or would silently redirect a later build of the old app.
- The cost is alerts: existing rules fire for the new app too. That is the wish for real faults, and a rule can be limited by release if the old app's noise hides the new one.

That the project exists and receives the released app's events is reported, not checked; the owner confirms it (below). A new project would change only the DSN and the project slug.

### Over-the-air updates

- The web part adds no native code. It must leave the iOS and Android fingerprints unchanged, and this is checked.
- The phone part adds a native module and changes both fingerprints. Builds of `apps/frontend` made before it receive no update published after it: **a new build must be installed first**. They keep working and do not crash, because the update is never offered to them. The released 3.x app has its own fingerprint and is unaffected.

### What the owner provides

**First, check what exists.** The old app reads the same names from the same EAS project, so several may already be set.

| # | Value | Where it comes from | Where it goes |
|---|---|---|---|
| 1 | Confirmation that the project `ansari-frontend` exists in `ansari-project-llc` and is the one to use | Sentry → Projects | reply to the architect |
| 2 | `EXPO_PUBLIC_SENTRY_DSN` (public; ships in the app) | Sentry → `ansari-frontend` → Settings → Client Keys (DSN) | the staging web service's variables; the EAS environments `development`, `preview`, `production` (plain text) |
| 3 | `EXPO_PUBLIC_ENVIRONMENT` | fixed values | staging web service: `staging`. EAS: `development` → `development`, `preview` → `staging`, `production` → `production` |
| 4 | `SENTRY_AUTH_TOKEN` (secret) | Sentry → Settings → Developer Settings → Organization Tokens; an organization token can upload source maps and create releases, nothing else | the staging web service's variables; the three EAS environments, visibility *sensitive* |
| 5 | The setting "Prevent Storing of IP Addresses" turned on | Sentry → `ansari-frontend` → Settings → Security & Privacy | Sentry only |

- The production web service needs 2, 3 (`production`) and 4 when it is created.
- GitHub Actions needs nothing: CI builds without a DSN, and the EAS dispatchers only hand over.
- **Order:** the token must be in an EAS environment before the next update is published there after merge, or that update job fails.
- The stores' privacy declarations (Apple "Crash Data", Google "Crash logs", neither linked to a person) are the owner's to check before the store release, as is whether the privacy page should mention crash reports. This work changes no legal text.

## Success Criteria

**Web (complete and checkable alone)**

- [ ] W1. In a production web export run in a real browser against a local collector, an unhandled error, an unhandled rejection and an `ErrorBoundary` error each arrive exactly once, with the right `environment` and `release`.
- [ ] W2. Markers planted for message text, answer text, email, token, `Authorization` header, reset token and share id (in error messages, causes, `console` calls, request URLs and headers, navigation and the page address) appear nowhere in the bytes the collector received. With the scrub removed, the same test finds them.
- [ ] W3. The bytes contain no breadcrumbs, user, request or session, and no field outside the allowlist.
- [ ] W4. With no DSN the app starts, the three failures behave as they do today, and no request leaves for Sentry.
- [ ] W5. The image build fails for each web row of "When values are missing or wrong", and on a rejected upload. The served files contain no source map in any case.
- [ ] W6. The uploaded map resolves a captured frame to the original file and line.
- [ ] W7. The iOS and Android fingerprints are the same before and after the web part.

**Phones**

- [ ] P1. W1, W2 and W3 hold for JavaScript errors on an iOS Simulator release build, read from the bytes sent.
- [ ] P2. An iOS native crash with a marker in its exception text arrives after relaunch without the marker, breadcrumbs, user or installation id.
- [ ] P3. Generated iOS and Android projects contain the native start with the scrub when a DSN is set, and neither it nor an upload step that needs a token when it is not. A native start that could not be inserted fails the build.
- [ ] P4. With no DSN, the iOS Simulator release build runs and sends nothing.
- [ ] P5. `upload_sentry_sourcemaps: true` is in the update workflow, and nothing sets `SENTRY_ALLOW_FAILURE`.
- [ ] P6. Android: P1, P2 and P4 on a device or emulator. This Mac has no Android SDK, so this runs on an EAS `preview` build, by the owner or on a machine that has one.

**Both**

- [ ] B1. Every new variable is declared where a build reads it: `turbo.json`, the web image's arguments, and the documented EAS environments.
- [ ] B2. The documents that say `apps/frontend` has no environment variable or no Sentry are corrected everywhere.
- [ ] B3. On the owner's phone, a deliberate error and a native crash from a `preview` build arrive in Sentry with readable stack traces. This needs the owner's values and phone; the review states what was verified without them.

## Constraints

- Allowed outside `apps/frontend`: `turbo.json` `globalEnv` and the build workflows, for the new variables and source maps only; the exact lines go to the architect, and **no implementation starts until the answer**. The lockfile changes with the dependencies. Documentation outside `apps/frontend` is listed to the architect first.
- `app/_layout.tsx` is being changed by other work (#484). This work aims to change no line in it.
- `@sentry/react-native` stays on Expo's version for the SDK, and `@sentry/browser` on exactly the version that release depends on, so there is one copy of the core.
- `tests/no-test-switch.test.ts` allows no test trigger in the shipped app. The deliberate errors live in tests, or on a `review/468-*` branch that is never merged.
- No production build and no published update as part of this work: `development`, `preview` and `preview-simulator` only.
- No interface text is added. No binaries, secrets or private hostnames in commits.
- The gates and the merge are the owner's.

## Assumptions

- The web image is built by a host that passes service variables as build arguments, as today, the commit id included.
- The token is a build argument of the builder stage only. The served image is a separate stage and does not contain it; the build cache of the host does.
- #484 changes the signed-in shell; whichever merges second rebases.

## Solution Approaches

### Approach 1: `@sentry/react-native` on all three platforms

One package and one init. The SDK has web code paths, but its documentation is about phones. Even web alone would add the native module, change both fingerprints and require new builds. Web could not land by itself. Medium complexity, and the wrong order for the launch.

### Approach 2: `@sentry/browser` on web, `@sentry/react-native` on phones, one shared scrub (recommended)

Two small platform files start Sentry; the scrub, the limits and the configuration are shared plain functions. The web part is ordinary JavaScript: it can be finished, checked and merged first, and the phone part can become its own PR. The cost is two init files and a version to keep in step, which a test pins.

### Sharing the backend's scrub, or mirroring it

**Mirror the rule, not the code.** `sentry-scrub.ts` is typed to Next.js and deletes fields of a server request. `callSites` in `packages/server-errors` parses V8 stack text, which Safari, Firefox and Hermes do not produce, so it would send no frames there. Here the SDK has already parsed the stack, and an allowlist over the event is stricter than a list of deletions.

### Native crashes: scrub on the phone, or by a rule in Sentry

A server-side rule needs no native code, but the content would leave the phone first, and the rule would also blank the old app's messages in the shared project. **Scrub on the phone.** The cost is a small config plugin over an entry point the SDK marks experimental on Android; the pinned version and P3 guard it.

## Open Questions

**Critical:** none.

**Important**

- Does `ansari-frontend` exist and stay the project to use (owner's item 1)? It blocks no code: only the DSN and the slug depend on it.
- If the phone part is held up by devices or builds, does it become a second PR? The order of work allows it at any point after the web part; the architect decides.

**Nice to know**

- Whether blocked browsers lose enough reports to justify relaying them through our own host. Not in this work.
- Whether app hangs and ANRs are wanted later.

## Test Scenarios

**Functional**

1. Each failure kind on each platform, once each; an error that is not an `Error` object; an error with causes; an error whose `message`, `name` or `stack` throws when read.
2. The same failure 100 times in a minute; 30 different failures in one load; the `suppressed` count on the next event.
3. An error in the browser's first moments, on a reset link: the token is already out of the address when Sentry starts, and does not appear.
4. Every route file has an entry in the route list, so a new screen fails the test until it is added; `/share/<id>`, `/chat/<id>` and an unknown address.
5. Each row of "When values are missing or wrong".
6. Prebuild with and without a DSN, for iOS and Android.

**Privacy**

7. The marker tests read the serialized bytes: at a local collector for the browser and the Simulator, and at the native bridge for the phones' JavaScript in unit tests. The SDK's default integrations stay on in these tests. Each has a negative control with the scrub removed.
8. An unknown field added to an event is not sent.

**Non-functional**

9. The added size of the web bundle is measured and recorded in the review.
10. The web export and the test suites pass with no Sentry variable set, as CI runs them.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A new SDK version adds a field with content | Medium | High | Allowlist, not deletions; versions pinned; byte-level tests |
| JavaScript starts the native SDK again and removes its scrub | Medium | High | Auto-start is off in JavaScript; P2 runs a real crash after JavaScript has started |
| Expo's template changes and the native start is not inserted | Medium | High | The build fails when the insertion does not happen; P3 pins the generated projects |
| Without messages, some errors are hard to diagnose | High | Medium | Type, code, readable frames, route and update id; the backend works under the same rule |
| The first update after merge fails for lack of a token | Medium | Low | On the owner's list with its order |
| The old app's noise in the shared project hides new faults | Medium | Medium | Releases separate them; alerts can be limited by release |
| Source maps are served to the public | Low | Low | Deleted in the image build; W5 checks. The source is public anyway |
| The Android part is not verified on this Mac | High | Medium | P3 checks the generated project here; P6 needs an EAS build, stated plainly in the review |

## References

- Issues #468, #333 (request data in Sentry), #479 and #470 (backend error reporting), #267 (EAS workflows), #317 (web build guard), #311 (reset link), #484 (terms step)
- `apps/api/lib/sentry-scrub.ts`, `packages/server-errors`, `codev/resources/arch.md` "Error reporting (apps/api)"
- Expo: "Using Sentry"; "Pre-packaged jobs", update job (`upload_sentry_sourcemaps`)
- Sentry: React Native, Expo setup and source-map upload; source of `@sentry/react-native` 8.28.1
