# Plan: Crash reporting on iOS and Android (apps/frontend)

**Specification**: [codev/specs/534-apps-frontend-crash-reporting-.md](../specs/534-apps-frontend-crash-reporting-.md)

## Executive Summary

JavaScript errors go through a phone reporter built like the web's, on the SDK's bare client with a named list of integrations, and through the same scrub and the same gate. Native crashes are scrubbed in Swift and Kotlin files that a config plugin of ours writes into the generated projects, where they start the native SDK before JavaScript. Both use one list of names and one set of test cases. Everything is one pull request in six phases.

### Measured before planning

In a throwaway copy of this branch with `@sentry/react-native` 8.28.1 and a prototype plugin:

| Question | Result |
|---|---|
| Do both majors install side by side? | Yes: core 10.75.2 under the phone SDK, 11.29.0 under the web's |
| Do release builds of both systems compile with our native files? | Yes |
| Does the documented iOS start (`RNSentrySDK.start`) work? | **No: it crashes the app at launch** without a `sentry.options.json`. `RNSentryStart` with our own `Options()` works |
| Does an iOS signal crash arrive after a relaunch, through our `beforeSend`? | Yes, once, one `event` item |
| What is in the native iOS envelope's header? | `event_id`, `sent_at`, `trace` (`trace_id`, `public_key`, `release`, `environment`), `sdk` (`name`, `version`, `settings.infer_ip` = `never`, `packages`, `integrations`, `features`) |
| What must the native scrub remove there? | Full paths with the container's id and the Mac's user name, `device_app_hash`, start time, locale, memory, model |
| Do failed uploads fail the build? | Yes for iOS source maps, Android source maps, Android mapping file and Android symbols. The iOS symbol step prints the error and does not exit with one |
| Is Android code renamed in release builds? | Yes, so the mapping file must be uploaded. The SDK's Gradle plugin does it, with symbols |
| Can debug ids go into native bundles only? | Yes: one serializer plugin that does nothing for the web. The web export succeeds with it |
| Where does the raw iOS record wait? | `Library/Caches/SentryCrash/Ansari/Reports`, in the app's container |

### Can the update job read a secret variable?

Asked by the security architect, because a note in another change says that secrets are not available to the update process.

