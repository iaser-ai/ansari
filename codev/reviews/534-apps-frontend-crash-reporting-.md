# Review: Crash reporting on iOS and Android (apps/frontend)

## Summary

The iOS and Android apps report unhandled JavaScript errors, unhandled rejections, `ErrorBoundary` errors and native crashes to Sentry, under the privacy rules of #468. Native crashes are scrubbed in Swift and Kotlin before anything leaves the phone, and are held to the same cases as the JavaScript scrub. Every release build and over-the-air update uploads what makes its reports readable, or fails. Six phases, one pull request. Without a DSN nothing is started, sent or uploaded by a build.

Everything that can be shown without the owner's values and real phones was shown, in release builds on Simulators and emulators. What was not is under *What was not shown*.

## The three limits

1. **A C++ exception on iOS lacks the thread that threw.** The report has the exception's name and the other threads, so it says that it happened and not where. The SDK has an option that adds the thread by hooking every C++ throw. It is experimental, and it stays off.
2. **A crash in C or C++ on Android has the crashed thread only**, without the app context and without the name of the running update. Release, build number, environment and symbols are there.
3. **Android can send one report twice, under the same event id**, when the system ends the app between the sending of a crash and the deleting of its file. **Sentry shows it once, but may count it twice.** Read in Sentry's source, not tried against sentry.io:
   - Within an hour of the first, a second event with the same id is thrown away on arrival ([`processors.py`](https://github.com/getsentry/sentry/blob/master/src/sentry/ingest/consumer/processors.py)). The code itself calls this check unreliable.
   - Later, it is stored over the first one: events are deduplicated by project, event id and the day of the event's timestamp ([`event_manager.py`](https://github.com/getsentry/sentry/blob/master/src/sentry/event_manager.py)). It is the same file, so the timestamp is the same.
   - The issue's counter goes up before that, so it can say 2 where one event is listed.

## What was not shown

- **Real phones.** All proof is from Simulators and emulators.
- **Whether the EAS update job can read a *secret* variable.** Expo's documentation does not say. The first update to `preview` shows it: the job fails if it cannot. `RELEASE.md` has the two messages and what each means.
- **Readable stack traces in Sentry itself**, and that a stored event has no IP address and no location. The collector here is a local one. Shown here is that the ids in the events are those of the uploaded files.

These are P9, and come before `production` gets its DSN.

## The owner's steps

In full in `RELEASE.md`, "The phones' error reporting release (#534)". In short:

1. Read what the three EAS environments hold now, and who is a member of the EAS account.
2. In Sentry, check the IP and location rules of `ansari-app`; make a second client key for the phones and an organization token for EAS only.
3. Set the three values in `development` and `preview`.
4. Make a `preview` build for both systems and do the check on real phones, then publish one update to `preview`.
5. Remove `EXPO_PUBLIC_SENTRY_DSN` from the three EAS environments, not from the web service.
6. Set the three values in `production` before its first build, and make the stores' privacy declarations.

A new build comes before any update in each channel, because the fingerprints change.

## The upload token

An organization token that can only upload. **One token serves all three EAS environments.** Any job of an EAS environment that holds it can read it, install scripts included; EAS has no narrower scope. Jobs start by hand only, from someone with write access to the repository or a role in the EAS account; no pull request starts one. All checks here used a made-up token and a local server.

## Spec Compliance

- [x] P1: the three JavaScript failures arrive once, on both systems, also after a relaunch (Phases 1, 6)
- [x] P2: each native crash kind arrives once; on iOS a C++ exception too (Phases 3, 4, 6)
- [x] P3: no planted text, path, installation id, device model or field outside the table; each kind has a control without the scrub, in which all 12 markers are found (Phase 6)
- [x] P4: a fatal JavaScript error as a native crash arrives as `Error`, without its message (Phase 6)
- [x] P4b: unlisted names become `Error` with `name_withheld`; one list for all scrubs (Phases 2, 4)
- [x] P5: the three scrubs agree on the shared cases: iOS 103, Android 110, JavaScript 131, no difference (Phase 4, run again after `develop` was taken in)
- [x] P6: the generated projects, with and without a DSN, twice, and with wrong values (Phase 3)
- [x] P7: without a DSN both release apps run and send nothing (Phase 6)
- [x] P8: uploads on both systems and for an update; refused or without a token, each fails (Phase 5); ids equal to those in the events (Phase 6)
- [ ] P9: open, after the merge: real phones and the first update
- [x] P10: the web's bundle, its checks, and the bytes it sends (Phases 1, 2)
- [x] P11: fingerprints (Phase 3)
- [x] P12: documents (Phase 6)
- [x] P13: the raw record is in private storage and in no backup (Phase 6)
- [x] P14: the upgrade over the real 3.5.0 app: nothing it left arrives, on both systems (Phase 6)
- [x] P15: no plain HTTP in a generated project (Phase 3)

### Results

| Check | Result |
|---|---|
| `check-sentry-phone.mjs ios` | 129 checks, none failed, before `develop` was taken in. Run again on the merged code: 120 checks, none failed; the upgrade over the 3.x app was not repeated. |
| `check-sentry-phone.mjs android` | 112 checks, none failed, before `develop` was taken in |
| `check-phone-uploads.mjs` | 39 checks, none failed |
| `check-native-scrub.mjs` | no difference, on the merged code |
| `check-sentry-web.mjs` | passed, on the merged code |
| Unit tests on the merged code | frontend 3,295, API 2,292 (13 skipped), repository scans 33 |

For information: the native start takes 114 to 193 ms on an iOS Simulator (medians of the runs; 849 at most, on a busy Mac) and 23 to 31 ms on an Android emulator (221 at most). The size added to the apps was **not** measured in a way that can be compared, since the builds were incremental.

## Deviations from Plan

- **Phase 1:** the SDK's `init` with its default integrations off, not a bare client. The SDK does not export the stack parser that a bare client needs.
- **Phase 3:** the DSN rules are in `dsn.js`, not TypeScript, because Expo does not compile what `app.config.ts` imports. The two new variables are read in `plugins/crash-reporting/config.js`, since a test in `apps/api` holds `app.config.ts` to the sign-in names.
- **Phase 4:** the version rule asks both the app version and the release, because the SDK fills in what a waiting record lacks from the running app. The Kotlin check is a small JVM project; no device is needed.
- **Phase 6:** the check is split over `scripts/sentry-phone/`. Android's system build name is not sent, because it can hold the phone's model; the spec's table says so now. iOS adds three empty lists to the header of a JavaScript envelope; the security architect allowed exactly that.
- **Phase 6, the old app:** built from a temporary copy with a newer deployment target and the SDK version in its binary set back (iOS), and Java 17 (Android). Its code was not changed.

### A launch that skips the native start

After two starts of one build that did not finish, that build skips the native start, so that the app opens. Such a launch loses native crashes, and a JavaScript error raised offline or as the app closes. Its JavaScript events carry `native_start: skipped` and only the update's context: no system, app or device. Records already waiting stay on the phone, and a later build sends them.

## Consultation Feedback

There is no review per plan phase in this project, so the rounds are those of the spec and the plan. The full answers are in `codev/projects/534-apps-frontend-crash-reporting-/`.

### Specify Phase (Round 1)

#### Gemini (REQUEST_CHANGES)
- **Concern**: fields missing from the table, the marker's type, the order of the production DSN → **Addressed**.
- **Concern**: native frames without a platform lose their addresses in `scrub.ts` → **Addressed**, a real fault.
- **Concern**: cut the `name_withheld` marker, and Android C and C++ → **Rebutted**: the first was asked for by the architect; the second is named in the spec as the piece to cut if time presses.

#### Codex (REQUEST_CHANGES)
- **Concern**: the old app's data on an upgraded phone, when production gets its DSN, an exact description of the envelope → **Addressed**, with P14 and the list of header names.

#### Claude (REQUEST_CHANGES)
- **Concern**: a shared key defeats the rollback; the iOS symbol step does not fail; how P5 is run → **Addressed**.
- **Concern**: a second name for the environment → **Rebutted**: the owner fixed the name.
- **Concern**: send only the crashed thread → **Rebutted**: the main thread shows what the app was doing.

### Plan Phase (Round 1)

#### Gemini (REQUEST_CHANGES)
- **Concern**: the mapping file's `uuid`, `archs`, overrides for self-hosters, the plugins' order → **Addressed**.
- **Concern**: cut some crash kinds → **Rebutted**: the security architect asked for every kind.

#### Codex (REQUEST_CHANGES)
- **Concern**: compare the ids in received events; no change of the token's visibility without agreement; isolate P14 → **Addressed**.

#### Claude (COMMENT)
- **Concern**: a second native start inserted by the SDK's plugin → **Addressed**: a test holds exactly one.
- **Concern**: split Phase 3; #552 was rated too low → **Addressed**.

## Lessons Learned

### What Went Well

- A prototype before the plan. It showed that the SDK's documented iOS start crashes the app at launch.
- A control for every search. A clean result counts only because the same search finds the markers when the scrub is gone.
- One set of cases for three scrubs. 159 planted faults showed 17 that the cases did not see.

### Challenges Encountered

- **Four faults that no unit test saw** were found in the bytes of real builds: no `platform` on JavaScript events, the phone's model in Android's build name, Android's order of exceptions, and no build number on crashes in C.
- **The SDK hides failures.** Its plugin only warns, and its iOS symbol step ends well after a refused upload. Both are wrapped so that they fail.
- **The check had faults of its own**: a stand-in server that called a second map complete, and Simulators so many that apps were too slow to report.

### What Would Be Done Differently

- Run Android in the first phase that has native code. It ran only in the last one, and three of the four faults were there.
- Measure the app's size from two clean builds at the start.

### Methodology Improvements

- A phase whose result can only be read on a device should say so in its criteria, and run there, instead of leaving all of it to a last phase.

## Architecture Updates

- Routed: cold — *Error reporting (apps/frontend)* in `arch.md` now describes the phones: two SDK majors, the native start and scrub, the guard, the old app's files, the known gap, and the two checks.
- Routed: hot — only the map line in `arch-critical.md`, which names `plugins/crash-reporting/`. No fact was added or moved: the rules matter only to work on error reporting.

## Lessons Learned Updates

All in `lessons-learned.md`, "Error reporting on the phones (issue #534)"; the map line in `lessons-critical.md` names it. No hot lesson was added.

- Routed: cold — error reporting — [From 534] Leaving out an SDK's default integrations drops what they did besides the obvious.
  - Applies when: an SDK is started with parts chosen by name; does not apply when: its defaults are used
  - Came from: something that went wrong
- Routed: cold — error reporting — [From 534] Run each crash kind for real, and read what each one lacks.
  - Applies when: a reporter has a handler per kind; does not apply when: there is one path for all
  - Came from: something that went right
- Routed: cold — native modules — [From 534] A documented entry point can crash the app at launch.
  - Applies when: planning around an SDK's native start; does not apply when: the code runs in JavaScript only
  - Came from: something that went right
- Routed: cold — Expo — [From 534] `expo/config-plugins` runs the last plugin's change first.
  - Applies when: a plugin checks or wraps what another adds; does not apply when: plugins do not touch the same file
  - Came from: something that went wrong
- Routed: cold — device checks — [From 534] Booting many Simulators at once ruins the result.
  - Applies when: a check waits for an app; does not apply when: it only builds
  - Came from: something that went wrong
- Routed: cold — device checks — [From 534] Under the iOS 27 SDK an app without the scene life cycle does not launch.
  - Applies when: an old app is built today for a local test; does not apply when: the app is ours and current
  - Came from: something that went right

## Flaky Tests

- `apps/api/tests/toolcalls-routes.test.ts`, "turn 2 history contains no document text and no documents/tool keys…". It fails at random, because messages with the same `created_at` are sorted by a random id (issue 558; PR 562 is open). Left running and not touched. It passed in the last run here.
- Known on macOS only, and not from this work: `apps/auth/tests/social-sign-in.test.ts`, "a body over the bound…" (issue 512).

## Follow-up Items

- P9 and the owner's steps, before `production` gets its DSN.
- Whether hangs and Android's "not responding" reports are wanted. They are off.
- The iOS option for C++ exceptions, only with numbers on what it costs; the owner decides.
