# Specification: Crash reporting on iOS and Android (apps/frontend)

This is the phone half of issue #468. The [#468 spec](468-apps-frontend-add-sentry-error.md) wrote the rules for all three platforms, and its web half is merged. This document says what those rules mean on a phone, what has changed since, and what is still to decide. Where the two differ, this one holds for the phones.

## Problem Statement

A crash of the new app on a phone is invisible to us. The web app has reported its failures since #468; the iOS and Android apps report nothing, neither JavaScript errors nor native crashes. The first store release (#528) must not ship without it.

The app carries religious questions and their answers, email addresses, tokens and private links. A report must be useful without carrying any of that. On a phone this is harder than on the web: a native crash is recorded and sent by native code, which the JavaScript scrub never sees.

## Current State

- `lib/sentry/start.ts`, the phones' start file, is an empty stub. `ErrorBoundary` already calls `reportCaught`, which does nothing until a reporter is registered.
- `lib/sentry/` holds shared code that names no SDK: the allowlist (`scrub.ts`, `fields.ts`, already with a `native` mode), the limits, and the gate around the transport (`transport.ts`). The web uses all of it.
- The web uses `@sentry/browser` 11.29.0. Expo SDK 58 asks for `@sentry/react-native` `~8.28.0`; 8.28.1 depends on major 10 of the same core (10.75.2). The #468 spec wanted one version for both. The owner's move of the web to major 11 ended that.
- PR #552 (open) replaces the pattern for error names with a fixed list, whose native part is a starting point.
- `.eas/workflows/update.yml` holds a comment where the source-map upload belongs.
- The new app and the released 3.x app share one EAS project, and so its environment variables. The old app reads `EXPO_PUBLIC_SENTRY_DSN` and `EXPO_PUBLIC_ENVIRONMENT`, and reports to its own Sentry project, `ansari-frontend`. The new app reports to `ansari-app` (owner, 2026-12-24).
- This Mac now has the Android SDK and an emulator. The #468 spec was written when it had not.

Read in the source of the pinned versions (`@sentry/react-native` 8.28.1, with sentry-cocoa 9.29.3 and sentry-android 8.57.0):

- The SDK's entry point for starting from native code (`RNSentrySDK`) accepts a `beforeSend` of ours on both systems. It is public and documented, and its source marks it experimental. **Measured on iOS: without a `sentry.options.json` in the app it crashes the app at launch.** The public steps underneath it (`RNSentryStart`) work with options made in code, and are used there.
- Expo SDK 58 shrinks and renames Java and Kotlin code in Android release builds (R8). Android's own automatic start is off in the package's manifest.
- The SDK's Expo plugin only **warns** when it cannot insert the native start, and the start it inserts has no `beforeSend`.
- On iOS, the build step that uploads debug symbols prints an error when the upload fails, but does not itself exit with a failure. The step for source maps does.
- Both apps have the same app id, so the new one installs over the old one and finds its files. On both systems the SDK keeps waiting reports and replays in a folder named after the DSN, so those of the old app are not picked up. **iOS crash records are the exception**: their folder does not depend on the DSN, so an unsent crash of the old app would be read by the new one.
- No public hook lets the app rebuild the envelope of a native crash. `beforeSend` sees the event in it, not the headers around it.

## Desired State

An unhandled JavaScript error, an unhandled rejection, an `ErrorBoundary` error and a native crash on iOS or Android each reach `ansari-app`, with a stack trace that names our code, under the same promise as the web: the type of failure, when, where in the app and its code, and versions. Never a message, a conversation, a name, an email, a token, an address or a location.

Without a DSN nothing is started or sent, a native build uploads nothing, and the app runs as today. The EAS update job is the one exception (*When values are missing or wrong*).

### What is reported

| Failure | Caught by | Sent |
|---|---|---|
| Unhandled JavaScript error | JavaScript | Android: at once. iOS: at the next launch, because the app is closing |
| Unhandled promise rejection | JavaScript | at once |
| `ErrorBoundary` error | JavaScript | at once |
| iOS: Mach exception, signal, `NSException`, C++ exception | sentry-cocoa's crash handler | at the next launch |
| Android: uncaught Java or Kotlin exception | sentry-android | at once if the process lives long enough, else at the next launch |
| Android: C or C++ signal | sentry-native | at the next launch |

