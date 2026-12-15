# spir-466 thread

## 2026-12-08 — specify

- No spec file existed; wrote `codev/specs/466-google-and-apple-sign-in-end-t.md` from the issue body.
- The four owner decisions (D1 linking, D2 web flow, D3 Apple revocation, D4 replay) are put to the spec gate with the issue's recommendations. The spec is written on the recommended option for each and says what changes otherwise.
- Latest better-auth stable on the registry is 1.7.30 (1.8 is beta). Unpacked 1.7.7 and 1.7.30 and compared the sign-in route, link-account, and the Google and Apple providers. Every statement the issue makes about 1.7.7 still holds at 1.7.30. Differences, none of which changes the design:
  - Google's verifier now states its required claims and a 30 s clock tolerance.
  - Apple's ID-token config gained an explicit RS256 allow-list.
  - Key sets are fetched with a redirect-refusing fetch; still no cache for either provider.
  - A new optional provider hook (`getAccountFields`) can write account columns; unused here.
- Things found while reading that the issue did not state, raised in the spec:
  - Q5: a provider token with `email_verified` false would create an account. Proposed: refuse.
  - Q6: the per-IP number for `/sign-in/social` (proposed 10 per minute).
  - Q7: S2 written as a body allow-list, stricter than the issue's four named refusals.
  - D3b needs failure rules (cancel deletes nothing; Apple outage still deletes); proposed, for the owner.
  - Apple's name reaches better-auth's profile mapper as one joined string, so the plan needs another way to keep first and last apart.
- Dependencies are not installed in this worktree yet; the source reading used registry tarballs.

## 2026-12-08 — specify, review round 1

