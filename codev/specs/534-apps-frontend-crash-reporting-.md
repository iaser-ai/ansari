# Specification: Crash reporting on iOS and Android (apps/frontend)

This is the phone half of issue #468. The [#468 spec](468-apps-frontend-add-sentry-error.md) wrote the rules for all three platforms, and its web half is merged. This document says what those rules mean on a phone, what has changed since, and what is still to decide. Where the two differ, this one holds for the phones.

> **Revised on 2026-12-26, on the owner's decision: Sentry's standard setup for native crashes, without Swift or Kotlin code of this project.** The first version scrubbed native crashes on the phone, in native code. What changed is in *What a native crash holds*, *What is lost* and *What the owner does*. What native crashes hold was read from real reports of release builds; the full list is at the end of this document.
>
> **Removed with it, from this branch:** the four Swift and Kotlin files and the plugin code that starts them; the guard that skipped a start; the tag `native_start`; the way of sending over the network when the native part was not started; the native groups in the list of names; `checked.json`, its test and `check-native-scrub.mjs`. *Current State* describes `develop`, not this branch.

## Problem Statement

A crash of the new app on a phone is invisible to us. The web app has reported its failures since #468; the iOS and Android apps report nothing, neither JavaScript errors nor native crashes. The first store release (#528) must not ship without it.

The app carries religious questions and their answers, email addresses, tokens and private links. A report must be useful without carrying any of that. On a phone this is harder than on the web: a native crash is recorded and sent by Sentry's native code, which the JavaScript scrub never sees. Nothing of ours runs on it.

## Current State

- `lib/sentry/start.ts`, the phones' start file, is an empty stub. `ErrorBoundary` already calls `reportCaught`, which does nothing until a reporter is registered.
- `lib/sentry/` holds shared code that names no SDK: the allowlist (`scrub.ts`, `fields.ts`, already with a `native` mode), the limits, and the gate around the transport (`transport.ts`). The web uses all of it.
- The web uses `@sentry/browser` 11.29.0. Expo SDK 58 asks for `@sentry/react-native` `~8.28.0`; 8.28.1 depends on major 10 of the same core (10.75.2). The #468 spec wanted one version for both. The owner's move of the web to major 11 ended that.
- PR #552 (open) replaces the pattern for error names with a fixed list, whose native part is a starting point.
- `.eas/workflows/update.yml` holds a comment where the source-map upload belongs.
- The new app and the released 3.x app share one EAS project, and so its environment variables. The old app reads `EXPO_PUBLIC_SENTRY_DSN` and `EXPO_PUBLIC_ENVIRONMENT`, and reports to its own Sentry project, `ansari-frontend`. The new app reports to `ansari-app` (owner, 2026-12-24).
- This Mac now has the Android SDK and an emulator. The #468 spec was written when it had not.

Read in the source of the pinned versions (`@sentry/react-native` 8.28.1, with sentry-cocoa 9.29.3 and sentry-android 8.57.0), and seen in release builds:

- Started from JavaScript, the SDK takes most switches as options. For the message, the installation id and the device's details it has none. Some Android switches are read from the app's manifest, which a config plugin can write.
- The SDK drops the native copy of a fatal JavaScript error on both systems.
- On iOS, the build step that uploads debug symbols prints an error when the upload fails, but does not itself exit with a failure. The step for source maps does.
- Both apps have the same app id, so the new one installs over the old one and finds its files. Waiting reports and recordings are in a folder named after the DSN, so those of the old app are not picked up. **iOS crash records are the exception**: an unsent crash of the old app is read by the new one.

## Desired State

An unhandled JavaScript error, an unhandled rejection, an `ErrorBoundary` error and a native crash on iOS or Android each reach `ansari-app`, with a stack trace that names our code. JavaScript reports keep the promise of the web: the type of failure, when, where in the app and its code, and versions; never a message. From phones they also say which phone, and its memory and storage. A native crash is Sentry's own report. It says more about the phone, and its message leaves the phone and is deleted by a rule when it arrives at Sentry.

Without a DSN nothing is started or sent, a native build uploads nothing, and the app runs as today. An update is published as before.

### What is reported

| Failure | Caught by | Sent |
|---|---|---|
| Unhandled JavaScript error | JavaScript | Android: at once. iOS: at the next launch, because the app is closing |
| Unhandled promise rejection | JavaScript | at once |
| `ErrorBoundary` error | JavaScript | at once |
| iOS: Mach exception, signal, `NSException`, C++ exception | sentry-cocoa's crash handler | at the next launch |
| Android: uncaught Java or Kotlin exception | sentry-android | at once if the process lives long enough, else at the next launch |
| Android: C or C++ signal | sentry-native | at the next launch |

**The native copy of a fatal JavaScript error must not arrive.** React Native turns such an error into a native crash that holds the whole JavaScript message. The SDK drops it. This is the most important check of all, since most of the app's text is handled in JavaScript.

**Smaller limits.** A C++ exception on iOS arrives without the thread that threw. A crash in C or C++ on Android has the crashed thread only, and no app context. Android can send one report twice under one id: Sentry lists it once, and its counter can say 2.

**Off, by option:** personal data, breadcrumbs of every kind, screenshots, view hierarchy, session replay, the feedback widget, failed-request capture, network tracking, tracing, profiling, logs, metrics, sessions, client reports, app-hang, ANR and watchdog reports.