**Once each.** In a release build, React Native turns a fatal JavaScript error into a native crash. That crash carries the JavaScript message: in the exception's **name** on iOS, in its reason on Android. The SDK drops this second report on both systems, and the criteria check that, after a relaunch too. The scrub must also hold without that: if the SDK ever let the report through, the fixed list turns the name into `Error` and the reason is never sent (P4).

**Known gap (measured in the last phase).** An unhandled C++ exception on iOS arrives with its name and the other threads, but without the thread that threw, so it does not say where it happened. The SDK has an option that adds it, by hooking every C++ throw. It is experimental, a React Native app throws C++ exceptions in normal running, and the SDK itself warns about symbol names. It stays off.

**Smaller limits, measured too.** On Android a crash in C or C++ carries the crashed thread only, without the app context and the running update. If Android ends the app between the sending of a crash and the deleting of its file, the same report is sent again at the next launch under the same event id. The two launches that trip the guard each lose nothing that was recorded: a later build sends it.

**Off, in the native options as well as the JavaScript ones:** tracing, profiling, session replay, the feedback widget, screenshots, view hierarchy, logs, metrics, failed-request capture, app-hang, ANR, watchdog and MetricKit reports, Android tombstones and exit-reason reports, breadcrumbs of every kind, network tracking, swizzling that serves only these, client reports, default personal data, and release-health sessions. A switch the SDK turns on by default is turned off by name.

### What a native crash holds, field by field

The native crash handler records more than we send. The raw record stays in the app's private storage until the next launch, when it is scrubbed, sent and deleted. If the app is never opened again, it is never sent. It must be out of reach of other apps and out of the device's backup on both systems (P13).

**A crash of the old app is not ours to send.** The native scrub drops a crash whose app version is below 4.0.0, the new app's first. At the first start of the new app, the old app's Sentry folders are deleted: they hold screen recordings of conversations. Nothing else is.

| Collected on the phone | Sent |
|---|---|
| Exception name, signal or Mach name | Only a name on the fixed list, else `Error` and the marker below |
| Exception reason, abort message, Swift or C++ error text | **No** |
| JavaScript only: the error's code, on its narrow shape (`INVALID_TOKEN`, an HTTP status, `React #418`) | Yes, as the exception's `value`. A native crash has no `value` |
| Exception code and subcode, fault address, registers, stack memory | **No** |
| Signal number; how it was caught (`type`, `handled`) | Yes |
| Id of the thread the exception was on | Yes |
| All threads: id; crashed, current and main flags; frames | Yes. Not only the crashed one: the main thread's frames show what the app was doing |
| Thread and queue names | **No**: free text |
| Frame: function, file, line, column, module, in-app flag, platform, package, instruction, symbol and image addresses | Yes; a path is cut to its last component |
| Frame: source lines, variables, registers | **No** |
| Android: the id of the mapping file (`uuid`) | Yes |
| Loaded libraries: type, debug id, code id, code and debug file, address, virtual address, size, architecture | Yes; a path is cut to its last component |
| Time, level, event id, `platform` (`javascript`, `cocoa`, `java`, `native`), `release`, `dist`, `environment`, SDK name and version | Yes |
| Tag `event.origin`: `ios`, `android` or `javascript` | Yes |
| Tag `name_withheld` (below) | Yes |
| Tag `native_start` = `skipped`, on a JavaScript event of a launch without native reporting | Yes |
| App id, version and build | Yes |
| Operating system name and version | Yes |
| Operating system build | iOS only. Android's name for it can hold the phone's model (seen in the last phase) |
| Device: processor architecture, and whether it is a simulator | Yes |
| **Device: model, maker, brand, family** | **No** (below) |
| App: a hash that identifies the app on this device, name, start time, in the foreground or not | **No** |
| Device: name, memory, storage, battery, screen, orientation, language, time zone, boot time, network state, rooted or jailbroken | **No** |
| Running update: id, channel, runtime version, as tags and in the `ota_updates` context | Yes; for a native crash only the context, and only if JavaScript had started |
| Installation id, user, IP address | **No** |
| Breadcrumbs, extra data, other tags and contexts, attachments | **No** |

