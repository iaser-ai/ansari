# What a native crash holds under Sentry's standard setup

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

## Where the two systems differ from what was expected

- **Android does not ask Sentry to leave the IP address out.** The setting is in neither the event nor the envelope. On Android the project's "Prevent Storing of IP Addresses" is the only lock.
- **The installation id is on both systems**, and on Android in two places.
- **Android names the time zone**, which was not on any list.
- **A signal on Android has no app version** (`contexts.app` is absent), only the release.
- **Scope persistence is on by default on Android**: files with contexts and breadcrumbs were in the app's private folder after a crash. With the manifest option `io.sentry.enable-scope-persistence` off, the file with contexts is gone; `breadcrumbs.json` and files with the release, the environment and the SDK's version stay. They are in the cache folder, which is in no backup.

## Names of threads that were seen

- iOS: `SentryCrash Exception Handler (Primary)` and `(Secondary)`, `com.apple.coremedia.…`, `com.facebook.react.runtime.JavaScript`, `hades`.
- Android: those of the system and of libraries, such as `ConnectivityThread`, `DefaultDispatcher-worker-1`, `ExoPlayer:Playback`, `FrescoIoBoundExecutor-1`, `HeapTaskDaemon`.

## A fatal JavaScript error

One report arrived on each system, the scrubbed one from JavaScript, without the planted message. **No native twin arrived**, also not after the next launch.