- The option object is pinned by a test. It is JavaScript, so **an over-the-air update can change what native reporting sends**: that test, and the update job, are part of the privacy lock.
- What JavaScript cannot set and the Android manifest can, a config plugin writes there: scope persistence, the list of libraries, ANR, the root check, the memory limiter, and metrics, which are on by default there and which no option in JavaScript turns off.
- What neither can set is named in the plan, with what it sends when it is on. Swizzling on iOS was expected to be one; the SDK's own parser of options, run on a Mac, takes it, so it is off as well.
- The app's code never puts a user, tag, extra data or context on the scope. A test holds it. The SDK's own Expo part does write there the id, channel and version of the running update, and nothing else.
- **A development build reports nothing, whatever bundle it runs.** A development bundle has no configuration. A published update in a development build is not a development bundle, so the update channel of the build is asked as well: on `development` nothing starts, and neither does anything without a channel. The second is the case that matters: the launcher of a development build takes the build's channel away when it opens an update (found on 2026-12-27, in step 5). So a build that is to report needs a channel, as every build from EAS has; a release build made by hand without one reports nothing. Where the update module itself could not start, a full disk for one, there is no channel either, and the build runs its own bundle: that one reports. The owner sets no DSN in the EAS environment `development`.
- **An update can turn reporting off without a new build**: one constant in the JavaScript, which is not part of the fingerprint. Taking the DSN away would change the fingerprint, and the update would not reach the builds that need it.

### What a native crash holds

| What | iOS | Android | What happens to it |
|---|---|---|---|
| Type of the crash, stack traces, threads and their names, libraries, app and system version, update id | yes | yes | Kept |
| **The message** (`exception.values[].value`) | yes | yes, a cause's too | Can quote a person's text. Deleted on arrival |
| Extra data that code attached to an `NSException` (`contexts.user info`) | yes | no | The same |
| Installation id (`user.id`; Android also `contexts.device.id`), a hash that names the app on this phone (`contexts.app.device_app_hash`) | yes | yes, no hash | Deleted on arrival |
| Phone's model and maker; memory, storage, screen, processor, battery | yes | yes | **Kept** (the owner, 2026-12-26). The fields are listed below |
| Language; on Android also the time zone and the app's permissions | yes | yes | **Kept** (the owner, 2026-12-27). The privacy page names them |
| File paths that hold the id of the app's folder | yes | yes | Kept: a rule cannot cut inside a path. The id names an installation, not a person. So a stored report still holds one id of an installation, though not Sentry's own |
| The phone's own name, breadcrumbs, screenshots, recordings | no | no | Never sent |
| The request not to work out an IP address (`infer_ip`) | yes | **no** | On Android the project's setting is the only lock |

**The device fields of a native crash, one by one** (`contexts.device`, as read from release builds). The owner ruled that maker, model, free memory and free storage are reported, and that language, time zone and permissions are kept, so this part stays as Sentry sends it, but for the fields that a rule deletes.

| | iOS | Android |
|---|---|---|
| Kept: which phone | `family`, `model`, `model_id`, `arch`, `simulator` | `manufacturer`, `brand`, `family`, `model`, `model_id`, `archs`, `chipset`, `simulator` |
| Kept: memory and storage | `memory_size`, `free_memory`, `usable_memory` | `memory_size`, `free_memory` and `low_memory` (not after a crash in C or C++), `storage_size`, `free_storage` |
| Kept: screen, processor, state | `screen_height_pixels`, `screen_width_pixels`, `low_power_mode` | `screen_height_pixels`, `screen_width_pixels`, `screen_density`, `screen_dpi`, `orientation`, `processor_count`, `processor_frequency`, `battery_level`, `battery_temperature`, `charging`, `connection_type`, `online` |
| **Deleted by a rule** | none is sent | `id`, the installation id; `boot_time`, when the phone was started, which with the model tells one phone from another |
| Kept: language, time zone, permissions | `locale` | `locale`, `timezone`; and `contexts.app.permissions` |

**An iPhone's crash report has no free storage and no maker field**: Sentry does not send them there. The maker is Apple in any case. The system's own details (`contexts.os`) are kept, Android's build name with the model in it included.

**JavaScript reports from phones carry a shorter list** (the ruling covers them too, the architect, 2026-12-26). The SDK attaches the device's details to them already, and the scrub lets through exactly thirteen: `arch`, `archs` and `simulator`, which pass on the web too, and ten more: `model`, `manufacturer`, `brand`, `family`, `memory_size`, `free_memory`, `storage_size`, `free_storage`, `locale`, `timezone`. Of the ten, the first four only as plain ASCII of 1 to 40 characters that starts with a letter or digit and goes on with letters, digits, space, comma, dot, underscore, hyphen, plus or round brackets. The next four only as whole numbers, not negative, within the safe range; a number given as text is left out. What does not fit is left out, never cut. No id, `model_id`, name of the phone, battery, orientation, connection or start time: with the model, the start time tells one phone from another. **The source is the first lock, the shape the second.** The scrub takes these only from the device context that the SDK's own integration attaches, where the system's values are, and P7 holds that nothing of ours puts a context on the scope. The shape alone would not do: a short plain text without other signs fits it. Language and time zone pass too, as in native crashes, each by one pattern of its own. `locale`: an ASCII letter, then ASCII letters, digits, underscore or hyphen, 2 to 35 characters in all. `timezone`: an ASCII letter, then ASCII letters, digits, underscore, hyphen, plus and slash, up to 64 characters, with at most two slashes, no two together and none at the end; an offset written with a colon does not fit and is left out. The app's permissions stay out of JavaScript reports. A field that a system does not give is absent. **The web sends none of them.**