A JavaScript event on a phone follows the same table and has no threads. "Address" in the table is a position in memory.

**Values inside the allowed fields are held to a shape too.** A file name must look like the name of a library or source file (letters, digits, spaces and `_ . + - !`, no `@`), and is left out otherwise; removing the folders alone would not be enough. A native function name comes from the symbols of the compiled code, not from anything the app handles while running. It is one line, and it is tested with planted text like every other field.

**A frame without a `platform` takes the event's.** The native SDKs leave it out on most frames, and today's shared scrub then treats the frame as JavaScript and drops its addresses. This is corrected in `scrub.ts`.

**Device model and maker are left out.** #468 allowed them. The privacy page promises "the version of … your device or browser", which names neither, and nothing here needs them: symbols match by debug id and architecture. They leave the shared allowlist too, so no platform can send them. If the owner later wants them, the page's words change first; because the native scrub is in the binary, that also needs a new build.

### The rules that do not change

The #468 rules hold as written: no message ever; a code only on its narrow shape; no path beyond its last component; an event is dropped if the scrub fails; at most one event a minute for the same failure and 20 per launch, for JavaScript events only. `route` stays web only.

**The message is cut off the stack before it is parsed.** Hermes puts it first, as Chrome does. The rule is the web's; the way the web applies it depends on how major 11 calls its parser, so on the phones it is built and tested afresh. Frames come only from an error's own stack, never from React's component stack.

### Names

- The fixed list gains the names the two native SDKs report for the failures above: on iOS the Mach and signal names, `C++ Exception`, the SDK's fallback names, and the system's `NSException` names; on Android the Java, Kotlin and Android runtime classes, and the signal names. An Android class name arrives without its package; the package goes in the exception's `module`, which is **not** sent.
- There is **one list**. The native scrubs hold a copy that is generated from it, or a test holds them equal.
- **New: a marker for a dropped name.** When a name was replaced by `Error`, the event carries the tag `name_withheld` with the text `true` (tags are text in the native SDKs). One tag for the event, whichever of its exceptions lost its name. It says that a name is missing and nothing about it, so the list can grow from evidence. It applies on all three platforms, since the scrub is shared: a deliberate addition to the web, agreed by the architect.
- For a cause, the code is taken only from an error with the same original name, so two unlisted names can no longer be mistaken for each other.

### Where the scrub runs

- **JavaScript:** the shared `scrub.ts` in `beforeSend`, after the SDK has added what it reads from native code, and then the shared gate in front of the native transport. Nothing the scrub did not produce crosses into native code. Neither file is copied or forked.
- **Native crashes:** the app starts the native SDK at launch, before JavaScript, with a native `beforeSend` that applies the table. JavaScript is told not to start it again, because that would replace these options.
- **The envelope of a native crash** cannot be rebuilt by us. It holds one `event` item. This is what the SDK does, not something we enforce, so a check of the received bytes holds a list of every header name that may appear, and **fails on any other**. It runs again on every SDK upgrade. A new name is added to the list only with the security architect's agreement. The list:

| Where | Names |
|---|---|
| JavaScript envelope (rebuilt by our gate) | `event_id`, `sent_at`, `sdk` with `name`, `version` and `settings.infer_ip` = `never`; item: `type`, `length`, `content_type` |
| JavaScript envelope, iOS only (agreed by the security architect, 2026-12-26) | in `sdk` also `packages`, `integrations` and `features`, each absent or an **empty** list: the iOS SDK adds them when it passes the envelope on |
| Native envelope | the same, and in `sdk` also `packages`, `integrations`, `features`: names and versions of the SDK's own parts |
| Native envelope, `trace` | `trace_id` (random), `public_key` and `org_id` (from the DSN), `release`, `environment`, `sample_rand`, `sampled` |

