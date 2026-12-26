# air-529 thread: phone build guard for the API and auth addresses

- 2026-12-25: The guard is `apps/frontend/scripts/check-phone-env.mjs`, its own script. The pair rule and
  the production hosts come from `check-web-env.mjs`; the web check's behaviour is unchanged.
- Rules: the production channel needs exactly `https://api.askansari.ai` and `https://auth.askansari.ai`.
  Development and preview are checked after the staging defaults are applied. An unknown channel is held
  to the production rule; an unknown build profile fails.
- Where it runs: builds, as the `eas-build-pre-install` script on the EAS worker; updates, as a job in
  `.eas/workflows/update.yml` that names the update's own EAS environment and that the publish `needs`.
  Not in `app.config.ts`: the config is also evaluated on the GitHub runner that only dispatches, which
  has none of the EAS environment's values, so a check there would fail every good dispatch or be skipped.
- Checked with the EAS worker's own published packages (`@expo/build-tools` 28.5.0 and `@expo/steps`), run
  locally over the real `package.json` and `update.yml`: 5 profiles and 3 channels, each with unset,
  staging, mixed and production values. No run on EAS itself.
- `package.json` scripts are an input of the native fingerprint, so the new script changes the runtime
  version: earlier binaries get no updates published after this. In RELEASE.md.
- An `eas update` typed by hand skips the workflow, so nothing checks it.
- Review: no message shows a rejected value any more, on any channel (a pasted credential would land in
  the build log); the web check's messages are unchanged. RELEASE.md now asks for plain text variables
  (checked in Expo's documentation) and for finding the check's `ok` line in the EAS log of the first
  production-internal build and the first production update, because a check that never ran also fails nothing.
- 2026-12-26: The staging hosts moved beside the production ones in `check-web-env.mjs`; `build.yml` says where
  a build's addresses are checked. The owner approved the `pr` gate for PR #564; merging into `develop`.
  Still to confirm on EAS: the `ok` line in the first production-internal build and the first production update.
