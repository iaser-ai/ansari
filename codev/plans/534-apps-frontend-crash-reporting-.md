# Plan: Crash reporting on iOS and Android (apps/frontend)

**Specification**: [codev/specs/534-apps-frontend-crash-reporting-.md](../specs/534-apps-frontend-crash-reporting-.md)

## Executive Summary

JavaScript errors go through a phone reporter built like the web's, on the SDK's bare client with a named list of integrations, and through the same scrub and the same gate. Native crashes are scrubbed in Swift and Kotlin files that a config plugin of ours writes into the generated projects, where they start the native SDK before JavaScript. Both use one list of names and one set of test cases. Everything is one pull request in five commits.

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
- **So: probably yes, not proven.** I have no access to the EAS account, and a dry run would need one. The proof is the first update to the `preview` channel (P9). With `upload_sentry_sourcemaps: true` a token that cannot be read fails the job, so this cannot pass unseen.
- **If it cannot:** the token becomes *sensitive*. The cost: people on the EAS account who may read variables can then read its value with the EAS CLI; it stays masked in job logs. The token can only upload. In `production`, Expo's *protected* variables narrow the readers to Release Managers, Admins and Owners ([protected resources](https://docs.expo.dev/eas/protected-resources)).
- The two notes do not conflict: addresses that go into the JavaScript should be plain text either way.

### Who can start a job that sees the token

| Trigger | Who | A pull request from a fork? |
|---|---|---|
| GitHub workflow *EAS Build* | someone with write access, by hand (`workflow_dispatch` only) | No |
| GitHub workflow *EAS Update* | the same | No |
| `eas workflow:run`, `eas build`, or the Expo website | a member of the EAS account whose role allows it (Developer and above make builds and updates) | No |
| An EAS workflow started by a push or a pull request | nobody: both files in `.eas/workflows/` have `workflow_dispatch` only | No |

A test holds the first, second and fourth rows. Whether the EAS account has other triggers (its GitHub app, schedules), who its members are, and the kind of any token already there can be seen only by the owner: steps 1 and 2 of the owner's list, before the merge.

## Files other work is near