**The IP address and location of a native crash.** Any server sees the address that connects. The iOS SDK asks Sentry not to work out an address from it (`infer_ip` = `never`); the Android SDK sends no such request. So for a native crash the app alone cannot promise this. Not storing the address rests on the project's setting and on the SDK's default of not collecting personal data; not storing a location rests on the project's rule. Both are checked on stored events in P9.

### Two Sentry majors, kept apart

The web stays on `@sentry/browser` 11, the phones on `@sentry/react-native` 8, whose own dependencies are major 10. Both are installed, side by side.

- The web start file (`.web.ts`) and the phone start file are chosen by platform when the bundle is made, so each bundle holds one of them.
- `@sentry/browser` is named only in the web's client file, and `@sentry/react-native` only in the phones'. A test holds both.
- A check of the real exports holds that the web bundle has no `@sentry/react-native` and no major 10 core, and the iOS and Android bundles have no major 11 core.
- The shared code names no SDK and works on an event of either major. What the web sends does not change, except for the marker, the stricter pairing of a cause with its code, and the device fields that left the allowlist.

This replaces #468's rule that both use one version.

### Configuration

| Variable | Holds | Read by |
|---|---|---|
| `EXPO_PUBLIC_SENTRY_DSN_NATIVE` (**new**) | A DSN of `ansari-app` from a **second client key**, made for the phones. Public: it ships in the app | the phones' JavaScript and the generated native project |
| `EXPO_PUBLIC_ENVIRONMENT` | `development`, `staging` or `production` | the same, and the web as today |
| `SENTRY_AUTH_TOKEN` | The upload token. Secret | the upload steps on EAS only |

**Why a new name for the DSN.** Both apps read their variables from the same EAS environments. If `EXPO_PUBLIC_SENTRY_DSN` were set to `ansari-app`, the next build or update of the old app would report there, with its session replays. With a name of its own, the new app never reads the old one. The old app gets no further build or update (owner, 2026-12-25), so once the new name is in use the old one is **removed** from EAS, in all three environments: nothing needs it there, and left behind it could only send the old app's reports to the wrong project. Installed copies of the old app are not affected, since their DSN is built in; they go on reporting to it. The web keeps `EXPO_PUBLIC_SENTRY_DSN`; it is built elsewhere. A key of the phones' own means it can be switched off without silencing the web.

**`EXPO_PUBLIC_ENVIRONMENT` is shared** and must be one of the three exact words. The old app uses it as its Sentry label and to choose its sampling rate (a lower one for `production`), so a changed value would change those: setting `production` where it was not lowers its traces and replays from all to a fifth. This is the one value the two apps share. What it holds now is read first, and a different value is replaced only with the architect's agreement. The EAS environment `preview` holds `staging`.

The DSN and the environment are written into the native project when it is generated. No update changes them for native crashes, and both are part of the fingerprint, so an update reaches only builds made with the same two values.

`release` is the native SDK's default, `chat.ansari.app@<version>+<build>`, with the build number as `dist`, for JavaScript and native events alike.

### Source maps and debug symbols

All uploads run on EAS, never on GitHub's runners and never in the app:

| Artifact | Uploaded by | If the upload fails |
|---|---|---|
| iOS and Android source maps | the SDK's step in the native release build | the build fails |
| iOS debug symbols | the SDK's build phase in the release build | the build fails |
| Android: the mapping file that gives Java and Kotlin code its names back | a step in the release build | the build fails |
| Android symbols of the C and C++ libraries in the app | a step in the release build | the build fails |
| Source maps of an over-the-air update | the EAS update job, `upload_sentry_sourcemaps: true` | the job fails; the update is already published, and a re-run publishes and uploads again |

- Matching is by debug id, so the bundle in the app must carry one. Producing it must leave the web export as it is.
- **We change the SDK's iOS symbol step** so that a failed upload fails the build; as shipped, it does not.
- Uploads carry symbols and maps, never native source files or their paths' contents.
- `SENTRY_ALLOW_FAILURE` is set nowhere. Uploads run in release builds only; a development build uploads nothing.
- The organization and project slugs (`ansari-project-llc`, `ansari-app`) are committed. `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_URL` override them for self-hosters, as on the web.

