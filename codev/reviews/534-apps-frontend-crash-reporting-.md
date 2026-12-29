# Review: Crash reporting on iOS and Android (apps/frontend)

> Written anew on 2026-12-27, for the second version: Sentry's standard setup for native crashes, without Swift or Kotlin of this project (the owner's decision, 2026-12-26). The first version scrubbed native crashes on the phone. It was built and shown to work, and is in the history of this branch.

## Summary

The iOS and Android apps report unhandled JavaScript errors, unhandled rejections, `ErrorBoundary` errors and native crashes to Sentry.

- **JavaScript reports** keep the rules of #468: never a message. From phones they also say which phone, in thirteen fields.
- **A native crash is Sentry's own report.** Its message and Sentry's installation id leave the phone, and rules in the Sentry project delete them on arrival. A build can report to that one project only. The list of those rules is in the repository, and a script compares the real project with it.
- Before Sentry starts, JavaScript deletes what the released 3.x app left on the phone.
- Release builds upload what makes their reports readable, or fail. So does an update with a DSN.

Without `EXPO_PUBLIC_SENTRY_DSN_NATIVE` nothing is started, sent or uploaded, so the merge alone turns nothing on. **It changes both native fingerprints**: in each channel a new build comes before any update.

## Open before the merge

1. **The words of the privacy page**, from the owner. The page still describes the web's reports only.
2. **P19**: the owner sets the rules in the real Sentry project, and `check-sentry-project.mjs` passes against it, since the merge publishes the page that says so.

## What was not shown

- **The rules at Sentry itself.** They were run on the captured reports with Sentry's published library, on this Mac. The owner's proof (P17) shows them on a stored report, before any tester has a build.
- **The comparison script on the real project.** Its test uses answers made from Sentry's source and documentation. A form that it does not know fails.
- **The update workflow on EAS**: the choice between its two publishing jobs, and whether they can read a *secret* variable. The first `preview` update shows both.
- **Real phones**, and readable stack traces in Sentry. All proof is from a Simulator and an emulator. Shown is that the ids in the events are those of the uploaded files.

## Known limits

1. **The privacy of native crashes depends on settings in a website.** The comparison script and the audit log are the guard. On Android the project's IP setting is the only thing that keeps the address from being stored.
2. **If Sentry's own start ends the app, that repeats at every launch.** An update that turns reporting off arrived at the second launch when its bundle came at once, and not in four launches when that took five seconds. Then only a new store build helps, so `preview` runs on real phones before `production`.
3. **On a launch where the old app's files cannot be deleted, nothing is reported**, JavaScript errors included. The next launch tries again. A phone where it fails every time never reports, and nothing says so. This is on purpose: with the old files there, a private crash of the old app could be sent.
4. A crash before JavaScript has started Sentry is not reported.
5. A C++ exception on iOS arrives without the thread that threw. A crash in C or C++ on Android has the crashed thread only, and no app context.
6. Android can send one report twice under the same id. Sentry lists it once, and its counter can say 2.
7. A build with updates and without an update channel, as one made by hand has none, reports nothing.
8. A message cut exactly at the end of a line, whose next line has the form of a frame, cannot be told from a frame. What could leave is one word with the form of a function's name; the name of a file is one of two.
9. **A stored native crash still holds one random id of the installation**, in its file paths: the name of the folder in which the system put the app. No rule can cut inside a path.
10. **No rule reaches the name of a thread.** All names that were seen are the system's or a library's, and the check on phones fails on a kind that is not on its list.

## The owner's steps

In full in `RELEASE.md`, "The phones' error reporting release (#534)": what comes before the merge, what comes after it, the proof at Sentry, the check on real phones, and the stores' forms.

## Spec Compliance

- [x] P1: each JavaScript failure arrives once, scrubbed, also after two more launches; offline and back; 100 the same send one, 30 different send 20
- [x] P2: no native copy of a fatal JavaScript error, also after two more launches. With the SDK's own drop defeated, one arrives with the planted text
- [x] P3: each native kind arrives once, as one event: six on iOS, two on Android
- [x] P4: planted text was in the exception's value and, on iOS, in the extra data of an `NSException`, names included. After the listed rules none is left, nor Sentry's installation id
- [x] P5: the names that may arrive are in `sentry-fields.json`; CI fails on another SDK version
- [x] P6: no breadcrumb, attachment, recording, session or phone name. The native SDK's options were read while it ran: 73 on iOS, 111 on Android
- [x] P7: the option object is pinned, and nothing of ours writes to the scope
- [x] P8: nothing without a DSN; nothing from a development build, also when it runs an update. With the gate taken out, the check sees the report
- [x] P9, P10: over the real 3.5.0 app nothing it left arrives, and Sentry starts only after the deletion. With the deletion off, the old iOS crash did arrive in the new project
- [x] P11: uploads for builds and updates, or a failure; ids equal to those in the events
- [x] P12, for information: under *Known limits*
- [x] P13: the code is in the tag `error_code` on every platform, and no exception has a value
- [x] P14: a missing, changed or added rule is found, against recorded answers
- [x] P15: no Swift or Kotlin of ours in the generated projects, and no plain HTTP
- [ ] P16: every document but the privacy page
- [x] P20: the thirteen device fields, each in its shape, from the device context alone
- [ ] P19 (owner, before the merge), P17 and P18 (owner, after it)