- **What Expo documents.** The sentence is under the hand-typed `eas update --environment`: "The secret variables will not be available during the update process as they are not readable outside of Expo servers" ([usage](https://docs.expo.dev/eas/environment-variables/usage/)). Its reason is the laptop. Of jobs on its servers it says: "Secret type environment variables are intended to provide values to an Expo Build or Workflows job" ([overview](https://docs.expo.dev/eas/environment-variables/)). **No page names the update job**, and Expo's own Sentry examples use *sensitive* ([manage](https://docs.expo.dev/eas/environment-variables/manage/)), giving as the reason that the token "has to be accessible outside of Expo servers".
- **What the source shows.** Expo's public worker puts every variable that its server sends into the job's environment and does not look at visibility. What the server sends is not public.
- **So: probably yes, not proven.** I have no access to the EAS account, and a dry run would need one. The proof is a step of its own, right after the first `preview` build: **publish one update to the `preview` channel and read the job's log.** With `upload_sentry_sourcemaps: true` a token that cannot be read fails the job, so this cannot pass unseen. Run here, the SDK's upload tool says:
  - token not readable: `SENTRY_AUTH_TOKEN environment variable must be set.`
  - token read, upload refused: `sentry-cli exited with status 1`

  This assumes that Expo's job runs the SDK's own tool. If the words differ, the log is read for which of the two it was.
- **If it cannot:** nothing goes to `production`, and the token is **not** changed before the architect, the security architect and the owner have agreed. The way out is then *sensitive*. `RELEASE.md` says who can read it. The cost: people on the EAS account who may read variables can then read its value with the EAS CLI; it stays masked in job logs. The token can only upload. In `production` it is made one of Expo's *protected* variables, which narrow the readers to Release Managers, Admins and Owners ([protected resources](https://docs.expo.dev/eas/protected-resources)).
- The two notes do not conflict: addresses that go into the JavaScript should be plain text either way.

### Who can start a job that sees the token

| Trigger | Who | A pull request from a fork? |
|---|---|---|
| GitHub workflow *EAS Build* | someone with write access, by hand (`workflow_dispatch` only) | No |
| GitHub workflow *EAS Update* | the same | No |
| `eas workflow:run`, `eas build`, or the Expo website | a member of the EAS account whose role allows it (Developer and above make builds and updates) | No |
| An EAS workflow started by a push or a pull request | nobody: both files in `.eas/workflows/` have `workflow_dispatch` only | No |

A test holds the first, second and fourth rows. Whether the EAS account has other triggers (its GitHub app, schedules), who its members are, and the kind of any token already there can be seen only by the owner: steps 1 and 2 of the owner's list, before the merge.

**The token's scope.** One organization token for all three EAS environments is accepted by security, because it can only upload. The PR body states its scope. No build of this work uses the token that EAS holds until the architect says so; the checks here use a made-up one.

## Files other work is near

- **`app.config.ts`** (Phases 3 and 5): about fifteen lines, agreed by the architect. The sign-in values are not touched.
- **`.eas/workflows/update.yml`, `package.json`, `README.md`, `RELEASE.md`**: PR #564 (issue #529) changes them too. `develop` is taken in after it merges, and before Phase 5.
- **`lib/sentry/fields.ts` and `scrub.ts`**: PR #552. Phase 2 starts after it merges.
- `eas.json`, `turbo.json`, `.github/`, other apps and packages: no change.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phone_javascript", "title": "JavaScript errors on iOS and Android"},
    {"id": "shared_scrub", "title": "The shared scrub for native events: names, marker, frames, no device model"},
    {"id": "native_start", "title": "Native start: the config plugin, the switches, the old app's files"},
    {"id": "native_scrub", "title": "Native scrub in Swift and Kotlin, held equal to the JavaScript one"},
    {"id": "uploads", "title": "Source maps, symbols and the upload token"},
    {"id": "phone_proof", "title": "Proof on Simulator and emulator, and documents"}
  ]
}
```

## Phase Breakdown

The JavaScript part comes first because it touches neither `fields.ts` nor `scrub.ts`, which wait for PR #552. Nothing turns reporting on until the native start exists: without it, an event given to the native side goes nowhere.

`tests/no-test-switch.test.ts` counts every environment read exactly, so each phase that adds one updates it in the same commit.

### Phase 1: JavaScript errors on the phones

**Dependencies**: None

#### Objective

The three JavaScript failures reach the native bridge once each, scrubbed.

#### Files to Create / Modify

- `apps/frontend/package.json`, `pnpm-lock.yaml`: `@sentry/react-native` `~8.28.0`. `scripts` is not touched. Only Sentry entries may be new in the lockfile; changes to other packages' peers are undone
- `apps/frontend/lib/sentry/dsn.js` (new): the DSN and environment rules, moved out of `config.ts` without a path alias, so that `app.config.ts` can import them in Phase 3
- `apps/frontend/lib/sentry/config.ts`: `phoneConfig()`, from `EXPO_PUBLIC_SENTRY_DSN_NATIVE` and `EXPO_PUBLIC_ENVIRONMENT`. No release: it comes from the native build
- `apps/frontend/lib/sentry/phone-reporter.ts`: listens through `ErrorUtils.setGlobalHandler` and Hermes' promise rejection tracker, applies the limits, registers with `report.ts`. An error that is not fatal goes to the previous handler at once. After a fatal one it waits for the event to reach native code, two seconds at most, and then calls the previous handler in every case, which closes the app as today
- `apps/frontend/lib/sentry/phone-client.ts`: the only file that names `@sentry/react-native`. The SDK's `init` with `defaultIntegrations: false` and `autoInitializeNativeSdk: false`, not a bare client: the SDK does not export the stack parser that one needs. Every switch of the spec is off, and seven integrations are named: linked errors (the browser kind: it puts the thrown error last, which the scrub relies on; the native kind puts it first), native release, event origin, device context, Expo context (which also writes `ota_updates` to the native scope), rewrite frames, debug meta. `beforeSend` is the shared scrub in `native` mode; the transport is the native one behind the shared gate. The SDK is given a copy of the error and of its causes, with their frames and without their messages, so no message is parsed, whatever way a version calls its parser. When the native SDK was not started, the client sends with `fetch` instead
- `apps/frontend/lib/sentry/start.ts`: with a configuration, loads the client **at once**, with an inline `require`; there is no file to download, and the first seconds matter. Without one, the SDK's JavaScript is never evaluated
- `apps/frontend/metro.config.js`: the SDK's debug-id serializer plugin, for `ios` and `android` only
- Tests: `apps/frontend/lib/sentry/{phone-reporter,phone-client,config}.test.ts`; `tests/sentry-imports.test.ts` (one file per package; lazy on the web, inline `require` on the phones); `tests/bundle-providers.test.ts` (real exports with source maps: no `@sentry/react-native` and no core 10 in the web, no core 11 in the phones); `tests/no-test-switch.test.ts`

#### Deliverables

- [ ] The reporter and client, with tests that read the bytes given to `RNSentry.captureEnvelope`

#### Acceptance Criteria

- [ ] Each failure once, with mechanism, frames and time; markers absent, and present with the scrub replaced; an attachment, a session and an unknown header are not passed on
- [ ] 100 repeats in a minute give one event; 30 different failures give 20
- [ ] A failure while starting, a missing native module, and a native side that was never started leave the app running and cause no failure of their own
- [ ] P10: `check-web-bundle.mjs`, `check-sentry-web.mjs` and `tests/web-image.test.ts` pass
- [ ] The iOS and Android bundles carry the debug id of their map
- [ ] The added time of the `frontend` job in CI is measured

#### Test Plan

Vitest with the native module replaced at the bridge; the SDK itself is real. A message whose second line looks like a frame.

### Phase 2: The shared scrub

**Dependencies**: Phase 1; **PR #552 merged** and `develop` taken in

#### Objective

The one allowlist fits native events, and the web changes only where the spec says.

#### Files to Create / Modify

- `apps/frontend/lib/sentry/names.json` (new): the fixed list, moved out of `fields.ts` and grouped by origin, so that the config plugin can read it too. Gains the iOS and Android names, each group with its source in the SDKs
- `apps/frontend/lib/sentry/fields.ts`: reads that file
- `apps/frontend/lib/sentry/scrub.ts`:
  - tag `name_withheld` = `'true'` when any exception lost its name; tag `native_start`, with the one value `skipped`, on the phones only
  - a frame without a `platform` takes the event's
  - a cause gets a code only from an error with the same original name; thrown objects without a name keep today's result
  - device model, manufacturer, brand and family removed; `archs`, Android's list of architectures, added beside `arch`
  - **an image's `uuid`**, for Android only, which is how it names its mapping file; without it no Kotlin or Java name can be read back. A case shows that a `uuid` anywhere else is still dropped
  - `route` on the web only, by the allowlist itself; `event.origin` one of `ios`, `android`, `javascript`
  - the shape of a native file name
- `apps/frontend/tests/fixtures/scrub-cases.json` (new): input, expected output and which scrubs it applies to (`web`, `phone-js`, `ios`, `android`)
- `apps/frontend/lib/sentry/phone-client.ts`: the copy of an error keeps its own name, which the pairing of a cause needs; the scrub decides whether it is sent
- `apps/frontend/tests/fixtures/web-sent.json` (new): the bytes that `develop` sent for a fixed set of failures
- `apps/frontend/lib/sentry/{fields,scrub,web-reporter,phone-client}.test.ts`
- `apps/frontend/scripts/check-sentry-web.mjs`: allows the new tag

#### Deliverables

- [ ] The changes above, with tests, and the byte-level comparison of what the web sends

#### Acceptance Criteria

- [ ] P4b and P5 for the JavaScript scrub
- [ ] P10, the sent bytes: `web-reporter.test.ts` holds the bytes recorded from `develop` for a fixed set of failures. The new bytes equal them, except for a listed difference per case
- [ ] `check-sentry-web.mjs` passes

#### Test Plan

Vitest over the shared cases: an unknown field at every level, private text inside each allowed field, values just inside and outside each shape. Each rule removed makes a named case fail.

### Phase 3: Native start

**Dependencies**: Phase 2

#### Objective

The native SDK starts before JavaScript, with every switch set, exactly once, and cannot keep the app from opening. Until Phase 4 its `beforeSend` drops every event.

#### Files to Create / Modify

- `apps/frontend/plugins/crash-reporting/CrashReporting.swift`, `CrashReporting.kt`: the start and every switch by name. On iOS `Options()`, `RNSentryStart`'s defaults, our options, its final step, then start. On Android `RNSentrySDK.init(context) { … }`
- `apps/frontend/plugins/with-crash-reporting.js`: writes the native files with the DSN and environment; adds the Swift files to the Xcode project; inserts one line in the app delegate, before React Native is created, and one in `MainApplication`, after `super.onCreate()`. Each anchor must be found exactly once, or it throws. Running it twice changes nothing
- `apps/frontend/plugins/crash-reporting/config.js`, called by `app.config.ts`: with a DSN, checks it and the environment with `dsn.js`, and adds our plugin and the SDK's. A file of its own, because a test in `apps/api` holds `app.config.ts` to the four sign-in names. The plugin's properties hold the DSN, the environment and a hash of the native files and the name list, so that a change to any of them changes the fingerprint. The sign-in values are not touched
- `apps/frontend/app.config.test.ts`: every prebuild helper copies `plugins/`, `dsn.js` and `names.json` too, and blanks the two variables, so that a developer's own values cannot reach a test
- `apps/frontend/tests/no-test-switch.test.ts`: the new reads, and `plugins/` among the shipped files

**A start that fails**

| | What can go wrong | What holds it |
|---|---|---|
| iOS, the prototype's crash | The SDK gave back no options object, and writing the DSN into it was a bad memory access. Swift cannot catch that kind | Not on the chosen path: we create the object ourselves, and it cannot be missing. The DSN is checked when the project is generated; one that the SDK cannot read is logged and turns reporting off |
| iOS, any other fault inside the SDK's start | A memory fault or an Objective-C exception: Swift can catch neither | The guard below |
| Android, an exception | Kotlin | `try`/`catch` of every `Throwable`; the app goes on without reporting |
| Android, a fault in the SDK's C code | Cannot be caught | The guard below |

**The guard.** Before the start, a counter for this build is written to disk; after a start that got to the end it is cleared. If two starts of the same build did not get to the end, later launches of that build skip the native start. So the worst case is two launches that fail, not an app that never opens. A new build tries again. The conditions of the architect and the security architect:

1. The deletion below comes first, outside the counted window, and runs on a launch that skips the start as well.
2. The counter is on disk before the start. Android: `commit()`. iOS: a small file written with `write(to:options: .atomic)`, not the preferences, whose writing happens in another process at a time of its choosing. When the call returns, the file is with the system's kernel, which keeps it whatever happens to our process. If it cannot be written, the start goes on. Phase 6 ends the process with a real fault in the window, not with a thrown exception.
3. On a launch that skipped the start, JavaScript errors are still reported. The native module says whether the SDK was started; if not, the client sends over the network itself, with the tag `native_start` = `skipped`. Lost on such a launch: native crashes, and a JavaScript error raised offline or as the app closes, since nothing stores it.
4. The window holds the SDK's start and nothing else. Its length is measured on the emulator and the Simulator, and goes in the review.
5. The key is the native build number, never the update id. A test without a device holds it in both files.
6. A skipped launch starts the native SDK by no other door: `autoInitializeNativeSdk` is a constant `false` and does not depend on the state. Point 3 is what the source says; **a device run settles it.** If the event does not arrive, nothing of it may be on disk for a later launch, and the silent device is stated in the review and at the merge.
7. The tag is a constant. It is on the scrub's list of tags and in the shared cases, and no count, id or build detail goes with it.
8. The counter, and the flag of the deletion below, do not travel to another phone in a backup. Android: files in `noBackupFilesDir`. iOS: files in a folder of ours under Application Support that is marked as excluded from backup (not in Caches, which the system may empty: a lost flag would delete the new SDK's waiting records). The counter file holds the build number and a count, nothing else.
9. The new SDK's own waiting records on a phone that tripped the guard stay where they are. A later build that starts the SDK sends them. A finished envelope was scrubbed when it was made and does not pass that build's `beforeSend`; a raw crash record does. The PR body says so.

10. One way out per launch. Which one is decided once, when the client is made, by asking the native module; asking starts nothing. A normal launch never sends over the network itself. The request goes to the DSN's host only, over https, and needs no new transport exception (P15).

**The old app's files.** At the first start of the new app with reporting on, before the SDK starts, these folders are deleted, by exact path:

- iOS: `Library/Caches/io.sentry` and `Library/Caches/SentryCrash`
- Android: `sentry` in the app's cache folder

They hold the old app's waiting reports, screen recordings and crash records; both SDK versions were read for the paths. Nothing else in the cache is touched. The SDK's own `INSTALLATION` file, a random id outside those folders, stays; it is never sent. A flag in the app's preferences records that it was done, and is set only when it worked; otherwise the next launch tries again, and the start goes on.

#### Deliverables

- [ ] The plugin, the start, the guard and the deletion

#### Acceptance Criteria

- [ ] P6: with and without a DSN, twice, a malformed DSN (not printed), an unknown environment, a missing anchor
- [ ] **The generated projects hold exactly one native start, and it is ours.** The SDK's plugin inserts its own only when asked (`useNativeInit`), and we do not ask; a planted second one fails the check
- [ ] P11: the fingerprint of both systems changes with the DSN, the environment, a native option and a native file, and does not change with a JavaScript file. Computed in clean copies
- [ ] P15: no cleartext permission, no network security file, and no transport exception beyond the template's
- [ ] Both generated projects compile in release

#### Test Plan

Prebuild tests run in CI (`--no-install`). The guard and the deletion are run on devices in Phase 6.

### Phase 4: Native scrub

**Dependencies**: Phase 3

#### Objective

A native event leaves with the fields of the spec's table and no others, and this stays so.

#### Files to Create / Modify

- `apps/frontend/plugins/crash-reporting/EventScrub.swift`, `EventScrub.kt`: build a **new** event and copy allowed fields into it, so a field nobody named cannot pass. Any failure returns nothing, and the event is dropped. A crash whose app version (`contexts.app.app_version`) **or** release is below 4.0.0 or unreadable is dropped, and one with neither. Both are asked, not the first one found: each SDK fills in what a waiting record lacks from the app that is running, so one of the two alone can be the new app's
- `apps/frontend/plugins/with-crash-reporting.js`: writes them, with the name list from `names.json`
- `apps/frontend/scripts/check-native-scrub.mjs` and small runners beside it: runs the shared cases through the SDK's own event types. The Swift one is compiled for this Mac with the macOS part of the library that the pod downloads; the Kotlin one in a small project outside the repository, with the SDK's plain Java library, which holds the event types. No device and no Android build is needed. Each value of a case must be seen in the SDK's event before the scrub, so that nothing passes because it was never there
- `apps/frontend/plugins/crash-reporting/checked.json`: **written only by that script, when all three scrubs agreed.** The hashes of the four native files, `names.json` and `scrub-cases.json`, and the version of the SDK
- `apps/frontend/tests/native-scrub-checked.test.ts`: runs in CI and fails when a hash or the installed SDK version differs from the record, naming the script to run

#### Deliverables

- [ ] The two scrubs, the comparison, and the record that CI holds

#### Acceptance Criteria

- [ ] P5: the three scrubs agree on every case that applies to them; a scrub that throws drops the event
- [ ] P4b: the generated Swift and Kotlin lists equal `names.json`
- [ ] The CI test fails on a one-character change in each of the six files, and on another SDK version. The script writes no record when a case fails

#### Test Plan

`check-native-scrub.mjs` by hand on a Mac; its output goes in the review. Planted differences between the scrubs are found.

### Phase 5: Uploads and the token

**Dependencies**: Phase 4; **PR #564 merged** and taken in

#### Objective

Every release build and update sends what makes its reports readable, or fails.

#### Files to Create / Modify

- `apps/frontend/app.config.ts`: the SDK's Expo plugin with the organization and the project (`SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_URL` override them for self-hosters) and its Gradle plugin on: mapping file and native symbols, no native sources, no tracing instrumentation
- `apps/frontend/plugins/with-crash-reporting.js`: the iOS symbol step is wrapped so that a failed upload ends with a failure. The step must be found exactly once, so our plugin's change runs after the SDK's; a test holds the order
- `apps/frontend/.eas/workflows/update.yml`: `upload_sentry_sourcemaps: true`, in place of the comment, as agreed in #468's plan
- `apps/frontend/tests/eas-token.test.ts` (new): the triggers table, `SENTRY_ALLOW_FAILURE` set nowhere, the token's name in no app file
- `apps/frontend/tests/no-test-switch.test.ts`: the new reads
- `apps/frontend/scripts/check-phone-uploads.mjs` (new), `apps/frontend/tests/fixtures/sentry-server.mjs`: extended for symbols and mapping files. The web's `check-upload-token.mjs` is not involved: on the phones the upload steps themselves fail without a token

#### Deliverables

- [ ] Uploads on both systems, and the checks

#### Acceptance Criteria

- [ ] P8, accepted: one full release build per system against a server that accepts; it receives all the artifacts. Phase 6 compares their debug ids and the mapping file's id with those **in the events received**
- [ ] P8, refused and without a token: each of the four native upload steps is run on its own and exits with a failure, and one full build per system fails. The iOS symbol step is among them on its own. The fifth, the update's, is run with the SDK's tool on an exported update
- [ ] A development build with a DSN uploads nothing and needs no token
- [ ] The app and the generated projects hold neither the token nor a source map; the same search finds a planted token and a planted map
- [ ] Without a DSN, a release build succeeds with no token and no request to the server

#### Test Plan

`sentry-cli` ignores a configured address when the token comes from the environment, so the checks set `SENTRY_URL` as well; the token is a made-up one. Builds are incremental, and the two systems run side by side.

### Phase 6: Proof and documents

**Dependencies**: Phase 5. **The Android emulator: the architect is asked first**, and `chat.ansari.app` is uninstalled before and after

#### Objective

Evidence from release builds on both systems, and correct documents.

#### Files to Create / Modify

- `apps/frontend/scripts/check-sentry-phone.mjs` (new): copies the app to a temporary folder, adds the deliberate failures and the markers **to the copy only**, builds a release, runs it, and reads the bytes at a local collector. Uses a Simulator it creates and deletes. Run by hand
- `apps/frontend/tests/fixtures/sentry-headers.json` (new): the header names that may appear, per system, with the SDK version they were recorded with; and, as rows of their own, those of the request that JavaScript sends itself on a skipped launch. The script fails on any other name. `tests/sentry-headers.test.ts` (new) runs in CI and fails when the installed version is not the recorded one
- `RELEASE.md` (the upgrade steps name both scripts), `docs/self-hosting.md`, `apps/frontend/README.md`, `.env.local.example`
- `codev/resources/arch.md` (*Error reporting (apps/frontend)*), `lessons-learned.md`

#### Deliverables

The security architect's points, each as a step:

| Point | Step and proof |
|---|---|
| The scrub runs on every crash kind | Each kind is run twice, with the scrub and with it removed: iOS signal, Mach exception, `NSException` and C++ exception; Android Kotlin exception and C or C++ signal. Markers are in the native scope for every kind (tags, user, extra data, breadcrumbs, with breadcrumbs turned on in the control only), and in the exception's name and reason where the kind has them. Without the scrub the search must find them **in that kind's bytes**; with it, none |
| A fatal JavaScript error as a native crash | In the copy the SDK's drop is defeated: on iOS its final step is not called, on Android its list of ignored exceptions is emptied. A marker in the error's message; the report must arrive as `Error`, with `name_withheld` and without the marker |
| JavaScript events on the way out | Read in the source of both SDKs: an envelope from JavaScript goes out **as given**. It does not pass the native `beforeSend`, and the native side adds no field to the event; it could add a session item, and sessions are off. Shown at the collector on both systems: the event received equals the one given to the bridge, and P3 is read there too |
| The raw record on the phone | iOS: `Library/Caches/SentryCrash/…` and `Library/Caches/io.sentry/…`; Caches is outside iCloud and computer backups. Android: `sentry/…` in the app's cache folder, sentry-native's files included; Auto Backup leaves the cache folder out. Shown by listing the files after each crash kind before the relaunch, their owner and permissions, the generated backup rules, and on Android a backup made with `bmgr` and its local transport, and listed. After the relaunch the record is gone |
| The token | The triggers table above and its test; the owner's steps 1 and 2 before the merge |

**The upgrade over the old app (P14).** The old app is built from a copy of `legacy/frontend-app` outside the repository, with an address of the collector as its DSN. If it no longer builds here, a stand-in with the same app id, version 3.5.0 and the old Sentry version (sentry-cocoa 8.58.0, sentry-android 8.31.0) is used, and the review says so. The old and the new DSN differ and lead to the same collector. The leftovers are shown to exist before the upgrade, and a fresh event of the new app arrives after it.

| Leftover | First, on both systems | If that did not run | Control: it does arrive when |
|---|---|---|---|
| Waiting reports: finished envelopes, which a `beforeSend` never sees | deleted | the folder is named after the old DSN, and the new SDK does not look there | not deleted, and the old DSN is the new one |
| The replay: the same | deleted | the same | the same, with replay on in the new app |
| The unsent iOS crash: its folder does not depend on the DSN | deleted | the version rule, seen working here **before the first build on EAS** | not deleted, and the rule removed |
| The unsent Android crash | deleted | the folder is named after the DSN, then the version rule | not deleted, the same DSN, and the rule removed |

With the deletion turned off, none arrives. With it on, the named folders are gone, and files planted beside them in the cache are all still there.

- [ ] The change in app size and start time, for information, the deletion included

#### Acceptance Criteria

- [ ] P1, P2, P3, P4, P7, P13 and P14 on both systems
- [ ] P8: the debug ids and the mapping file's id in the received events match the uploaded artifacts, native symbols included
- [ ] A crash after JavaScript has started carries `ota_updates`; one before does not
- [ ] The guard: a start ended twice by a real fault (a bad memory access) is skipped at the third launch, the app opens, the old folders are gone, and a JavaScript error arrives with `native_start` = `skipped`. No native start happened on that launch, and nothing is on disk for a later one. The bytes show the JavaScript scrub's work, one `event` item and no client report or session, and the right release, `dist` and debug id. On a normal launch no request leaves from JavaScript. The length of the window is recorded
- [ ] The other direction: one failed start, then one that succeeds, clears the counter, and a later single failure does not skip
- [ ] A raw crash record left by a build that tripped is sent, scrubbed, by a later build; with the scrub removed the markers are found. The same for the version rule: a record of a build below 4.0.0 is dropped, and arrives with the rule removed
- [ ] Neither the counter nor the flag is in the `bmgr` backup; on iOS the folder carries the exclusion mark On Android a start that throws leaves the app running
- [ ] Also run: offline and back, a crash before JavaScript starts and one after, and the app starting with a DSN, which is the case that crashed in the prototype
- [ ] P12: a search of the living documents (`RELEASE.md`, `docs/`, `apps/frontend/`, `codev/resources/`) finds no old statement. Specs, plans, reviews and threads of past work are records and stay
- [ ] The owner's list in `RELEASE.md` has the removal of the old DSN name from all three EAS environments, after the first new build is proven, and no build before the version rule was seen working at the collector
- [ ] P9 is written as steps in `RELEASE.md`, the first `preview` update and its two messages among them, and stated as open in the review
- [ ] The PR body says what the upload token may do, and that one token serves all three environments
- [ ] The PR body says what a skipped launch loses (native crashes; a JavaScript error raised offline or as the app closes), what its events lack, if anything, and what becomes of waiting records

#### Test Plan

The script prints a table of kinds against checks, with the number of bytes and markers seen, and fails when it saw nothing. A planted header name fails it; `user_id`, `replay_id` and `transaction`, which Android's trace header can hold, are not on the list. On Android the collector is reached with `adb reverse`, and the copy alone is allowed plain HTTP.

## Which test holds which criterion

| Criterion | Held by |
|---|---|
| P1, P2, P3, P4, P7, P13, P14 | `check-sentry-phone.mjs` (Phase 6) |
| P4b, P5 | `scrub.test.ts`, `app.config.test.ts`, `check-native-scrub.mjs`, `native-scrub-checked.test.ts` |
| P6, P11, P15 | `app.config.test.ts` |
| P8 | `check-phone-uploads.mjs`, `eas-token.test.ts`, `check-sentry-phone.mjs` |
| P9 | the owner's steps in `RELEASE.md`, after the merge |
| P10 | `web-reporter.test.ts`, `bundle-providers.test.ts`, `web-image.test.ts`, `check-web-bundle.mjs`, `check-sentry-web.mjs` |
| P12 | the search in Phase 6 |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The native start itself crashes the app for everyone | Medium | High | Seen in the prototype, and that cause is gone. **On iOS a fault inside the SDK's start cannot be caught**, and only a new build fixes it. The guard limits it to two launches; every check starts a release build with a DSN; `preview` on real phones comes before `production` |
| `RNSentryStart` is public but not documented, and changes | Medium | Medium | Pinned version; a change fails the compile or the check, not in silence |
| #552 merges late | Medium | High | It holds everything after Phase 1. The architect says when it lands |
| #564 merges late | Medium | Low | Only Phase 5 waits |
| The native scrub is edited later and never compared | Medium | High | The record that CI holds (Phase 4) |
| The old app no longer builds on this Mac | High | Medium | The stand-in, stated in the review |
| The upload checks need many release builds | High | Low | Refusals are run step by step, with one full build per system |
| Emulator and Simulator differ from phones | Medium | Medium | P9 |

## Documentation Updates

`RELEASE.md` (the owner's list, a build before any update, the check on a phone, switching the phones' key off, who can read the token, the two scripts at an SDK upgrade), `docs/self-hosting.md` (the new variable, the update job without a DSN), `apps/frontend/README.md`, `.env.local.example`, `arch.md`, `lessons-learned.md`.