### The message of a native crash

Most native crashes have no message. An uncaught exception in native code has one, and it can quote what the code was working on. This is rare, and no case from our app is known.

**The owner decided on 2026-12-26: no native code.** So the message leaves the phone, and a rule deletes it when it arrives at Sentry, before it is stored. The same holds for the installation id. What follows from it for the stores' forms and the terms with Sentry is in *What the owner does*.

### Rules in the Sentry project

They act when a report arrives, before it is stored. They live in Sentry's settings, not in this repository, and our tests cannot see a change there.

| Rule | On |
|---|---|
| Delete | the exception's value; the event's message; `contexts.user info`, names and values; the whole `user`; `contexts.device.id`; `contexts.device.name`, which was never seen; `contexts.device.boot_time`; `contexts.app.device_app_hash`; breadcrumbs; extra; request |
| Prevent Storing of IP Addresses | on |
| Delete the location | `$user.geo.**`, as in the other projects |
| Data Scrubber, default scrubbers | on |
| Store Minidumps As Attachments (`storeCrashReports`) | off, in the project itself: no rule reaches an attachment |
| Filter by release | `chat.ansari.app@1.*`, `chat.ansari.app@2.*`, `chat.ansari.app@3.*`: Sentry compares patterns, not numbers, and the old app is named so on both systems |

