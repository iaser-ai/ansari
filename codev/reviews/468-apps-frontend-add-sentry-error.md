# Review: Sentry error reporting in apps/frontend (web)

## Summary

The web app reports unhandled errors, unhandled rejections and `ErrorBoundary` errors to Sentry, through an allowlist that never lets a message, an address, a person or a token out. The web image uploads its source maps and serves none. Built in four phases. Without a DSN nothing changes, so the merge alone turns nothing on. iOS and Android are issue #534.

## Spec Compliance

Web PR:

- [x] W1: the three failures arrive once each from the real export in Chrome, with environment and release (Phases 2 and 4)
- [x] W2: no planted marker in the bytes received; with the scrub cut out, the same search finds them (Phases 2 and 4)
- [x] W3: one `event` item in an envelope, with rebuilt headers and no field outside the allowlist (Phase 2)
- [x] W4: a UUID, an Apple-style code and a token-shaped value never leave in `code` or `name` (Phase 1)
- [x] W5: with no DSN nothing is sent or requested, and the failures behave as before (Phases 2 and 4)
- [x] W6: the build scripts, run for real, fail in every named case; the Dockerfile's stages are held by a test (Phase 3)
- [x] W7: the iOS and Android fingerprints equal the merge base's (Phase 4). Computed at 96f0ad54 in clean copies; the commits since then change no native package, Expo config, script or `.gitignore`
- [x] W8: a captured event carries the map's debug id, and its frame resolves to the original file and line (Phase 4)
- [ ] W9 (after): **open.** The check on staging needs the owner's values and a deployment. The steps are in `RELEASE.md`

Both:

- [x] B1: each new variable is declared where the web build reads it; `turbo.json` already covered them
- [x] B2: the statements that `apps/frontend` has no environment variable or no Sentry are corrected

**Open:** the phones (P1 to P6) are #534.

Also done, by the owner's decisions of 2026-12-24: the new app has its own Sentry project, `ansari-app`; and the privacy page has an entry on crash reports, with its own effective date.

## Deviations from Plan

- **Phase 1:** no fixed list of other code shapes, since no library here needed one.
- **Phase 2:** the logic is in `web-reporter.ts` and the SDK in `web-client.ts`, instead of `client.web.ts`. Two guards were added after the byte-level tests found leaks: the message is cut off a stack before the SDK parses it, and the transport drops any event the scrub did not produce.
- **Phase 3:** the image guard does not print a malformed DSN, in case a secret was pasted there.
- **Phase 4:** `metro.config.js` changed, which the plan did not list. It leaves session replay and the feedback widget out of the web bundle. Without that the SDK's file was 279 kB compressed, above the agreed 220 kB; it is 217 kB. The entry file grew by about 3.9 kB (limit 10 kB).
- **Phase 4:** the plan's staging example, `history.pushState`, gives a rejection and not an unhandled error. `RELEASE.md` has three lines that were tried.
- **Review:** the transport sends a copy of the event taken when the scrub returned it, and a failure while reporting starts is caught.
- **Review:** the Sentry project changed from `ansari-frontend` to `ansari-app`. The lockfile was rebuilt as the base's file plus the Sentry entries, because the install had also re-resolved peers of packages this work does not touch.
- **Review:** `@sentry/browser` went from 10.75.2 to 11.29.0, by the owner's decision, after the three reviews below. From the migration guide and the package's source:
  - `sendDefaultPii` is gone. Its replacement, `dataCollection`, collects everything when unset, and then also asks Sentry to work out the IP address. Every category is turned off by name.
  - The fields of an event are the same as in 10.75.2, before and after `beforeSend`; only the `sdk` block is added after it. The gate and the privacy page's words did not need to change.
  - A `beforeSend` that throws now drops the event. An error after it is still sent without it, so the last gate stays; its control test provokes that case now.
  - The SDK's file was 221 kB, over the limit, because version 11 brings `web-vitals`. That is left out with replay and feedback: 218 kB.
- **Review:** CI's `frontend` job exports with source maps and runs `scripts/check-web-bundle.mjs`, which fails when replay, feedback or `web-vitals` is in the site, and when it has nothing to read. On a real export without the Metro rule it finds 33 files; with the rule, none.
- **Review:** a failure that the limits refuse also asks for the SDK again when others wait, at most once every 10 seconds.