### Results

| Check | Result |
|---|---|
| `check-sentry-phone.mjs android` | 107 checks, none failed, in one full run on the final code |
| `check-sentry-phone.mjs ios` | 137 checks, none failed, in one full run on the final code. An earlier run had one failure, in a control of the check itself, which was made anew |
| the same, `no-dsn` | passed on both, before the changes of the integration review, which are not reached without a DSN |
| `check-phone-uploads.mjs` | iOS 20, Android 16, update 4, none failed. After its export code moved to another file, only the update's part was run again |
| `check-sentry-web.mjs` | passed, after the web's reports changed |
| `try-rules.py --check` | every selector valid, and each deletes something; nine planted mistakes found |
| The web bundle, before and after | the same 64 files of `@sentry/browser` 11.29.0 and one core, 11.29.0; nothing of `@sentry/react-native` or major 10. 452 bytes more compressed, from `names.json` and `dsn.js` |
| Unit tests | frontend 3,892; with the other packages in porch's check of each phase |

Rules were also broken one at a time to see whether a test notices: 86 over steps 2 to 5. The tests missed seven. Five got a test, one was a condition that was not needed and was removed, and for one no way to cause it was found.

## Deviations from Plan

- **Step 5, a real development build.** The plan's test was a release build with the channel `development`. It passed, and would have hidden a fault: the launcher of a real development build takes the channel away. No channel means off now, with the architect's agreement.
- **Step 5, a ninth manifest entry** for metrics, which JavaScript's option does not turn off on Android. The plan had seven, and `auto-init`.
- **Step 5, `make-app.mjs`** is a file beside those of the plan.
- **Step 4, `safeFields`.** The script also wants the project's list of fields that the scrubbers leave alone to be empty. The specification did not ask for it.
- **The root `turbo.json`.** The plan leaves it alone. One comment there had become false, on who reads the Sentry variables, and is corrected. Nothing else in it changed.

## Consultation Feedback

There is no review per plan phase in this project. The full answers are in `codev/projects/534-apps-frontend-crash-reporting-/`. Those below are for the second version; the first version's rounds are in the files of round 1.

### Specify Phase (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: open decisions, a table of every field, a failed proof must stop tester builds, development builds that run updates, the old app's files, one tag for a chain of errors → **Addressed**.
- **Concern**: cut the scratch project → **Rebutted**: the security architect asked for it, and it blocks nothing.

#### Gemini (REQUEST_CHANGES)
- **Concern**: the rules' table, a field name with a space, how JavaScript deletes files, two jobs for an update → **Addressed**.
- **Concern**: cut P12 → **Rebutted**: it stays, for information.

#### Claude (REQUEST_CHANGES)
- **Concern**: the means of the deletion, the new app's own reports, P4 apart from the live proof, one real run of the script → **Addressed**.
- **Concern**: a Sentry project of its own for the phones → **Rebutted**: their JavaScript reports would share it with native crashes, so the tag would be needed there too.

### Plan Phase (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: the owner's decisions before the build, the control of P9, ids in received events, the secret token → **Addressed**.

#### Gemini (REQUEST_CHANGES)
- **Concern**: an early error, two more Android switches, the condition of the update jobs, rules compared by meaning → **Addressed**.

#### Claude (REQUEST_CHANGES)
- **Concern**: an early error is dropped without a word → **Addressed**: it waits for the SDK's `onReady`.
- **Concern**: the token, `auto-init`, what goes and what stays in `scrub.ts`, versions pinned by hash → **Addressed**.

### Review Phase (Round 1)

It read the first version. What it led to and still applies was brought over: a message counts on a stack only where it ends its line, variables that turn an upload off are refused, and the app's own iOS symbols are required.

### Review Phase (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: the privacy page, and the rules in the real project → **Open**, both the owner's, and named above as conditions of the merge.
- **Concern**: the comparison script took a rule whose method or type is a list for a right one → **Addressed**, with two tests.

