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