- A list of these rules (names and selectors, no values) is in the repository. **A script reads the project's settings through Sentry's API and compares all of them**: the deletion rules, the IP switch, the two scrubber switches, the location rule and the release filter. It is run before every release, once a week, and after a change in the project.
- The list holds the exact selectors. For a name with a space Sentry's grammar takes quotes. **`contexts.'user info'.**` alone is not enough: it empties the values and leaves their names**, which can hold text too. `contexts.'user info'`, without the stars, deletes both, and is on the list. Seen by running Sentry's published rule library (`sentry-relay` 0.8.45) on a captured report.
- What is kept, and could hold text in theory: the name of an exception and of a thread, when code makes them up. None was seen. **No rule can delete a thread's name**: 18 selectors were tried with Sentry's library, `threads.values.*.name` and `**` among them, and none touches it. None is listed, so that the list promises nothing that does not happen. The kinds of names that were seen are in the fixture of P5, and a new kind fails the check on phones.
- Android's name for the system build holds the phone's model. It is kept, as the model is.
- The rules do not reach attachments or recordings, so the options above are not optional.
- **The rule for the exception's value acts on every report in `ansari-app`, the web's too.** Our JavaScript reports hold there the error's code (`INVALID_TOKEN`, an HTTP status, `React #418`), which would be lost. So the code moves to a tag, `error_code`, on all platforms, in the same narrow shape, and **the exception's value is sent empty everywhere** (the architect's decision). What a test reads in the bytes is then what is stored. There is one tag and up to five errors in a chain: **the thrown error's code is taken, else that of the nearest cause that has one**, by the same pairing of names as before. The exception's value is left out, not sent as an empty text. The tag passes the shape through the allowlist in `scrub.ts`; anything else is left out, never shortened. A `code` that holds Apple's authorization code, a UUID or a short token does not arrive in it.

### What is lost against the first version

1. The message of a native crash leaves the phone. If the rule in Sentry is missing or wrong, it is stored.
2. Privacy for native crashes depends on settings in a website. The comparison above is the guard.
3. A crash before JavaScript starts is not reported.
4. If Sentry's own start crashes the app, that repeats at every launch. The first version skipped the start after two failures. An update can turn reporting off, if it can still arrive; whether it can is tested.
5. A crash of the old 3.x app that was never sent could reach `ansari-app`. Its files are deleted before Sentry starts, and the filter by release is the second lock. A record without a release gets that of the running app, so the filter misses it: **for such a record the deletion is the only thing between it and storage.** So this version is not built if the deletion cannot be shown (P9, P10).
6. On Android, only the project's setting keeps the IP address from being stored.
7. A native crash can no longer be held to our list of names. The names come as the system gives them.
8. The web's reports change too: an error's code is in the tag `error_code`, and no longer beside the error's name.

### The rules that do not change

For JavaScript reports the #468 rules hold as written: no message ever; a code only on its narrow shape; no path beyond its last component; an event is dropped if the scrub fails; at most one event a minute for the same failure and 20 per launch, for JavaScript events only. `route` stays web only.

**The message is cut off the stack before it is parsed.** Hermes puts it first, as Chrome does. The rule is the web's; the way the web applies it depends on how major 11 calls its parser, so on the phones it is built and tested afresh. Frames come only from an error's own stack, never from React's component stack.

### Names

They concern JavaScript reports, on all platforms.

- The fixed list of names decides. Another name becomes `Error`, with the tag `name_withheld` = `true`, so that the list can grow from evidence.
- For a cause, the code is taken only from an error with the same original name.
- A new error class of the app is one line in the list. It needs no Mac and no new build.

### Where the scrub runs

- **JavaScript reports:** the shared `scrub.ts` in `beforeSend`, then the shared gate in front of the native transport. Neither file is copied or forked.
- **The message is looked for first when a stack is read**, so a message that begins like a frame is not taken for one. One case is left: a message cut exactly at the end of a line, whose next line has the form of a frame.
- **Native crashes:** nowhere on the phone. JavaScript starts the native SDK with the options above.

### The old app's files

Before it starts Sentry, JavaScript deletes the old app's Sentry folders, once, with `expo-file-system`. The app has that module already, through Expo; it becomes a dependency of its own. Its calls for this are synchronous. That its cache folder is the one both SDKs use is shown, not assumed. The folders: `io.sentry` and `SentryCrash` in the caches folder on iOS, `sentry` in the cache folder on Android. They hold waiting reports, crash records and recordings of conversations. A folder that is not there counts as deleted. If deleting fails, or the marker cannot be written, Sentry is not started on that launch and the next one tries again, so that nothing of the new app is written beside them. Deletion and start are in one function, in that order, and the first does not return before it is done.

**The marker that it was done** is a file in the app's documents folder, not in a cache: neither an update nor a cleared cache removes it. The old folders are the new SDK's as well, so with a lost marker the new app's waiting reports are deleted once. That loses reports and leaks nothing. The documents folder is part of a phone's backup, so a restored phone can have the marker without the deletion having run there. That is harmless: caches are not restored, and the old app cannot be installed over the new one.

### Two Sentry majors, kept apart

The web stays on `@sentry/browser` 11, the phones on `@sentry/react-native` 8, whose own dependencies are major 10. Both are installed, side by side.

- The web start file (`.web.ts`) and the phone start file are chosen by platform when the bundle is made, so each bundle holds one of them.
- `@sentry/browser` is named only in the web's client file, and `@sentry/react-native` only in the phones'. A test holds both.
- A check of the real exports holds that the web bundle has no `@sentry/react-native` and no major 10 core, and the iOS and Android bundles have no major 11 core.
- The shared code names no SDK and works on an event of either major. What the web sends does not change, except for the marker, the stricter pairing of a cause with its code, the device fields that left the allowlist, and the code, which is in a tag and no longer the exception's value.

This replaces #468's rule that both use one version.

### Configuration

| Variable | Holds | Read by |
|---|---|---|
| `EXPO_PUBLIC_SENTRY_DSN_NATIVE` (**new**) | A DSN of `ansari-app` from a **second client key**, made for the phones. Public: it ships in the app | the phones' JavaScript, and the config plugin that adds the uploads |
| `EXPO_PUBLIC_ENVIRONMENT` | `development`, `staging` or `production` | the same, and the web as today |
| `SENTRY_AUTH_TOKEN` | The upload token. Secret | the upload steps on EAS only |
| `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_URL`, `SENTRY_DSN_PROJECT` | For a self-hoster: the Sentry project of their own, all four or none. The last is `<host>/<number>` of its DSN | the config plugin, the guard before a build or update, the comparison script |

**A build is bound to one Sentry project.** What of a native crash is stored, the rules of that project decide. So its ingest host and number are committed (`plugins/crash-reporting/project.json`), and a DSN of any other project fails the build and the update. The comparison script holds that the project it read has that number. Host and number were read from the public JavaScript of the staging web app, so until the owner's run of that script they are a reading. No build is made with a DSN before it.

**Why a new name for the DSN.** Both apps read their variables from the same EAS environments. If `EXPO_PUBLIC_SENTRY_DSN` were set to `ansari-app`, the next build or update of the old app would report there, with its session replays. With a name of its own, the new app never reads the old one. The old app gets no further build or update (owner, 2026-12-25), so once the new name is in use the old one is **removed** from EAS, in all three environments: nothing needs it there, and left behind it could only send the old app's reports to the wrong project. Installed copies of the old app are not affected, since their DSN is built in; they go on reporting to it. The web keeps `EXPO_PUBLIC_SENTRY_DSN`; it is built elsewhere. A key of the phones' own means it can be switched off without silencing the web.

**`EXPO_PUBLIC_ENVIRONMENT` is shared** and must be one of the three exact words. The old app uses it as its Sentry label and to choose its sampling rate (a lower one for `production`), so a changed value would change those: setting `production` where it was not lowers its traces and replays from all to a fifth. This is the one value the two apps share. What it holds now is read first, and a different value is replaced only with the architect's agreement. The EAS environment `preview` holds `staging`.

The DSN and the environment are in the JavaScript bundle, for native crashes too, so an update takes its own values with it. Whether a DSN is set decides the upload steps and the manifest entries, and is part of the fingerprint.

`release` is the native SDK's default, `chat.ansari.app@<version>+<build>`, with the build number as `dist`, for JavaScript and native events alike.

### Source maps and debug symbols

All uploads run on EAS, never on GitHub's runners and never in the app:

| Artifact | Uploaded by | If the upload fails |
|---|---|---|
| iOS and Android source maps | the SDK's step in the native release build | the build fails |
| iOS debug symbols | the SDK's build phase in the release build | the build fails |
| Android: the mapping file that gives Java and Kotlin code its names back | a step in the release build | the build fails |
| Android symbols of the C and C++ libraries in the app | a step in the release build | the build fails |
| Source maps of an over-the-air update | the EAS update job, `upload_sentry_sourcemaps: true` with a DSN and `false` without | the job fails; the update is already published, and a re-run publishes and uploads again |

- Matching is by debug id, so the bundle in the app must carry one. Producing it must leave the web export as it is.
- **We change the SDK's iOS symbol step** so that a failed upload fails the build; as shipped, it does not.
- Uploads carry symbols and maps, never native source files or their paths' contents.
- `SENTRY_ALLOW_FAILURE` is set nowhere. Uploads run in release builds only; a development build uploads nothing.
- The organization and project slugs (`ansari-project-llc`, `ansari-app`) are committed. A self-hoster sets their own with the four variables above. The token goes to that address, so it is `https`, or this machine in the checks.

**The upload token.** It exists only as a *secret* variable on EAS and is read from the environment by the upload tool. No config value, generated file, bundle or log line of ours holds it, and it does not start with `EXPO_PUBLIC_`, so Expo cannot inline it. EAS gives an environment's variables to the whole build job, so install scripts and build plugins on that machine could read it; EAS offers no narrower scope. That is why it is an organization token that can only upload, used for EAS and nothing else.

**Who can start a job that sees it.** An EAS build or update starts from the two GitHub workflows, by hand (`workflow_dispatch`), which needs write access to the repository; or from someone signed in to the EAS account. A pull request, from a fork or not, starts neither. A test holds that these workflows have no other trigger. Anyone who can push a branch and dispatch can run that branch's code with the token, as `RELEASE.md` already says of the Expo token.

### When values are missing or wrong

| Situation | Result |
|---|---|
| No `EXPO_PUBLIC_SENTRY_DSN_NATIVE` | JavaScript starts nothing, so the native part is not started either; no upload in a native build. No other value is needed or checked. The SDK's native library is still in the binary, asleep |
| No DSN, EAS update | Published without an upload, whatever token or Sentry project the EAS environment holds |
| DSN malformed; or, with a DSN, the environment missing or not one of the three | Native builds and the update job fail, naming the variable but not printing the DSN |
| With a DSN: it is of another Sentry project; or one to three of the four variables of a self-hoster are set; or `SENTRY_URL` is not `https` | The same |
| An update whose commit fails a test of what a report may contain, or of which it is not known whether it has a DSN | The run fails, and nothing is published |
| DSN set, token missing | The release build fails at its upload; the update stops before it is published |
| The manifest entries or an upload step could not be put in place | Generating the native project fails |
| Starting Sentry throws in JavaScript | Caught; the app runs without reporting |
| Offline, or Sentry unreachable | The report is stored in the app's private storage and tried again later, up to the SDK's own limit of stored reports |
| A crash while the native SDK starts, or before it | Not reported. It repeats at each launch until an update or a new build |
| Two failures at once | Each is an event of its own. After a fatal JavaScript error, later fatal ones may be lost: the app is closing |
| Development bundle, or a build on the channel `development` or with updates and no channel | Reporting is off, native part included, even with a DSN |
| JavaScript from a later update in an older build | Only offered when the fingerprints match, so the native SDK is the one it was made with. The options are the update's |

### Builds and over-the-air updates

- This adds a native module, so **both fingerprints change**. Builds of the new app made before it receive no update published after it, until a new build is installed. They keep working. The released 3.x app has a fingerprint of its own and is unaffected.
- So after the merge, a new build comes first in each channel, then updates. It must land before the first store build, which would otherwise be a build without crash reporting that no update can give it.
- An update can change the options of the native part, and can turn reporting off. The manifest entries and the DSN's part of the build need a new build.

### What the owner does

**Decided on 2026-12-27, before the build of this version:** the owner agreed to the summary of this document, and language, time zone and permissions are kept, as the device's details are. **Before the pull request leaves draft:** the words of the privacy page.

**To declare:** the installation id leaves the phone on both systems and is deleted on arrival. Apple's label and Google's form ask what is collected, not what is kept, so a device id is declared in both.

**To confirm:** Sentry handles an error's message in passing. Whether Ansari's data processing terms with Sentry cover that is the owner's to check.

**A condition of the merge.** The merge puts the privacy page on the web with the next deploy, and its new sentence says that Sentry deletes an error's message on arrival. So before the merge the rules of the list are set in the real project (steps 1 and 2 below), and the comparison script, run from the pull request's branch, passes against it (step 4). On 2026-12-26 the IP switch was on and the location rule set; the rule for the message was not.

From the moment that rule is set until the web's next deploy, the web's reports arrive without the error's code, since the web that runs now sends it in the field that is deleted. Nothing else is lost, and it ends with the deploy. So the rules are set shortly before the merge.

**In Sentry, steps 1, 2 and 4 before the merge, all of them before any build goes to anyone:**

1. In `ansari-app`, *Settings → Security & Privacy*: turn on "Prevent Storing of IP Addresses", "Data Scrubber" and "Use Default Scrubbers", add the deletion rules of the table above under "Advanced Data Scrubbing", and set "Store Minidumps As Attachments" to "Disabled".
2. *Settings → Inbound Filters*: filter the releases below 4.
3. Make a second client key, for the phones, and an organization token for EAS that can only upload.
4. A read-only token for the comparison script, kept by whoever runs it.
5. The main architect reads who may change the project's settings, since the privacy of native crashes now rests on them. **From then on, before every release and once a week:** the comparison script is run, and Sentry's audit log is read for changes to the project's settings.

**In EAS:** read what the three environments hold, and who is a member; remove `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_URL` if they are there; then set the DSN, the environment and the token in `preview`. No DSN in `development`.

**Proof with the real project, before a build goes to a tester:** the comparison script is run once more first.

6. One native crash of each kind on both systems, and its stored report read back: no message, no extra data, no user, no `contexts.device.id`, no time of the phone's start, no IP address, no location. The random name of the app's folder stays in the file paths, and the names of threads are read. The issue's title is read too, and the project is searched for the planted text. The text is planted in the message, in a cause's message, and in the names and values of the extra data. The tag `error_code` of a JavaScript report is still there. **If one of these fails, no tester gets a build.**
7. Once, in a scratch project with the IP setting off, one Android crash read back: is an address stored? The answer is written into this document.
8. The filter by release, three ways: the release of the old Android app is dropped, that of the old iPhone app is dropped, and a 4.x release of the new app is not.

**Then:** the check on real phones, one update to `preview`, removing the old DSN name from EAS, the same three values in `production`, and the stores' privacy declarations. These now include the device details.

## Success Criteria

**(merge)** must hold before the PR merges. **(owner)** needs the owner's values, the real project or a real phone.

- [ ] P1 (merge). In release builds on an iOS Simulator and an Android emulator, against a local collector, each JavaScript failure arrives exactly once, scrubbed, also after a relaunch.
- [ ] P2 (merge). **No native copy of a fatal JavaScript error arrives**, with private text planted in its message.
- [ ] P3 (merge). Each native crash kind arrives, in an envelope with one item of type `event`: iOS signal, Mach exception, `NSException` with and without extra data, C++ exception, Swift `fatalError`; Android signal, Java exception with a cause.
- [ ] P4 (merge). Private text planted in native crashes is found only in fields that the repository's list of rules names, with a selector that Sentry's grammar allows. A new place fails the check. That the rules work is proof 6.
- [ ] P5 (merge). The names of all fields that arrive are held by a fixture for each system, pinned to the SDK's version. A new name fails the check, and another version of the SDK fails CI until it was run. The names in the envelope's header are held too. This notices a new field; it does not stop one.
- [ ] P6 (merge). No breadcrumb, attachment, recording, session, client report, log or phone name arrives. Every option is shown to take effect in native code, by what arrives or by the option's value there.
- [ ] P7 (merge). A test pins the option object; another holds that nothing is put on the scope.
- [ ] P8 (merge). Without a DSN, nothing is started or sent. **A development build made with a DSN starts nothing either**, shown by a run on both systems: a native crash in it leaves no Sentry folder and sends nothing, with a release build of the same values as the control. The same for a development build that runs an update, given to it by a local stand-in for the update server.
- [ ] P9 (merge; **if it cannot be shown, this version is not built and the owner is asked again**). Over the real 3.5.0 app with a waiting report, a recording and an unsent crash: nothing of it arrives, on both systems. What the old app left is listed before the upgrade, and a new report arrives after it. A stand-in for the old app does not count. A deletion that was interrupted is finished at the next launch, and the new app's own waiting reports stay. With the deletion turned off, what arrives is written down, with its release.
- [ ] P10 (merge; the same condition). The deletion ends before the native start, in every launch of the check. When it fails, Sentry is not started. No native part of Sentry starts by itself before JavaScript: a crash planted before the bundle loads leaves no record.
- [ ] P11 (merge). Uploads as before: source maps, symbols and mapping file, for builds and updates, or a failure; the app's own iOS symbols among them; an update uploads only with a DSN and stops before it is published without a token; the ids equal those in the events.
- [ ] P12 (merge, for information). The app fails at each launch, planted in the start: whether an update that turns reporting off still arrives is shown with a local stand-in for the update server, and written down. That such an update has the fingerprint of the build is held by a test.
- [ ] P13 (merge). The tag `error_code` holds only the narrow shape, on every platform; planted codes that are private do not arrive. The web's recorded bytes and the list of names that may arrive have it. The web: its bundle holds nothing of the phone SDK, and what it sends changes only by the marker, the stricter pairing, the device fields and the code in the tag `error_code` instead of the exception's value.
- [ ] P20 (merge). A JavaScript report from a phone holds of the device's details only the exact list, each in its shape. An email, a path, a question with its question mark and a text of 41 characters, planted in each text field, and text in each number field, do not arrive; nor does another field, such as the name, the id or the permissions. For language and time zone, near-misses of the pattern do not arrive either. The web's scrub drops the ten that are the phones' alone, and its recorded bytes do not change by them. They come from the event's device context alone: the same names planted anywhere else in an event or its hint do not arrive.
- [ ] P14 (merge). The comparison script finds a missing, a changed and an added rule, against recorded answers of the API, one with the IP switch off among them.
- [ ] P15 (merge). No Swift or Kotlin of ours ships, and the generated project's own has no `fatalError` or similar text built from data. No generated project allows plain HTTP.
- [ ] P16 (merge). Every document says what is true now, the privacy page in the owner's words included.
- [ ] P19 (owner, **before the merge**). The rules of the list are set in the real project, and the comparison script passes against it.
- [ ] P17 (owner). The proofs 6 to 8 above, before any tester has a build.
- [ ] P18 (owner). Real phones, readable stack traces, and an update.

## Constraints

- `scrub.ts`, `fields.ts`, `limits.ts` and `transport.ts` are shared. They are reused, not forked.
- The work stays in `apps/frontend`, with documents in `RELEASE.md`, `docs/` and `codev/`, and the lockfile. Nothing in the root `turbo.json`, `.github/`, the other apps or packages. The package has a `turbo.json` of its own, for the documents and workflows that its tests read.
- **No Swift or Kotlin of ours** (owner, 2026-12-26). Test builds in a throwaway copy may plant some; none ships.
- **Nothing in Sentry or EAS is created or changed by this work.** Those steps are the owner's.
- `app.config.ts` gets the manifest entries and the upload steps. `eas.json` does not change.
- `@sentry/react-native` is pinned to 8.28.1, inside Expo's range for the SDK.
- `tests/no-test-switch.test.ts` counts every environment read and allows no test trigger. The new reads, in `app.config.ts` and in the phones' configuration, are added to its list and count. Deliberate failures come from local builds or a branch that is never merged, never from shipped code.
- The Android emulator is shared: it is started only after asking.
- No production build and no update published on EAS as part of this work. Updates in the checks come from a local stand-in.
- `expo-file-system` becomes a direct dependency, in the version that Expo brings.
- An update's two ways, with and without the upload of source maps, are two jobs of the workflow with a condition, since a condition is documented for a job and an expression for that parameter is not.
- No interface text but the privacy sentence that the owner approves, no binary file in a commit. The gates are the owner's.
- **A release build reaches the local collector** over `127.0.0.1`, forwarded to this Mac for the emulator. Where the system refuses plain HTTP, the local test build alone gets an exception (P15 holds that none ships).
- **CI has no Mac and no Android build.** It runs the JavaScript tests, the pinned options, the version of the field list, and the generation of both projects. What arrives from a phone is seen only by the local scripts.
- Reach and limits: the native SDK is downloaded from GitHub and Maven when the app is built, so the build machine needs both. iOS and Android versions supported stay Expo SDK 58's.

## Assumptions

- Expo's update job uploads with the organization and project given by the config, and can read a *secret* variable. Its documentation says that secrets are for Build and Workflows jobs on its servers, and does not name the update job; the plan has the fallback. This is seen working only in P18.
- The privacy page's words change for native crashes, in the owner's words. The page's date moves; the Terms' version does not, and nobody is asked again.
- Sentry applies deletion rules before it stores a report, as it documents. Proof 6 shows it.

## Solution Approaches

### JavaScript errors

**1. The SDK's own `Sentry.init` with the features turned off.** The documented way. It turns on some thirty integrations; the scrub and gate would hold, but the SDK would still read what we never send, and each upgrade could add to it.

**2. The SDK's client with a short list of its integrations, chosen by name (recommended).** The way the web part works. What is not named does not run. The cost is that the integrations needed for readable frames and update ids must be named, which P1 and P8 show.

**3. Our own sender, without the SDK in JavaScript.** Fewer parts, but storing reports while offline and before the app closes is exactly what the SDK's native bridge gives.

### Native crashes

**1. The SDK's standard setup, started from JavaScript, with rules in the Sentry project (the owner's decision, 2026-12-26).** No native code of ours to keep. The cost is under *What is lost*.