**The upload token.** It exists only as a *secret* variable on EAS and is read from the environment by the upload tool. No config value, generated file, bundle or log line of ours holds it, and it does not start with `EXPO_PUBLIC_`, so Expo cannot inline it. EAS gives an environment's variables to the whole build job, so install scripts and build plugins on that machine could read it; EAS offers no narrower scope. That is why it is an organization token that can only upload, used for EAS and nothing else.

**Who can start a job that sees it.** An EAS build or update starts from the two GitHub workflows, by hand (`workflow_dispatch`), which needs write access to the repository; or from someone signed in to the EAS account. A pull request, from a fork or not, starts neither. A test holds that these workflows have no other trigger. Anyone who can push a branch and dispatch can run that branch's code with the token, as `RELEASE.md` already says of the Expo token.

### When values are missing or wrong

| Situation | Result |
|---|---|
| No `EXPO_PUBLIC_SENTRY_DSN_NATIVE` | Native start absent, JavaScript start does nothing, no upload in a native build. No other value is needed or checked. The SDK's native library is still in the binary, asleep |
| No DSN, EAS update | The job still tries to upload, and fails: without a DSN the config names no Sentry project. Whoever publishes updates sets the DSN and the token, or removes that line |
| DSN malformed; or, with a DSN, the environment missing or not one of the three | Native builds and the update job fail, naming the variable but not printing the DSN |
| DSN set, token missing | The release build fails at its upload; the update job fails at its upload |
| The native start could not be inserted | Generating the native project fails |
| Starting Sentry throws in JavaScript | Caught; the app runs without JavaScript reporting. Native reporting is unaffected |
| Offline, or Sentry unreachable | The report is stored in the app's private storage and tried again later, up to the SDK's own limit of stored reports |
| A crash while the native SDK starts, or before it | Not reported. After two starts of a build that did not finish, that build skips the native start, so the app opens. JavaScript errors are still reported, with a tag that says so |
| Two failures at once | Each is an event of its own. After a fatal JavaScript error, later fatal ones may be lost: the app is closing |
| Metro development server | JavaScript reporting is off, even with a DSN. A native crash of a development build made with a DSN is reported, under that build's environment |
| JavaScript from a later update in an older build | Only offered when the fingerprints match, so the native half is the one it was made with |

### Builds and over-the-air updates

- This adds a native module, so **both fingerprints change**. Builds of the new app made before it receive no update published after it, until a new build is installed. They keep working. The released 3.x app has a fingerprint of its own and is unaffected.
- So after the merge, a new build comes first in each channel, then updates. It must land before the first store build, which would otherwise be a build without crash reporting that no update can give it.
- A change to the native scrub or to the native options must change the fingerprint too. Otherwise an update made for the new rules would reach a binary with the old ones.
- Rollback of native reporting needs a build made without the DSN. An update cannot turn it off. Until one is out, disabling the phones' client key in Sentry stops the intake, and the web goes on reporting.

### What the owner does (a list for a task)

**Before the merge, reading only:**

1. On expo.dev, in each of the EAS environments `development`, `preview` and `production`, report which of these exist: `EXPO_PUBLIC_SENTRY_DSN`, `EXPO_PUBLIC_ENVIRONMENT` (and its value), `SENTRY_AUTH_TOKEN` (and in Sentry its kind: organization or personal, and what it may do; never the token itself).
2. Report who is a member of the EAS account, and with which role: they can use the token, and some roles can read or replace variables.
3. In Sentry, check that `ansari-app` has "Prevent Storing of IP Addresses" on, and the rule that removes the location Sentry adds (`$user.geo.**`). PR #552 brings the second, and the check of a stored event, into `RELEASE.md`.

**Before the first build after the merge:**