- **`app.config.ts`** (Phase 3): about fifteen lines. The architect is told before the edit.
- **`.eas/workflows/update.yml`, `package.json`, `README.md`, `RELEASE.md`**: PR #564 (issue #529) changes them too. `develop` is taken in after it merges, and before Phase 4.
- **`lib/sentry/fields.ts` and `scrub.ts`**: PR #552. Phase 1 starts after it merges.
- `eas.json`, `turbo.json`, `.github/`, other apps and packages: no change.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "shared_scrub", "title": "The shared scrub for phones: names, marker, frames, no device model"},
    {"id": "phone_javascript", "title": "JavaScript errors on iOS and Android"},
    {"id": "native_crashes", "title": "Native start and scrub in Swift and Kotlin"},
    {"id": "uploads", "title": "Source maps, symbols and the upload token"},
    {"id": "phone_proof", "title": "Proof on Simulator and emulator, and documents"}
  ]
}
```

## Phase Breakdown

### Phase 1: The shared scrub

**Dependencies**: PR #552 merged and `develop` taken in

#### Objective

The one allowlist fits native events, and the web changes only where the spec says.

#### Files to Create / Modify

- `apps/frontend/lib/sentry/names.json` (new): the fixed list, moved out of `fields.ts` and grouped by origin, so that the config plugin can read it too. Gains the iOS and Android names, each group with its source in the SDKs
- `apps/frontend/lib/sentry/fields.ts`: reads that file
- `apps/frontend/lib/sentry/scrub.ts`: tag `name_withheld` = `'true'` when any exception lost its name; a frame without a `platform` takes the event's; a cause gets a code only from an error with the same original name; device model, manufacturer, brand and family removed; the shape of a native file name
- `apps/frontend/tests/fixtures/scrub-cases.json` (new): input, expected output and which scrubs it applies to (`web`, `phone-js`, `ios`, `android`)
- `apps/frontend/lib/sentry/{fields,scrub}.test.ts`, `web-reporter.test.ts`
- `apps/frontend/scripts/check-sentry-web.mjs`: allows the new tag

#### Deliverables

- [ ] The changes above, with tests
- [ ] The byte-level comparison of the web, before and after

#### Acceptance Criteria

- [ ] P4b and P5 for the JavaScript scrub
- [ ] P10, the sent bytes: `web-reporter.test.ts` holds the bytes recorded from `develop` for a fixed set of failures. The new bytes equal them, except for a listed difference per case
- [ ] `check-sentry-web.mjs` passes

#### Test Plan

Vitest over the shared cases: an unknown field at every level, private text inside each allowed field, values just inside and outside each shape. Mutations: each rule removed makes a named case fail.

### Phase 2: JavaScript errors on the phones

**Dependencies**: Phase 1

#### Objective

The three JavaScript failures reach the native bridge once each, scrubbed.

#### Files to Create / Modify

- `apps/frontend/package.json`, `pnpm-lock.yaml`: `@sentry/react-native` `~8.28.0`. `scripts` is not touched. The lockfile's diff is checked in this commit: only Sentry entries may be new, and changes to other packages' peers are undone
- `apps/frontend/lib/sentry/config.ts`: `phoneConfig()`, from `EXPO_PUBLIC_SENTRY_DSN_NATIVE` and `EXPO_PUBLIC_ENVIRONMENT`; no release, which comes from the native build
- `apps/frontend/lib/sentry/phone-reporter.ts`: listens through `ErrorUtils.setGlobalHandler` and Hermes' promise rejection tracker, applies the limits, registers with `report.ts`. After a fatal error it waits for the event to reach native code, two seconds at most, then calls the previous handler, which closes the app as today. In a development bundle or without a DSN it installs nothing
- `apps/frontend/lib/sentry/phone-client.ts`: the only file that names `@sentry/react-native`. A `ReactNativeClient` with `autoInitializeNativeSdk: false`, every switch of the spec off, and seven integrations by name: linked errors (the browser kind: it puts the thrown error last, which the scrub relies on; the native kind puts it first), native release, event origin, device context, Expo context, rewrite frames, debug meta. `beforeSend` is the shared scrub in `native` mode; the transport is the native one behind the shared gate. The message is cut off the stack before parsing, as on the web: both majors call the parser with the same arguments, which a test holds
- `apps/frontend/lib/sentry/start.ts`: starts it
- `apps/frontend/metro.config.js`: the SDK's debug-id serializer plugin, for `ios` and `android` only
- `apps/frontend/lib/sentry/{phone-reporter,phone-client,config}.test.ts`
- `apps/frontend/tests/sentry-imports.test.ts`: one file per package, and neither names the other
- `apps/frontend/tests/bundle-providers.test.ts`: the real web, iOS and Android exports, by their source maps: no `@sentry/react-native` and no core 10 in the web, no core 11 in the phones
- `apps/frontend/tests/no-test-switch.test.ts`: the new reads, list and count

#### Deliverables

- [ ] The reporter and client, with tests that read the bytes given to `RNSentry.captureEnvelope`
- [ ] The web export is the same with and without the Metro change

#### Acceptance Criteria

- [ ] In unit tests: each failure once, with mechanism, frames and time; markers absent, and present with the scrub replaced; an attachment, a session and an unknown header are not passed on
- [ ] P10: the web's files are byte for byte those of the commit before, for one set of variables, apart from the entry's changed modules; `check-web-bundle.mjs` and `check-sentry-web.mjs` pass
- [ ] The iOS and Android bundles carry the debug id of their map

#### Test Plan

Vitest with `react-native` and the native module replaced at the bridge; the SDK itself is real. A message whose second line looks like a frame. A failure while starting leaves the app running.

### Phase 3: Native start and scrub

**Dependencies**: Phase 2

#### Objective

Native crashes are reported, from a start that JavaScript cannot replace, with only allowed fields.

#### Files to Create / Modify

- `apps/frontend/plugins/crash-reporting/CrashReporting.swift`, `CrashReporting.kt`: the start and every switch by name. On iOS `Options()`, `RNSentryStart`'s defaults, our options, its final step, then start. On Android `RNSentrySDK.init(context) { … }`
- `apps/frontend/plugins/crash-reporting/EventScrub.swift`, `EventScrub.kt`: build a **new** event and copy allowed fields into it, so a field nobody named cannot pass. Any failure returns nothing, and the event is dropped. A crash of an app version below 4.0.0 is dropped
- `apps/frontend/plugins/with-crash-reporting.js`: writes the four files with the DSN, environment and name list; adds the Swift files to the Xcode project; inserts one line in the app delegate, before React Native is created, and one in `MainApplication`, after `super.onCreate()`. Each anchor must be found exactly once, or it throws. Running it twice changes nothing
- `apps/frontend/app.config.ts`: with a DSN, checks it and the environment with the same rules as `config.ts`, and adds our plugin and the SDK's. The plugin's properties hold the DSN, the environment and a hash of the four files and the name list, so that a change to any of them changes the fingerprint
- `apps/frontend/app.config.test.ts`: prebuild tests, with the plugin files copied into its temporary project
- `apps/frontend/scripts/check-native-scrub.mjs` and small runners beside it: compile the Swift scrub with the SDK's macOS library and the Kotlin scrub with its Java library, and run the shared cases through the SDK's own event types. No device is needed

#### Deliverables

- [ ] The plugin, the native files and their checks

#### Acceptance Criteria

- [ ] P5: the three scrubs agree on every case that applies to them; a scrub that throws drops the event
- [ ] P4b: the generated Swift and Kotlin lists equal `names.json`
- [ ] P6: with and without a DSN, twice, a malformed DSN (not printed), an unknown environment, a missing anchor
- [ ] P11: the fingerprint of both systems changes with the DSN, the environment, a native option and a scrub file, and does not change with a JavaScript file. Computed in clean copies
- [ ] P15: no cleartext permission, no network security file, and no transport exception beyond the template's

#### Test Plan

Prebuild tests run in CI (`--no-install`). `check-native-scrub.mjs` runs by hand on a Mac; the review records its output.

### Phase 4: Uploads and the token

**Dependencies**: Phase 3; PR #564 merged and taken in

#### Objective

Every release build and update sends what makes its reports readable, or fails.

#### Files to Create / Modify

- `apps/frontend/app.config.ts`: the SDK's Expo plugin with the organization, the project and its Gradle plugin on (mapping file and native symbols; no native sources, no tracing instrumentation)
- `apps/frontend/plugins/with-crash-reporting.js`: the iOS symbol step is wrapped so that a failed upload ends with a failure
- `apps/frontend/.eas/workflows/update.yml`: `upload_sentry_sourcemaps: true`, in place of the comment, as agreed in #468's plan
- `apps/frontend/tests/eas-token.test.ts` (new): the triggers table, `SENTRY_ALLOW_FAILURE` set nowhere, the token's name in no app file
- `apps/frontend/scripts/check-phone-uploads.mjs` (new): release builds against a local server that accepts, one that refuses, and with no token
- `apps/frontend/tests/fixtures/sentry-server.mjs`: extended for symbols and mapping files, if needed

#### Deliverables

- [ ] Uploads on both systems, and the checks

#### Acceptance Criteria

- [ ] P8, **for each of the five uploads on its own**: refused, the build fails; accepted, the debug id matches the one in the app. For the iOS symbol step, the source-map step is made to succeed first, so that it is the one tested
- [ ] The app and the generated projects hold neither the token nor a source map; the same search finds a planted token and a planted map
- [ ] Without a DSN, a release build succeeds with no token and no network request to the server

#### Test Plan

`sentry-cli` ignores a configured address when the token comes from the environment, so the checks set `SENTRY_URL` as well; the token is a made-up one. Builds are incremental and the two systems run side by side.

### Phase 5: Proof and documents

**Dependencies**: Phase 4. **The Android emulator: the architect is asked first**, and `chat.ansari.app` is uninstalled before and after

#### Objective

Evidence from release builds on both systems, and correct documents.

#### Files to Create / Modify

- `apps/frontend/scripts/check-sentry-phone.mjs` (new): copies the app to a temporary folder, adds the deliberate failures and the markers **to the copy only**, builds a release, runs it, and reads the bytes at a local collector. Uses a Simulator it creates and deletes. Run by hand
- `RELEASE.md`, `docs/self-hosting.md`, `apps/frontend/README.md`, `.env.local.example`
- `codev/resources/arch.md` (*Error reporting (apps/frontend)*), `lessons-learned.md`, and any line that says the phones report nothing

#### Deliverables

- [ ] The security architect's five points, each as a step:

| Point | Step and proof |
|---|---|
| The scrub runs on every crash kind | Each kind is run twice, with the scrub and with it removed: iOS signal, Mach exception, `NSException` and C++ exception; Android Kotlin exception and C or C++ signal. Markers are in the exception's name and reason, and in tags, user, extra data, breadcrumbs and a thread's name of the native scope. Without the scrub the search must find them **in that kind's bytes**; with it, none |
| A fatal JavaScript error as a native crash | In the test copy the SDK's drop is defeated: on iOS its final step is not called, on Android its list of ignored exceptions is emptied. A marker in the error's message; the report must arrive as `Error`, with `name_withheld` and without the marker |
| The raw record on the phone | iOS: `Library/Caches/SentryCrash/…` and `Library/Caches/io.sentry/…`; Caches is outside iCloud and computer backups. Android: the app's cache folder, `sentry/…`, sentry-native's included; Auto Backup leaves the cache folder out. Shown by listing the files after each crash kind before the relaunch, by their owner and permissions, by the generated backup rules, and on Android by a backup made with the system's own tool and listed. After the relaunch the record is gone |
| The token | The triggers table above and its test; the owner's steps 1 and 2 before the merge |
| Header names | The check holds the spec's list and fails on any other name in the envelope header, item header or HTTP headers that the SDK sets. A test plants one. `user_id`, `replay_id` and `transaction`, which Android's trace header can hold, are not on the list |

- [ ] The upgrade over the old app (P14). The old app is built from a copy of `legacy/frontend-app` outside the repository, with a DSN of the collector and an unsent crash, waiting reports and a replay. If it no longer builds here, a stand-in with the same app id, version 3.5.0 and its Sentry version is used, and the review says so
- [ ] The change in app size and start time, for information

#### Acceptance Criteria

- [ ] P1, P2, P3, P4, P7, P13 and P14 on both systems
- [ ] Also run: offline and back, a crash before JavaScript starts and one after, 100 repeats, and the app starting with a DSN, which is the case that crashed in the prototype
- [ ] P12: a repository-wide search for the old statements finds none
- [ ] P9 is written as steps in `RELEASE.md`, and stated as open in the review

#### Test Plan

The script prints a table of kinds against checks, with the number of bytes and markers seen, and fails when it saw nothing. On Android the collector is reached with `adb reverse`, and the copy alone is allowed plain HTTP.

## Which test holds which criterion

| Criterion | Held by |
|---|---|
| P1, P2, P3, P4, P7, P13, P14 | `check-sentry-phone.mjs` (Phase 5) |
| P4b, P5 | `scrub.test.ts`, `app.config.test.ts`, `check-native-scrub.mjs` |
| P6, P11, P15 | `app.config.test.ts` |
| P8 | `check-phone-uploads.mjs`, `eas-token.test.ts` |
| P9 | the owner's steps in `RELEASE.md`, after the merge |
| P10 | `web-reporter.test.ts`, `bundle-providers.test.ts`, `check-web-bundle.mjs`, `check-sentry-web.mjs` |
| P12 | the search in Phase 5 |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The native start itself crashes the app for everyone | Medium | High | Seen in the prototype. Every check starts a release build with a DSN; `preview` on real phones comes before `production` |
| `RNSentryStart` is public but not documented, and changes | Medium | Medium | Pinned version; a change fails the compile or the check, not in silence |
| #552 or #564 merges late | Medium | Low | Phases 2 and 3 do not need #564. Without #552, Phase 1 waits, and the architect is told |
| The old app no longer builds on this Mac | High | Medium | The stand-in, stated in the review |
| The five kinds of upload double the time of release builds | Low | Low | Measured in Phase 4 |
| Emulator and Simulator differ from phones | Medium | Medium | P9 |

## Documentation Updates

`RELEASE.md` (the owner's list, a build before any update, the check on a phone, switching the phones' key off), `docs/self-hosting.md` (the new variable, the update job without a DSN), `apps/frontend/README.md`, `.env.local.example`, `arch.md`, `lessons-learned.md`.
