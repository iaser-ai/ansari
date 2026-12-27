# Plan: Crash reporting on iOS and Android (apps/frontend)

**Specification**: [codev/specs/534-apps-frontend-crash-reporting-.md](../specs/534-apps-frontend-crash-reporting-.md)

> **Written anew on 2026-12-26**, for Sentry's standard setup without native code of ours. The first plan (six phases, all built) is in the history of this file. Its results that still hold are used here; its phases are not these.

## Executive Summary

JavaScript starts Sentry's native part with everything optional turned off. Before that it deletes the old app's Sentry files. JavaScript reports keep the scrub and the gate they have. Native crashes are Sentry's own reports; rules in the Sentry project delete what must not be stored, and a script compares those rules with a list in this repository. Six phases, all in the open pull request #575.

**The first phase can stop the project.** The native code that it removes stays in the history, so going back is a revert. If the old app's files cannot be deleted from JavaScript before Sentry starts, over the real old app and on both systems, this version is not built and the owner is asked again.

## Before any step is built

| What | From whom | Which phase needs it |
|---|---|---|
| **Decided:** all device details are kept, language, time zone and permissions included, field by field in the specification | the owner | 1, as the specification asks; used in 4 and 6 |
| **Decided on 2026-12-27:** the summary of the specification is agreed | the owner | 1 |
| The words of the privacy page | the owner, through the architect | 6. The build may start without them (the architect, 2026-12-26); the pull request stays a draft until they are there |
| "Go" for the build | the architect | 1 |

## Measured before planning

| Question | Result |
|---|---|
| Does the standard setup send what the specification's appendix lists? | Yes, read from release builds on both systems |
| Which iOS switches can JavaScript set? | **All that we need, swizzling included.** The SDK's own parser was run on a Mac: each switch given as `false` was off, each given as `true` was on, `attachAllThreads` excepted, which stays off |
| Which Android switches can only the manifest set? | `enable-scope-persistence`, `send-modules`, `anr.enable`, `enable-root-check`, `memory-limiter.enable`, `breadcrumbs.user-interaction`, `traces.frames-tracking`. All seven exist by these names in the pinned version, and the SDK's start from JavaScript reads none of them |
| What can neither set? | The message, the installation id, the device's details, and on Android the request to leave out the IP address. No switch for them was found. This is what the project's rules are for |
| Can a file be deleted from JavaScript without waiting? | Yes: in `expo-file-system` 58.0.14 `delete`, `create` and `writeSync` are synchronous on both systems, and a folder is deleted with what is in it. Its cache folder is the system's own, on iOS `Library/Caches` itself |
| Do the deletion rules work on a real report? | Run with Sentry's published rule library (`sentry-relay` 0.8.45) on the eleven captured reports: the messages, the causes' messages, the ids, the extra data, the language, the time zone and the permissions are gone, and none of the planted text is left. **One rule in the specification was wrong and is corrected**: with `.**` alone the names of the extra data stay |

