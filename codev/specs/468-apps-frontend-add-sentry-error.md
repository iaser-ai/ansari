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

### Two pull requests

Decided by the architect. **The web PR** comes first: it blocks the web launch and contains no native module. **The phone PR** (iOS and Android) follows as issue #534, a project of its own that reuses this spec, so the native work gets its own reviews and gate. The web PR closes #468.

### What is reported

| Failure | Web | iOS, Android |
|---|---|---|
| Unhandled JavaScript error | yes | yes |
| Unhandled promise rejection | yes | yes |
| Error caught by `ErrorBoundary` | yes | yes |
| Native crash | n/a | yes |

`ErrorBoundary` reports from inside its own `componentDidCatch`, so its one use, in `app/_layout.tsx`, does not change. Errors the app handles itself (a failed request with an error state, a failed sign-in) are not reported.

Off, on every platform and **in the native start options as well as the JavaScript ones**: tracing, profiling, session replay, screenshots, view hierarchy, logs, metrics, failed-request capture, app-hang, ANR and watchdog reports, breadcrumbs, client reports, default personal data, and release-health sessions. Sessions matter most: they carry an installation id and never pass `beforeSend`.

**On the web, before Sentry starts.** The browser runs the inline scripts in `public/index.html`, downloads and parses the bundle, and evaluates the module that takes a reset token out of the address with what it imports. Next, before the router and every screen, a small part of ours starts listening for unhandled errors and rejections and keeps them in memory. So these are missed: an error in an inline script (each is wrapped in its own `try`), a bundle that fails to download or parse, an error in those first modules, a browser with JavaScript off, and an error the browser hides from the page (it gives no error object, so there is nothing to report).

**The Sentry SDK itself is a separate file on the web.** Metro does not drop unused code, and the SDK is about 217 kB compressed, with session replay and the feedback widget left out of the build (279 kB with them), next to an app of about 1,080 kB. It is therefore downloaded once the page is idle, or at the first failure if that comes sooner, and then sends what was kept. A failure is lost if the page closes, or if that file cannot be downloaded (offline, or a tab left open across a deployment before the page was ever idle). A failed download is tried again at the next failure.

### What an event may contain

The rule is an **allowlist**: the outgoing event is rebuilt from the fields below and everything else is left out, so a field a later SDK version adds is not sent. It applies in full to JavaScript events and to native crashes.

