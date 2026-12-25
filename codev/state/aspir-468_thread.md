# aspir-468: Sentry in apps/frontend

## Specify (2026-12-24)

- Order of work, from the architect: web first and complete on its own, then iOS and Android; the phone part may become a second PR.
- Extra stop: when the plan is written, the exact lines for `turbo.json`, `.github/`, the EAS workflows and `app/_layout.tsx` go to the architect, and no implementation code is written until the answer.
- Read the SDK's source instead of trusting the docs. The finding that shaped the design: `@sentry/react-native` removes `beforeSend` and `beforeBreadcrumb` before starting the native SDKs, so a JavaScript scrub never sees a native crash. Native crashes get their own scrub, in native code.
- Expo SDK 58 wants `@sentry/react-native` `~8.28.0`; npm's `latest` is 8.41.0.
- Web uses `@sentry/browser` alone, so the web part adds no native module and should not move the fingerprint.
- Recommended project (replaced on 2026-12-24, see Review): reuse `ansari-frontend`, the old app's. Not checked by me that it exists; it is on the owner's list.
- No Android SDK on this Mac: the Android run needs an EAS `preview` build.
- Review round: three reviewers asked for changes, and the architect and security architect sent notes. One revision answers all. Main changes: two PRs (web, then phones); a narrow shape for error codes and names, because this app has a `code` that holds Apple's authorization code; native paths cut to the last component; release-health sessions off in the native options, since they never pass `beforeSend`; the upload token in build stages of its own.
- Railway does not support secret mounts in Dockerfile builds, so the token is a build argument.
- Checked in the Android SDK source: a C/C++ crash is replayed from the outbox as an event and does reach `beforeSend`; other item types there do not.
- The privacy page is with the owner. No legal text changes until the answer.

## Plan (2026-12-24)

- Measured first. Two surprises. (1) Expo writes a debug id into the exported file but not the code that puts it on events, and `sentry-cli inject` then skips the file: uploads would succeed and traces stay unreadable. Removing Expo's id first fixes it. (2) The native fingerprint hashes `package.json` `scripts` and `.gitignore`, so the web PR must not touch either.
- The whole browser SDK is about 195 kB compressed, because Metro does not drop unused code. So a small listener starts early and the SDK is a separate file loaded when idle.
- The porch phases cover the web PR only, so that PR gets the gate and the merge task. Part B's route is the architect's decision.
- Stopped before code: the exact Dockerfile and workflow lines are with the architect.
- Plan review done; one revision. The best catch: the `maps` stage did not declare the DSN, so an upload could have been skipped in silence. It is declared now, and the script fails if the two stages disagree.
- The architects lifted the stop. The phones are issue #534. The image build on `review/468-image` is agreed, on terms.

## Implement