## Consultation Feedback

No review ran per implementation phase; that is the protocol's default. The full answers are in `codev/projects/468-apps-frontend-add-sentry-error/`.

### Specify Phase (Round 1)

#### Gemini (REQUEST_CHANGES)
- **Concern**: sessions and other native features bypass `beforeSend` → **Addressed**: each is named as off.
- **Concern**: the commit variable has no name → **Addressed**: `EXPO_PUBLIC_RELEASE`.
- **Concern**: the no-DSN and production-host rows contradict → **Addressed**: every check applies only with a DSN.
- **Concern**: the `/auth/apple` test will fail → **Addressed**: replaced by a stronger one.
- **Concern**: move the phones to a second spec → **Addressed** later: they are #534.

#### Codex (REQUEST_CHANGES)
- **Concern**: the native scrub is narrower than the allowlist, and image fields are not listed → **Addressed**.
- **Concern**: the architect's stop is not shown as blocking → **Addressed**: a named gate.
- **Concern**: merge criteria are mixed with the owner's checks → **Addressed**: each is marked (merge) or (after).
- **Concern**: a count of suppressed repeats is undefined after the cap → **Addressed**: the counter was removed.
- **Concern**: W5 is ambiguous, and bundle size has no limit → **Addressed**.

#### Claude (REQUEST_CHANGES)
- **Concern**: three existing tests will fail → **Addressed**: named, and extended without weakening them.
- **Concern**: how the native SDK learns its values → **Addressed**: written in at prebuild.
- **Concern**: a stale comment in `packages/types`; unclear version and error rows → **Addressed**.
- **Concern**: keep the count of suppressed repeats → **Rebutted**: two reviewers found it underspecified, and little is lost.

### Plan Phase (Round 1)

#### Gemini (REQUEST_CHANGES)
- **Concern**: the `maps` stage does not declare the DSN, so an upload would be skipped in silence → **Addressed**: declared, and the script fails if the two stages disagree.
- **Concern**: the release above the install breaks the layer cache → **Addressed**.
- **Concern**: Vitest does not resolve `.web.ts` → **Addressed**: `report.ts` stands between.
- **Concern**: the export flag may not pass through the script chain → **Rebutted**: run and shown to work; `prepare` fails without maps.

#### Codex (REQUEST_CHANGES)
- **Concern**: check the debug id on a real event → **Addressed**: W8.
- **Concern**: the phone part is under-specified and belongs in this project → **Rebutted**: the architects made it #534, which writes its own plan.
- **Concern**: the temporary workflow conflicts with the constraint → **Addressed**: agreed by the architects on terms, and removed after its run.
- **Concern**: the privacy step can escape → **Addressed**: done in this PR.

#### Claude (REQUEST_CHANGES)
- **Concern**: nothing enforces W3, and the client's wiring is not described → **Addressed**: `transport.ts`, and tests that require frames.
- **Concern**: `sentry-cli` may not run on Alpine → **Addressed**: a static binary, and the image build ran it.
- **Concern**: `playwright-core` would ship in the image build → **Addressed**: cut.

### Review Phase (Round 1)

#### Gemini (APPROVE)
- **Concern**: the transport sends the event as it is at send time, so a later SDK's change would go out → **Addressed**: a deep copy is taken when the scrub returns it. The security architect and the architect's integration review asked for the same.
- **Concern**: "never throws" does not cover the setup → **Addressed**: caught, with a test.

#### Codex (COMMENT)
- **Concern**: the PR body and this review do not mention `.gitleaksignore` → **Addressed**: three lines pin the made-up tokens the privacy tests plant, ruled false positives by the security architect. No rule is widened.

#### Claude (APPROVE)
- **Concern**: two failures sent in one tick could lose the frames of their causes → **Rebutted**: the SDK reads them before the capture returns. A test holds it now.
- **Concern**: `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_URL` are not in `turbo.json` → **Addressed** in `docs/self-hosting.md`: only the image build reads them. `turbo.json` stays as agreed.
- **Concern**: the version pin for #534 is not a follow-up → **Addressed**: listed below.
- **Concern**: the image was built before two later changes → **N/A**: the PR body says so, and W9 is the proof.
- **Concern**: the privacy words cover more than the web sends → **N/A**: they are the owner's, and cover the phones too.