- Reviews: Codex REQUEST_CHANGES, Claude REQUEST_CHANGES, Gemini skipped (its CLI is not installed on this machine). The architect sent nine points of their own. All folded into the spec.
- Main changes:
  - The route has exactly one spelling: any path variant of `/api/auth/sign-in/social` answers 404, so the S2 gate and the limits cannot be skipped. S2 also refuses non-JSON bodies and any query parameter but `src`.
  - S3 now says plainly that Ansari supplies the verifier (better-auth's has no `azp` rule and no key cache); `jose` becomes a direct dependency.
  - S6 key cache: one fetch per 30 s per provider, 1 hour maximum age, 1 more hour on a failed refresh. Limits split into refusals (10/min/IP) and all requests (60/min/IP) because of carrier NAT.
  - D1-A copy changed so it works for an account with no password (provider-to-provider collision); one answer for every kind of existing account.
  - D3b redesigned: the app's delete goes through apps/api, so revocation is a separate apps/auth endpoint called before the unchanged delete. The Apple code's `sub` must match the linked account.
  - iOS button rule: one switch (`EXPO_PUBLIC_APPLE_SIGN_IN`) for Apple; Google never renders without Apple.
  - The upgrade is its own pull request, released to production before the sign-in PR merges (architect's recommendation; owner confirms).
  - New Q8: Google's docs do not promise `azp` on every token. Spec keeps the issue's strict rule; the first device check records real `aud`/`azp` per platform.
- Source checks (References table in the spec): Google's authoritative-email rule verified; guideline 4.8 checked from a page summary only; Apple's revocation wording is "should" and lives on the support page, not in 5.1.1(v); Apple's REST API pages could not be loaded, so D3b's mechanics are unverified until the plan.
- `afx` and plain `node` resolve to Node 26 here; codev needs Node 22 first on PATH.

## 2026-12-08 — owner's decision at the spec gate

- The better-auth upgrade leaves #466. It is issue #467, with its own builder and its own production release. No upgrade work happens here.
- The spec gate stays unapproved and the spec is not changed yet.
- When #467 is released to production the architect will say so. Then: merge the latest develop into this branch; remove the upgrade section, phase, criteria and risk from the spec; state the installed version as the starting point; re-read the better-auth fact table against the installed copy; keep everything else for the gate as it stands.
- Stopped at the gate until then.

## 2026-12-08 — spec update, part 1 (after #467 merged)

- Merged origin/develop (9f3299a5, #467 / PR #473) as a merge commit; no conflicts.
- Spec revised per the architect's part-1 message: the upgrade section, its criteria and risk row are gone; Current State now starts from the installed better-auth 1.7.29 and describes #467's route classification (used / kept / refused, 53-path inventory, canonicalizing block) as existing.
- Fact table re-read in the published 1.7.29 tarballs: the five source files it cites are byte-identical to 1.7.30, so no row differs. Two rows added: the ID-token branch never redirects to `/error` (that page belongs to the callback flow, `callback.mjs:35`); 403 `EMAIL_NOT_VERIFIED` needs the provider's own `requireEmailVerification`, which Ansari does not set.
- S1 now says which refused paths #466 opens: only `/sign-in/social` (POST, exact spelling, ID-token mode). `/callback/:id` and `/error` stay refused. Moving the path out of the blocked list also drops its variant refusal, so the one-spelling rule keeps that cover; the tests that change are named.
- New constraint: the client never calls `/get-session` (#474 will refuse it); flow is sign-in/social → startSession() → GET /token.
- D1–D4 and Q5–Q8 untouched, waiting for part 2 (the owner's rulings). Still stopped at spec-approval.

## 2026-12-08 — spec update, part 2a (owner ruled on PR #406: replace)

- New Desired State section 7: #466 supersedes PR #406 and does not start from its branch. Three pieces carried over, each read line by line, changes listed: (a) nonce helper + test (fixed 32 bytes, per-platform source, `unavailable` instead of throws); (b) the iPhone Apple adapter (test switch removed, three results, never throws, names trimmed and bounded to S2); (c) the request shape (nonce now required).
- Exclusions added where sections 3–5 lacked them: no test switch in the shipped app (with a source scan), cancel only by the provider's own signal, no library error text shown, GIS rendered button only (no prompt / One Tap), no default provider ids. The URL scheme and Google sign-out clearing were already covered.
- Credit rule recorded: one Co-authored-by trailer for the contributor on commits carrying (a) or (b). Nothing touches PR #406.
- Note for the architect: the git author name on #406's commits is a machine name, not the contributor's name on their GitHub profile.
- D1–D4 still open. Stopped at spec-approval.

## 2026-12-08 — spec update, parts 2c and 2d (owner's rulings)

- 2c (1398affe): D2, D4, Q5–Q8 and the variable names moved out of Open Questions into the rules where they live, each marked with the ruling. Two release conditions added to section 6 and the criteria: the first real Google sign-in per device type records the claims Google sends (the verifier logs the client header and the roles of aud/azp only), and the owner accepts Google's web button from screenshots before release. Approaches 2 and 3 are marked rejected.
- 2d: D3 option b is now S10 (server), sections 3–5 (app), section 6 (key setup, iPhone release check). Settled in the spec: the 502 alert goes through alerts.ts's captureMessage (handled answer, so independent of #470), with a recording-transport test; the endpoint lives in the account router with ACCOUNT_ENDPOINT plus 5/hour/user, no per-IP rule, no oracle; the key is parsed and self-tested at boot, all-three-or-none, off with one name-only warning; the client secret is minted per request; `apple_linked` is tolerated by apps/api's non-strict schema and never reaches the released app.
- Surprise: the existing /api/account endpoints are NOT one-spelling. Express 5 routers match case-insensitively and allow a trailing slash (measured: /api/account/ME, /API/ACCOUNT/me, /api/account/me/ all 200). The spec now makes the whole account router exact-spelling as an adjacent fix.
- D1 is the only open decision. Stopped at spec-approval.

## 2026-12-08 — architect notes on 2c/2d (folded in, uncommitted until the D1 revision)

- The account router's exact spelling stays in #466, as its own commit with its own test (the three variants → 404; apps/api's calls and the released app's path still answer), named in the PR body as an adjacent fix.
- The two failure-rule additions are marked in the spec as made after the owner's confirmation.
- apple-revoke-failed has its own tally; the test shows another kind still fires in the same window.
- D1 now has a third option (join after a code emailed to the account's address). No work on D1 until the ruling arrives.

## 2026-12-08 — spec update, part 2e (D1 ruled: refuse)

- D1 is decided text in section 1: a provider sign-in is never joined to an existing account at sign-in, enforced by `accountLinking.disableImplicitLinking: true`. Verified at 1.7.29: the check at link-account.mjs:169-177 runs before any write, and is skipped only for `opts.selectedUser`, which the ID-token branch never passes. Tests cover copied (email_verified true) and post-cutover (false) accounts. Option B is a rejected line; the emailed-code join and connect-from-signed-in are #475.
- Open Questions now holds no owner decision, only the verifications the plan must do, each with a stop rule.
- Query string on /sign-in/social: the route reads no query at 1.7.29 (no query schema); only Ansari's registeredVia hook reads `?src=`. So the query is refused, not ignored: one `src` allowed, anything else 400; the path rule runs first.
- Full consistency pass: cross-references, criteria against each S-rule, test scenarios (added 20–22), and three new risk rows (Apple secret leak, Apple outage, support load from refusals).
- Stopped at spec-approval.

## 2026-12-08 — plan phase

- The spec was approved by the owner at c6e55058 (recorded as cff4d9b8). The porch context refresh at enter:plan was refused (save judged still being written); context kept; the architect was told.
- Found while planning: better-auth 1.7.29 applies a built-in special rule of 3 requests per 10 s per IP to every /sign-in* path (rate-limiter/index.mjs:305-311), not the 100/min default the approved spec said. Spec corrected in 47e644c8 and flagged. S6's customRules ceiling replaces it, so the design stands.
- The plan has seven phases, each citing its 1.7.29 facts. Two other facts shaped it: before hooks see the raw body (so S2's allow-list goes there), and an after-hook error swap keeps the old status (so the reserved refusal is thrown in getUserInfo).
- Plan review, iteration 1: Codex asked for changes; Claude commented; Gemini's lane was skipped because its CLI isn't installed. All points were taken:
  - before-hook throws never reach after hooks (dispatch.mjs:105-108), so every layer records its own refusals for S6;
  - the revoke endpoint has a bounded body read placed after its auth checks;
  - GIS is modelled as callback-shaped;
  - phase 5 is split into sign-in (5/6) and deletion (now phase 7), with docs as phase 8;
  - app.config.ts spreads the kept app.json, because page-metadata.test reads it;
  - the alert tally is extracted;
  - jose takes the repo's caret (^6.2.9);
  - the S8 origin check is added;
  - Apple's CSP/COOP check is added;
  - the native-bundle scan is added;
  - the guard is the only mechanism in phase 1, and the source-mutation runs are dropped.
- Architect's plan review (8 points), all taken:
  - better-auth's ID-token branch DOES redirect to /error when the database fails at either lookup. Reproduced against 1.7.29 with a failing adapter (302 at both).
    - apps/auth now answers the social path itself: any 3xx or 5xx becomes 503 with a fixed body, and the refusal count takes only 4xx other than 429.
    - The logger already reduces that path's error to {name, code}.
  - Found while reproducing: better-call prints raw driver errors (`# SERVER_ERROR`) on any route when a handler throws a non-API error. This is fixed as an adjacent fix (onAPIError.throw plus a redacting handler, same 500).
  - Also found: the account id comes from the profile's `sub` (accountSubject), so the getUserInfo override must return the verified claims as `data`.
  - The media type admits `charset=utf-8`.
  - The plan gains a "Departures from the approved spec" section and a split between checks before and after merge.
  - The spec is corrected where it was wrong (fact row, /error row, S2, web Google, jose), each marked "after approval".
- Architect: the every-route raw-log fix (onAPIError.throw) moved to #470. #466 keeps its catching handler on the exact social path only. Until #470 lands, a failing session insert on that path is still printed raw by better-call (the 503 and the uncounted refusal still hold). Departures are now 7 rows.

## Phase 1 — account router exact spellings (resume note)

- **Built:**
  - 5e8165c1: the `accountSpellings` guard (apps/auth/src/routes/account.ts, mounted in app.ts before the account router). Every spelling under /api/account other than the three declared answers the empty 404, before any token read or budget.
  - Tests in account.test.ts: the block list's matrix plus last-segment variants, `%2F` and absolute-form, sent raw, with the exact spelling in the same test. They were run with the guard unmounted and fail there (3 of 6).
  - New shared helper apps/auth/tests/helpers/path-variants.ts (`pathVariants`, `sendRaw`).
- **Adjacent test fix**, b06d127e: blocked-paths.test.ts sent its variants with fetch(), which resolves `/./`, `/x/../` and backslashes before sending. Those three variants reached the server as the plain path, so over HTTP they tested nothing new (canonicalPath's unit tests did cover them). It now sends each one raw, and all 110 tests pass.
- **Deviation:** the plan's "call apps/api's getAuthAccount/deleteAuthUser against the running service" case was not built. apps/api's client imports through the `@/` alias, which does not resolve in the apps/auth suite. apps/api's own client test already pins the three exact paths it sends (auth-service-client.test.ts:91,144,165), and apps/auth pins the same three as its only spellings.
- **Next:** before phase 2, redo the context-refresh save properly (the architect's order). Then phase 2: verifier, key cache, profile, account rules, server env.
- **Pending stop rules:** Apple docs (before phase 4); native build check, needs O5 (before phase 6).
- **Pending owner steps:** none needed yet. O5 is the first that can block, at phase 6.
- **Pending #470 check:** before phase 3.
- Phase 1 review: Claude approved; Codex asked for the planned real-service test and a query on every variant. Both are done. A route drift check (ACCOUNT_SPELLINGS equals the router's declared paths) was added, and apps/api/tests/auth/account-client-real-service.test.ts runs getAuthAccount and deleteAuthUser against the real apps/auth. The earlier "deviation" note above is therefore void.

## Phase 2 — provider configuration and Ansari's verifier (resume note)

- **Carry-overs from phase 1**, 08e5a53d: the account guard refuses an undecodable target under /api/account itself (no longer relies on blockedPaths running first), with a direct test; `/API/ACCOUNT{path}` added to the spellings matrix.
- **Built** (packages/auth, route still refused over HTTP):
  - env.ts: the five optional ids (single values trimmed, blank = unset; lists trimmed, de-duplicated, order kept).
  - social/config.ts: Google on with GOOGLE_CLIENT_ID (web, iOS, Android; each id's role); Apple on with either id (bundle ids, then Services ID). A native Google id without the web id: off, one boot warning naming only GOOGLE_CLIENT_ID.
  - social/jwks-cache.ts (S6): one fetch per 30 s per provider (succeeded or failed), shared in-flight fetch, refresh when empty / unknown kid / older than 1 h, only a 200 with a valid key set counts, redirect: 'manual', 5 s timeout, usable up to 2 h after the last good fetch.
  - social/verify.ts (S3): jose jwtVerify, RS256 only, issuer, audience list, required iss/sub/aud/exp/iat, 1 h max age, 30 s tolerance; nonce required (Apple exact or SHA-256 hex); Google azp required and in the list.
  - social/role-log.ts: the section 6 line `{client, aud, azp}`, written only for Google tokens that pass signature/issuer/audience/age (so garbage writes nothing), before the nonce and azp checks (so a missing azp is visible). `client` is parseClientId's value, never raw header text.
  - social/profile.ts: reserved → better-auth's own `account not linked` 401; unvouched or no email → null (401); names trimmed, never split; `User`; no image; lower-cased email. **Design point:** getUserInfo gets no request context, so the verifier hands its verified claims over in `VerifiedTokens` (keyed by token string, counted, 60 s TTL). A token the verifier did not accept yields null, so no path reaches the profile step with a decoded, unverified token.
  - index.ts: socialProviders, `accountLinking.disableImplicitLinking`, `updateAccountOnSignIn: false`, the account create hook (stripProviderTokens, google/apple only), corrected UNUSED_AUTH_PATHS comment.
  - jose ^6.2.9 in packages/auth (lockfile +3 lines); turbo globalEnv, .env.example, docs/self-hosting.md, env-templates test; packages/auth turbo input for 02-import-auth.sql (the integration test runs the cutover's own INSERTs for the copied-account case).
- **Tests:** config, jwks-cache, verify, profile, sign-in.integration (19, in-process on pglite), options pins. packages/auth 448 pass, apps/auth 816 pass. Mutation runs: removing each of azp, implicit-linking off, strip hook, updateAccountOnSignIn, reserved refusal, vouched rule, fetch interval, shared fetch, max age, Apple nonce and requiredClaims makes a named test fail. requiredClaims at first survived; "no exp" and "no iat" cases were added for it.
- **Found:** pglite runs one query at a time, so two "concurrent" sign-ins never overlapped (both 200). The race test now holds both requests after their email lookup. The loser's real answer at 1.7.29 is **401 OAUTH_LINK_ERROR "unable to create user"**, with one user, one account and one session. Under phase 5's copy mapping, that loser (a double tap) would see the "already uses this email" line. Phase 5 should decide whether `unable to create user` gets the generic copy instead. Raise with the architect then.
- **Next:** phase 3 (open the route). Standing order 1 first: check whether #470 has merged to develop. If not, tell the architect before building our own handler.
- **Pending stop rules:** Apple docs (before phase 4); native build check, needs O5 (before phase 6).
- **Pending owner steps:** none blocking yet.
- Phase 2 review, iteration 1: Codex asked for changes, Claude approved, and the Gemini lane was skipped. Both flagged the same gap: a 200 key set with broken key material or no `kid` would have replaced a working cache and renewed its age. Fixed: every key needs a kid, and the RSA keys are imported before the set is swapped in. Regression cases added and the fix mutation-checked. The VerifiedTokens explanation goes to arch.md in phase 8.
- Phase 2 review, iteration 2: Claude approved; Codex asked for two changes, both done. Every fetched key must resolve for RS256 through the verifier's own resolver (so alg, use and key_ops are honoured), or the set is refused. Hand-over entries expire on their own unref'd timer. All of it is mutation-checked.
- Architect, 11:29: #470 is not merged (PR #477 awaits the owner), so phase 3 builds its own narrow handler on the exact social path, named and shaped like #477's exports for a later swap. The race loser (401 OAUTH_LINK_ERROR 'unable to create user') becomes the 503 fixed body in that handler, with five conditions (see phase 3).
- Phase 2 review, iteration 3: Claude approved; Codex asked for per-hand-over expiry in VerifiedTokens (a re-verification must never extend an orphan). Done and mutation-checked.
- **Phase 2 closed** by porch force-advance at the iteration ceiling (Claude approved all three rounds; every Codex point fixed). 4616f1eb was not model-reviewed; the architect has been asked to read it.
- **Next:** phase 3, under the 11:29 rulings.
- **Pending with the architect:** whether a key-fetch outage answers 503 (not counted) and logs a warning; all-or-nothing key sets vs an RS256-usable subset.
- **Pending stop rules:** Apple docs (before phase 4; createFixedWindowTally from #470 is also asked about then); native build check, needs O5 (before phase 6).

## Phase 3 — open POST /sign-in/social (resume note, in progress)

- Commit A, the main phase 3 change:
  - the route moves to used (8 used / 42 blocked / 19 unused; the inventory is unchanged with both providers configured);
  - S2's body allow-list in the before hook (the fixed 400);
  - limits: 60/min per IP on the router, 10 refused/min per IP in apps/auth;
  - apps/auth's exact-path handler (routes/social-sign-in.ts): the refusal limit, then one spelling, then the POST shape check (media type, query), then better-auth through an authHandler shaped like #477's, then any 3xx/5xx and the race loser becoming the fixed 503; a refusal is counted on the final answer (any 4xx other than 429).
  - Tests: apps/auth/tests/social-sign-in.test.ts (the one-spelling matrix, the S2 rows, section 1 byte-identity, S6 counting, the 503 edge, the race loser, /token JWT verified against the JWKS), the S7 case in sentry-request-data.test.ts, and fact pins in packages/auth/tests/social/facts.test.ts. The one-spelling and S2 HTTP cases live there rather than in blocked-paths.test.ts and request-shapes.test.ts.
- Commit C: S8. better-auth's own formCsrfMiddleware in the before hook (the library leaves /sign-in/social without it). Architect-approved.
- Commit B: a key outage gives the fixed 503 via the before hook's availability check (a verifier throw would be swallowed into a 401). Architect-approved.
- C committed: the origin rule. Removing the call fails 7 tests.
- B committed: key outage → 503 via the before hook's availability check. Removing the check fails 6 tests.
- Addition 1 committed: the general Better Auth handler refuses the social path by construction (generalAuthHandler/withoutSocialSignIn); a pass-through guard fails the test.
- Addition 2 committed: preflight pins. FOUND: corsFor passes an untrusted origin's OPTIONS on, which reached better-auth's 404 and was COUNTED (10 preflights locked the IP). Fixed: the social handler answers OPTIONS itself with an empty 204, uncounted. Trusted preflights were already answered by corsFor; x-ansari-client is in ALLOWED_HEADERS.
- Phase 3 review, iteration 1: Codex and Claude both asked for changes; all done under the architect's 12:50 ruling. The edge reads the body itself, bounded at 16 KB by its own reader: Express's parser drains a never-ending body forever, which was found and measured. OPTIONS on a variant spelling gives the 404 before corsFor. A test for an unconfigured provider. The key outage stays an ordinary 5xx and is reported under its own 'where'. S6 clarified.
- For phase 8's doc list: arch-critical's "ROUTER_RULES all false" now has one exception, /sign-in/social.
- Phase 3 review, iteration 2: Codex asked for changes, Claude commented. Both limits are now race-proof and complete: refusals counted atomically as answered (the 11th is a 429), and every request counted at the edge for the 60 ceiling. The redirect outage is logged and reported. A no-IP test. LONGEST_WINDOW includes both rules.
- Phase 3 review, iteration 3: Codex APPROVE, Claude APPROVE. Claude's minor notes, for phase 8 or a tidy commit: the method-mismatch 404 spends the refusal budget (true, undocumented in the handler comment); the ceiling is counted twice (edge and router; the edge binds first); the x-target indirection in the test helper is dead; '?src' with no value is admitted but unpinned.

## Phase 4 — Apple revocation at deletion, server (resume note)

- The stop rule was cleared by the architect. Apple's docs were read 2026-12-08 from the developer.apple.com JSON forms; the matches and the two differences are recorded in the plan's departures row 11 and in the spec's S10.
- 1d2c05fb: #477's apps/auth/src/alerts.ts taken byte for byte (the createFixedWindowTally extraction), alone, per the architect.
- Phase 4 commit:
  - env: APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY;
  - apps/auth/src/apple/revocation-config.ts: all three or none, the key PKCS#8 EC P-256 with an ES256 self-test, one warning naming only the variables;
  - apps/auth/src/apple/client.ts: a per-request client secret; the exchange; Apple's ID token verified (no nonce) and its sub compared before any revoke; the refresh token revoked, else the access token; no verified ID token → 502 and nothing revoked;
  - POST /api/account/apple/revoke: off → 404, then JWT, the endpoint budget, 5 an hour, live session, a bounded 2 KB body, the web Origin in CORS_ORIGIN (redirect_uri = origin + /auth/apple), the caller's own Apple identity, then Apple;
  - apple_linked on /me;
  - the apple-revoke-failed alert on its own tally;
  - apps/frontend/lib/auth/apple-web.ts holds the same path, with a two-file equality test.
- Tests: apple-revoke (34), apple-revocation-config (13), apple-revoke-sentry, and apps/api's getAuthAccount case. Suites: packages/auth 479, apps/auth 968. Mutations caught: the sub check, an unverified token, the Origin check.
- Adjacent: apps/auth's turbo test inputs gain packages/auth/tests/social/** (phase 3's suites import those helpers).
- Next: phase 5 (shared client and web sign-in).
- Pending: the /auth/apple page conditions (phase 5 or 7); the #470 swap once the architect says #477 merged; the staging checks after merge.
- Phase 4 review, iteration 1: Codex and Claude asked for changes; all done. Blank variables warn. The body helpers are in one module (http/body.ts, with one JSON media-type rule for both routes, per the architect). The revoke route closes an unread oversized body's connection. An env wiring test (mutation-checked). The Apple key cache is labelled.
- Phase 4 review, iteration 2: Claude approved; Codex asked for a route-wide unread-body cleanup on the revoke path. Done (destroyUnreadOnFinish), with endless-body tests for 404/401/400, mutation-checked. Also Claude's nits: the 404 instead of the bare return, a web-only config test, and the X-Retry-After pin.
- Phase 4 review, iteration 3: Codex APPROVE, Claude APPROVE. Minor notes, for phase 8 docs or a tidy commit: a JWKS outage during revoke reports stage 'token', appleStatus 200 (ambiguous with an unverifiable answer; say so in docs); resolveAppleRevocation(getEnv()) runs even when options.account.apple overrides it; the 5-an-hour budget is spent before the shape, origin and not-linked checks (spec order; section 5's 429 rule covers the consequence).

## Phase 5 — shared client and web sign-in (resume note)

- Architect's answers (2026-12-08 15:20):
  - close rule only now; backgrounding decided in phase 6 from what step 0 shows AppState doing (departures row 12; safe default: drop nothing on backgrounding);
  - /auth/apple as a fixed page in the Caddyfile, not an app route, with conditions;
  - crypto.native.ts as an `unavailable` stub until phase 6.
- Built:
  - lib/auth/crypto.ts (Web Crypto; carried over from #406 with section 7's changes), crypto.native.ts (stub);
  - lib/auth/providers/:
    - types.ts (ProviderResult, cleanName, GoogleSignIn);
    - config.ts (the four ids, trimmed, and the button table for every platform);
    - load-script.ts;
    - apple.web.ts and apple.ts (native placeholder);
    - google.web.tsx (GIS rendered button, never prompt()) and google.tsx (native placeholder).
  - api.ts signInWithProvider + providerCopy (status and code only); context.tsx submitProviderToken; AuthSheet (button table, one busy state, late-result rule, GIS button on web).
- FOUND by the bundle check: Metro tries google.web.ts, then google.ts, before google.web.tsx. With a google.ts placeholder the web bundle had no Google button at all. The placeholder is google.tsx now. Phase 6's google.native.ts is unaffected.
- FOUND by the sheet tests: state reset only on the sheet's exit animation, so a card closed mid-attempt and reopened quickly stayed busy. Closing now frees the card at once.
- /auth/apple, checked against a real Caddy 2.11.9 (official binary, checksum verified) with the old and the new Caddyfile side by side:
  - GET and HEAD of the exact path, with or without a query: the fixed page, with Cache-Control no-store, Referrer-Policy no-referrer and X-Robots-Tag noindex;
  - /auth/apple/, /AUTH/APPLE, /Auth/Apple and /auth/apple.html: the SPA's index.html, the same as before and the same as /nope;
  - POST and PUT on any of them: 405 with an empty body, as before;
  - /auth/%61pple decodes to the exact path and gets the page;
  - no `log` directive, so Caddy writes no access log: a request with ?code=… left no trace in its output.
- Sentry: apps/frontend has no error reporter, so it reports no page URLs today. tests/apple-return-page.test.ts fails if one is added, and its message names the route.
- Apple JS under a future CSP or COOP (plan obligation, Apple's docs read 2026-12-09):
  - documented: the script URL (appleid.cdn-apple.com/.../appleid.auth.js, locale replaceable); popup results arrive as DOM events (AppleIDSignInOnSuccess / AppleIDSignInOnFailure);
  - NOT documented: script-src, connect-src and frame-src origins, and how the popup reaches the opener, so whether a COOP breaks it is unknown. For arch.md in phase 8, marked unconfirmed.
- Web bundle (expo export --platform web): 3,845,153 → 3,854,302 bytes (+9,149); gzipped 947,782 → 950,993 (+3,211).
- Tests: frontend 73 files / 928 tests; apps/auth frontend-client 49 (12 new, against a real apps/auth, every section 1 answer).
- For the staging checks: record what Apple JS returns when the person presses Cancel INSIDE the popup. The spec counts only popup_closed_by_user as a cancel, so any other value shows the unavailable line.
- Next: phase 6 (native). Step 0 needs O5 (the EAS build). Bring the architect the AppState observation and a proposal for backgrounding before building it.
- Phase 5 review, iteration 1: Claude APPROVE, Codex REQUEST_CHANGES (Gemini skipped). All fixed:
  - Codex: a GIS credential arriving while the sheet was leaving (still mounted through its exit animation), or after a quick reopen, could be posted. Now: the card hands the button a dropping callback while closed; each opening is an epoch, and the button is keyed by it (remounted on reopen); a credential from another epoch is dropped. Tested with a Sheet stand-in that stays mounted while leaving.
  - Claude 1: a theme or width change re-initialised GIS with a new nonce, stranding a credential in flight. GIS now initialises once per client id and mount; theme and width only redraw.
  - Claude 2: if the re-init after a credential fails, the nonce is cleared, so the old one can never be reused. The button also hands on a credential only when the token's own `nonce` claim is the current nonce (read without verifying; the server verifies).
  - Each fix was mutation-checked: reverting it fails exactly its new test.
  - Claude 3: departures row 13 (`submitProviderToken` instead of `loginWithProvider`).
  - Claude 4, FOR PHASE 6: add app.config.ts to tests/no-test-switch.test.ts's SHIPPED, with its two env reads in ALLOWED.
- Phase 5 review, iteration 2: Codex APPROVE, Claude APPROVE. Phase 5 DONE (commits 77d7f3b4, 4ff01856, 57f37435). Claude's minor notes, for a tidy commit or the phase 8 docs:
  - the comment above onGoogleCredential says the GIS button remounts on reopen; the epoch bump actually remounts it at close (one extra initialise per close);
  - a 401 on the first /token after a successful social post shows "Couldn't reach Ansari";
  - tests/bundle-providers.test.ts runs two expo exports in the ordinary frontend suite (plan-mandated; watch CI wall-clock).
- Next: phase 6. Its step 0 (the native build check) needs O5, the EAS development build, from the owner. Phase 6 also takes on the backgrounding question (row 12) and adds app.config.ts to the test-switch scan.

## Phase 6 — native iOS and Android sign-in (resume note)

- Step 0 (the stop rule), local half:
  - throwaway branch spike/466-native-build-check (worktree in the scratchpad), head 69bf7646: the four deps plus app.config.ts;
  - versions: react-native-nitro-google-signin 2.3.1, react-native-nitro-modules 0.37.2, expo-apple-authentication 58.0.3, expo-crypto 58.0.9;
  - expo prebuild (Expo CLI 58.1.21) passes for ios and android. No Android SDK or Java here, so no APK.
  - Risk: the library's compatibility.json lists React Native up to 0.87 only; we run 0.88.1.
  - The EAS half is O5, asked of the owner in two steps: android-only first (needs nothing set up), then iPhone after O1's iOS client and, in the EAS development env, EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID and EXPO_PUBLIC_APPLE_SIGN_IN=true.
- Found at step 0 by reading the plugin and running prebuild:
  - the Google plugin THROWS without iosUrlScheme, so app.config.ts adds it only when the iOS id is set;
  - Expo auto-applies expo-apple-authentication's plugin, which adds the Sign in with Apple entitlement unconditionally. Architect's ruling (b): app.config.ts removes the entitlement unless EXPO_PUBLIC_APPLE_SIGN_IN is `true` (departures row 14). Proved by prebuild five ways; pinned by app.config.test.ts, including a test that fails if Expo stops auto-applying the plugin.
- Row 12 decided by the architect: the close rule only; backgrounding drops nothing; no AppState observation and no diagnostic build.
- Built on builder/spir-466:
  - deps;
  - app.config.ts and app.config.test.ts: the resolved config equals Expo's resolution of app.json alone except the sign-in additions; the scheme comes from the trimmed id; the 4.8 throw; the entitlement both ways; the auto-application fact;
  - lib/auth/crypto-shared.ts: on native, `./crypto` resolves to crypto.native.ts itself, so the shared pieces moved out;
  - crypto.native.ts (expo-crypto, lazy via import(), async);
  - providers/jwt.ts (nonceClaim, shared);
  - providers/apple.ios.ts (carried over from #406 with section 7's changes; the commit has the trailer);
  - providers/google.native.ts (configure per attempt; Play Services first on Android; the cascade; the nonce-claim rule; cancel by response or SIGN_IN_CANCELLED);
  - clearGoogleAccount on sign-out, never on a 401;
  - AuthSheet's native cells, tested on iOS and Android.
- Lazy loading uses `await import()`, as #406 did. Metro bundles the module but evaluates it on first use, and vi.mock can intercept it (it cannot intercept require).
- Tests: the Google library contract test (its installed JavaScript with only react-native-nitro-modules stubbed); native provider suites. The bundle check is now armed: the iOS bundle carries ExpoAppleAuthentication, ExpoCrypto and NitroGoogleSignin, and the web bundle none.
- Frontend: 79 files, 1011 tests.
- ARCHITECT 16:22:
  - Run porch done now, and go on to phase 7 on approval.
  - The stop rule moves to gate the PR (departures row 15): no PR approval request until both EAS results are in the review. A failed build means stop, tell the architect, and build nothing further on the Google library.
- The over-the-air launch safety now has its own tests:
  - components/AuthSheet.lazy-native.test.tsx runs the real sheet and the real context with the iOS provider files and each native module throwing on evaluation. Importing evaluates none; each first tap is unavailable. A static-import mutation fails it.
  - tests/native-lazy-imports.test.ts pins at source level that the native packages are reached only through import().
- Phase 6 review, iteration 1: Codex REQUEST_CHANGES, Claude COMMENT (Gemini skipped). All fixed in 2c828947:
  - a Google attempt waits, bounded at 3 s, for a sign-out's clearing;
  - checkPlayServices(false) is explicit;
  - the cancel check is defensive;
  - Dockerfile.web no longer takes the two iOS-only variables, so the 4.8 check cannot fail a web export.
  - FOR PHASE 8: the runbook says the web service takes only EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID and EXPO_PUBLIC_APPLE_SERVICES_ID (plus the URLs), and the EAS environments take all four.
- Phase 6 review, iteration 2: Codex REQUEST_CHANGES, Claude COMMENT. Fixed in 996f8e83:
  - a Google attempt waits for every sign-out clearing, and on timeout is unavailable without touching Google;
  - jwt.ts needs no atob;
  - contract pins for the Play Services flag and for Apple's ERR_REQUEST_CANCELED (derived from the installed Swift);
  - fallback comments.
  - Frontend: 84 files / 1052 tests.
- Phase 6 review, iteration 3: Codex REQUEST_CHANGES, Claude COMMENT. Fixed in f09633b8:
  - every iOS build gets the Google library's Podfile block (by real prebuild: no ids, Apple only, both; identical; pinned to the installed plugin);
  - the native nonce pass-through is pinned;
  - the clearing wait is inside the try;
  - .env.local.example documents the 4.8 failure.
- Phase 6 DONE (porch force-advanced at the ceiling; the architect read f09633b8 and accepted it). FOR PHASE 8: arch.md and lessons-learned (the SDK-upgrade entry) say that app.config.ts reaches Expo's mergeContents by an internal path and copies the Google plugin's three Podfile lines, so an Expo or Google-library upgrade must re-run app.config.test.ts's prebuild test and re-read the plugin; that test fails first.
- Next: phase 7 (deletion with Apple, web and iOS).

## Phase 7 — deletion with Apple, web and iOS (resume note)

- Built:
  - lib/auth/api.ts: appleLinked(jwt), unreadable is 'unknown' and never 'not-linked'; revokeApple(jwt, code, client), exactly {code, client}, with a typed answer: revoked, a status with its code and X-Retry-After, or no answer.
  - lib/auth/apple-code{.web,.ios,}.ts: a fresh code. Web: the Apple JS popup with no scope and no nonce, offered on https with a Services ID. iOS: signInAsync with no scopes, offered when EXPO_PUBLIC_APPLE_SIGN_IN is true, reusing apple.ios.ts's lazy loader. Elsewhere: not offered.
  - lib/auth/delete-with-apple.ts: section 5's table, one rule per answer.
  - context.tsx: freshAccountToken shares one function with deleteAccount's fresh-JWT step; a successful deletion clears Google's remembered account.
  - app/delete-account.tsx: reads apple_linked when the page opens (only where an Apple sheet exists); the apple-choice state (try again, which 429 omits past 60 s, or delete without disconnecting); a revoke followed by a failed delete retries the delete with no new code.
- FOUND by tests: with no X-Retry-After header, Number(null) read as 0. Fixed.
- Tests:
  - delete-with-apple.test.ts, one row per answer: 204, 400, 401, 404, 409, 429 (none/60/61/3600 s), 502, 503, 403, 413, no answer; plus cancel, unavailable, not offered, not linked, unknown, skip, and the failures around the revoke;
  - DeleteAccountScreen.apple.test.tsx, the same rules on the page;
  - delete-with-apple.sequence.test.tsx, the real context and clients on a recording fetch: the order /token, revoke, /token, DELETE, and apps/api's DELETE byte-identical with and without Apple;
  - apple-code tests, client tests, and the context's Google clearing on deletion.
- Frontend: 90 files, 1125 tests.
- Phase 7 review, iteration 1: Codex REQUEST_CHANGES (any 409 or 2xx), Claude COMMENT (web popup preload; tests). Fixed in 64cda3e0.
- Phase 7 review, iteration 2: Claude APPROVE, Codex REQUEST_CHANGES (a tap could still wait for Apple JS). Fixed in 9b05e838: readyAppleAuth, no tap ever waits for the script, at sign-in (an adjacent fix to phase 5) or deletion.
- Phase 7 review, iteration 3: Claude APPROVE, Codex REQUEST_CHANGES (the tap could wait on the apple_linked read). Fixed in e5b1e9e8; plan row 16.
- Architect 18:14: the apple_linked read is bounded at 5 s and cannot reject: 50016760, sha sent.

## Phase 8 — docs, runbook, release steps (resume note)

- arch.md (Authentication):
  - corrected: the account endpoint list and exact spellings; the used paths; "/callback/* opens again" (it stays refused); ROUTER_RULES now has the /sign-in/social exception;
  - NEW: "Social sign-in (#466)" (route, shape, verifier and role line, key cache, never joined, S5, limits) and "Disconnecting Apple at deletion" (S10).
- arch.md (Monorepo): NEW "Native sign-in build configuration" (app.config.ts; the two dependency-internal additions and that app.config.test.ts fails first on an upgrade, per the architect; lazy natives; bundle checks) and "The web container's /auth/apple".
- arch.md (Frontend): NEW "Google and Apple in the app" (platform files, results, the nonce claim, the sheet, no tap waits for a script, the clearing wait, deletion with Apple, and the CSP/COOP needs with Apple's marked unconfirmed); the stale "presentational buttons" sentence fixed.
- arch-critical: the client-IP fact gains the /sign-in/social exception. The social invariant (identity (provider_id, sub), never joined, no provider token, no redirect flow) DISPLACED the workspace:* fact, which arch.md's "Shared packages in the cache hash" already holds. Still 10 facts; the map now names the new topics.
- lessons-learned: the SDK-upgrade entry gains the app.config.test.ts rule (the architect's note).
- docs/self-hosting.md: the app's four sign-in ids (where each goes, the 4.8 failure, Android has no Apple).
- docs/social-sign-in-runbook.md (new).
- RELEASE.md: "The Google and Apple sign-in release (#466)" (EAS results first, the order, the fingerprint change, the staging checks O7–O10, rollback); the stale #467 sentence fixed.
- apps/frontend/README.md: the buttons and the web image's ids.
- Folded in from the review notes:
  - the method-mismatch 404 spends the refusal budget; the 60 is counted at the edge first;
  - the revoke alert's ambiguous `stage: token` with status 200; the budget spent before the shape checks;
  - the /token-after-post copy;
  - the onGoogleCredential comment fixed.
- Variable check, hit counts: all 12 new variables are in self-hosting, the runbook and an env example; every sign-in variable the docs name exists in env.ts or the frontend; all 8 server ones are in turbo.json.

## Phase 8 — docs (resume note)
- Done: arch.md, arch-critical (the `workspace:*` cache-hash fact demoted to arch.md for the social sign-in fact), self-hosting.md, docs/social-sign-in-runbook.md (new), RELEASE.md's #466 section, the account.ts header.
- Reviews: iter 1 (Codex: EAS holds all four ids; Android aud/azp is an assumption), iter 2 (the EAS build check is a release precondition, not done; .env.local.example is a turbo input). New pins in apps/api/tests/self-hosting-docs.test.ts: the four EXPO_PUBLIC_* names derived from the code, and the eight GOOGLE_/APPLE_ apps/auth variables, each negative-tested.
- Follow-up candidate: self-hosting.md does not document seven pre-#466 apps/auth variables (BETTER_AUTH_SECRET among them).
- Correction to the phase 6 note: the Google library's peer range is react-native >=0.76 with no ceiling. "Up to 0.87" is its compatibility.json, whose newest row is 2.0.x (we run 2.3.1). So 0.88.1 is untested, not unsupported; the EAS builds (O5) remain the gate.
- Still open: O5 (both EAS builds), the architect's read of phase 7's last fix.

## Review phase (resume note)
- Draft PR #478 (architect's instruction): the body opens with the two readiness conditions in bold. Merge with a merge commit or rebase so the trailers on 77d7f3b4 and 67231d46 survive.
- Review written: codev/reviews/466-google-and-apple-sign-in-end-t.md (EAS table PENDING at the top; device checks pending). lessons-learned gained a #466 section.
- PR review round 1: Codex asked only for the two conditions. Claude's real bug: /sign-in/social held an endless upload after an early answer. Fixed in d21e280c, and the architect accepted it. The shared helper drains up to 64 KB / 1 s, then cuts.
- Architect: a key outage reporting twice after the #477 swap is BY DESIGN (two names, each floored to one event a minute).
- Round 2: Codex, the same two conditions. Claude, four small items, fixed in a7dfdcd6 (not model-reviewed; the architect was asked to read it).
- Porch requested the pr gate by itself. NOT for approval until both EAS results are recorded and #477 is merged and swapped in. Never run porch approve without the architect relaying the owner's decision.
- Next: wait for O5 (record both builds in the review's table), then the #477 swap (wire #470's reporter into createServiceAuth and socialSignIn).
- 2026-12-08: #477 merged into develop as 5b223ae1. The merge is cf9f5cf0 and the swap 9d131e48. One reporter goes from index.ts to createServiceAuth and createApp. The social path uses #470's authHandler with its `where` renamed to social-sign-in. The no-raw-print assertion is live. Suites and CI are green. Condition 2 is MET; condition 1 (both EAS results) is still open. PR #478 stays a draft.
- 2026-12-08 23:10: condition 1 changed. There will be no EAS builds: the owner builds both phones LOCALLY on his Mac. Record them as local builds with his toolchain versions, plus a new departures row (the plan said EAS). I flagged to the architect that spike/466-native-build-check (69bf7646) lacks f09633b8's Podfile block and phases 5-7's app code, and suggested building builder/spir-466 at 15f091e7 instead. Their call.
- CI: the frontend check flaked (google.native.test.ts's expo-crypto stand-in was seeded from Date.now(); old 4 of 100 failed). The fix 35b3252b failed typecheck and 15f091e7 fixed it: lint, typecheck and the 1143 tests ran locally, 0 of 200 repeats failed, and CI is green.
