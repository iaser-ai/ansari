# pir-530: required-update and maintenance screens (apps/frontend, iOS and Android)

## Plan (2026-12-24)

- The check is a plain `fetch` with no bearer and a 5 s timeout, at start and on background to active.
- The blocking screens replace the app instead of covering it: a native `Modal` presented later would go
  above any cover. The gate sits in `RootLayout`, directly inside
  the auth provider, so #484's terms card unmounts with the rest.
- The update notice is not a toast: toasts are at `zIndex` 1000, above #484's card at 500.
- The server's minimum is compared with the binary's own build number (`CFBundleVersion` /
  `versionCode`), counted by EAS. Only builds on the `production` channel act on the version answers.
- Open: the actual EAS counters need someone signed in to EAS to compare with the released builds.
- Revised after the architect's review: a small conflict with #484 in `RootLayout` is expected; the
  takeover is announced once (`onAppBlocked`) so #484's waiting question can be dropped; "Try again" on
  the maintenance screen; the brief flash of the app at start is stated and accepted.
