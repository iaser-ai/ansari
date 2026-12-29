# Review: Google and Apple sign-in, end to end (#466)

## Summary

Every platform now signs in with Google and Apple by posting an ID token to `/sign-in/social`, and Ansari's own verifier checks the token. The web uses Google's rendered button and Apple JS. iOS uses native Google and Sign in with Apple. Android uses native Google. Deleting an account that signed in with Apple first disconnects it at Apple. Built in eight plan phases on better-auth 1.7.29, in draft PR #478. Everything is optional per provider and per environment: with no ids set, nothing changes. **No native build was ever run, by EAS, GitHub or locally, and no real-device check either.** The plan's native build stop check was never run: the owner approved the PR on 2026-12-15 without it and ruled out the GitHub-dispatched build (Departures row 17). The phone step stays stopped, and the builds remain owed before any native release.

## Native development builds: NOT RUN (owed before any native release)

The plan made two EAS development builds a condition of the PR's readiness (Departures row 15). That later became three local builds on the owner's Mac from `builder/spir-466` at 15f091e7. **None of them was run by anyone.** The owner approved the PR on 2026-12-15 without them (Departures row 17), so the condition was waived, not met.

**The plan's native build stop check (phase 6 step 0, then row 15) was never run. The owner decided that**, in two rulings relayed by the architect on 2026-12-15:
- 02:42 UTC: he approved the `pr` step without any phone build.
- 02:57 UTC: the GitHub-dispatched phone build check is not run either, and nothing is created in GitHub for it (no build environment, no token).

**So no phone build of any kind exists for #466: not on EAS, not from GitHub, not locally.** The phone step stays stopped. No further work is done on the native Google or Apple code, and no native build or release step is started, until the owner reopens it. The server and web work go on.