The last row is a run on this Mac, not Sentry's servers. It does not replace proof 6 of the specification.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "standard_start", "title": "The standard start, no native code, and the old app's files over the real old app"},
    {"id": "error_code_tag", "title": "The error's code in a tag, and JavaScript names only"},
    {"id": "build_uploads", "title": "Uploads for builds and updates"},
    {"id": "project_rules", "title": "The rules of the Sentry project, and the script that compares them"},
    {"id": "crash_proof", "title": "Every crash kind, every field and every switch, on both systems"},
    {"id": "true_documents", "title": "Documents and the privacy page"}
  ]
}
```

## What each phase proves

| Phase | What it proves | Criteria |
|---|---|---|
| 1 | Nothing of the old app reaches the new project, and Sentry starts only after the deletion. **If not, stop** | P9, P10, P7, P15 |
| 2 | An error's code survives the rule that deletes messages, nothing private gets into the tag, and phones report the device by an exact list | P13, P20 |
| 3 | A build or update either uploads what makes its reports readable, or fails | P11 |
| 4 | A rule that is missing, changed or added in the Sentry project is noticed | P14, half of P4 |
| 5 | What arrives from a phone, kind by kind, is what the specification lists and nothing else | P1 to P6, P8, P12, and the ids of P11 |
| 6 | Every document says what is true now | P16 |
| **Before the merge, the owner** | The rules are set in the real project, and the comparison script passes against it, since the merge publishes the privacy page that says so | P19 |
| After the merge, the owner | The rules work at Sentry itself, before any tester has a build; then real phones | P17, P18 |

## Phase Breakdown

Fixes made in the last review round are on a local branch and still apply where they do not concern native code. Each is brought in with the phase it belongs to, by hand, not by a merge.

### Phase 1: The standard start and the old app's files

**Dependencies**: the owner's and the architect's word (above)

#### Objective

JavaScript deletes the old app's Sentry folders, then starts the native SDK with every switch off that can be off. No Swift or Kotlin of ours is left. The real old app is upgraded on both systems.

#### Files to Create / Modify

Removed:

- `apps/frontend/plugins/crash-reporting/{CrashReporting,EventScrub}.{swift,kt}`, `checked.json`
- `apps/frontend/scripts/check-native-scrub.mjs`, `scripts/native-scrub/`, `tests/native-scrub-checked.test.ts`
- in `lib/sentry/phone-client.ts`: the question whether the native part was started, the sending over the network, and the tag `native_start`; the tag also in `scrub.ts` and the shared cases

Changed or new:

- `apps/frontend/lib/sentry/old-app-files.ts` (new): deletes `io.sentry` and `SentryCrash` (iOS) or `sentry` (Android) in the cache folder, by exact name, then writes the marker, a file in the documents folder. Returns whether the native part may start. A folder that is not there counts as deleted. Any failure, the marker's included, returns `false`
- `apps/frontend/lib/sentry/phone-client.ts`: one function that calls it and then `Sentry.init`, in that order and without waiting in between. When it returns `false`, `init` is not called at all on that launch and no listener is registered, so a fatal error closes the app at once, as without a DSN. `autoInitializeNativeSdk: true`, and every switch named, those that are off by default as well; the iOS ones that the SDK's types lack go in a small type of their own
- **An error before the native part is ready.** The SDK drops such an event without a word (`sendEnvelope` returns while the native part is not up). So `capture` itself waits for the SDK's `onReady`, not only the transport: the system's and the app's details are asked from the native part before that. If `onReady` says that the native part was not started, what waited is let go and `flush` returns at once
- `apps/frontend/lib/sentry/phone-reporter.ts`: that behaviour, and its comment on native code
- `apps/frontend/lib/sentry/config.ts`: the constant that turns reporting off, and no reporting on the update channel `development` or, since step 5, without a channel; `start.ts` gives it what `expo-updates` says
- `apps/frontend/plugins/with-crash-reporting.js`: writes the seven manifest entries and `auto-init` = `false`, each exactly once or the prebuild fails, and keeps the upload steps
- `apps/frontend/plugins/crash-reporting/config.js`: still checks the DSN and the environment, and fails the build on a wrong one. It no longer gives the plugin their values, only that there is a DSN, which is what keeps the DSN's value out of the fingerprint
- `apps/frontend/package.json`, `pnpm-lock.yaml`: `@sentry/react-native` pinned to 8.28.1, `expo-file-system` as a direct dependency in Expo's version
- `apps/frontend/tests/native-start.test.ts` becomes `phone-build.test.ts`: what the generated projects hold; the manifest entries, and no DSN in the manifest; P15: no Swift or Kotlin file beyond the template's, no `fatalError` or similar text built from data in those, no plain HTTP allowed; the fingerprint
- Tests: `lib/sentry/old-app-files.test.ts` (new), `lib/sentry/{phone-client,phone-reporter,config}.test.ts`, `tests/sentry-imports.test.ts`, `tests/no-test-switch.test.ts`
- `apps/frontend/scripts/check-sentry-phone.mjs` and `scripts/sentry-phone/`: the upgrade part, for the new start

#### Acceptance Criteria

- [ ] **P9, over the real 3.5.0 app**, built from `legacy/frontend-app` in a temporary copy, never a stand-in. The old app leaves a waiting report, a recording and an unsent crash. They are listed before the upgrade. After it none arrives, and a new report does
- [ ] P9, the controls, with the deletion off. (a) As in reality, with two DSNs: what arrives is written down with its release. The iOS crash is expected, here and in (b), since crash records are in a folder that no DSN names. It is the case that the deletion exists for, so **if it does not arrive, the reason is found and written down**. On Android nothing is expected, since the SDK looks only in the folder of its own DSN. (b) With the old app's DSN given to the new one in the test build: whether the leftovers can arrive at all. Where nothing arrives in either, the folders are shown to exist before, to survive with the deletion off, and to be gone with it on. **A leak is not a condition for going on**
- [ ] P9: a deletion that was cut off by the end of the process is finished at the next launch. A second launch deletes nothing, and the new app's own waiting report is still there and is sent
- [ ] P10: in every launch the deletion ended before the native start, read from the log of the test build. With a deletion that fails (planted), nothing of Sentry starts and no Sentry folder is made
- [ ] P10: a crash planted before the bundle loads leaves no record and no Sentry folder, on both systems
- [ ] The test that pins the options says by name that language, time zone and the app's permissions are kept in native crashes on purpose (the owner, 2026-12-27), so that no later reader takes them for a gap
- [ ] P7: a test pins the whole option object; an option added, removed or changed fails it. Another test holds that no code of ours names a scope, user, tag, extra or context call of the SDK
- [ ] The fingerprint of both systems changes with a manifest entry and with whether there is a DSN. It does not change with the constant that turns reporting off, nor with the DSN's value
- [ ] An error in the first moments, before the native part is ready, arrives once and with the system's and the app's details, on a device

#### If it fails

If P9 or P10 cannot be shown on either system: no further phase is started. The architect gets what was seen and the ways out: the deletion in native code, or this app without native crash reports. The choice is the owner's.

#### Test Plan

Unit tests with the file calls replaced: each step failing, each folder missing, order of calls. The upgrade by script, on an own Simulator and an own emulator. **The architect is asked before the emulator is started.** The temporary Android system image (2 GB) is deleted after this phase's and Phase 5's runs.

### Phase 2: The error's code in a tag

**Dependencies**: Phase 1 by order only. It is JavaScript alone

#### Objective

The rule that deletes messages at Sentry takes nothing that we need.

#### Files to Create / Modify

- `apps/frontend/lib/sentry/scrub.ts`: the tag `error_code`, on all platforms, in the narrow shape that the value has today; the thrown error's code, else that of the nearest cause that has one, by the same pairing of names. The exception's value is left out everywhere. **On phones only**, ten device fields pass: `model`, `manufacturer`, `brand`, `family` in the exact shape of the specification (plain ASCII, 1 to 40 characters), `memory_size`, `free_memory`, `storage_size`, `free_storage` as whole numbers, not negative, within the safe range. `locale` and `timezone`, each by the one anchored pattern of the specification. **What goes** is what only a native crash event needed: threads, native frames, and the platforms other than `javascript`. **What stays** is the difference between web and phone (`route` is for the web alone), and the images with their debug ids, which readable JavaScript stacks need
- `apps/frontend/lib/sentry/names.json`: the native groups are removed, the JavaScript names of the last review round added
- `apps/frontend/lib/sentry/fields.ts`: the message is looked for first when a stack is read; the comment on native scrubs goes
- `apps/frontend/lib/sentry/{fields,scrub}.test.ts`: the count of names and the native cases
- `apps/frontend/tests/fixtures/scrub-cases.json`: web and phone JavaScript only
- `apps/frontend/tests/fixtures/web-sent.json` and `lib/sentry/web-reporter.test.ts`: each difference from the bytes of `develop` is listed by case; **the recorded bytes are not recorded again**
- `apps/frontend/scripts/check-sentry-web.mjs`: allows the tag, and fails on an exception with a value

#### Acceptance Criteria

- [ ] P13: planted codes that are private (Apple's authorization code, a UUID, a short token) are in no event, on the web and the phones. Nothing is shortened to fit. An `error_code` that is already on an event is ignored: the tag comes from the errors alone
- [ ] P20, planted in each text field: an email, a path, a question with its question mark, a text of 41 characters. In each number field: text, a number as text, a negative one, one beyond the safe range. All are left out, none is cut
- [ ] P20, `locale` and `timezone`, each with a list that passes (`en_US`, `ar-EG`, `zh-Hans-CN`; `UTC`, `Asia/Riyadh`, `America/Argentina/Buenos_Aires`, `Etc/GMT+3`) and near-misses that are left out: a space, a colon, a dot, a letter that is not ASCII, 36 and 65 characters, an empty text, a number, an object; for the time zone also a third slash, two together, and one at the end
- [ ] P20, the source: the ten are read from the event's device context alone. With the SDK's device integration taken out, a report holds none of them. The same names planted in tags, extra data, other contexts and the hint do not arrive. That nothing of ours writes a context is held by P7
- [ ] P20: no other field passes (`id`, `name`, `model_id`, `permissions`, `battery_level`, `orientation`, `connection_type`, `boot_time`). Each real value seen on the two systems passes. A test holds that the web's scrub drops all ten, and the web's recorded bytes do not change by them
- [ ] The web's bytes change only by the marker, the stricter pairing, the device fields, and the code in the tag
- [ ] The web's checks pass: `check-web-bundle.mjs`, `check-sentry-web.mjs`, `bundle-providers.test.ts`, `web-image.test.ts`

#### Test Plan

The shared cases in Vitest. Each rule removed makes a named case fail. The web check in a real browser.

### Phase 3: Uploads

**Dependencies**: Phase 2

#### Objective

As in the first version, with the fixes of the last review round.

#### Files to Create / Modify

- `apps/frontend/plugins/with-crash-reporting.js`: the wrapped iOS symbol step fails also when the app's own symbols are not among those uploaded
- `apps/frontend/.eas/workflows/update.yml`: two update jobs, with and without the upload. A job's condition cannot read the EAS environment, so the job that checks the addresses, which runs before both, gives `on` or `off` as an output, and each update job asks for one of the two. Not shown before the first `preview` update, since nothing is run on EAS here. If neither job runs, nothing is published, which is safe and seen at once; the way back is one job that always uploads
- `apps/frontend/scripts/check-phone-env.mjs` and its test: refuses variables that turn an upload off; a malformed DSN fails here, unprinted, before a build or an update starts; the environment must fit the channel; an update needs its token before it is published
- `apps/frontend/scripts/{check-phone-uploads,phone-copy}.mjs`, `phone-copy.test.mjs` (new), `tests/eas-token.test.ts`, `apps/frontend/turbo.json`

#### Acceptance Criteria

- [ ] P11: `check-phone-uploads.mjs` for iOS, Android and the update, against the stand-in server: accepted, refused, without a token, without a DSN. The iOS build fails when the app's own symbols are missing
- [ ] An update without a DSN is published without an upload, whatever token is there; one with a DSN and no token stops before it is published
- [ ] Neither the app nor the generated projects hold the token or a source map; the same search finds both when planted
- [ ] **A developer's own Sentry variables reach no check.** The token, the address, the organization, the project and both DSN names are blanked before anything is spawned, in the upload check and the device checks. `phone-copy.test.mjs` plants each and holds it

- [ ] The ids of the uploaded files are those in the built app and in the update; Phase 5 compares them with the events received

#### If the update job cannot read a secret token

Expo's pages do not name the update job among those that can read a *secret* variable. The first `preview` update shows it (P18), and fails if not. Then nothing is published to `production`, and the token's visibility is **not** changed before the architect, the security architect and the owner agree. The way out is visibility *sensitive*, which lets members of the EAS account who may read variables read the token; it can only upload. `RELEASE.md` has the two messages of the log and this step already, and keeps them.

#### Test Plan

By hand on this Mac, with a made-up token. No build and no update on EAS.

### Phase 4: The rules of the Sentry project

**Dependencies**: Phase 3 by order only

#### Objective

The privacy of native crashes rests on settings in a website. The list of them is in the repository, and a difference is noticed.

#### Files to Create / Modify

- `apps/frontend/scripts/sentry-project/rules.json` (new): every deletion rule with its exact selector, the IP switch, the two scrubber switches, the location rule, the release filter. No rule for the device details that are kept, language, time zone and permissions included, and a test holds that the list names none of those three; one for `contexts.device.boot_time`
- `apps/frontend/scripts/check-sentry-project.mjs` (new) and its test: reads the project's settings through Sentry's API with a read-only token and compares **all** of them, in both directions: which selector is deleted by which method, since Sentry gives each rule an id of its own. An entry that it does not know is a difference. It also reads the project's list of fields that the scrubbers must leave alone, which has to be empty (more than the specification asks: a name there would defeat a rule). It changes nothing, prints names and selectors, and fails when an answer lacks a setting that it expects. **The token** comes from the environment of that one run, never from a file in the repository and never from EAS. Nothing of it is printed, also not on an HTTP error
- `apps/frontend/scripts/sentry-project/try-rules.py` (new): runs the listed rules on an event with Sentry's published library, for Phase 5. By hand, in a temporary Python environment; no dependency of the app. The library is installed at a pinned version **with its hash**, and is run only on the captured reports of the test builds, which hold planted text and nothing real

#### Acceptance Criteria

- [ ] P14, against recorded answers of the API: a missing, a changed and an added rule are each found; also the IP switch off, a scrubber off, a missing release pattern, and an answer without the setting
- [ ] A test plants a token, makes runs fail (a difference, a refused request, a broken answer), and searches their whole output for it. The search finds one that is printed on purpose
- [ ] Every selector is accepted by Sentry's library, and one with a planted mistake is refused
- [ ] The rules leave the tag `error_code`, the stack traces and the update's id in the event

#### Limits

The recorded answers are made from Sentry's API documentation, since this work has no access to the project. The first run on the real project is the owner's, **before the merge**, and may show a name that differs. The script fails then, it does not pass.

### Phase 5: Proof on both systems

**Dependencies**: Phase 4

#### Objective

What leaves a phone is known, field by field, from the bytes of release builds.

#### Files to Create / Modify

- `apps/frontend/scripts/check-sentry-phone.mjs`, `scripts/sentry-phone/*`: every kind, planted text, the switches, the development builds, the update that turns reporting off; `update-server.mjs` (new), a local stand-in for the update server; `make-app.mjs` (new), the builds
- `apps/frontend/tests/fixtures/sentry-headers.json` becomes `sentry-fields.json`: the names of all fields and header fields that may arrive, for each system, with the SDK's version. **JavaScript events have a list of their own, as strict as now**: no value on an exception, no full path, and the ten device fields by name. `tests/sentry-headers.test.ts` becomes `sentry-fields.test.ts` and fails in CI on another version

#### Acceptance Criteria

- [ ] P11: the debug ids in the events received are those of the uploaded files: the source map of the build, that of an update from the stand-in server, the iOS symbols, and Android's mapping file
- [ ] P1: each JavaScript failure once, scrubbed, also after a relaunch; offline and back; the limits (100 the same send one, 30 different send 20)
- [ ] **P2: no native copy of a fatal JavaScript error**, also not after the next launch. The control: with the SDK's own drop defeated in the test build, the copy arrives and holds the planted message
- [ ] P3: iOS signal, Mach exception, `NSException` with and without extra data, C++ exception, Swift `fatalError`; Android signal, Java exception with a cause. One envelope each, one item of type `event`
- [ ] P4: the planted text is found only in fields that `rules.json` names. After the rules are run on the same bytes with `try-rules.py`, it is found nowhere, names of extra data included. A new place fails the check
- [ ] P5: a field name that is not in the fixture fails the check, in the event or the header
- [ ] P6: no breadcrumb, attachment, recording, session, client report, log. **The phone's own name never arrives**, in a native crash or a JavaScript report; the test phones are given a planted one. **By evidence for each switch, never by the option object alone**: either something that arrives with it on and not with it off, or its value read in native code
- [ ] P8: without a DSN nothing starts. A development build with a DSN starts nothing, also when it runs a published update from the stand-in server. A build made here has no channel of its own, so the test build is given `development`, as EAS would, and the check reads it back. **Added in step 5: a real development build too**, with its launcher, on a development bundle and on a published update, since the launcher takes the channel away. A native crash in it leaves no Sentry folder; a release build with the same values is the control
- [ ] P12, for information: an app that fails at each launch, planted in Sentry's start; whether an update that turns reporting off still arrives, written down

#### Test Plan

At most three own Simulators and one own emulator, only while the load of this Mac is low. The script prints kinds against checks, with the number of bytes and of planted texts seen, and fails when it saw nothing.

### Phase 6: Documents

**Dependencies**: Phase 5; the owner's words for the privacy page

#### Files to Create / Modify

- `RELEASE.md`: the owner's list of the specification: **the rules set and the comparison script passing against the real project as a condition of the merge**, shortly before it, since the web's reports lack the error's code from then until its next deploy; proofs 6 to 8 before any tester's build; the comparison script before every release, once a week and after every change in the project's settings, with Sentry's audit log read for such changes, what to run at an SDK upgrade, how an update turns reporting off, what the stores' forms must say; and that on a launch where the deletion fails nothing is reported at all, JavaScript errors included
- `docs/self-hosting.md`: a self-hoster needs the same rules in their own project
- `apps/frontend/README.md`, `.env.local.example`
- `codev/resources/arch.md`, `lessons-learned.md`; the two hot files only where a line is no longer true
- `apps/frontend/constants/legal.ts` and its test: the owner's sentence, word for word, which names the device details, the time zone and the app's permissions, and the privacy page's date. The Terms' version does not move, so nobody is asked again
- The pull request's body, and the review, written anew

#### Acceptance Criteria

- [ ] P16: a search of the living documents and of the comments in `lib/sentry/`, `plugins/`, `scripts/` and `tests/` for the first version's words (native scrub, `native_start`, `checked.json`, the guard) finds none. Specifications, plans, reviews and threads of past work are records and stay
- [ ] The privacy page agrees with the fields that Phase 5 saw arrive, the device's details included

If the owner's words are not there, everything else is finished, and the pull request stays a draft.

## Which test holds which criterion

| Criterion | Held by | In CI |
|---|---|---|
| P1 to P3, P6, P8, P9, P10, P12 | `check-sentry-phone.mjs` | no |
| P4 | the same, with `rules.json` and `try-rules.py` | no |
| P5 | the same; `sentry-fields.test.ts` holds the SDK's version | the version only |
| P7 | `phone-client.test.ts`, `sentry-imports.test.ts` | yes |
| P11 | `check-phone-uploads.mjs`; `check-phone-env.test.mjs`, `eas-token.test.ts` | the last two |
| P13 | `scrub.test.ts`, `web-reporter.test.ts`; `check-sentry-web.mjs` | yes |
| P20 | `scrub.test.ts`; `check-sentry-phone.mjs` for the values that really arrive | the first |
| P14 | the test of `check-sentry-project.mjs` | yes |
| P15 | `phone-build.test.ts` | yes |
| P16 | the search in Phase 6 | no |
| P17, P18, P19 | the owner's steps in `RELEASE.md`. **P19 before the merge**: the pull request's body names it as open until its result is there | no |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The deletion from JavaScript cannot be shown | Low | High | It is the first phase, and it stops the project |
| The old app no longer builds here | Low | High | It was built for the first version, with two changes to the build and none to the app. A stand-in does not count |
| A rule works in the library and not at Sentry | Low | High | Proof 6, before any tester |
| A later update turns an option on | Low | High | The pinned option object, in CI |
| An error is lost before the native part is ready | Medium | Medium | It waits; a case of its own in Phase 1 |
| The update job cannot read the secret token | Low | Medium | Phase 3 has the way out; the first `preview` update shows it |
| Sentry's API gives the rules in another form than documented | Medium | Low | The script fails and does not pass; the owner's first run |
| The owner keeps a device detail, and the privacy page does not say so | Low | High | Phase 6 compares the page with the fields seen |
| Device runs disturb other work on this Mac | Medium | Low | Own Simulators and emulator, a limit on the load, the architect asked first |

## Added at the review of the pull request

A build is bound to one Sentry project (`plugins/crash-reporting/project.json`, `sentry-project.js`), and a self-hoster's four values go together. The update workflow runs the tests of `lib/sentry/` before it publishes, and fails when it cannot tell whether there is a DSN. A phone's frames name one of two files. The comparison holds `storeCrashReports` as well. The builds of the checks have a home folder of their own. The specification has each.

## Documentation Updates

All in Phase 6. The thread is written at the end of each phase.