- Event: id, timestamp, platform, level, SDK name and version, `release`, `dist`, `environment`.
- Exception (causes included, at most five, the SDK's own limit): type, code as the value, mechanism, stack frames, thread id.
- Mechanism: `type` and `handled`; for a native crash also the signal number. Never `description`, `data`, `help_link` or other `meta`, which can carry exception text.
- Frame: function, file, line, column, module, in-app flag, platform; for native frames also package, instruction, symbol and image addresses. Never source lines or variables.
- Thread (native crashes only): id, the crashed, current and main flags, and frames. Never its name.
- `debug_meta` image: type, debug id, code id, code file, debug file, image address, size and virtual address, architecture.
- Tags: `route` (web), the event origin, and the running update's id, channel and runtime version.
- Contexts: device model, manufacturer, brand, family, architecture and simulator flag; OS name, version and build; app id, version and build; for native crashes the update's id, channel and runtime version.

Rules within it:

1. **No message is ever sent.** An exception's value is its code, or empty. Engines quote content in messages: a `JSON.parse` failure quotes the text it was parsing. The event's own message, transaction name and fingerprint are left out too.
   Chrome and Hermes also put the message at the start of the stack, where a line of it can look like a frame and be parsed as one; the message is cut off before the stack is parsed.
2. **A code must be on a narrow shape**: a whole number from 100 to 599 (an HTTP status); `^[A-Z][A-Z0-9_]{1,39}$`; an entry of a short fixed list for libraries with other shapes; or `React #<number>` for a minified React error, whose own text can carry page text. Anything else is left out. This app has a `code` property holding Apple's authorization code, so a wider shape would leak it.
3. **A type name must be known**: a fixed list (`UnhandledRejection`, signal and Mach exception names, and similar), or letters and digits, at most 64, ending in `Error` or `Exception`. Otherwise it is `Error`.
4. **No page address (web).** A frame's or image's file is kept only when it is one of the app's own bundle files, without query or fragment. Any other address becomes `<page>`; an error in an inline script would otherwise name `/share/<id>` or `/auth/apple?code=…`. Frames and images go through the same mapping, so they still match each other.
5. **No native path.** On the phones every path, in frames and in `debug_meta`, is reduced to its last component. A full path holds the app container's id, which identifies one installation, and on a Simulator the Mac's user name. Symbolication matches by debug id and address, not by path. JavaScript frames keep the SDK's fixed bundle name (`app:///main.jsbundle`).
6. **`route` is a pattern** from a fixed list, such as `/chat/[id]`; an address matching none is `unknown`. It is set on web only.
7. **No breadcrumbs, user, installation id, request, extra data or component stack.** Breadcrumbs are off at the source, and the allowlist also leaves them out.
8. **Nothing is sent if the scrub fails**, in JavaScript or in native code: the event is dropped.

**Around the event.** An envelope holds one item, of type `event`. No attachment, session, transaction, client report or other item type is sent. Its headers hold only the event id, the send time, and the SDK's name, version and the setting that tells Sentry not to infer an IP address. This is enforced where the envelope is sent, not only in `beforeSend`: the SDK sends an error of its own pipeline without calling `beforeSend`, and adds to an event after it.

Sentry necessarily sees the connecting IP address and the browser's own `User-Agent` header, as any server does, and derives the browser's name and version from the second. The SDK is told not to infer one, and the project setting that prevents storing it is on the owner's list.

### Where the scrub runs

- **JavaScript errors, all platforms:** in `beforeSend`, the last step before sending. On the phones this is after the SDK has merged native data in.
- **Native crashes:** inside the native SDK. The app starts it from native code at launch, before JavaScript, through the SDK's supported entry point (`RNSentrySDK`), with a native `beforeSend` that applies the same allowlist. JavaScript is told not to start it a second time, because that would replace those options with unscrubbed ones. Starting early also captures crashes before JavaScript loads.
- **Checked in the pinned SDK source:** both Android crash kinds reach that `beforeSend`. A Java or Kotlin exception does directly; a C or C++ signal is written to the SDK's outbox and captured as an event at the next launch. Any other item type found in the outbox is forwarded without it, which is why nothing that produces one may be on. iOS crash reports are captured at the next launch and pass it as well.
- **On the phone:** the native SDK keeps a crash in the app's private storage and scrubs it at the next launch, before upload. The raw report on the phone is not scrubbed.

### Volume

One event per minute for the same failure (type, code and top frame), and at most 20 events per app launch or page load; after the twentieth nothing more is sent or remembered until a reload. Repeats are dropped, not counted. The limits are in memory and apply to JavaScript events only.

### Release and environment

- `environment` is `development`, `staging` or `production`, from `EXPO_PUBLIC_ENVIRONMENT`. The EAS environment and channel named `preview` is `staging`.
- Native code cannot read that variable at run time. The DSN and the environment are written into the native project when it is generated, so **a native crash's environment and release are fixed when the binary is built**, and no over-the-air update changes them.
- Native release: the SDK's default, `chat.ansari.app@<version>+<build>`, with the build number as `dist`. An update runs inside a build, so its events keep that release and carry the update's id. A native crash carries that id only if JavaScript had started.
- Web release: `ansari-web@<version>+<first 12 characters of the commit>`, with `expo.version` from `app.json` as the version. The commit comes from `EXPO_PUBLIC_RELEASE`, set in the hosting dashboard to the platform's commit variable, as `ANSARI_RELEASE` is for `apps/mcp`: our code reads no `RAILWAY_*` name (#377). Blank, or not 7 to 40 hexadecimal characters, the release has no `+…` part.

### Source maps

Maps match events by debug id, so matching does not depend on the release name. Expo writes a debug id into the exported file but not the code that puts it on an event, and `sentry-cli` then skips the file as already done: the upload succeeds and the stack traces stay unreadable. The web build therefore replaces Expo's id with one that events carry, and a test holds it.

| Artifact | Uploaded | A failed upload |
|---|---|---|
| Web image | in its own build stage after the export; the maps are then deleted, so the served site never contains one | fails the image build |
| Native build | by the SDK's build steps, with native symbols | fails the build |
| EAS update | by the update job, with `upload_sentry_sourcemaps: true` | fails the job; the update is already published by then, and a re-run publishes and uploads again |

Only the image build uploads. `build:web` on its own, as in CI and local checks, never does. `SENTRY_ALLOW_FAILURE` is set nowhere. The organization and project slugs are committed configuration, as in the old app.

**The upload token.** Railway does not support secret mounts in Dockerfile builds (its staff say so; they work only with its own builder), so the token is a build argument. An argument is in the environment of every later command of its stage, where install scripts and build plugins could read it. So it is declared in two small stages only: one that checks it is present, and one that uploads. The install and the export run in a stage that never has it, and that stage fails the build if it sees it. The served image is a separate stage. The host's private build cache and image metadata can still hold the value; that is why the token can upload and nothing else, and is used for nothing else.

### When values are missing or wrong

| Situation | Result |
|---|---|
| No DSN | Sentry is not started and sends nothing; the app runs as today. No web or native upload is attempted, and no token, environment or release is needed or checked |
| No DSN, EAS update | The update job still tries to upload, and fails without a token. A project that publishes updates needs the token, or removes that line |
| DSN set, `EXPO_PUBLIC_ENVIRONMENT` missing or not one of the three | The web image, native builds and the update job fail, naming the variable |
| DSN set but malformed | The same three fail |
| DSN set, token missing | The web image fails in the checking stage; a native release build fails at upload; the update job fails at upload |
| DSN set, web image: `production` with a non-production API host, or the reverse | The image build fails |
| The upload is rejected | See *Source maps* |
| Malformed DSN or unknown environment at run time (a local export has no guard) | Sentry is not started |
| Sentry unreachable or blocked by the browser | Web: the event is lost. Phone: it is stored and retried later. The app is unaffected |
| Starting Sentry throws | Caught; the app runs without reporting |
| Metro development server (`__DEV__`) | JavaScript reporting is off, even with a DSN. A native crash of a development build with a DSN is reported, under the environment it was built with |

### One project, and which one

**Reuse the existing project `ansari-frontend`, for all three platforms** (agreed by the architect and security).

One project rather than three: the platforms run the same code, so one fault is one issue; one DSN to provision; platform, release and environment already separate events in search and alerts.

The existing project rather than a new one:

- The new app is the next version of the same store app, with the same bundle id and EAS project. Continuity from 3.x to 4.x is wanted.
- Old and new are told apart by release: `chat.ansari.app@3.…` for the old, `chat.ansari.app@4.…` and `ansari-web@…` for the new.
- The EAS environments are shared, so `EXPO_PUBLIC_SENTRY_DSN` can have one value only. A new project would need a second variable name, or would silently redirect a later build of the old app.
- The cost is alerts: existing rules fire for the new app too. That is the wish for real faults, and a rule can be limited by release.

That the project exists and receives the released app's events rests on an earlier note; the owner checks it (below). A new project would change only the DSN and the slug.

### Over-the-air updates

- The web PR adds no native code. It must leave the iOS and Android fingerprints unchanged, and this is checked.
- The phone PR adds a native module and changes both fingerprints. Builds of `apps/frontend` made before it receive no update published after it: **a new build must be installed first**. They keep working and do not crash, because the update is never offered to them. The released 3.x app has its own fingerprint and is unaffected.
- The DSN and environment are part of the fingerprint, so an update reaches only builds made with the same two values.

### What the owner provides

| # | Value | Where it comes from | Where it goes | For |
|---|---|---|---|---|
| 1 | An answer: does `ansari-frontend` show events from `chat.ansari.app@3.x`, and does its DSN match the one in the Expo environments? | Sentry → Projects; expo.dev → the project's environment variables | reply to the architect | web PR |
| 2 | "Prevent Storing of IP Addresses" on, **before the DSN goes into any build** | Sentry → `ansari-frontend` → Settings → Security & Privacy | Sentry only | web PR |
| 3 | `EXPO_PUBLIC_SENTRY_DSN` (public; ships in the app) | Sentry → `ansari-frontend` → Settings → Client Keys (DSN) | staging web service | web PR |
| 4 | `EXPO_PUBLIC_ENVIRONMENT` = `staging` | fixed value | staging web service | web PR |
| 5 | `EXPO_PUBLIC_RELEASE` = `${{RAILWAY_GIT_COMMIT_SHA}}` (optional: without it the release names no commit) | fixed value | staging web service | web PR |
| 6 | `SENTRY_AUTH_TOKEN` (secret): a **new** organization token for the web service, used nowhere else | Sentry → Settings → Developer Settings → Organization Tokens | staging web service | web PR |
| 7 | What `EXPO_PUBLIC_SENTRY_DSN` and `EXPO_PUBLIC_ENVIRONMENT` hold now in each EAS environment, **read before anything is changed** | expo.dev | reply to the architect | phone PR |
| 8 | The same two variables: `development` → `development`, `preview` → `staging`, `production` → `production`; the DSN as in 3 | as above | the three EAS environments, plain text | phone PR |
| 9 | `SENTRY_AUTH_TOKEN` (secret): a **second new** organization token, for EAS only | as 6 | the three EAS environments, visibility *secret* | phone PR |

- **The EAS environments are shared with the old app.** It reads the same two names, so a later build or update of it takes whatever is written there. That is why 7 comes before 8.
- Expo documents *secret* variables as available to builds and workflow jobs. *Sensitive* is the fallback only if the update job is shown not to work with *secret*, with the reason written down.
- The production web service needs 3 to 6 when it is created, with `production` as the environment.
- GitHub Actions needs nothing: CI builds without a DSN, and the EAS dispatchers only hand over.
- **Order:** 9 must be in an EAS environment before the next update is published there after the phone PR merges, or that update job fails.
- The stores' privacy declarations (Apple "Crash Data", Google "Crash logs", neither linked to a person) are the owner's to check before the store release.
- Whether the privacy page gets an entry on crash reports is with the owner, before the web launch. No legal text changes until the architect relays the answer. If it is to add or reword, the web PR does it as its own step: the privacy page gets its own effective date, and the terms text and the terms date (2026-10-06, which #484 uses as the terms version) stay, held by a test.

## Success Criteria

Criteria marked **(merge)** must hold before that PR merges. Those marked **(after)** need the owner's values, a deployment or a phone; the review states them as open until someone has done them.

**Web PR**

- [ ] W1 (merge). In a production web export run in a real browser against a local collector, an unhandled error, an unhandled rejection and an `ErrorBoundary` error each arrive exactly once, with the right `environment` and `release`.
- [ ] W2 (merge). Planted markers appear nowhere in the bytes the collector received: message text, answer text, email, access token, refresh token, Google and Apple ID token, sign-in nonce, Apple authorization code, `Authorization` header, reset token, share id. They are planted in error messages, `code`, `name`, causes, `console` calls, request addresses and headers, navigation, and the page address, `/auth/apple/?code=…` included. With the scrub removed, the same test finds them.
- [ ] W3 (merge). Each envelope holds one `event` item, with no attachment, session, client report or other item. Its headers, trace context and event hold no field outside the allowlist; an unknown field added to an event is not sent.
- [ ] W4 (merge). A UUID, an Apple-style code and a value shaped like a reset token, in `error.code` and in `error.name`, never leave.
- [ ] W5 (merge). With no DSN the app starts, the three failures behave as they do today, and no request leaves for Sentry.
- [ ] W6 (merge). The image's build scripts, run for real, fail for: DSN with a missing or unknown environment; malformed DSN; DSN without a token; environment and API host that disagree; and an upload rejected by a local server. A test reads `Dockerfile.web` and holds the stages: the token is declared only in the checking and uploading stages, the install-and-export stage refuses to run with it, and the served files come from the stage that deleted the maps. No built file contains the token.
- [ ] W7 (merge). The iOS and Android fingerprints are the same before and after the web PR.
- [ ] W8 (merge). The exported map resolves a captured frame to the original file and line.
- [ ] W9 (after). On staging, a deliberate error arrives in `ansari-frontend` with a readable stack trace. It is provoked from the browser's own console by making a built-in function fail while the shipped code calls it, so no trigger ships.

**Phone PR**

- [ ] P1 (merge). W1 to W4 hold for JavaScript errors on an iOS Simulator release build, read from the bytes sent.
- [ ] P2 (merge). An iOS native crash with a marker in its exception text arrives after relaunch without the marker and with no field outside the allowlist. No path with more than one component, container id or Mac user name appears, and the envelope is as in W3.
- [ ] P3 (merge). Generated iOS and Android projects contain the native start, with the scrub and every switch in *What is reported*, when a DSN is set; and neither it nor an upload that needs a token when it is not. A native start that could not be inserted fails the build.
- [ ] P4 (merge). With no DSN, the iOS Simulator release build runs and sends nothing.
- [ ] P5 (merge). `upload_sentry_sourcemaps: true` is in the update workflow, and nothing sets `SENTRY_ALLOW_FAILURE`.
- [ ] P6 (after). On real phones, from a `preview` build: a deliberate JavaScript error and a native crash arrive in Sentry with readable stack traces and nothing outside the allowlist. On Android both crash kinds are run, a Java or Kotlin exception and a C or C++ signal. This Mac has no Android SDK, so nothing on Android is run before this. The builds with deliberate failures come from a `review/468-*` branch that is never merged.

**Both**

- [ ] B1 (merge). Every new variable is declared where a build reads it. `turbo.json` already covers them (`EXPO_PUBLIC_*` and `SENTRY_AUTH_TOKEN`), so no change is expected there.
- [ ] B2 (merge). Documents and source comments that say `apps/frontend` has no environment variable or no Sentry are corrected everywhere, `packages/types/src/environment.ts` and `apps/api/sentry.server.config.ts` included (comments only).

## Constraints

- Allowed outside `apps/frontend`: `turbo.json` `globalEnv` and the build workflows, for the new variables and source maps only. The lockfile changes with the dependencies. Documentation and comments outside `apps/frontend` are listed to the architect first.
- **A gate this protocol does not have:** when the plan is written, the exact lines for `turbo.json`, the workflows, `Dockerfile.web` and `app/_layout.tsx` go to the architect, and no implementation starts until the answer.
- `app/_layout.tsx` is being changed by other work (#484). This work aims to change no line in it.
- `@sentry/react-native` stays on Expo's version for the SDK, and `@sentry/browser` on exactly the version that release depends on, so there is one copy of the core.
- Existing tests that this work must extend, never weaken:
  - `tests/apple-return-page.test.ts` fails on purpose as soon as a reporter is added, because `/auth/apple`'s query can carry an Apple authorization code. Its last assertion is **replaced by a stronger one**: no page address of any kind is in an event, shown for that address.
  - `tests/no-test-switch.test.ts` lists and counts every environment read in shipped code, and allows no test trigger. The new reads are added to both list and count.
  - `tests/web-image.test.ts` pins the image's build arguments exactly.
- The native fingerprint hashes the `scripts` of `apps/frontend/package.json` and its `.gitignore`. The web PR changes neither (W7).
- No production build and no published update as part of this work: `development`, `preview` and `preview-simulator` only.
- No interface text is added. No binaries, secrets or private hostnames in commits.
- The gates and the merge are the owner's.

## Assumptions

- The web image is built by a host that passes service variables as build arguments, as today.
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

### The upload token: build argument, or upload outside the image build

Uploading from CI would keep the token out of the host, but the image is built by the host, not by CI, so CI would upload maps of a different build. **Build argument, in stages of its own.**

## Open Questions

**Critical:** none.

**Important**

- The owner's item 1 (the project) and the privacy page answer. Neither blocks code: only the DSN and the slug depend on the first, and the second is a separate step.

**Nice to know**

- Whether blocked browsers lose enough reports to justify relaying them through our own host. Not in this work.
- Whether app hangs and ANRs are wanted later.

## Test Scenarios

**Functional**

1. Each failure kind on each platform, once each; an error that is not an `Error` object; an error with causes; an error whose `message`, `name`, `code` or `stack` throws when read.
2. The same failure 100 times in a minute sends one event; 30 different failures in one load send 20.
3. An error in the browser's first moments, on a reset link: the token is already out of the address when Sentry starts, and does not appear.
4. Every route file has an entry in the route list, so a new screen fails the test until it is added; `/share/<id>`, `/chat/<id>`, `/auth/apple/?code=…` and an unknown address.
5. Each row of "When values are missing or wrong".
6. Prebuild with and without a DSN, for iOS and Android.

**Privacy**

7. The marker tests read the serialized bytes: at a local collector for the browser and the Simulator, and at the native bridge for the phones' JavaScript in unit tests. These tests run the shipped start code unchanged; none turns an integration off for the test. Each has a negative control with the scrub removed.
8. Codes and names just inside and just outside each allowed shape.

**Non-functional**

9. The added size of the web app, compressed, is measured: what the first screen waits for (at most 10 kB) and the separate SDK file. Above that, or an SDK file above 220 kB, it goes to the architect before the PR is marked ready.
10. The web export and the test suites pass with no Sentry variable set, as CI runs them.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A new SDK version adds a field with content | Medium | High | Allowlist, not deletions; versions pinned; byte-level tests |
| JavaScript starts the native SDK again and removes its scrub | Medium | High | Auto-start is off in JavaScript; P2 runs a real crash after JavaScript has started |
| Expo's template changes and the native start is not inserted | Medium | High | The build fails when the insertion does not happen; P3 pins the generated projects |
| Without messages, some errors are hard to diagnose | High | Medium | Type, code, readable frames, route and update id; the backend works under the same rule |
| Changing a shared EAS variable changes the old app's next build | Medium | Medium | Read before write: owner's item 7 before 8 |
| The image cannot be built on this Mac (no Docker) | High | Medium | Scripts are run for real, the stages are held by a test, and the staging deployment is the first real build |
| The first update after merge fails for lack of a token | Medium | Low | On the owner's list with its order |
| The old app's noise in the shared project hides new faults | Medium | Medium | Releases separate them; alerts can be limited by release |
| Source maps are served to the public | Low | Low | Deleted in the image build; W6 checks. The source is public anyway |
| Android is not run before the phone PR merges | High | Medium | P3 checks the generated project; P6 is stated as open in the review |

## References

- Issues #468, #333 (request data in Sentry), #479 and #470 (backend error reporting), #267 (EAS workflows), #317 (web build guard), #311 (reset link), #484 (terms step)
- `apps/api/lib/sentry-scrub.ts`, `packages/server-errors`, `codev/resources/arch.md` "Error reporting (apps/api)"
- Expo: "Using Sentry"; "Pre-packaged jobs", update job (`upload_sentry_sourcemaps`)
- Sentry: React Native, Expo setup and source-map upload; source of `@sentry/react-native` 8.28.1