**2. The same with a small native callback that empties messages.** About fifteen lines each of Swift and Kotlin. The message and the installation id would never leave the phone. Rejected by the owner: no native code.

**3. A full scrub on the phone, in Swift and Kotlin.** The first version, built and proven. Nothing private left the phone. Dropped by the owner: about 600 lines of native code for a rare case.

### Telling the two apps apart

**1. A DSN name of its own (recommended).** The new app never reads the old app's DSN, which is removed once the new one is in use. The environment's name stays shared, and is changed only after reading it.
**2. Commit the DSN.** It is public, but self-hosted builds would then report to us.
**3. Set the shared name and accept old-app reports in `ansari-app`.** The old app sends session replays, so this mixes in just what the new project was made to be free of.

### One Sentry project or two

**1. One, `ansari-app`, for the web and the phones (the architect's decision).** The rule that deletes messages then takes the web's error codes too, so they move to a tag. **2. A project of its own for the phones.** The phones' JavaScript reports would still share it with their native crashes, so the tag would be needed there anyway, and there would be two sets of rules to keep.

### The two majors

**1. Keep both (recommended, and decided by the architect).** **2. Move the web back to 10:** undoes an owner's decision. **3. Move the phones to 11:** no such release of the phone SDK exists.

## Open Questions

**Critical, for the owner**

- The words of the privacy page.

**Important**

- Does a rule reach `contexts.user info`, whose name has a space? In Sentry's published rule library it does, names and values (2026-12-26). That Sentry's own servers do the same is shown in proof 6; if not, it is shown that nothing in the app and its modules raises an `NSException` with data attached. That is weaker, and the owner is told so and asked again.

## Test Scenarios

1. P1 to P6 on both systems, with a question, an email, a name and a token planted.
2. The same failure 100 times in a minute sends one event; 30 different ones send 20. A failure while offline arrives later.
3. The upgrade over 3.5.0, with the deletion on, off and failing.
4. Each row of *When values are missing or wrong*.
5. The web's own checks, before and after.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A rule in Sentry is missing, wrong or changed later | Medium | High | The comparison script before each release; the stored reports are read back before the first tester |
| An update turns an option on by mistake | Low | High | The pinned option object; the field list on both systems |
| A new SDK version adds a field | Medium | High | The version is pinned; the fixture fails |
| The native copy of a JavaScript error comes through after an upgrade | Low | High | P2, at every upgrade |
| Sentry's start crashes the app for everyone | Low | High | `preview` on real phones before `production`; P12 |
| The old app's crash reaches the new project | Medium | Medium | Deletion, then the filter |
| The check on phones is not run after a change | Medium | High | Written in `RELEASE.md`; a record that CI can hold is the main follow-up |

## References

- Issue #534 and its comments; #468 (spec, plan, review), #552, #528, #529, #267
- `codev/resources/arch.md`, "Error reporting (apps/frontend)"; `RELEASE.md`, "Native builds and updates" and the error reporting section
- Source of `@sentry/react-native` 8.28.1, sentry-cocoa 9.29.3 and sentry-android 8.57.0
- Expo: "Using Sentry"; pre-packaged jobs, `upload_sentry_sourcemaps`

## Appendix: every field of a native crash

What was measured, not what is required.

Read from the bytes of release builds with `@sentry/react-native` 8.28.1, started from JavaScript with the switches off, at a local collector on 2026-12-26. iOS Simulator: a signal, an `NSException` without and with `userInfo`, a Swift `fatalError`, a C++ exception. Android emulator: a signal (`SIGSEGV`), a Java exception with a cause. A fatal JavaScript error on both. Every envelope held one item of type `event`. Each crash arrived once, but for one Java exception that Android sent twice.

"Rule" is a removal rule in the Sentry project. No option was found, in the source that was read, for a field marked "rule".

| Field | iOS | Android | Shape | Can hold a person's text | Removable by |
|---|---|---|---|---|---|
| `exception.values[].value` | yes | yes, the cause's too | free text | **Yes**, in every kind that has a text | rule |
| `contexts.user info` | yes | no | the `userInfo` of an `NSException`: names and values that code chose | **Yes**, the planted text was here too, in the name and in the value | rule |
| `exception.values[].type`, mechanism | yes | yes | `NSRangeException`, `SIGSEGV` | A name that code makes up | kept |
| `user.id` (installation id) | yes | yes | UUID | No; identifies an installation | rule |
| `contexts.device.id` | no | yes | the same id after a Java exception, another one after a signal | No; identifies an installation | rule |
| `contexts.app.device_app_hash` | yes | no | 40 hex digits | No; identifies the app on this phone | rule |
| `contexts.app.app_id` | yes | no | UUID of the build | No | kept |
| Paths: `debug_meta.images[].code_file`, `frames[].package` | with the container's id | with the install folder's name | `/…/<UUID>/Ansari.app/…`, `/data/app/<random>/base.apk` | No; identifies an installation | not removable without losing the field |
| `contexts.device`: model, brand, manufacturer, family | model, family | all | `iPhone18,3` | No | rule |
| Memory, storage, screen, processor | yes, no storage | yes | numbers | No | rule |
| `contexts.device.locale` | yes | yes | `en_AU` | Says something about the person | rule |
| `contexts.device.timezone` | no | yes | `Continent/City` | Says roughly where the person is | rule |
| Battery, charging, connection, orientation, boot time | low-power mode only | yes | numbers, `wifi` | No | rule |
| `contexts.app`: name, start time, in the foreground | yes | yes | date | No | rule |
| `contexts.app.permissions` | no | yes | `granted` for each | Says what the person allowed | rule |
| `contexts.os`: version, build, kernel, rooted | yes | yes; the build holds the model | text of the system | No | rule |
| `threads.values[].name` | yes | yes, after a Java exception | names of queues and libraries | Only if code puts it there; none seen | rule |
| Registers and memory addresses | yes | addresses | hex | No | rule |
| `modules` | no | yes | the app's libraries and versions | No | manifest option `io.sentry.send-modules`: none arrived with it |
| `contexts.ota_updates`, `trace`, tags | yes | yes | ids of the update and of the trace | No | kept |
| Breadcrumbs, screenshots, view hierarchy, replay, sessions | none arrived | none arrived | | They would | options, off |
| The phone's own name | not there | not there | | Yes | |
| `sdk.settings.infer_ip` | `never`, in event and header | **missing in both** | | | see below |

### Where the two systems differ from what was expected

- **Android does not ask Sentry to leave the IP address out.** The setting is in neither the event nor the envelope. On Android the project's "Prevent Storing of IP Addresses" is the only lock.
- **The installation id is on both systems**, and on Android in two places.
- **Android names the time zone**, which was not on any list.
- **A signal on Android has no app version** (`contexts.app` is absent), only the release.
- **Scope persistence is on by default on Android**: files with contexts and breadcrumbs were in the app's private folder after a crash. With the manifest option `io.sentry.enable-scope-persistence` off, the file with contexts is gone; `breadcrumbs.json` and files with the release, the environment and the SDK's version stay. They are in the cache folder, which is in no backup.

### Names of threads that were seen

- iOS: `SentryCrash Exception Handler (Primary)` and `(Secondary)`, `com.apple.coremedia.…`, `com.facebook.react.runtime.JavaScript`, `hades`.
- Android: those of the system and of libraries, such as `ConnectivityThread`, `DefaultDispatcher-worker-1`, `ExoPlayer:Playback`, `FrescoIoBoundExecutor-1`, `HeapTaskDaemon`.

### A fatal JavaScript error

One report arrived on each system, the scrubbed one from JavaScript, without the planted message. **No native twin arrived**, also not after the next launch.
