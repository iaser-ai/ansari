# aspir-534: crash reporting on iOS and Android

## Specify (2026-12-25)

Read #468's spec, plan and review, the shared code in `lib/sentry/`, and the source of the pinned phone SDK (8.28.1, sentry-cocoa 9.29.3, sentry-android 8.57.0).

What changed since #468 wrote the phone rules:

- The web moved to Sentry major 11, the phone SDK is on 10. Both stay, one per bundle.
- The old and the new app share EAS variables. The phones get a DSN name of their own, `EXPO_PUBLIC_SENTRY_DSN_NATIVE`, so the old app's value is never touched.
- Device model and maker are left out: the privacy page does not name them.
- An Android emulator is available now, so both Android crash kinds can be run before the merge.

Found in the SDK's source, to handle in the plan:

- Its Expo plugin only warns when it cannot insert the native start, and inserts it without a `beforeSend`.
- Its iOS script for debug symbols prints an error on a failed upload but does not exit with one.
- A native crash's envelope headers cannot be rebuilt by us; `beforeSend` sees only the event.

Review round: three reviewers asked for changes, and the architect and the security architect sent notes. One revision answers all. The main changes:

- The new app installs over the old one. Waiting reports and replays are kept in a folder per DSN, but iOS crash records are not, so crashes of versions below 4.0.0 are dropped in native code.
- A fatal JavaScript error becomes a native crash that holds the error's message (in the name on iOS). The SDK drops it; we test with that defeated.
- A second client key for the phones, so they can be switched off without silencing the web.
- `scrub.ts` drops the addresses of native frames that carry no `platform`. To be corrected.
- The envelope headers of a native crash are held by a list that fails on any other name.

## Plan (2026-12-25)

Built a prototype in a throwaway copy first: our native start and scrub, release builds of both systems, and one real iOS crash read at a local collector. What it changed:

- The SDK's documented iOS start crashes the app at launch when no `sentry.options.json` is in the app. It compiled without a word. We use the public steps underneath it.
- Expo 58 renames Java and Kotlin code in release builds, so the mapping file is a fifth upload.
- The raw iOS report holds full paths (container id, the Mac's user name) and a hash that identifies the app on the device. The allowlist leaves both out.
- Whether an EAS update job can read a *secret* variable: Expo's pages say secrets are for jobs on its servers and do not name the update job. Probably yes, proven only by the first `preview` update, which fails if not. The fallback is *sensitive*.

Plan review: three reviewers and the security architect. The security architect's answer is yes to building, with five additions, all in the plan. Worth knowing:

- Android names its mapping file in an image's `uuid`, which our scrub dropped. Every Kotlin stack would have been unreadable.
- A fault inside the SDK's iOS start cannot be caught in Swift. A guard skips the start after two that did not finish, so the app opens.
- The old app's Sentry folders hold screen recordings of conversations. The new app deletes them at its first start.
- An envelope from JavaScript goes out as given on both systems; it does not pass the native `beforeSend`.
- CI cannot run the native scrubs, so it holds a record of the files they were last compared with.
- The JavaScript part is the first phase now, because it does not touch the files of PR #552.

## Implement

- Phase 1, JavaScript errors on the phones: done. The tests drive the real SDK and read the bytes given to the native module.
  - The SDK does not export its stack parser, so its `init` is used, without its default integrations. It is given a copy of each error with frames and no message, so no version of its parser can turn a line of a message into a frame.
  - When the native SDK was not started, the client sends over the network itself. It asks the native module once per launch, and never starts it.
  - The web's files are byte for byte the same with and without the Metro change. Replay and the feedback widget are left out of the phones' bundles too, about 190 kB before compression.
  - `check-sentry-web.mjs` cannot run on `develop`: it expects two script files and there are four. PR #552 fixes it, so it runs in phase 2.

## Phase 2: the shared scrub (2026-12-26)

PR #552 merged, `develop` taken in.

- The fixed list of names is now `lib/sentry/names.json`, grouped by origin, so that the native scrubs can be generated from it. The iOS values were read from the running system: four differ from their constant's name (`NSUndefinedKeyException` is reported as `NSUnknownKeyException`). `EXC_GUARD` and `EXC_RESOURCE` left the list, because the SDK never reports them.
- On Android only the system's own classes are listed. Those of the app and its libraries are renamed in a release build, so they arrive as `Error` with `name_withheld`.
- 89 shared cases in `tests/fixtures/scrub-cases.json`. The JavaScript scrub answers the native ones too: it is what Swift and Kotlin will be held to.
- What the web sends is compared with bytes recorded from `develop`. The recording showed the fault this phase corrects: an error was given the code of another one, because both had unlisted names.
- Trap: a test that records its own expectation overwrites it when it is run again. The bytes were recorded a second time, from `develop`'s files.
- Owner's decision: the old app gets no further build or update, so the old DSN name is removed from EAS after the first new build is proven. Spec, plan and `RELEASE.md` say so.
- Flaky, not from this work: `apps/api/tests/toolcalls-routes.test.ts`, "turn 2 history contains no document text…". Messages with the same `created_at` are sorted by a random id: the cause in issue 558, fixed by PR 562. Left running; run again when it fails.

## Phase 3: the native start (2026-12-26)

- `plugins/with-crash-reporting.js` writes a Swift and a Kotlin file into the generated projects and puts one line in each app's start. An anchor that is not there exactly once fails the prebuild; the SDK's own plugin would only warn.
- `lib/sentry/dsn.ts` became `dsn.js`. Expo compiles `app.config.ts` itself, but not the files that it imports, and only newer versions of Node read TypeScript.
- On Android the DSN is the last option that is set. The SDK logs an exception in the options and starts with what was set so far; without a DSN it does not start.
- `expo prebuild` starts from an empty folder by default now. To show that a second run changes nothing, the test passes `--no-clean`.
- Until phase 4 the native `beforeSend` drops everything.
- Both generated projects compile in release. Run on an iOS Simulator with a local collector: a rejected promise arrives once per launch, without its message; the old app's two folders are deleted and a folder beside them stays; one unfinished start, or two of another build, do not stop the next one, and the counter is cleared after it; two of the same build skip the start, the app opens, and the error arrives over the network with `native_start` = `skipped`.
- An event of a skipped launch has no operating system, app or device context: the SDK gives those only once it was started. Release, `dist`, the debug id and the update's id are there. For the PR body.
- Not run yet on Android, and no real fault inside the start yet: phase 6.
- A test in `apps/api` expects `app.config.ts` to read the four sign-in names and no other, and holds that each is in the documents. Two names for crash reporting broke it, so they are read in `plugins/crash-reporting/config.js`, and a test here holds that both are documented.
- That test scans every file in `plugins/` for environment reads. A planted third name failed it (missing in all three documents), and it passed when restored.
- It reads two documents outside the package, so `apps/frontend/turbo.json` adds them to the task's inputs. With a warm cache (`cache hit 54549876338771dd`), removing a row of `docs/self-hosting.md` gave `cache miss, executing 05aa68e8b582ff2e` and a failed test; restoring it gave `cache hit 54549876338771dd`. Without the new file the hash was the same before and after the edit. CI's frontend job runs the same tasks.

## Phase 4: the native scrub (2026-12-26)

- `EventScrub.swift` and `EventScrub.kt` build a new event from the spec's fields. The list of names in both is generated from `names.json`.
- `scripts/check-native-scrub.mjs` runs the shared cases through both, with the SDKs' own event types, in about seven seconds: iOS 103 cases, Android 108, the JavaScript scrub 129, no difference. It alone writes `checked.json`, which CI holds against the files and the SDK's version.
- To test the check, 159 faults were planted one at a time (a shape that takes anything, a value taken as it is, a field left out, a limit moved): 71 in Swift, 88 in Kotlin. At first 17 were not seen, so cases were added and two needless lines removed; then all were seen.
- Found by the check: on Android the SDK writes a list of its own parts into every event whose `sdk` was made with the constructor. Ours is made in the way the SDK reads one, which leaves the list out.
- Swift ends the app when it reads a value of another type than the property's, and the SDK fills its objects from a record on disk without checking. So every value is read untyped; eight damaged events are among the checks.
- The version rule asks both the app version and the release. Each SDK gives a waiting record what it lacks from the running app, so one of them alone could be the new app's.
- Both apps compile in release. On an iOS Simulator a real `SIGSEGV` arrived after the relaunch, once, as one `event` item, with 47 threads, and without a path, a device model or the app's hash. Android has not been run: phase 6, with the other crash kinds and the markers.

## Phase 5: the uploads (2026-12-26)

PR #564 merged, `develop` taken in (merge commit 414293a0 is in it).

- With a DSN, a release build uploads its source map, the iOS symbols, and Android's mapping file and native symbols. Native source files are not sent. The update job uploads its source maps. `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_URL` name another project for a self-hoster.
- The SDK's iOS symbol step prints a refused upload and then ends as if it had worked. It is wrapped: it succeeds only when the SDK's step says that it uploaded, or that this build has nothing to upload. `sentry-cli` also reports success when it finds no symbols at all; the wrapper fails that too.
- The SDK's config plugin only warns when it cannot add a step. Ours is listed before it, so that its changes run after the SDK's, and it fails the prebuild when a step is missing. In the other order the prebuild fails, and a test holds that.
- `scripts/check-phone-uploads.mjs` makes real builds in a throwaway copy, against a stand-in server that can refuse one kind of upload alone, with a made-up token.
- A trap in that server: it answered that a second source map was complete because the first one had been sent. The check of the update's two bundles found it. It now answers by the chunks it holds.
- An Android build ran out of class memory in a Gradle process that had already built another copy of the app. A fresh process with the project's own limit was enough; the check gives its own process more.
- `tests/eas-token.test.ts` holds that the EAS workflows, and the GitHub workflows that start them, begin by hand only. It reads files outside the package, so `apps/frontend/turbo.json` lists them: an edit to one moved the task's hash (`ca912bca4275bdd6` to `f68da4859e6e91e1`), and it came back when restored.
- Result of the check, all cases passing: 19 for iOS, 16 for Android, 4 for the update. Each upload step fails its build when it is refused and when there is no token; the ids of the uploaded files are those in the built apps; neither app nor generated project holds the token or a source map, and the same search finds both when planted. iOS and the update were run in one go; Android was run again alone after a correction of the check. With all three side by side it takes about nine minutes.
- What the check itself had wrong at first: an empty token is not a missing one, and the stand-in took it; an APK has names that differ only in case, so it cannot be unpacked on a Mac; Gradle does not send a mapping file again that it has sent before, so a refusal went unseen until the step was made to run again. On EAS every build starts clean.
- Not shown here: that Expo's update job can read a secret variable. That needs the EAS account, and is the first `preview` update (P9).

## Phase 6: proof on Simulators and emulators (2026-12-26)

- `scripts/check-sentry-phone.mjs` builds the release app in a throwaway copy with failures and private text planted there, crashes it on Simulators or emulators of its own, and reads the bytes that arrive. Each kind of crash runs a second time with the scrub taken out, where the same search has to find all 12 markers.
- The bytes showed four faults that no unit test had seen. All are fixed:
  - JavaScript events from phones had no `platform`. The SDK sets it in one of the default integrations, which are not used here.
  - On Android the system's build name holds the phone's model. It is left out there. iOS keeps it.
  - Android lists the thrown exception first and its cause last; Sentry reads the last one as the thrown one.
  - Crashes in C code on Android had no build number.
- iOS adds three empty lists to the header of an envelope from JavaScript. The security architect allowed exactly that; anything in them, or the same names elsewhere, fails the check, and a test in CI plants each.
- Known gap: an unhandled C++ exception on iOS arrives without the thread that threw. The SDK's option for it is experimental and hooks every C++ throw. The architect decided that it stays off.
- The upgrade was run with the real 3.5.0 app, built from `legacy/frontend-app` in a temporary copy: it left reports, screen recordings and a crash, and none of them arrived, also with the deletion turned off. With every protection off they do arrive. To run it here: for iOS a newer deployment target, and the SDK version in its binary set back to 26, because an app built with the iOS 27 SDK must have the scene life cycle; for Android, Java 17.
- Android had never run before this. Its parts: the native start takes about 30 ms on an emulator, on an iOS Simulator about 120 ms (medians).
- Traps in the check itself: seven Simulators at once drove the load above 600 and apps were too slow to report, so there are three now. Hermes waits two seconds before it calls most rejections unhandled. An app reopened in the moment of its crash is killed with the old process on Android. An app that has not started yet looks like one that has crashed, so the start is read from the system's log.
- Result, each in one run on the final code: iOS 129 checks, Android 112, none failed. Without a DSN both apps run, send nothing and leave nothing of Sentry on the phone.
- On Android the SDK deletes the file of a report that our scrub dropped only after 15 seconds. If the app closes sooner, the next launch drops it again.
- For the check a system image without the Play Store was downloaded into a temporary folder (2 GB), since only that kind lets a script read the app's private files.

## Review (2026-12-26)

`develop` taken in (merge commit b8da5bad is in it: the change of sign-in, and the maintenance switch).

- The sign-in change added an error name, `AnotherHolderError`, to the list in `fields.ts`. Here the list is `names.json`, so it went there, and `check-native-scrub.mjs` ran again: no difference between the three scrubs.
- Does Sentry count a report once when Android sends it twice? Read in its source: it lists the event once, because events with the same id and day are one. The issue's counter goes up before that, so it can say 2 if the second arrives more than an hour later. The check on a phone in `RELEASE.md` says so.
- `check-sentry-phone.mjs ios` ran again on the merged code: 120 checks, none failed. The upgrade over the old app was not repeated, since its build had been deleted. Android runs again before the merge.
- The secret scan in CI stopped at a made-up key in `check-sentry-phone.mjs`. The scan reads every commit, so the branch was rewritten once, on the architect's word: that one line differs between the old and the new head.
- Reviews of the pull request: Gemini approved, Claude commented, Codex asked for changes. Changed: a message counts on a stack only where it ends its line; builds and updates on EAS refuse the variables that turn uploads off; `flush` keeps to its timeout. `check-sentry-phone.mjs` runs again on the final head for both systems, before the merge.

## The specification again (2026-12-26)

The owner read what the pull request holds and decided for Sentry's standard setup, without Swift or Kotlin of this project. They had not been shown the first specification: this protocol has no approval of it. The project went back to that phase. The pull request is a draft.

- Release builds with the standard setup were made in a throwaway copy, and the bytes were read on both systems. The full list is in the specification.
- Good: a fatal JavaScript error gives one report, the scrubbed one. Its native copy, which would hold the whole message, does not arrive.
- Private text planted in native crashes was in the message, and on iOS also in the extra data of an `NSException`, which gets a field of its own.
- Android does not ask Sentry to leave out the IP address; iOS does. The installation id is sent on both.
- The rule that deletes messages in the Sentry project acts on the web's reports as well, which hold the error's code in the same field. The code moves to a tag.

## The plan again (2026-12-26)

Six phases. The first one stops the project if the old app's files cannot be deleted from JavaScript before Sentry starts. Nothing is built before the owner's word.

- Slip: `porch done` was run for this phase before the new plan was written, so porch counted the old plan as built. Its list of steps was still empty, so no step is marked done. The new plan was committed before its reviews ran.
- The SDK's own iOS parser of options was run on a Mac: all the switches we need can be set from JavaScript, swizzling included.
- Sentry publishes the library that applies its deletion rules (`sentry-relay`). Run on the captured reports, the rules delete what they should, with one mistake found: `contexts.'user info'.**` empties the values and leaves the names, which can hold text. The rule without the stars deletes both. The specification is corrected.
- The plan's reviews and the security architect changed it in several places: an early JavaScript error waits until the native part is ready, since the SDK drops it without a word; the rules have to be set at Sentry before the merge.
- 2026-12-27: the owner agreed to the summary. The device's details, language, time zone and the app's permissions are kept. The build starts.

## Step 1 of the second version: the standard start, over the real old app

JavaScript now deletes the old app's Sentry folders and then starts the native SDK. No Swift or Kotlin of ours is left. **The condition of this version is met on both systems**, on a Simulator and an emulator, in release builds, over the real 3.5.0 app built from `legacy/frontend-app`:

- The old app left 5 or 6 reports (Android 12 or 13), 7 files of recordings (Android 8) and one unsent crash. After the upgrade none of it arrived, its files were gone, and a new error of this app did arrive.
- **The deletion is needed on iOS.** With it turned off and the two apps on their own DSNs, as in reality, the old crash arrived in the new project, with the release 3.5.0. Reports and recordings did not. On Android nothing arrived, as expected: its files stayed where they were.
- With the deletion off and the old DSN given to this app, the leftovers did arrive on both systems, on Android a recording too. So the check can see them.
- A deletion that was cut off is finished at the next launch. When the files cannot be deleted, nothing of Sentry starts, and the app runs. A report of this app that waits is not deleted by the next launch.
- A native crash before the bundle loads leaves no Sentry folder. Five seconds later the same crash does, and arrives.
- An error before the native part is up waits for it and arrives once, with the system's and the app's details.

Surprises:

- **A check that expects nothing must wait longer than the thing would take.** Mine closed the app after 2.5 seconds, and the planted rejection comes after 3.5. "Sends nothing" was true for the wrong reason. It waits nine seconds now.
- Android's `stat` does not say when a file was made. The check of the marker's age compares the times of writing there.
- The old Android app builds only when `libworklets.so` is copied to the folder that the old build expects. For iOS, every pod's deployment target is raised on the command line. The app's own code is unchanged but for a planted report and tag.

## Step 2: the error's code in a tag

The rule that deletes messages at Sentry can now act on every report without taking anything we need: no exception has a value any more, on the web or on the phones.

- The tag `error_code` holds one code for a report: the thrown error's, else that of the nearest cause that has one. It is read from the errors alone, so one that is already on an event is ignored. The number of a minified React error is no longer taken from the SDK's own text either.
- Reports from phones say which phone it was: the ten fields of the specification, each in its own shape, from the device context alone. The web sends none.
- What only a native crash has is gone from `scrub.ts` and from the list of names. Native crashes never pass through it.
- A message that begins like a frame, on an error without a name, is no longer taken for one.
- `check-sentry-web.mjs` passed in Chrome. A status beside a private code arrives as `503`, and the private code does not. The recorded bytes of the web were not recorded again; the test lists each difference by case.
- 26 rules were broken one at a time, and the tests caught 25. The one they missed, a message like a frame with no frames after it, has a test now.

`check-sentry-phone.mjs` expects the tag and the ten fields, and it was not run for this step. It runs in step 5, with every kind of crash.

## Step 3: uploads for builds and updates

A build or an update now either uploads what makes its reports readable, or fails.

- The iOS symbol step also fails when the app's own symbols were not ready, or are not among the uploaded files. The SDK's step waits ten seconds, warns, and uploads the others: in the check, 46 other files were taken and the app's own were missing.
- Before a build or an update starts, `check-phone-env.mjs` refuses a malformed DSN (not printed), an environment that is not one of the three or does not fit the channel, and every variable that changes or turns off an upload. An update also needs its token there, since its own job would find out only after publishing. A test holds that each variable the SDK's build steps read is either refused or left on purpose.
- `update.yml` has two publishing jobs, with the upload and without it, chosen by whether there is a DSN. **This was not run on EAS**: the first `preview` update shows it. If neither job runs, nothing is published.
- What the checks start has none of a developer's own Sentry variables.
- `check-phone-uploads.mjs` passed with real builds for iOS (20 checks) and Android (16), and for the update's upload tool (4), against the local stand-in for Sentry.
- 21 rules were broken one at a time, and the tests caught 19. The two they missed have tests now: a step that fails after it uploaded, and no symbols found beside "nothing to upload".

## Step 4: the rules of the Sentry project

The rules that delete the message of a native crash live in Sentry's settings. Their list is now in the repository, with a script that compares it with the real project.

- `scripts/sentry-project/rules.json` holds 13 deletion rules, the four settings and the three release filters. `check-sentry-project.mjs` reads the project once, with a read-only token (`SENTRY_READ_TOKEN`) from the environment of that run, and fails on any difference in either direction. It never shows the token, an answer, or the text of an error.
- **Not run on the real project.** The form of the answer comes from Sentry's own source and its documented example. The owner's first run, before the merge, shows whether it fits. A form that it does not know fails.
- `apply.py` runs the rules with Sentry's published library, installed at a pinned version by hash. On the eleven captured reports, six held planted text before and none after. It also holds that the tag `error_code`, the stack traces, the update's id, and the language, time zone and permissions stay, also after Sentry's default scrubbers.
- Surprises in the selectors: `$user` alone deletes nothing, so the rule is `$user.**`. `extra.**` leaves the names, as with `contexts.'user info'`, so the rule is `extra`. `$http.**` leaves the address, so `$http.url` is a rule of its own.
- Two things no selector can delete: the type and category of a breadcrumb, and the unfilled template of a message (`logentry.message`). Neither is in any captured report. Breadcrumbs are off.
- A list of fields that the scrubbers must leave alone weakens only the default scrubbers, not our rules. The script still wants it empty.
- 22 rules of the script were broken one at a time, and the tests caught 21. The other one hides the text of an unforeseen error, and no way to cause one was found. Nine mistakes planted in the list were each found by `apply.py --check`.

## Step 5: proof on both systems

`check-sentry-phone.mjs` reads the bytes of release builds at a collector on this machine. Every kind of native crash of the specification arrives once, in one event, on a Simulator (six kinds) and an emulator (two).

- Planted text was found in two places only, the message and the extra data of an `NSException`, its names included. After the rules of `rules.json`, run with Sentry's own library, none was left, nor the installation id. Stack and device stay.
- **No native copy of a fatal JavaScript error arrived.** With the SDK's own drop defeated one did, on both systems, with the whole planted text. So that drop is what holds it back, and this check belongs to every upgrade.
- The names that may arrive are in `tests/fixtures/sentry-fields.json`, with a stricter list for JavaScript, and with every number and switch that the native SDK has while it runs (73 on iOS, 111 on Android). The control turns ours round and sees them change.
- The ids in the reports are those of the uploaded files, for an update too.

What was wrong and is changed:

- **A development build that runs a published update would have reported.** Its launcher takes the build's channel away, so asking for the channel `development` was not enough. No channel means off now, unless the update module itself could not start. A build made by hand without a channel reports nothing. The plan's test, a release build with that channel, would have passed all the same: only a real development build showed it. With the gate taken out, the check sees the report.
- **Metrics were on in Android's native half.** The option in JavaScript does not reach it. A manifest entry turns them off. Nothing had been sent.

For information (P12): when Sentry's start ends the app at every launch, an update that turns reporting off ran at the second launch when the bundle came at once. When the bundle took five seconds it never arrived. **So such a fault may need a new build**, and `preview` on real phones comes before `production`.

Surprises:

- An update made from unchanged code has the same debug id as the build, so comparing ids proved nothing until the update differed.
- With the SDK's memory introspection on, a crash on iOS carried planted text from the memory near it. The switch is off.
- On Android 17 the launcher of a development build waits for the permission to use the local network.
- 17 rules were broken one at a time, and the tests caught 14. Two have tests now, and one was a condition that was not needed.

## Step 6: the documents

Every document says what is true of the second version, but for the privacy page: its words are the owner's and are not here yet. The page still describes the web's reports only, and the pull request stays a draft until they are there.

- `RELEASE.md` has the owner's steps in two parts. **Before the merge** the rules are set in the real Sentry project and `check-sentry-project.mjs` passes, because the merge publishes the privacy page. After it come the values on EAS, the proof at Sentry before any tester has a build, and real phones.
- It also says what turns reporting off, from a switched-off key to an update to a new store build, and that an update may not arrive when Sentry's own start ends the app.
- `docs/self-hosting.md`: a self-hoster needs the same rules in their own project, and a build needs an update channel to report.
- The guide still said that the DSN's value is part of the fingerprint. Only whether there is one is; a test holds that.
- The phones' part of `arch.md` and the review are written anew. A search of the living documents and the comments for the first version's words finds none; the same search finds six lines in the old `arch.md`.
- The scan before the push found a home path in four local commits: porch keeps the full path of each review file in `status.yaml` when a round ends with changes asked for. The commits from there on were made again without those lines, before anything was pushed. The files at the head are the same. No commit id named in these documents changed.

## The reviews of the second version (2026-12-27)

Gemini and Claude approve; Codex asks for changes. Two of its points wait for the owner: the words of the privacy page, and the rules in the real Sentry project. The third was a real fault: the script that compares those rules took one whose method is the list `["remove"]` for a right one, because a list becomes the same text.

- The full check on iOS ran once more on the final code: 137 checks, none failed.
- The web bundle has the same Sentry files as on `develop`, and nothing of the phones' SDK.
- A build with updates turned off by configuration has no channel and does report. The guide said otherwise.

## After the integration review (2026-12-27)

The architect's lanes and the security architect read the whole change; the review document lists what it led to. For a later reader:

- **A build can report to one Sentry project only**, by the host and number of its DSN, since the rules that delete what a native crash must not keep are that project's. The number comes from the public JavaScript of the staging web app and is a reading until the owner's comparison run confirms it.
- **Sentry's rules cannot delete the name of a thread.** The selector is accepted and does nothing, in all 18 forms tried. So no such rule is listed, and the check on phones holds a list of the kinds of names instead: 11 on iOS, 47 on Android.
- An update carries the SDK's switches, so the update workflow runs the tests of `lib/sentry/` before it publishes.
- The builds of the checks have a home folder of their own, because `sentry-cli` reads `.sentryclirc` from there.
- Both device checks ran in full on the changed code: iOS 137, Android 107, none failed.