| Build | Variables | Result |
|---|---|---|
| Android | none needed | **not run** |
| iPhone, Google and Apple on | `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`, `EXPO_PUBLIC_APPLE_SIGN_IN=true` | **not run** |
| iPhone, nothing set (the case `app.config.ts`'s Podfile block exists for) | none | **not run** |

The three builds remain owed **before any native release**: a store build, or any binary carrying the new native modules. RELEASE.md's #466 section says so.

What did run, in phase 6 step 0 on `spike/466-native-build-check` (69bf7646):
- Versions: `react-native-nitro-google-signin` 2.3.1, `react-native-nitro-modules` 0.37.2, `expo-apple-authentication` 58.0.3, `expo-crypto` 58.0.9.
- `expo prebuild` (Expo CLI 58.1.21) passes for iOS and Android. It generates the native projects and compiles nothing; this machine has no Android SDK or Xcode.

So whether the native modules compile and link on Expo SDK 58 / React Native 0.88.1 is **unverified**. The Google library asks for React Native ≥ 0.76 with no upper bound. Its `compatibility.json` lists up to 0.87, and only for its 2.0.x line, so the pairing is untested, not unsupported. If a build fails, nothing further is built on the Google library until the architect decides.

## Spec Compliance

**Server** (real database, real ID tokens signed by test keys, only the providers' key endpoints stubbed)

- [x] Google tokens for the web, iOS and Android audiences are accepted (Phase 2; `packages/auth/tests/social/verify.test.ts`, `sign-in.integration.test.ts`).
- [x] Each listed bad token gets 401 and writes no row: foreign `aud`, `azp` outside the list, no `azp`, wrong issuer, expired, older than an hour, wrong algorithm, bad signature, not a JWT (Phase 2; `verify.test.ts`, `sign-in.integration.test.ts`).
- [x] Apple tokens for the bundle id and the Services ID are accepted; a foreign audience is 401 (Phase 2).
- [x] Nonce: missing or short is 400; a mismatch is 401 with no user and no session; Apple's SHA-256 form is accepted (Phases 2–3).
- [x] New person: one user row, one account row with every token column null, one session. `/token` mints a `{sub, sid}` JWT that apps/api accepts (Phases 2–3; `apps/auth/tests/social-sign-in.test.ts`).
- [x] New person with no name: names null, `name` is `User` (Phase 2; `profile.test.ts`).
- [x] Returning person: same user id; email, names and account row unchanged, also when the provider's email changed (Phase 2; `updateAccountOnSignIn: false`).
- [x] Two concurrent first sign-ins: one user and one account row. The loser's 401 `OAUTH_LINK_ERROR` becomes the fixed 503, and sending it again signs in (Phases 2–3; Departures row 8).
- [x] The existing-email refusal holds for each listed kind of account, with no row changed (Phase 2; `disableImplicitLinking`).
- [x] S1: only `/sign-in/social` moves to used; the 53-path inventory holds with and without providers; `/callback/*` and `/error` stay refused (Phase 3; `packages/auth/tests/config/routes.test.ts`).
- [x] The route's one spelling: every variant answers 404 and reaches neither better-auth nor a verifier, with the exact path in the same test (Phase 3).
- [x] S2: every refused request shape is 400 and reaches no verifier and no outbound request (Phase 3; `social-sign-in.test.ts`, `social-sign-in-refuse.test.ts`).
- [x] S6 limits: the refusal limit and the request ceiling answer 429; successful sign-ins do not spend the refusal limit; an unknown-key burst causes at most one key request per 30 s per provider (Phases 2–3; `jwks-cache.test.ts`, `social-sign-in-keys.test.ts`).
- [x] S6 key age: a new key is fetched once; a removed key stops after 1 h; with the endpoint down, a cached set keeps working to 2 h (Phase 2; `jwks-cache.test.ts`).
- [x] S7: Sentry request data carries no token, nonce, email or name; the role line holds only the client header and two roles (Phases 2–3).
- [x] Configuration pins: audiences equal the env-derived sets; `disableImplicitLinking: true`; no `requireEmailVerification`; `updateAccountOnSignIn: false` (Phase 2; `packages/auth/tests/social/config.test.ts`).
- [x] An account with no password can set one by the reset flow, sign in with it, and still reach it by its provider (Phase 2; `sign-in.integration.test.ts`).
- [x] S10 server: 204 only for the caller's own Apple `sub`; another Apple ID is 409 `APPLE_ID_MISMATCH` with nothing revoked; Apple unreachable or refusing is 502 with one alert (Phase 4; `apps/auth/tests/apple-revoke.test.ts`, `apple-revoke-sentry.test.ts`).
- [x] S10 configuration: unset → 404 and `apple_linked` false; partial or malformed → the same, boot succeeds, one warning names only the variables at fault (Phase 4; `apple-revocation-config.test.ts`, `apple-revoke-env.test.ts`).
- [x] S10 spelling and limits: every account path answers only its exact spelling; apps/api's calls and the released app's path still answer (Phase 1; `account.test.ts`, `apps/api/tests/auth/account-client-real-service.test.ts`).
- [x] `apple_linked`: apps/api's `getAuthAccount` accepts it and returns the same object; false without Apple and when revocation is off (Phase 4).

**Frontend** (vitest)

- [x] Provider modules: every failure before a token is `unavailable`; a cancel is `canceled`; a Google token without this attempt's nonce is never sent; the payload key set is exact (Phases 5–6).
- [x] The Google library contract test loads its installed JavaScript with only the native boundary stubbed (Phase 6; `google-library.contract.test.ts`).
- [x] A social sign-in sends exactly `POST /sign-in/social` then `GET /token`, and never `/get-session` (Phase 5; `social-sequence.test.tsx`).
- [x] `lib/auth/api.ts` against a real apps/auth for each section 1 answer; the server's message is never shown (Phase 5; `apps/auth/tests/frontend-client.test.ts`).
- [x] The resolved dynamic app config equals `app.json` in every existing field (Phase 6; `app.config.test.ts`).
- [x] `AuthSheet`: buttons per platform and configuration, the busy state, copy per failure, closing on success (Phases 5–6).
- [x] The trimmed-id rule: a blank or padded iOS id never reaches the iOS sheet (Phase 6).
- [x] Carried over from #406 with section 7's changes: the nonce helper's tests and the Apple adapter's three results (Phases 5–6; `crypto.test.ts`, `apple.ios.test.ts`).
- [x] No test switch in the shipped app: the scan finds none and fails on a planted one (Phases 5–6; `tests/no-test-switch.test.ts`).
- [x] Error text containing "cancel" is `unavailable` on every platform file (Phases 5–6).
- [x] Deletion with Apple, one test per rule: cancel, 409, 502, 5xx, no answer, 404, and revoked-then-delete-fails (Phase 7; `delete-with-apple.test.ts`, `DeleteAccountScreen.apple.test.tsx`, `delete-with-apple.sequence.test.tsx`).

**On real devices, against staging: none run yet.** These run after the native builds and the merge, per RELEASE.md's #466 section.

- [ ] The `azp` record (O7): the first real Google sign-in on web, iPhone and Android each writes the role line. *Pending; lines to be copied here.*
- [ ] The owner accepts Google's web button from screenshots (O8). *Pending.*
- [ ] iPhone, Apple: new account with name, returning sign-in, Hide My Email, cancel. *Pending.*
- [ ] iPhone, Google: the system sheet, then signed in. *Pending.*
- [ ] Android, Google: real-key build and a Play internal-track install. *Pending.*
- [ ] Web: Google and Apple on desktop Chrome, Safari, Firefox and on mobile Safari and Chrome. *Pending.*
- [ ] Sign out, then Google again: the account chooser appears. *Pending.*
- [ ] With the ids unset: no provider button, email as today. *Pending (covered by tests, not yet on a device).*
- [ ] Deleting an Apple account on a real iPhone removes Ansari from the Apple ID's list (O9). *Pending.*

**Documents**

- [x] `arch.md` (Authentication, Monorepo, Frontend), `arch-critical.md` by displacement, `docs/self-hosting.md`, the operator runbook (`docs/social-sign-in-runbook.md`), and RELEASE.md's per-environment release steps (Phase 8).

## Deviations from Plan

The plan's "Departures from the approved spec" table (rows 1–16) is the record. The PR body has one line per row. Rows that arose during implementation:

- **Row 8 (Phase 2–3):** the race loser's real answer at 1.7.29 is 401 `OAUTH_LINK_ERROR`. It appeared only once the test held both requests after their email lookup. apps/auth turns it into the fixed 503.
- **Row 9 (Phase 3):** better-auth applies its origin check to email sign-in only. Ansari applies the library's own `formCsrfMiddleware` to `/sign-in/social`.
- **Row 10 (Phase 3):** a key outage with no usable set gives the fixed 503, uncounted. A verifier throw would have been swallowed into a 401.
- **Row 11 (Phase 4):** S10's `redirect_uri`, the choice of token to revoke, and the app's answer to each status, from Apple's docs read on 2026-12-08.
- **Row 12 (Phase 6):** the late-result rule covers closing the sheet only. Backgrounding drops nothing.
- **Row 13 (Phase 5):** `submitProviderToken(provider, idToken)` replaces `loginWithProvider`, because Google's web button is callback-shaped.
- **Row 14 (Phase 6):** `app.config.ts` removes the Apple entitlement that Expo's auto-applied plugin adds, unless `EXPO_PUBLIC_APPLE_SIGN_IN=true`.
- **Row 15 (Phase 6):** the native code was written before the EAS builds ran. The build stop rule moved from phase 6 to the PR (above).
- **Row 17 (review phase):** the builds became local builds on the owner's Mac (three cases, from `builder/spir-466` at 15f091e7), and then were not run. The owner approved the PR on 2026-12-15 without them. Row 15's condition was waived, not met, and the builds are owed before any native release.
- **Row 16 (Phase 7):** Apple JS also loads on the delete page once `apple_linked` is `linked`, and no tap waits for it.

Other changes against the plan:
- **Phase 1:** the plan's real-service test of apps/api's account client was first skipped, then built after review (`account-client-real-service.test.ts`).
- **Phase 5:** the native Google placeholder is `google.tsx`, not `google.ts`. Metro resolves `google.ts` before `google.web.tsx`.
- **Phase 6:**
  - the shared crypto pieces moved to `crypto-shared.ts`, because on native `./crypto` resolves to `crypto.native.ts`;
  - `Dockerfile.web` takes only the two web ids, so Guideline 4.8's check cannot fail a web export;
  - every iOS build gets the Google library's three Podfile lines, copied from its plugin.
- **Phase 7:** the app's `revokeApple` uses plain `fetch`, and only a 204 counts as revoked.
- **#470:** the every-route raw-log fix moved to #470 (architect). Until #477 merged, this branch kept a narrow handler on the exact social path, shaped like #477's exports; #477's `alerts.ts` was taken byte for byte in 1d2c05fb. **Done:** #477 merged into develop as 5b223ae1. The swap commit after the merge removed the local handler and `errorMeta`, uses #470's `authHandler` (behind `withoutSocialSignIn` on the general route, and renamed to `social-sign-in` on this path), and passes the service's one reporter to `socialSignIn`, the account router and the key caches. The failing-session-insert test now asserts that nothing is printed raw (negative-checked against `onAPIError: { throw: false }`).

**Adjacent fixes, in the PR body:**
- The account router answers only its exact spellings (Phase 1).
- `/auth/apple` is a fixed static page in the web container's Caddyfile (Phase 5).
- `blocked-paths.test.ts` now sends its path variants raw (b06d127e).

## Consultation Feedback

The Gemini lane was skipped in every round (all 24 Gemini files say "LANE_SKIPPED: agy CLI not found"), so each round below has Codex and Claude only. No output file is empty and none carries a CONSULT_ERROR. Two Claude outputs (Specify round 1, Phase 3 round 1) carry the consult tool's "working tree changed during the review" warning.

### Specify (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: S3 requires `azp` on every Google token, but Google documents it only when presenter and audience differ. → **Rebutted**: the strict rule was kept and put to the owner as Q8 with both options; the owner ruled for the strict rule in 1398affe, and a first-sign-in role-line record per platform now stops the release if a platform omits `azp`.
- **Concern**: D3b does not fit the real deletion path (the app calls apps/api, which deletes app data before calling apps/auth). → **Addressed**: D3b was redesigned as a separate apps/auth endpoint, `POST /api/account/apple/revoke`, called before the unchanged delete (70923376).
- **Concern**: S6 gives cached provider keys no maximum age. → **Addressed**: S6 now sets one fetch per 30 s per provider, a 1-hour maximum age, 1 hour of grace on a failed refresh, and tests for key addition and removal (70923376).

#### Claude (REQUEST_CHANGES)
- **Concern**: No crypto module is named for the nonce and Apple's SHA-256, so the native path can only reach `unavailable`. → **Addressed**: `expo-crypto` on iOS and Android and Web Crypto on the web are named in the spec (70923376).
- **Concern**: D1-A's copy sends passwordless (other-provider) accounts to a password. → **Addressed**: one copy points to the earlier sign-in method or Forgot password, and the provider-to-provider case is in D1-A's cost (70923376).
- **Concern**: Apple's name mapping contradicts the spec's own fact table (joined string vs first/last). → **Addressed**: the two fields are read separately from the request and a joined name is never split (70923376).
- **Concern**: S3's `azp` check and S6's key cache silently make Ansari the ID-token verifier. → **Addressed**: S3 now says Ansari verifies, `jose` becomes a direct dependency, and the risk table carries it (70923376).
- **Concern**: The 10/min per-IP rule ignores carrier NAT on the app's direct calls. → **Addressed**: refusals (10/min) and all requests (60/min) are limited separately, and Q6 states the reasoning (70923376).
- **Concern**: Web account deletion under D3b is unspecified. → **Addressed**: web and iOS ask Apple for a code; Android cannot (70923376).
- **Concern**: D3b and the better-auth upgrade are separable; record the driver or split them. → **Addressed**: the upgrade moved to #467 (5b8414e5, feb96da0); D3b stayed by the owner's D3 ruling (9f198e15).

### Plan (Round 1)

No rebuttals file exists for this round; dispositions come from the plan revision 98d4551d ("Plan: address iteration-1 reviews").

#### Codex (REQUEST_CHANGES)
- **Concern**: Phase 4 does not say how the revoke body is parsed while keeping the check order. → **Addressed**: the plan adds a bounded handler-local read (exactly `application/json`, 2 KB, exact shape, one fixed 400) that runs only after the off/JWT/budget/session checks (98d4551d).
- **Concern**: A promise-shaped `ProviderResult` cannot fit Google's rendered GIS button, which only calls back. → **Addressed**: the plan defines `submitProviderToken` with a callback path for web Google, nonce renewal, late-callback handling and the observable failures (98d4551d).
- **Concern**: Phase 6 deleting `app.json` breaks `lib/page-metadata.test.ts` and docs. → **Addressed**: `app.config.ts` now sits beside the kept `app.json` and only adds to it (98d4551d).
- **Concern**: The "run once with the guard disabled" mutation checks can be cut. → **Addressed**: replaced by non-vacuity assertions in the same test (the exact request reaching the route) (98d4551d).

#### Claude (COMMENT)
- **Concern**: S6's refusal limiter counts in `after`, but before-hook throws never reach `after`. → **Addressed**: the fact is pinned by a test, and each refusing layer records its own refusal (98d4551d).
- **Concern**: S8's origin check on `/sign-in/social` is in no acceptance criterion. → **Addressed**: phase 3 gained the trusted/untrusted Origin criterion (98d4551d).
- **Concern**: No phase checks Apple's CSP/popup-origin needs before they go into `arch.md`. → **Addressed**: added to phase 5 (98d4551d), done there and recorded in arch.md as partly unconfirmed (dcfbfc52).
- **Concern**: Phase 3 does not say how the social limiter composes with the existing hooks or what it keys on without `X-Real-IP`. → **Addressed**: `createPerimeterHooks` composes both, and a missing IP uses one `no-ip` bucket outside production (98d4551d).
- **Concern**: The apple-revoke alert's own tally has no reusable mechanism. → **Addressed**: the plan names the `createFixedWindowTally` extraction (98d4551d), taken in 1d2c05fb.
- **Concern**: An exact `jose` pin diverges from the repo's `^6.2.9`. → **Addressed**: changed to `^6.2.9` (98d4551d).
- **Concern**: `app.config.test.ts` cannot compare against an `app.json` that phase 6 deletes. → **Addressed**: `app.json` is kept (98d4551d).
- **Concern**: Phase 5 is oversized and mixes the sign-in and deletion chains. → **Addressed**: split into phases 5 (web sign-in), 6 (native sign-in) and 7 (deletion), making 8 phases (98d4551d).
- **Concern** (minor): near-vacuous `check-web-env` test, no native-bundle provider-script check, no "cancel"-text case, unstated `application/json` strictness. → **Addressed**: each is now in the plan (98d4551d).

### Phase 1 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: The planned real-service test of apps/api's `getAuthAccount` and `deleteAuthUser` is missing. → **Addressed**: `apps/api/tests/auth/account-client-real-service.test.ts` runs both against the real apps/auth (8bab5716).
- **Concern**: Not every refused spelling is tested with and without a query string. → **Addressed**: `spellings()` in `apps/auth/tests/account.test.ts` appends `?x=1` to every variant (8bab5716).

#### Claude (APPROVE)
- **Concern** (comment): No drift guard ties `ACCOUNT_SPELLINGS` to the router's routes. → **Addressed**: a test walks the router stack and compares it with `ACCOUNT_SPELLINGS` (8bab5716).
- **Concern** (comment): The real-service call test was replaced by a spelling pin. → **Addressed**: same as Codex's first point (8bab5716).
- **Concern** (comment): The query cross-product is only partly covered. → **Addressed**: same as Codex's second point (8bab5716).

### Phase 1 (Round 2)

#### Codex (APPROVE)
No concerns raised.

#### Claude (APPROVE)
- **Concern** (minor): The literal `/API/ACCOUNT/me` spelling is not in the matrix. → **Addressed**: added in 08e5a53d.
- **Concern** (minor): A `canonicalPath` of null falls through and relies on `blockedPaths` running first. → **Addressed**: the account guard now refuses an undecodable target itself, with a direct test (08e5a53d).
- **Concern** (minor): The real-service test lives in apps/api, not the planned file; name it in the PR body. → **N/A**: a PR-body item; the PR is not open yet. The builder thread records the placement.

### Phase 2 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `jwks-cache.ts` checks only `kty`, so a 200 with broken key material replaces and renews the cache. → **Addressed**: every key needs a `kid` and the RSA keys must import before the set is swapped in, with regression tests (1f8553d8).

#### Claude (APPROVE)
- **Concern** (note): `isKeySet` should require a string `kid`. → **Addressed**: same fix as Codex's point (1f8553d8).
- **Concern** (note): The race loser's 401 `OAUTH_LINK_ERROR` will get the wrong copy in phase 5. → **Addressed**: by the architect's ruling, phase 3's handler turns the race loser into the fixed 503 (ae153a0e; arch.md "Social sign-in").
- **Concern** (note): Record in `arch.md` why `VerifiedTokens` exists and that it holds raw ID tokens briefly. → **Addressed** (review phase): phase 8 missed it. arch.md's social sign-in section now explains the hand-over, that it holds raw ID tokens in process for at most 60 s, and why no unverified token reaches the profile step.

### Phase 2 (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: `validKeySet()` ignores `alg`, `use` and `key_ops`, so a key unusable for RS256 can replace the cache. → **Addressed**: every key is resolved for RS256 through the verifier's own `createLocalJWKSet` resolver (5de42536).
- **Concern**: `VerifiedTokens` prunes only on `put()`, so an orphaned raw token can stay past 60 s. → **Addressed**: each put schedules its own unref'd expiry, and take prunes too (5de42536).

#### Claude (APPROVE)
- **Concern** (minor): All-or-nothing key-set validation; consider dropping bad keys instead. → **Rebutted**: kept as deliberate in round 2 (later reversed by the architect; see round 3).
- **Concern** (minor): The JWKS fetch timeout is unpinned. → **Addressed**: the recording-fetch test asserts an `AbortSignal` (5de42536).

### Phase 2 (Round 3)

#### Codex (REQUEST_CHANGES)
- **Concern**: A repeated verification of one token resets a shared timestamp and keeps an older orphan alive past 60 s. → **Addressed**: each hand-over carries its own put time, with a regression test (4616f1eb).

#### Claude (APPROVE)
- **Concern** (comment): An unreachable JWKS endpoint gives bare 401s with no log, and they would spend phase 3's refusal budget. → **Addressed**: in phase 3, a key outage answers the fixed 503, is never counted, and is reported under its own `where` (9bb7f63f, 1c829805).
- **Concern** (comment): All-or-nothing key sets are an availability cliff. → **Addressed**: by the architect's ruling the cache keeps the RS256-usable keys and drops the rest (96a2b8c3).
- **Concern** (nit): The `VerifiedTokens` class comment is detached. → **Addressed**: moved back onto the class (4616f1eb).

Phase 2 was force-advanced by porch at its 3-iteration ceiling (9a962259). Claude approved all three rounds; Codex's round-3 point was fixed in 4616f1eb, which no model reviewed (the architect was asked to read it).

### Phase 3 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: An extra untrusted `callbackURL` gets 403 from the origin check instead of S2's fixed 400. → **Addressed**: apps/auth runs `isSocialSignInBody` on a bounded body read before better-auth (1c829805).
- **Concern**: Key-outage 503s are logged and reported on every request, against S6. → **Rebutted**: by the architect's ruling they stay ordinary 5xx reports (floored per `where` after #470), now under their own `where`; S6 was reworded (1c829805).
- **Concern**: `OPTIONS` on a variant spelling answers 204, not the empty 404. → **Addressed**: a spelling check before `corsFor` answers variant preflights with the empty 404, tested from trusted and untrusted origins (6bb21a21, 1c829805).

#### Claude (REQUEST_CHANGES)
- **Concern**: The key-outage 503 is logged and reported per request. → **Rebutted**: as Codex's second point (architect's ruling; own `where`, 1c829805).
- **Concern**: The "provider not configured → 404" row is untested over HTTP. → **Addressed**: `apps/auth/tests/social-sign-in-unconfigured.test.ts` (1c829805).
- **Concern** (minor): `INVALID_REQUEST_BODY` duplicates `INVALID_SOCIAL_REQUEST`. → **Addressed**: apps/auth imports it from `@ansari/auth` (1c829805).
- **Concern** (minor): `arch-critical.md`'s "ROUTER_RULES all false" is now wrong. → **Addressed**: arch-critical names the `/sign-in/social` exception (dcfbfc52).

### Phase 3 (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: The refusal limiter peeks and then records, so concurrent refusals can exceed 10 a minute. → **Addressed**: each refusal is counted atomically with `consumeWindow` as it is answered, and the 11th is a 429 (8c8625a7).
- **Concern**: The 60/min ceiling misses requests apps/auth refuses itself. → **Addressed**: every request is counted at the edge first, with a mixed-request test (8c8625a7).

#### Claude (COMMENT)
- **Concern**: A database-outage redirect becomes a 503 that is never logged or reported. → **Addressed**: a 3xx is logged and reported under `social-sign-in` before the rewrite (8c8625a7).
- **Concern**: The production no-IP guard and the `no-ip` bucket are untested. → **Addressed**: `social-sign-in-no-ip.test.ts` (8c8625a7).
- **Concern** (minor): The social rules are missing from `LONGEST_WINDOW`. → **Addressed**: both are now in its list (8c8625a7).
- **Concern** (minor): The S2 rows landed in `social-sign-in.test.ts`, and `.builder-state.md` lists a file that did not change. → **Rebutted**: the architect accepted the placement; `.builder-state.md` is untracked working state, not part of the PR.

### Phase 3 (Round 3)

#### Codex (APPROVE)
No concerns raised.

#### Claude (APPROVE)
- **Concern** (minor): Method-mismatch 404s on the exact path spend the refusal budget, undocumented. → **Addressed**: documented in arch.md's social sign-in limits (dcfbfc52).
- **Concern** (minor): The 60/min ceiling is counted twice (edge and router); say which binds. → **Addressed**: arch.md says the edge binds first (dcfbfc52).
- **Concern** (minor): Dead `x-target` indirection in the test helper. → **Addressed** (review phase): removed; `post` sends to the route's path directly.
- **Concern** (minor): `?src` with no value is admitted but unpinned. → **Addressed** (review phase): pinned. A bare `?src` is admitted and stores `registered_via = 'invalid'`, the #87 sentinel for a present but malformed client id, as email sign-up does; no query stores null.

### Phase 4 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Blank or whitespace revocation variables count as unset and give no warning. → **Addressed**: presence is judged before trimming, with blank-value tests (18da6d01).
- **Concern**: The revoke route leaves an unread oversized body's connection open. → **Addressed**: body helpers moved to `apps/auth/src/http/body.ts`, and the route closes the connection, with an endless-body test (18da6d01).

#### Claude (REQUEST_CHANGES)
- **Concern**: Nothing tests the `env → resolveAppleRevocation → accountRouter` wiring. → **Addressed**: `apps/auth/tests/apple-revoke-env.test.ts` covers the full and partial env sets (18da6d01).
- **Concern** (non-blocking): The Apple revocation `JwksCache` has no `'apple'` label and is a second instance. → **Addressed** (label) / **Rebutted** (second instance kept by design to avoid coupling the account router to the auth instance) (18da6d01).
- **Concern** (non-blocking): The revoke content type is exact while `/sign-in/social` admits a charset; no client rule for an iOS 400. → **Addressed**: both routes share `isJsonMediaType` (18da6d01), and the architect added a client rule for every revoke answer to spec section 5 (ffff4882).
- **Concern** (non-blocking): No `Connection: close` on an oversized body; `boundedBody` imported across routes; an `apple-web.ts` comment claims a page that does not exist. → **Addressed**: all three fixed (18da6d01).

### Phase 4 (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: Refusals before the body is read (off, JWT, budget, session) leave an endless upload's connection open. → **Addressed**: `destroyUnreadOnFinish` on the whole path, with endless-body tests for 404/401/400 (2cda3999).

#### Claude (APPROVE)
- **Concern** (minor): `if (!apple) return;` would hang. → **Addressed**: it answers the empty 404 (2cda3999).
- **Concern** (minor): The iOS-with-no-bundle-id branch is untested. → **Addressed**: a Services-ID-only test (2cda3999).
- **Concern** (minor): No pin on the revoke 429's `X-Retry-After`. → **Addressed**: pinned as 1–3600 s (2cda3999).
- **Concern** (minor): Unread-body lingering on pre-shape refusals is service-wide. → **Addressed** for this route by `destroyUnreadOnFinish`; other routes stay bounded by Node's `requestTimeout` (2cda3999).

### Phase 4 (Round 3)

#### Codex (APPROVE)
No concerns raised.

#### Claude (APPROVE)
- **Concern** (minor): A JWKS outage during revoke reports `stage: 'token', appleStatus: 200`, ambiguous with a failed verification. → **Addressed**: documented as a known ambiguity in arch.md (dcfbfc52).
- **Concern** (minor): `resolveAppleRevocation(getEnv())` runs even when `options.account.apple` overrides it. → **N/A**: left as is. The override exists for tests; in production the call is the only source, and it costs one parse at boot.
- **Concern** (minor): The 5-an-hour budget is spent before the shape, origin and not-linked checks. → **Addressed**: documented in arch.md as the spec's order (dcfbfc52).

### Phase 5 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: A GIS credential from a closing (still-mounted) or reopened sheet can bypass the late-result guard. → **Addressed**: each opening is an epoch, the button is keyed by it, a closed card drops credentials, and the token's nonce claim must match, with mount-during-exit tests (57f37435).

#### Claude (APPROVE)
- **Concern**: A theme or width change re-initialises GIS with a new nonce, stranding an in-flight credential. → **Addressed**: GIS initialises once per client id and mount; theme and width only redraw (57f37435).
- **Concern**: `onUnavailable` can fire after a credential, and a failed re-init leaves the old nonce bound. → **Addressed** (a failed re-init clears the nonce, 57f37435) / **Rebutted** (the unavailable line after a credential stays, since the button really is unusable then).
- **Concern**: `loginWithProvider` became `submitProviderToken` with no departures row. → **Addressed**: plan departures row 13 (4ff01856).
- **Concern**: Add `app.config.ts` to `no-test-switch.test.ts` when phase 6 lands. → **Addressed**: phase 6 added `app.config.ts` to `SHIPPED` and its env reads to the allowed list in `apps/frontend/tests/no-test-switch.test.ts` (67231d46).
- **Concern**: The `Co-authored-by` trailer on the commit carrying `lib/auth/crypto.ts` was unverifiable. → **Addressed**: present on 77d7f3b4 (checked).

### Phase 5 (Round 2)

#### Codex (APPROVE)
No concerns raised.

#### Claude (APPROVE)
- **Concern** (minor): The comment above `onGoogleCredential` says the button remounts on reopen, but it remounts at close. → **Addressed**: comment corrected in phase 8 (dcfbfc52; now `AuthSheet.tsx:381-382`).
- **Concern** (minor): A 401 on the first `/token` after a successful post shows "Couldn't reach Ansari". → **Addressed**: documented in arch.md as deliberate (dcfbfc52).
- **Concern** (minor): `tests/bundle-providers.test.ts` runs two `expo export`s in the ordinary suite. → **N/A**: the test is plan-mandated and stays in the ordinary suite. Its cost is measured on PR #478's CI (frontend job) and recorded under Follow-up Items.

### Phase 6 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Sign-out fires `clearGoogleAccount()` without waiting, so the next Google attempt can race it. → **Addressed**: the next attempt waits for the clearing, bounded at 3 s, with call-order tests (2c828947).

#### Claude (COMMENT)
- **Concern**: The 4.8 throw in `app.config.ts` can fail a web export given the iOS client id. → **Addressed**: `Dockerfile.web` takes only the two URLs and the two web ids, pinned by `tests/web-image.test.ts` (2c828947).
- **Concern**: `google.native.ts` dereferences `statusCodes.SIGN_IN_CANCELLED` in a catch, which could throw. → **Addressed**: read defensively, tested (2c828947).
- **Concern**: `checkPlayServices()` relies on the library default dialog. → **Addressed**: now `checkPlayServices(false)`, explicit (2c828947).
- **Concern**: The EAS half of step 0 (RN 0.88.1 vs the library's tested range) is still outstanding. → **N/A**: gates the PR's approval request per plan departures row 15; still open (O5).

### Phase 6 (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: After the 3 s timeout the attempt goes ahead while `signOut()` is pending. → **Addressed**: every clearing is tracked and a timeout ends the attempt as `unavailable` without touching Google (996f8e83).

#### Claude (COMMENT)
- **Concern**: `jwt.ts` uses `atob`, which React Native may lack. → **Addressed**: base64url decoded without `atob`, tested with `atob` removed (996f8e83).
- **Concern**: The contract test does not pin `checkPlayServices`'s flag parameter. → **Addressed**: pinned against the installed declaration (996f8e83).
- **Concern**: Nothing pins Apple's `ERR_REQUEST_CANCELED`. → **Addressed**: `apple-library.contract.test.ts` derives it from the installed sources (996f8e83).
- **Concern**: Stale "arrives in phase 6" comments in `apple.ts` and `google.tsx`. → **Addressed**: reworded as fallbacks (996f8e83).
- **Concern**: `clearing` is not reset after a timeout. → **Rebutted**: under Codex's fail-closed rule a hung clearing must keep blocking; a late finish removes it.

### Phase 6 (Round 3)

#### Codex (REQUEST_CHANGES)
- **Concern**: iOS builds without a Google iOS client id miss the library's required Podfile entries. → **Addressed**: `app.config.ts` adds the same Podfile block itself, proved by real `expo prebuild` in three configurations (f09633b8).

#### Claude (COMMENT)
- **Concern**: An Apple-only iOS build autolinks GoogleSignIn without the plugin's Podfile patch. → **Addressed**: same fix as Codex (f09633b8).
- **Concern**: No contract pin for the native nonce pass-through. → **Addressed**: pinned against the installed Swift and Kotlin (f09633b8).
- **Concern**: `clearingsFinished()` sits outside `startGoogleSignIn`'s try. → **Addressed**: moved inside (f09633b8).
- **Concern**: `.env.local.example` does not warn that the iOS id without Apple fails every export. → **Addressed**: it now says so (f09633b8).

Phase 6 was force-advanced by porch at its 3-iteration ceiling (ebaa6bd0). Round 3's points were all fixed in f09633b8, which no model reviewed; the architect read it and accepted it. The EAS builds (O5) remain open.

### Phase 7 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Every 409 is treated as `APPLE_ID_MISMATCH`. → **Addressed**: only 409 with that code stops a deletion; other 409s delete (64cda3e0).
- **Concern**: Every 2xx is treated as revoked. → **Addressed**: only 204 is a revocation; `revokeApple` uses `fetch` directly to see the status (64cda3e0).

#### Claude (COMMENT)
- **Concern**: Apple JS loads inside the web tap, so the first revoke popup is likely blocked. → **Addressed**: `prepareAppleCode()` preloads it when `apple_linked` is linked (64cda3e0).
- **Concern**: The web `loadScript` branch of `requestAppleCode` is untested. → **Addressed**: `apple-code.web.test.ts` covers preload, a tap before load, and load failure (64cda3e0).
- **Concern**: The page test runs only with client `ios`. → **Addressed**: a `web` row added (64cda3e0).
- **Concern**: `DeleteAccountScreen.test.tsx`'s `useAuth` double lacks `freshAccountToken`/`checkSession`. → **Addressed**: added, and `apple-code` mocked explicitly (64cda3e0).

### Phase 7 (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: Preloading is fire-and-forget, so a quick tap still awaits the script before the popup. → **Addressed**: `readyAppleAuth()` makes a tap before the script loads `unavailable` at once, so no tap waits; applied to sign-in too (9b05e838).

#### Claude (APPROVE)
- **Concern** (minor): `checkSession`'s error is not guarded on the 401 path. → **Addressed**: its failure cannot change the session-ended answer, tested (9b05e838).
- **Concern** (minor): A spurious 401 shows "session has ended" for a live session. → **Rebutted**: the spec prescribes it for a 401.
- **Concern** (minor): Opening the screen mints one extra `/token`. → **Rebutted**: `apple_linked` must be read with a fresh JWT, or revocation would be skipped.

### Phase 7 (Round 3)

#### Codex (REQUEST_CHANGES)
- **Concern**: `remove()` awaits a pending `apple_linked` read before the popup, losing user activation. → **Addressed**: the confirm button stays busy until the read resolves, tested with a slow read (e5b1e9e8); the read was later bounded at 5 s and made unable to reject (50016760).

#### Claude (APPROVE)
- **Concern** (minor): Record the delete page's Apple JS preload as a departure. → **Addressed**: plan departures row 16 (e5b1e9e8).
- **Concern** (minor): Soften the web "couldn't reach Apple" copy for a script not yet loaded. → **Rebutted**: the copy is true and offers the retry that works.
- **Concern** (minor): An unparseable `X-Retry-After` should not offer "try again". → **Addressed**: read as an unbounded wait, tested (e5b1e9e8).

Phase 7 was force-advanced by porch at its 3-iteration ceiling (6ca25576). Codex's round-3 point was fixed in e5b1e9e8 and the architect's follow-up in 50016760; neither was model-reviewed, and the builder thread still lists the architect's read of the last fix as open.

### Phase 8 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: The runbook and `RELEASE.md` list three EAS variables; the spec requires all four. → **Addressed**: all four are listed, with a test checking the names in the docs (f780c507).
- **Concern**: `docs/self-hosting.md` states Android `aud`/`azp` behaviour as fact. → **Addressed**: marked as an assumption recorded by the first staging sign-in, with the stop rule (f780c507).

#### Claude (APPROVE)
- **Concern**: The `account.ts` header omits `apple_linked` from `GET /me`. → **Addressed**: fixed (f780c507).
- **Concern**: `RELEASE.md` holds a PR-approval gate that goes stale after merge. → **Addressed**: reworded as lasting facts; the gate stays in plan departures row 15 (f780c507).
- **Concern**: No test pins the new docs. → **Addressed**: `apps/api/tests/self-hosting-docs.test.ts` derives the `EXPO_PUBLIC_*` names from the code, negative-tested (f780c507).

### Phase 8 (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: `RELEASE.md` says the EAS builds were checked and cites a review that does not exist. → **Addressed**: reworded as a release precondition (1d1c31eb).

#### Claude (REQUEST_CHANGES)
- **Concern**: `.env.local.example` is missing from apps/api's turbo `test` inputs, so the docs test can replay green from cache. → **Addressed**: added to `test` and `test:coverage` inputs (1d1c31eb).
- **Concern**: Same `RELEASE.md` EAS claim as Codex. → **Addressed**: as above (1d1c31eb).
- **Concern** (optional): apps/auth's variable rows are not derived from `envSchema`. → **Addressed** for the eight `GOOGLE_*`/`APPLE_*` variables (1d1c31eb); **N/A** for seven pre-#466 undocumented variables (`BETTER_AUTH_SECRET` among them), noted as a follow-up candidate.

### Phase 8 (Round 3)

#### Codex (REQUEST_CHANGES)
- **Concern**: `arch.md:88` still says the frontend env surface is only the two API URLs. → **Addressed**: it now names the four sign-in ids and the web image's two (6af31e39).

#### Claude (APPROVE)
- **Concern** (optional): Document that a web Apple revoke needs the page origin in `CORS_ORIGIN`. → **Addressed**: added to the runbook, noting the gap is silent (6af31e39).
- **Concern** (optional): A note on `release-doc.test.ts`'s endpoint regex. → **N/A**: pre-existing test outside #466's docs; left as is.
- **Concern** (optional): Tighten `cutover-docs.test.ts`'s #441 section slice. → **N/A**: pre-existing test outside #466's docs; left as is.

Phase 8 was force-advanced by porch at its 3-iteration ceiling (8e363b37). Codex's round-3 point was fixed in 6af31e39 after the round, with no further model review. The EAS builds for Android and iPhone (O5) are still open and gate the PR's approval request.

### Review: the whole PR (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Both EAS development builds are pending. → **N/A**: this is the PR's own first readiness condition, stated at the top of the PR and of this review. The PR stays a draft until both results are recorded. *(Later: the owner approved the PR on 2026-12-15 without any build; Departures row 17.)*
- **Concern**: #477 has not merged, so its exports have not replaced the local handler and tally. → **N/A**: the PR's second readiness condition; the swap is a follow-up gated on #477.

#### Claude (COMMENT)
- **Concern**: The social sign-in reporters are no-ops in production, but arch.md said the key outage "reports". → **Addressed**: arch.md now says both reporters are no-ops until #470's reporter is wired in by the #477 swap, and that the warning and the logged status are the only trace until then.
- **Concern**: After the swap, one key outage reports twice. → **Rebutted** (architect, by design): two names (the path, and the provider's keys), each floored to one event a minute, so an outage costs two events a minute and the second names the provider. arch.md says exactly that.
- **Concern**: `/sign-in/social` lacked the revoke route's unread-body cleanup, so a refusal decided before the body read held an endless upload open until Node's 300 s timeout. → **Addressed**: the route now registers `destroyUnreadOnFinish` first, with a test of the media-type 400 and the variant 404 on an endless upload (it failed before the fix). The helper now drains a short leftover body and destroys the connection only past 64 KB or 1 s. Destroying at once had broken the client's next keep-alive request in seven existing tests ("socket hang up"). The revoke route shares the helper, and its endless-body tests still pass.
- **Concern**: `appleLinked` maps a missing `apple_linked` to `'not-linked'`, not `'unknown'`. → **Rebutted**: the field is missing only from an apps/auth without S10. That server has no Apple revocation, so `'not-linked'` describes it correctly. The two values behave the same: `delete-with-apple.ts` goes ahead with the deletion as today for anything but `'linked'`, so the mapping changes a label, not a behaviour.
- **Concern**: The role line is written before the nonce and `azp` checks, and arch.md did not say so. → **Addressed**: arch.md now says so, and why (a refused token still leaves its line, which is how a platform that omits `azp` shows up).
- **Concern**: `bundle-providers.test.ts` runs two `expo export`s in the default suite. → **N/A**: plan-mandated. Measured on PR #478: the frontend Test step takes 93 s against 17 s on develop, but the job as a whole goes from 2m19s to 2m36s. See Follow-up Items.
- **Concern**: The PR body says "three headers" for a block that sets four. → **Addressed**: the PR body now says Content-Type plus three (no-store, no-referrer, noindex); arch.md already listed them correctly.

### Review: the whole PR (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: The EAS builds are pending, and #477 is not merged, so production reporting is still a no-op. → **N/A**: these are the PR's two declared readiness conditions, as in round 1.

#### Claude (COMMENT)
- **Concern**: In `limits.ts`, `SIGN_IN_SOCIAL_BODY_LIMIT` sat between the `ROUTER_RULES` docblock and its declaration, and the docblock still said "exactly the five paths". → **Addressed**: the constant now has its own place above, and the docblock says the five `false` entries are apps/api's paths and names `/sign-in/social` as the one rule.
- **Concern**: iPhone revocation uses only the first `APPLE_APP_BUNDLE_IDENTIFIER`, while sign-in honours the whole list. → **Addressed**: when there is more than one id, apps/auth warns once at boot, naming only the variable (test, negative-checked). self-hosting.md and the runbook say to keep one id.
- **Concern**: The `/auth/apple` page's inline script is not named in arch.md's CSP note. → **Addressed**: arch.md's CSP and COOP note now names it.
- **Concern**: An IP at its refusal limit gets the 429, not the 404, for a variant spelling. → **Addressed**: arch.md now says the limits are checked before the spelling.
- **Concern**: Restated: the EAS builds and the #477 reporters. → **N/A**: the readiness conditions.

## Lessons Learned

### What Went Well

- **Reading the dependency, not its docs, shaped the plan.** The better-auth 1.7.29 facts were pinned in tests before any code relied on them (`packages/auth/tests/social/facts.test.ts`). The plan-time facts that mattered were each reproduced against the installed copy:
  - the built-in `/sign-in*` rate rule;
  - the `/error` redirect on a database failure;
  - the missing origin check on this route;
  - before-hook throws skipping after hooks.
- **Mutation checks backed nearly every guard.** Each fix to a limit, a nonce rule, the sub check, the origin check or a lazy import was reverted once to show that exactly its test fails.
- **Tests and checks found real bugs before review:**
  - the Metro placeholder that hid the web Google button;
  - the counted preflight that could lock an IP;
  - the never-ending body;
  - `Number(null)` read as "retry now";
  - the sheet staying busy after a quick reopen.

### Challenges Encountered

- **Phase 6's native code could not be compiled here.** Only `expo prebuild` ran locally. The EAS builds need the owner's GitHub Environments and Google clients, so the stop rule moved to gate the PR (row 15).
- **Waiting for #470.** #470's every-route error handling was not merged during the build. Phase 3 built a narrow handler shaped like #477's exports; the swap after #477 merged was one commit, but #470's final reporter also writes the log line, so every `console.error` beside a report had to go.
- **Google's web button is callback-shaped.** A credential can arrive after the sheet closed or reopened. Rounds of review drove the result: an epoch per opening, a dropping callback while closed, one initialise per mount, and a check that the token's `nonce` claim is the current nonce.
- **Phase 7's "no tap waits" rule took three rounds.** First the script load, then the `apple_linked` read, could hold a tap. The read is now bounded at 5 s and cannot reject (50016760).
- **Four phases (2, 6, 7, 8) hit porch's three-round ceiling.** Codex kept finding real but successively smaller gaps. The architect read and accepted each phase's last fix.

### What Would Be Done Differently

- **Ask for the EAS builds at plan approval, not at phase 6.** The native build was the one risk no local check could retire.
- **Write race and path-variant tests against the transport's real behaviour from the start:**
  - send raw paths, because `fetch()` normalizes them;
  - hold requests at a point, because pglite serializes queries.

  Both first passed without testing anything.
- **Say "untested" for a version pairing that no document covers.** I first wrote "lists only up to 0.87" and later had to correct it.

### Methodology Improvements

- Porch's three-round ceiling was reached four times by one reviewer raising new, smaller gaps each round. A round that only raises nits could close the phase without a force-advance.
- The Gemini lane was skipped in every round because its CLI is not installed. Two reviewers carried the project.

## Architecture Updates

- **Routed hot (`arch-critical.md`):**
  - The client-IP fact gains its one exception: `/sign-in/social` carries a per-IP rule on apps/auth, because only the app calls it, directly.
  - **New fact:** social sign-in is ID tokens to `/sign-in/social` checked by Ansari's own verifier. Identity is `(provider_id, sub)`, never the email; no join at sign-in; no provider token stored; no redirect flow.
  - **Demoted:** the `workspace:*` cache-hash fact. It is still in full in `arch.md` ("Shared packages in the cache hash"). The hot tier stays at 10 facts.
  - The map names the new topics.
- **Routed cold (`arch.md`):**
  - **Authentication:**
    - "Social sign-in (#466)": the route, shape, verifier, role line, key cache, never-joined rule, S5 and limits;
    - "Disconnecting Apple at deletion" (S10, `apple_linked`);
    - the account router's exact spellings;
    - the corrected used-path list.
  - **Monorepo:**
    - "Native sign-in build configuration": `app.config.ts`, its two dependency-internal additions, and that `app.config.test.ts` fails first on an upgrade;
    - "The web container's `/auth/apple`";
    - the frontend env surface with the four sign-in ids.
  - **Frontend:** "Google and Apple in the app", with Apple JS's CSP and COOP needs marked unconfirmed.

## Lessons Learned Updates

- **Routed cold (`lessons-learned.md`):**
  - new section "Google and Apple sign-in (issue #466)", ten lessons: path variants and `fetch()`, pglite races, Express's loose route matching, bounded body reads, counted preflights, Metro's resolution order, Expo's auto-applied plugins, `vi.mock` and `import()`, `Number(null)`, and peer range vs compatibility matrix;
  - the SDK-upgrade entry gains the `app.config.test.ts` rule (phase 8).
- **Routed hot (`lessons-critical.md`):** no new lesson. The cap is full, and none of these beats an existing entry for cross-cutting reach. The map entry for the better-auth lessons now names #466 and its topics.

## Flaky Tests

No flaky tests encountered.

## Follow-up Items

- **The three native development builds**, owed before any native release: Android; iPhone with the iOS id and Apple on; iPhone with nothing set (Departures row 17). Then the staging and device checks O7–O10 (RELEASE.md, #466 section).
- **Staging questions** (Departures row 11):
  - whether Apple JS's `redirectURI` must share the page's origin;
  - whether Apple navigates to it in popup mode;
  - what Apple JS returns for Cancel inside the popup (only `popup_closed_by_user` counts as a cancel).
- **#475:** joining a provider identity to an existing account (emailed code, or connect while signed in).
- **#406:** closed when this merges. How the contributor is told is the owner's to approve.
- **`docs/self-hosting.md` does not document seven pre-#466 apps/auth variables**, `BETTER_AUTH_SECRET` among them. The new docs test is scoped to the sign-in family because of this.
- **CI time:** the frontend Test step went from 17 s to 93 s, partly from `bundle-providers.test.ts`'s two web exports. The job as a whole grew 17 s. Move the bundle check to its own task if it grows.
- **Apple JS under a future CSP or COOP:** its origins and popup mechanism are not documented by Apple. Measure them before adding either header.