- Phase 1, the allowlist: done. The repo scans caught two things my scoped runs did not cover (a platform variable's name in a test, an English sentence in a list). `apps/repo-scans` is now part of my scoped runs.
- Phase 2, web reporting: the byte-level tests found two leaks that `beforeSend` cannot stop. (1) In Chrome a stack starts with the message, and the SDK parses a message line that looks like a frame, so text could leave as a function name. The message is cut off first. (2) When the SDK's own pipeline throws, it sends that error without calling `beforeSend`. The transport now drops any event the scrub did not produce. Each has a control test that shows the leak without the guard.
- Phase 3, the web image: done. The image was built on GitHub's runner from `review/468-image`, with dummy values and no secret: https://github.com/iaser-ai/ansari/actions/runs/51521189956. (1) Upload refused: the build fails, at the upload. (2) No DSN, with a token passed: builds, uploads nothing. (3) Upload accepted: builds, and the local server received both maps. In 2 and 3 the served folder has no map, and the token is in neither the image's files nor its history; the same search finds a planted token and a planted map. So `sentry-cli` does run on Alpine. The workflow is removed from the branch.
- Phase 4, the proof: `apps/frontend/scripts/check-sentry-web.mjs` exports the app as the image does, drives Chrome and reads the bytes a local collector received. It passes, in about ten seconds, and its control (the scrub cut out of the served file) finds every marker.
  - It found a defect the unit tests had missed: for an error with a cause, the SDK put how it was caught on the innermost cause and marked the thrown error as handled. Fixed, with a test that fails without the fix.
  - The SDK's file was 279 kB compressed, not the 195 kB estimated, and over the agreed 220 kB. `metro.config.js` now leaves session replay and the feedback widget out of the web bundle: 217 kB. This file was not in the plan. Leaving out only the packages stops the whole SDK in silence; the browser check fails on that.
  - The entry file is 3.6 kB larger (1,081,553 to 1,085,126 bytes compressed; the limit is 10 kB).
  - A tab older than a deployment gets the page instead of the SDK's file. Then nothing is reported, the file is not asked for in a loop, and the app is unaffected.
  - The staging check uses three built-ins, one per kind of failure; the lines are in `RELEASE.md`. `history.pushState` gives a rejection, not an unhandled error as the plan assumed.
  - Fingerprints must be computed in a clean copy: a local `.env.local` changes them. There, both equal the merge base's.
  - Still open until someone has the values: W9, the check on staging.

## Review (2026-12-24)

- The owner decided that the new app has its own Sentry project, `ansari-app`, for all three platforms. `ansari-frontend` in Sentry stays with the legacy app. The same word is this app's pnpm package name, which does not change.
- The lockfile had also dropped or moved peer suffixes of packages this work does not touch. It is the base's file plus the Sentry entries now, and a frozen install accepts it.
- The owner approved the words of the privacy page's new entry on crash reports. The page has its own effective date now, 2026-12-24; the terms and their date, 2026-10-06, did not change, and a test holds both. Compared with the allowlist field by field: everything a web report holds is covered by the entry.
- PR #536 is open as a draft. The secret scan matched the made-up tokens of the privacy tests; the security architect ruled them false positives and three lines pin them.
- Security, the architect's review and Gemini all named the same gap: the transport sent the event as the SDK had left it. It sends a deep copy from the moment of the scrub now, with tests for a value added and a value changed at any depth.
- Reviews: Gemini and Claude approve, Codex comments. One disagreement, whether causes lose their frames when failures are sent together, was settled by a test: they do not.
- `develop` was merged in after #538; only `lessons-learned.md` conflicted, and both sets of lessons are kept.
- The owner asked for the latest Sentry, `@sentry/browser` 11.29.0. Version 11 collects every kind of data that is not turned off, so each kind is turned off by name. What an event holds did not change, compared field by field between the two packages. One control test stopped leaking, since the SDK now catches a `beforeSend` that throws; another path still leaks, and the control uses it. `web-vitals`, new in 11, put the SDK's file over 220 kB and is left out of the web bundle.
- Two additions after a review of the upgrade. The browser check now fails when replay, feedback or `web-vitals` is in the bundle; without the Metro rule it does. And a failure that the limits refuse (a repeat within a minute is one) now asks for the SDK again when others wait for it; before, a page whose first download failed could keep them until it closed.
- The first test that needed the SDK could time out on a cold import, and its event then broke the next test. Reproduced with a slowed import; the SDK is loaded before the tests now.
- The bundle check runs in CI now, on the export the `frontend` job already made: `check-web-bundle.mjs` needs no Chrome. Without the Metro rule it finds 33 files. The maps add one comment line to each script and nothing else. Locally, empty `dist` first: Turbo restores a cached export over what is there.
- Tries for the SDK are at least 10 seconds apart while failures wait, so a page that fails in a loop offline does not ask in a loop.
- 2026-12-25: the owner ruled that the PR merges (app-12). The privacy page's date moves to the day of the merge, 2026-12-25; the terms' date stays. `develop` was merged in after #541, #542 and #543; only the map line in `lessons-critical.md` conflicted, and it keeps both additions.

## Verify (2026-12-25, before the merge)

- The owner's approval was relayed and recorded; the human verify gate was not asked for.
- Ran on the PR's head, `6bbbce56`: `node scripts/check-sentry-web.mjs` in `apps/frontend`, which exports the app as the image does, serves it and drives Chrome. It passed. The three provoked failures arrived once each, with the right environment, release and debug id, and their maps name the source lines. No planted marker was in the bytes, and nothing was sent without a DSN. With the scrub cut out, the same search found every marker.
- Then a plain export with no DSN, opened in headless Chrome: the home page renders, `/privacy` shows "Effective Date: 2026-12-25" and `/terms` shows 2026-10-06.
- Left for after the merge: the staging check in `RELEASE.md`, which needs the DSN and the upload token on the staging web service. iOS and Android are #534.