#### Gemini (APPROVE)
- **Concern**: old numbers of criteria in comments, one sentence in `arch.md` → **Addressed**.

#### Claude (APPROVE)
- **Concern**: a build with updates turned off does report; a deletion that always fails is not transient → **Addressed** in the documents; the behaviour stays.
- **Concern**: time in CI → **Addressed**: 5 minutes 35 seconds for the `frontend` job, with a limit of 10.
- **Concern**: the name of `apply.py` → **Addressed** later: it is `try-rules.py`.

### Integration review

The architect's three lanes and the security architect read the whole change. What it led to:

- A phone's frames and images name one of two files, and no other text can stand there.
- A build and an update are bound to one Sentry project, by the host and number of the DSN; a self-hoster's four values go together, and the upload token goes to `https` only. A DSN's host and port are checked as an address.
- The update workflow tests what a report may contain, on the commit that it publishes, and fails when it cannot tell whether there is a DSN.
- The comparison also holds the device's name, `storeCrashReports` and the project's number. A test holds that the release filters do not fit this app's version.
- The old app's files count as deleted only where the cache folder is the expected one.
- The builds of the checks do not read a developer's `.sentryclirc`.
- The rules for a DSN are in a CommonJS file, so that a build's guard does not depend on the version of Node.

## Lessons Learned

### What Went Well

- The riskiest question came first. Whether JavaScript can delete the old app's files in time was the first step, and would have stopped the project.
- A control for every silence: the deletion off, the SDK's drop defeated, the gate taken out.
- The deletion rules were run with Sentry's own library, which found a wrong selector while the plan was written.

### Challenges Encountered

- **The first version was built before the owner had read what it holds.** This protocol has no approval of the specification. They chose a simpler one, and six built phases were replaced.
- **Checks that were right for the wrong reason**: a wait shorter than the thing it waited for, an update whose id equalled the build's, a development build that was not one.

### What Would Be Done Differently

- Ask the owner about the shape before building, when a change adds native code that somebody has to keep.

### Methodology Improvements

- ASPIR fits when the shape is not in question. Where it adds something that is costly to undo, use SPIR, or send a one-page summary to the owner first.

## Architecture Updates

- Routed: cold — *Error reporting (apps/frontend)* in `arch.md`: the phones' part is written anew. It has the start, the update channel, native crashes and the rules at Sentry, what is off and where, the old app's files, the uploads, and the two checks.
- Routed: hot — only the map line in `arch-critical.md`, which names `plugins/crash-reporting/`. No fact was added or moved: these rules matter only to work on error reporting.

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
- Routed: cold — checks — [From 534] A check for silence needs a run where it is not silent.
  - Applies when: a check says that something is not sent or does not start; does not apply when: it looks for something that is there
  - Came from: something that went right
- Routed: cold — device checks — [From 534] Test the real kind of build, not one that has its settings.
  - Applies when: behaviour depends on how the app was built or launched; does not apply when: the logic reads its input as an argument
  - Came from: something that went wrong
- Routed: cold — native modules — [From 534] An option given in JavaScript may never reach native code.
  - Applies when: an SDK has a native half; does not apply when: the option is only used in JavaScript
  - Came from: something that went wrong
- Routed: cold — over-the-air updates — [From 534] An update made from unchanged code has the build's debug id.
  - Applies when: a check matches by content; does not apply when: ids are drawn at random
  - Came from: something that went wrong
- Routed: cold — error reporting — [From 534] A deletion rule can empty the values and leave the names.
  - Applies when: a scrubber works by path; does not apply when: the event is rebuilt from a list
  - Came from: something that went right
- Routed: cold — error reporting — [From 534] A valid rule can delete nothing.
  - Applies when: a list of rules is kept for another system; does not apply when: a test sees the effect of the code
  - Came from: something that went right
- Routed: cold — configuration — [From 534] Where privacy rests on settings of one place, bind the build to that place.
  - Applies when: a value chooses who enforces a rule; does not apply when: the client enforces it itself
  - Came from: something that went wrong

## Flaky Tests

- Known on macOS only, and not from this work: `apps/auth/tests/social-sign-in.test.ts`, "a body over the bound…" (issue 512). Left running.

## Follow-up Items

- A record that CI can hold of the last run of the check on phones: today nothing notices that it was not run again. First on the list of the reviewers.
- A sign from a phone where the deletion of the old app's files fails at every launch, and which so never reports. Second on their list.
- Whether hangs and Android's "not responding" reports are wanted. They are off.
- The iOS option for C++ exceptions, only with numbers on what it costs; the owner decides.