4. In Sentry, make a second client key in `ansari-app`, for the phones, and a **new** organization token, for EAS only.
5. In the EAS environments `development` and `preview`, set:
   - `EXPO_PUBLIC_SENTRY_DSN_NATIVE` = the DSN of the new key, plain text
   - `EXPO_PUBLIC_ENVIRONMENT` = `development`, and `staging` in `preview`, plain text
   - `SENTRY_AUTH_TOKEN` = the new token, visibility *secret*

   Where step 1 found a different environment or any token, the old app uses it: agree with the architect before replacing it.
6. Make no build before the rule that drops crashes of versions below 4.0.0 has been seen working at the collector (P14, before the merge). It is all that stands between an old app's crash record and the new project.
7. Make a `preview` build for both systems and do P9 on real phones.
8. When that build is proven, remove `EXPO_PUBLIC_SENTRY_DSN` from all three EAS environments. Not from the web service, which reads the same name on its own host.

**After P9 has passed, before the first build with the `production` or `production-internal` profile:**

9. The same three values in the EAS environment `production`, with `production` as the environment.
10. The stores' privacy declarations: "Crash Data" at Apple, "Crash logs" at Google, not linked to a person.

## Success Criteria

**(merge)** must hold before the PR merges. **(after)** needs the owner's values or a real phone; the review lists it as open.