## Lessons Learned

### What Went Well

- Reading the SDK's source and measuring before planning found the debug-id problem, which would have given successful uploads and unreadable stack traces.
- Asserting on the bytes that left found two leaks that tests of the scrub alone could not.
- Building the real image once, on a branch that never merges, answered what no local test could.

### Challenges Encountered

- **The SDK marked crashes with a cause as handled.** Unit tests were green; the first run in Chrome showed it. Fixed, with a test.
- **The SDK's file was over its limit.** Leaving out only the unused packages stopped all reporting without an error. The SDK's two files that call them had to go too.
- **Fingerprints differed for no visible reason.** A local `.env.local` changed the Expo config. Clean copies agree.

### What Would Be Done Differently

- Measure the SDK's size from the real import, not from an estimate.
- Settle owner's decisions, such as the Sentry project and the privacy wording, before the implementation.
- Check the lockfile's diff in the commit that adds the dependency, not at review.

### Methodology Improvements

- A plan could have a place for a step that waits on a person without blocking the phases. The privacy page had to be described outside them.

## Architecture Updates

- Routed: cold — `arch.md`, new section *Error reporting (apps/frontend)*: the two parts, the scrub, why the transport is the last word, source maps, the token's stages, the Sentry project.
- Routed: cold — `arch.md`, *Reading pages and legal text*: each legal document has its own date, and a wider allowlist needs new privacy words.
- Routed: cold — `arch.md`: the app's environment variables and the `/auth/apple` test, corrected.
- Routed: hot — `arch-critical.md`: one line in the map for the new section. No fact was added, so none was demoted.

## Lessons Learned Updates

All in `lessons-learned.md`, *Error reporting on the web (issue #468)*; the hot file's map names the section. None is cross-cutting enough to displace a hot lesson.

- Routed: cold — testing — [From 468] Count the bytes that left, in the real browser, from the real export.
  - Applies when: a third-party SDK sends data; does not apply when: our own code builds the whole request
  - Came from: something that went wrong
- Routed: cold — privacy — [From 468] An SDK's last hook is not its last step.
  - Applies when: a hook is meant to guarantee what leaves; does not apply when: it only adds information
  - Came from: something that went wrong
- Routed: cold — testing — [From 468] A reporter that swallows its own failures needs a check that it works.
  - Applies when: code is silent by design; does not apply when: its failure is visible to a user
  - Came from: something that went wrong
- Routed: cold — build — [From 468] An upload that succeeds is not a stack trace that resolves.
  - Applies when: Expo, Metro, Sentry packages or the export change; does not apply when: no source map is uploaded
  - Came from: something that went right
- Routed: cold — verification — [From 468] To provoke a failure in a shipped build, break a built-in it calls.
  - Applies when: no test trigger may ship; does not apply when: the failure can be caused through the interface
  - Came from: something that went right
- Routed: cold — build — [From 468] Compute a fingerprint in a clean checkout, and match on what identifies a file, not on a word in its path.
  - Applies when: two commits' fingerprints are compared; does not apply when: EAS computes them
  - Came from: something that went wrong

## Flaky Tests

- `apps/frontend/components/AuthSheet.providers.test.tsx`, not changed by this work: four tests failed once, on assertions made before the sheet had updated, while a browser check and an export ran beside the suite. The file passed three times alone, and the whole suite passed after it. Left running.

## Follow-up Items

- **After the merge:** W9, the check on staging (`RELEASE.md`).
- **#534:** iOS and Android. The EAS environments are shared with the legacy app, which reads the same DSN variable, so a later build of that app would report to `ansari-app`. The phones' allowlist also has the device's model and maker, which the privacy page's words cover only loosely.
- **#534 also needs** a test that `@sentry/browser` stays on the version `@sentry/react-native` depends on, so there is one copy of the core.
- `CONTRIBUTING.md` says the frontend has no test suite. That is out of date and older than this work.