- [ ] P1 (merge). In a release build on an iOS Simulator and on an Android emulator, against a local collector, an unhandled error, an unhandled rejection and an `ErrorBoundary` error each arrive exactly once, with the right `environment`, `release` and `dist`, and no second report of them after a relaunch.
- [ ] P2 (merge). In the same builds these arrive, each exactly once over the crash and the relaunch together: on iOS a signal or Mach exception and an `NSException`; on Android a Java or Kotlin exception and a C or C++ signal.
- [ ] P3 (merge). In the bytes the collector received for P1 and P2: none of the planted markers (the #468 list, planted in messages, exception reasons, names, codes, causes, thread names, tags, user and breadcrumbs); no path of more than one component, container id or Mac user name; no installation id; no device model, maker or name; and no field outside the table and the envelope description above. **For each crash kind of P2 on its own**, and for JavaScript on each system: with the scrub removed, the same search finds the markers in that kind's bytes, which shows that the scrub ran on it. The check fails on any envelope header name not on the list.
- [ ] P4 (merge). With the SDK's own dropping of the second report defeated, a fatal JavaScript error with a marker in its message arrives as a native crash without the marker, named `Error`, on both systems.
- [ ] P4b (merge). A name outside the list arrives as `Error` with `name_withheld`, from JavaScript and from native code; a listed one arrives as itself without the tag. The JavaScript and native lists are equal.
- [ ] P5 (merge). The JavaScript scrub and both native scrubs give the same answer for one shared set of cases. The cases hold only what a system can produce, and each says which scrubs it applies to (threads: native only). They include private text inside allowed fields. When a native scrub fails, the event is dropped. The native scrubs are compiled and run against the real SDK's own event types by a script that is run by hand, and nothing of it ships.
- [ ] P6 (merge). Generated iOS and Android projects contain the native start, the scrub and every switch in *What is reported* with a DSN, and neither them nor an upload without one. A malformed DSN, an unknown environment and a native start that cannot be inserted each fail. Generating twice gives the same project.
- [ ] P7 (merge). With no DSN, the release builds run on both systems and send nothing.
- [ ] P8 (merge). Uploads, against a local server: a release build on each system sends source maps and symbols whose debug ids match those in the events of P1 and P2; it fails when the server refuses and when there is no token. The app that was built contains neither the token nor a source map. `upload_sentry_sourcemaps: true` is in the update workflow, and nothing sets `SENTRY_ALLOW_FAILURE`.
- [ ] P9 (after, before `production` gets its DSN). On real phones, from a `preview` build: a deliberate JavaScript error and each native crash kind of P2 arrive in `ansari-app` with readable stack traces; the stored events hold no IP address and no location (the check in `RELEASE.md`); and after an update is published, an error's stack trace is still readable.
- [ ] P10 (merge). The web: its bundle holds nothing of the phone SDK, `check-sentry-web.mjs` and the web image's tests pass. A byte-level test compares what the web sends before and after this work for the same failures: it changes only by the marker, the stricter pairing of a cause with its code, and the device fields that left the allowlist.
- [ ] P11 (merge). Both fingerprints change with this work, and change again when a native option, the native scrub, the DSN or the environment changes. A change to JavaScript alone leaves both as they are.
- [ ] P12 (merge). Every document that says the phones report nothing is corrected, and `RELEASE.md` has the owner's list, the build-before-update order and the check on a phone.
- [ ] P13 (merge). The folder that holds the raw crash record is named for each system, and shown to be in the app's private storage and outside iCloud and Android backup.
- [ ] P14 (merge). The new app installed over an old one that left waiting reports, a replay and an unsent crash, each with markers: none of them reaches the collector, on both systems.
- [ ] P15 (merge). No generated project of ours allows plain HTTP: no App Transport Security exception beyond what Expo's template has, and no Android cleartext permission.

## Constraints

- `scrub.ts`, `fields.ts`, `limits.ts` and `transport.ts` are shared. They are reused, not forked.
- PR #552 changes `fields.ts` and `scrub.ts`. This work takes `develop` in once it has merged, before touching either.
- The work stays in `apps/frontend`, with documents in `RELEASE.md`, `docs/` and `codev/`, and the lockfile. Nothing in `turbo.json` (which covers `EXPO_PUBLIC_*` and `SENTRY_AUTH_TOKEN`), `.github/`, the other apps or packages.
- **`app.config.ts` must change**, to add the native start and the upload steps; issue #529 works near it, so the architect is told before it is edited. `eas.json` is not expected to change.
- `@sentry/react-native` stays on Expo's version for the SDK.
- `tests/no-test-switch.test.ts` counts every environment read and allows no test trigger. The new reads, in `app.config.ts` and in the phones' configuration, are added to its list and count. Deliberate failures come from local builds or a branch that is never merged, never from shipped code.
- The Android emulator is shared: it is started only after asking.
- No production build and no published update as part of this work.
- No interface text, no binary file in a commit. The gates are the owner's. The security architect reviews what a report contains and how the build handles the token.
- **A release build reaches the local collector** over `127.0.0.1`, forwarded to this Mac for the emulator. Where the system refuses plain HTTP, the local test build alone gets an exception (P15 holds that none ships).
- **CI has no Mac and no Android build.** It runs the JavaScript cases, the equality of the lists, and the generation of both projects. Compiling and running the native code is done by the local scripts, so a compile error in it is seen there or in an EAS build, not in CI.
- Reach and limits: the native SDK is downloaded from GitHub and Maven when the app is built, so the build machine needs both. iOS and Android versions supported stay Expo SDK 58's.

## Assumptions

- PR #552 merges before this work is ready.
- Expo's update job uploads with the organization and project given by the config, and can read a *secret* variable. Its documentation says that secrets are for Build and Workflows jobs on its servers, and does not name the update job; the plan has the fallback. This is seen working only in P9.
- `RELEASE.md`'s location rule and stored-event check come with PR #552. If it does not merge, this work adds them.
- The privacy page's words need no change: the table sends less than they allow.

## Solution Approaches

### JavaScript errors

**1. The SDK's own `Sentry.init` with the features turned off.** The documented way. It turns on some thirty integrations; the scrub and gate would hold, but the SDK would still read what we never send, and each upgrade could add to it.

**2. The SDK's client with a short list of its integrations, chosen by name (recommended).** The way the web part works. What is not named does not run. The cost is that the integrations needed for readable frames and update ids must be named, which P1 and P8 show.

**3. Our own sender, without the SDK in JavaScript.** Fewer parts, but storing reports while offline and before the app closes is exactly what the SDK's native bridge gives.

### Native crashes

**1. Scrub on the phone, in the native `beforeSend` (recommended).** Nothing unscrubbed leaves. The cost is a config plugin with a Swift and a Kotlin scrub, over an entry point the SDK marks experimental.

**2. A rule in Sentry that deletes fields on arrival.** No native code, but the content has left the phone, and a rule that deletes misses what it does not know.

**3. Let JavaScript start the native SDK.** Simplest, and supported, but native options given from JavaScript cannot carry a `beforeSend`, and a crash before JavaScript starts is missed.

### Telling the two apps apart

**1. A DSN name of its own (recommended).** The new app never reads the old app's DSN, which is removed once the new one is in use. The environment's name stays shared, and is changed only after reading it.
**2. Commit the DSN.** It is public, but self-hosted builds would then report to us.
**3. Set the shared name and accept old-app reports in `ansari-app`.** The old app sends session replays, so this mixes in just what the new project was made to be free of.

### The two majors

**1. Keep both (recommended, and decided by the architect).** **2. Move the web back to 10:** undoes an owner's decision. **3. Move the phones to 11:** no such release of the phone SDK exists.

## Open Questions

**Critical:** none.

**Important**

- What the shared EAS environments hold today (owner's step 1). It blocks setting values, not building this.
- Leaving out the device model and maker is this spec's choice. It needs no new privacy words; the opposite would.

**Nice to know**

- Whether to cut the Android C and C++ part, the largest single piece, if time presses. Lost: crashes inside Hermes and the animation and drawing libraries stay invisible. Kept for now.
- Whether app hangs and Android's "not responding" reports are wanted later.

## Test Scenarios

**Functional**

1. P1 and P2 on both systems; an error with causes, a thrown string, an error whose fields throw when read.
2. The same failure 100 times in a minute sends one event; 30 different ones send 20.
3. A failure while offline arrives once the network is back; a fatal error while offline arrives after a relaunch.
4. The new app installed over the old one (P14).
5. A native crash before JavaScript starts, and one after it, which shows that JavaScript did not replace the native options.
6. Each row of *When values are missing or wrong*.
7. Generating the native projects with and without a DSN, and twice.

**Privacy**

8. The marker search in the bytes received, with its control where the scrub is removed.
9. The shared cases on all three scrubs: an unknown field at every level, values just inside and just outside each shape, long paths, a wrong type in each field.
10. The built apps searched for the token, with a planted one shown to be found.

**Non-functional**

11. The size added to each app and the change in its start time are measured and recorded, for information: they block nothing.
12. All suites, the web export and CI pass with no Sentry variable set.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| JavaScript starts the native SDK again and removes its scrub | Medium | High | Automatic start off; scenario 5 crashes the app after JavaScript has started |
| The native scrubs drift from the JavaScript one | Medium | High | One set of cases for all three (P5), one list of names (P4b) |
| A new SDK version adds a field or a switch that is on by default | Medium | High | Allowlist, not deletions; pinned versions; byte checks on upgrade |
| Expo's template changes and the native start is not inserted | Medium | High | Generating the project fails; P6 |
| A failed symbol upload goes unnoticed | High | Medium | Found in the SDK's iOS script; P8 requires the build to fail |
| The phone SDK's build tools change the web's source maps | Medium | High | P10 runs the web's own checks again |
| Message text leaves as a function name, because the web's way of cutting it does not fit major 10 | Medium | High | Built afresh; P3 plants a message that looks like a frame |
| The old app's stored data reaches the new project | Medium | High | Folder per DSN; old crashes dropped by version; P14 |
| A fatal JavaScript error is reported twice | Medium | Low | P1, after a relaunch |
| The first update after the merge fails for lack of a token | Medium | Low | On the owner's list, before the first build |
| Real phones differ from the Simulator and emulator | Medium | Medium | P9, before `production` gets its DSN |

## References

- Issue #534 and its comments; #468 (spec, plan, review), #552, #528, #529, #267
- `codev/resources/arch.md`, "Error reporting (apps/frontend)"; `RELEASE.md`, "Native builds and updates" and the error reporting section
- Source of `@sentry/react-native` 8.28.1, sentry-cocoa 9.29.3 and sentry-android 8.57.0
- Expo: "Using Sentry"; pre-packaged jobs, `upload_sentry_sourcemaps`
