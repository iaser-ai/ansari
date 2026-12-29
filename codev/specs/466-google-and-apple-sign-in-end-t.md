# Specification: Google and Apple sign-in, end to end

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue #466 (supersedes #324). Protocol: SPIR. Areas: `packages/auth`, `apps/auth`, `apps/frontend`.

**Every owner decision in this spec was ruled on 2026-12-08**: an email that already has an account (D1), the web flow (D2), disconnecting Apple on deletion (D3), replay (D4), an unvouched email, the per-IP numbers, the allow-list, `azp`, and the variable names. Each is written below as decided, marked "owner's ruling, 2026-12-08" where its rule lives. No owner decision is open.

## Problem Statement

A person can only create or reach an Ansari account with an email and a password. The sign-in sheet (#245) already shows "Continue with Apple" and "Continue with Google", but both buttons only show a notice that the provider is not available yet. People who expect to sign in with the account their phone already holds have to make and remember another password, and the iOS app cannot offer Google without also offering Apple (App Store Review Guideline 4.8).

The work is security-sensitive: it adds a new way to obtain a session on the auth service, and the provider's claim about an email meets accounts whose email was never proven.

Affected: every person who signs in on the web, iOS or Android; the owner, who must configure both providers; and the released mobile app, which must keep working unchanged.

## Current State

Checked on `builder/spir-466` at `71a3c9d5`, which is `develop` at `9f3299a5` (the better-auth upgrade, #467, merged as PR #473) plus this spec.

**Server**

- `createAuth()` (`packages/auth/src/index.ts`) configures `emailAndPassword` only. There is no `socialProviders` and no `account` block. Plugins: `expo()`, `bearer()`, `jwt()` (EdDSA, payload `{sub, sid}`), `admin()`, `apiKey()`.
- **The starting point is the installed better-auth 1.7.29.** `better-auth`, `@better-auth/expo` and `@better-auth/api-key` are exact pins at 1.7.29 in `packages/auth/package.json`, and `better-auth` at 1.7.29 in `apps/auth/package.json`. The lockfile resolves one `@better-auth/core` 1.7.29, `better-call` 1.4.6 and `jose` 6.2.9. This work changes none of these versions.
- `auth.account` already has the provider columns, `unique(user_id, provider_id)` and `unique(provider_id, account_id)`.
- `databaseHooks.user.create.before` runs on every creation path: it refuses reserved addresses (`@system.ansari.chat`, `@noreply.askansari.ai`) with the same 409 as a taken address, derives `name`, and records `registered_via` from `X-Ansari-Client` (or, when that header is absent, the `?src=` query parameter).
- `deriveName()` falls back to the email's local part when no name is given.
- The env contract (`packages/auth/src/env.ts`) has no Google or Apple variable.
- **Every routed endpoint is already classified (#467).** `packages/auth/src/index.ts` sorts the 53 routed paths of the configured instance into three sets:
  - *used* (`USED_AUTH_PATHS`, seven): `/sign-in/email`, `/sign-up/email`, `/token`, `/request-password-reset`, `/reset-password`, `/sign-out`, `/jwks`;
  - *kept, with no client* (`KEPT_AUTH_PATHS`, one): `/get-session`, kept only as the test suites' session probe. It is slated to be refused (#474);
  - *refused*: `BLOCKED_AUTH_PATHS` (43 exact paths: the 15 admin and 5 api-key routes, `/change-email`, `/update-user`, `/change-password`, and the 20 `UNUSED_AUTH_PATHS`), plus the two parametric routes in `UNUSED_PARAMETRIC_AUTH_PATHS`, `/callback/:id` and `/reset-password/:token`, refused by prefix.
- **`/sign-in/social`, `/error` and `/callback/:id` are all refused today.** The first two are in `UNUSED_AUTH_PATHS`; `/callback/:id` is refused under the prefix `/callback/`. `/link-social`, `/unlink-account`, `/list-accounts`, `/refresh-token`, `/get-access-token`, `/account-info` and `/expo-authorization-proxy` are refused too. The comment above `UNUSED_AUTH_PATHS` says `/sign-in/social` and `/callback/:id` "open again with social sign-in (#466)"; this spec opens only the first (S1), so that comment changes.
- **How a refusal works.** The one list feeds better-auth's `disabledPaths`, which matches the exact normalized path only (better-auth 1.7.29 `dist/api/index.mjs:169-171`), and `apps/auth/src/middleware/blocked-paths.ts`, which canonicalizes first (`canonicalPath`: absolute-form target stripped, percent-decoding up to four passes, backslashes as slashes, doubled slashes collapsed, dot segments resolved, lower-cased, no trailing slash; malformed encoding is refused) and answers 404 with an empty body. A refused path still answers an in-process `auth.api.*` call.
- **The tests that hold this.** `packages/auth/tests/config/routes.test.ts` freezes the 53-path inventory, fails on a path that is unclassified or in two sets, and counts each set (seven used, one kept, 43 blocked). `apps/auth/tests/blocked-paths.test.ts` sends every refused path in the variant matrix and checks the block response, checks that every routed path is open exactly when it is used or kept, and checks near misses such as `/api/auth/sign-in/socialx` and `/api/auth/error-x`. `apps/auth/tests/request-shapes.test.ts` pins which content types and bodies the five used POST routes admit (`better-call` 1.4.6 now requires the media type to equal an allowed one, and admits an empty body with no `Content-Type`).
- `ROUTER_RULES` (`packages/auth/src/limits.ts`) switches the router's per-IP limiter off for exactly the five paths `apps/api`'s legacy layer calls. `/sign-in/social` is not one of them. It does not fall under the router's default (100 per minute per IP): better-auth 1.7.29 has a built-in special rule for every path starting with `/sign-in` or `/sign-up`, **3 per 10 seconds per IP** (`dist/api/rate-limiter/index.mjs:305-311`). A `customRules` entry replaces it, because custom rules are applied after the special rules (`:262-278`); S6's ceiling is that entry. *(Corrected after approval: the approved text said the 100-per-minute default applied. S6's design is unchanged.)*
- Account deletion starts at `apps/api`: the app calls `DELETE /api/v2/users/me` with its JWT, `apps/api` deletes the app data and writes a tombstone, then deletes the account at apps/auth (`DELETE /api/account`) with that same JWT. The app never calls apps/auth to delete.
- Neither apps/auth nor the web build sets a `Content-Security-Policy` or a `Cross-Origin-Opener-Policy` header today (searched `apps/auth/src`, `apps/frontend/app`, `apps/frontend/public` and `apps/frontend/Caddyfile`: no match).

**Frontend** (`apps/frontend`, one Expo SDK 58 app for web, iOS and Android)

- `components/AuthSheet.tsx`: the Apple and Google buttons render and only set a notice. `components/BrandMarks.tsx` has both marks.
- `lib/auth/api.ts`: email sign-in, sign-up, `/token`, sign-out and the two reset calls, through `customFetch` (the app's one fetch wrapper, which sets `credentials: 'omit'` and raises the error the copy is chosen from) with the session token as `Authorization: Bearer`. No cookie is used anywhere. For a 4xx it shows the server's own message when there is one.
- No frontend code calls `/get-session` (searched `apps/frontend/lib`, `components` and `app`).
- `lib/auth/context.tsx`: `startSession()` mints the first JWT, stores both tokens and switches principal. A device with no account runs as an auto-provisioned guest (`guest_…@ansari.chat`).
- `app.json` is static. Bundle id and Android package are `chat.ansari.app`; `runtimeVersion.policy` is `fingerprint`. No Apple, Google or crypto module is installed: `lib/auth/guest.ts` uses `crypto.getRandomValues` when present and falls back to `Math.random`, and the native JavaScript engine has no SHA-256.

**What better-auth does, read from the installed 1.7.29 source and compared with 1.7.7**

The issue's statements about 1.7.7 were first re-read at 1.7.30, then again in the published 1.7.29 packages, the version now installed (`better-auth/dist/oauth2/link-account.mjs`, `better-auth/dist/api/routes/sign-in.mjs`, `@better-auth/core/dist/social-providers/{google,apple}.mjs`, `@better-auth/core/dist/oauth2/verify-id-token.mjs`). All of them hold at 1.7.29. **No row differs between 1.7.29 and 1.7.30.** Those five files are byte-identical in the two versions. The files 1.7.30 does change (the JWT plugin, verification storage, the username plugin, DPoP key fields, the global context and tracing) are not on this route's path. The last two rows are new; they were checked at 1.7.29 only.

| Fact | 1.7.29 | Changed since 1.7.7? |
|---|---|---|
| `POST /sign-in/social` with `idToken` verifies the token, then answers `{redirect: false, token, user}` | Yes | No |
| The same route with no `idToken` starts the browser code flow | Yes | No |
| The nonce is checked only when the request carries one; no record of used nonces is kept | Yes | No |
| A token that is not three dot-separated parts is refused (no opaque tokens by default) | Yes | No |
| Google: accepted audience is `clientId` (a list is allowed; the first entry is the primary); issuer, RS256 only, at most 1 hour old; `azp` is not checked | Yes | Required claims (`iss sub aud exp iat`) and a 30-second clock tolerance are now explicit |
| Apple: `audience` list, else `appBundleIdentifier`, else `clientId`; nonce compared exactly or as SHA-256 hex | Yes | An explicit RS256 allow-list was added |
| Neither provider caches its key set: each verification fetches it | Yes | The fetch now refuses redirects; still no cache |
| A new identity whose email matches an existing user is linked only if the provider vouches for the email and (by default) the local `email_verified` is true; otherwise 401 `OAUTH_LINK_ERROR`, "account not linked" | Yes | No |
| `accountLinking.disableImplicitLinking: true` refuses every such match | Yes | No |
| The ID token and any `accessToken` from the body are written to the account row on creation, and again on every sign-in unless `updateAccountOnSignIn` is `false` | Yes | A new optional provider hook (`getAccountFields`) can add columns; Ansari will not set it |
| A new user's `email_verified` is the provider's claim. On a returning sign-in, a local `false` becomes `true` when the provider vouches and the emails are equal | Yes | No |
| The stored email is not changed on sign-in unless `overrideUserInfoOnSignIn` is set | Yes | No |
| The client secret is read only by the browser code flow | Yes | No |
| Apple's name reaches the profile mapper only as one joined string | Yes | No |
| `POST /reset-password` sets a password for a user who has none | Yes | Not compared; the plan pins it with a test |
| The ID-token branch (`sign-in.mjs:155-222`) answers its own refusals as API errors (404, 401 or 403). **But it can redirect:** when the account or user lookup in `handleOAuthUserInfo` throws a non-API error (the database is down), better-auth logs the error and throws a redirect to `/error?error=internal_server_error` (`dist/oauth2/link-account.mjs:111-118` and `:158-163`, via `redirectOnError`, `dist/oauth2/errors.mjs:34-39`), so `POST /sign-in/social` answers 302 to a refused path. Reproduced against 1.7.29 with a failing adapter at each lookup. S1 says what the route answers instead. `/error` is otherwise the failure page of the callback route (`dist/api/routes/callback.mjs:35`, `defaultErrorURL`). *(Corrected after approval: the approved row said the branch never redirects.)* | Yes | Not compared |
| The ID-token branch answers 403 `EMAIL_NOT_VERIFIED` only when the provider's own `requireEmailVerification` option is set and the user's `email_verified` is false (`link-account.mjs:363-368`). Ansari does not set it, and a pinned configuration test keeps it unset | Yes | Not compared |

## Desired State

A person taps "Continue with Google" or "Continue with Apple", confirms in the provider's own sheet, and is signed in. A first-time person gets a new Ansari account; a returning person gets the same one. Everything after sign-in is unchanged: the same session token, the same `GET /api/auth/token` exchange, the same 15-minute JWT for `apps/api`, the same sign-out, refresh, deletion and guest fallback.

### 1. One route

Every platform obtains an ID token on the device and posts it. This is an existing better-auth route, used in one of its two modes:

```
POST {auth}/api/auth/sign-in/social
X-Ansari-Client: askansari-web | askansari-ios | askansari-android
Content-Type: application/json

{ "provider": "google" | "apple",
  "idToken": {
    "token": "<provider ID token>",
    "nonce": "<this attempt's nonce>",
    "user":  { "name": { "firstName": "…", "lastName": "…" } }   // Apple, first authorization only
  } }

200 { "redirect": false, "token": "<session token>", "user": { "id", "first_name", "last_name", … } }
```

The 200 body is the shape the frontend's `authSessionSchema` already parses for email sign-in. The client then calls the existing `startSession()`.

Answers other than 200, and the fixed copy the app shows for each:

| Case | Status and code | Copy |
|---|---|---|
| A path variant of the route (S1) | 404, empty body | same as the next line |
| Request shape refused (S2) | 400 | "Couldn't sign in with {Provider}. Use your email below." |
| Provider not configured on this deployment | 404 | same as above |
| Token failed verification (S3), no email in the token, or email not vouched for (the unvouched-email rule, after S4) | 401 | same as above |
| The email already has an Ansari account (never joined at sign-in, below) | 401 `OAUTH_LINK_ERROR` | "An Ansari account already uses this email. Sign in the way you did before, or choose Forgot password to set a password." |
| The email is a reserved address | 401 `OAUTH_LINK_ERROR`, byte-identical to the line above | same as the line above; nothing in the answer distinguishes a reserved address from one that already has an account |
| Banned user | 403 `BANNED_USER` | the existing copy for a banned email sign-in |
| Too many attempts | 429 | the existing "Too many attempts. Please wait a minute and try again." |
| Network failure, timeout or 5xx | none | the existing "Couldn't reach Ansari. Check your connection and try again." |
| A provider's signing keys cannot be had (S6) *(added after approval)* | 503, the fixed body, not counted | "Couldn't reach Ansari. Check your connection and try again." |
| The loser of two simultaneous first sign-ins with one identity *(added after approval)* | 503, the fixed body `{"code":"SERVICE_UNAVAILABLE"}`, not counted as a refusal | the line above; trying again signs the person in |

No refusal creates or changes a row in `users`, `account` or `session`.

*The race loser (added after approval, architect's ruling 2026-12-08).*
- **The case:** when two requests carry one new identity at once, better-auth 1.7.29 answers the one that loses the unique insert 401 `OAUTH_LINK_ERROR` with the message `unable to create user` (`dist/oauth2/link-account.mjs:352`).
- **The answer:** apps/auth turns exactly that answer into the 503 above, decided on the server, so the client still chooses copy from status and code alone.
- **Other sources of the message at 1.7.29:**
  - a database failure mid-insert, where 503 is the truthful answer;
  - `link-account.mjs:334` and `:359`, which Ansari's configuration cannot reach.
- **The match is exact:** every other `OAUTH_LINK_ERROR`, the existing-email answer among them, stays the byte-identical 401.

**A provider sign-in is never joined to an existing account at sign-in** (D1, option A; owner's ruling, 2026-12-08). When the token's email already belongs to an Ansari account, and no account row with that `(provider, sub)` exists, the sign-in is refused. This holds whatever that account is, and however its `email_verified` is set.

- *Why it matters:* by default better-auth would join the identity silently when the provider vouches for the email and the account's `email_verified` is true. Accounts copied at the cutover have `email_verified = true` although no email was ever proven, so a stranger who registered another person's address before the cutover would receive that person's first Google sign-in. Accounts made since have `email_verified = false` and would be refused. One rule now covers both.
- *How it is enforced at the installed 1.7.29:* `account.accountLinking.disableImplicitLinking: true` in `createAuth()`. In `handleOAuthUserInfo` (`dist/oauth2/link-account.mjs:169-177`), an email match with no account row for this `(provider, sub)` returns `"account not linked"` when that flag is set. The check runs before any write, whatever the provider's or the account's `email_verified`. It is skipped only for `opts.selectedUser`, which the ID-token branch of `/sign-in/social` never passes (`dist/api/routes/sign-in.mjs:183-200`); only `/link-social`, refused by S1, does. The route turns the result into 401 `OAUTH_LINK_ERROR` (`sign-in.mjs:210`).
- *Pinned:* a configuration test pins the flag. A server test covers both kinds of existing account, one copied at the cutover (`email_verified` true) and one made since (`email_verified` false). Each gets the same 401, and no row changes.
- *The copy*, word for word: "An Ansari account already uses this email. Sign in the way you did before, or choose Forgot password to set a password."
- *A reserved address gets exactly this answer too.* Left to better-auth, a reserved address would reach account creation and get the 409 `USER_ALREADY_EXISTS` from `databaseHooks.user.create.before`: a different status from the 401, which would tell a caller which addresses are reserved. So the profile step Ansari supplies for each provider (the `getUserInfo` / `mapProfileToUser` override, beside S3's verifier) refuses a reserved address before any account lookup. It throws `APIError.from('UNAUTHORIZED', { message: 'account not linked', code: 'OAUTH_LINK_ERROR' })`, built from the same better-auth copy as the route, which is exactly what `sign-in.mjs:210` throws for an existing email.
  - At 1.7.29 that call is not wrapped (`sign-in.mjs:171`), and the handler answers with the error's own status (`dist/api/dispatch.mjs:253-259`). So the status is 401 and the body is the same `{message, code}`.
  - The mapping is at the source, not in an after hook. An after hook that swapped the error would keep the handler's original 409 status under the new body, because `toResponse` prefers the status it is given (`better-call` 1.4.6 `dist/to-response.mjs`).
  - The create hook's 409 stays as defence in depth; on this path it is unreachable.
- *Rejected:* joining at sign-in after treating the provider's email as a completed password reset (option B). *Not part of #466:* joining after a code emailed to the account's address, and connecting a provider from a signed-in account. Both are filed as #475.

The "already has an account" answer and its copy are the same whatever that account is: one with a password, one created with the other provider, a guest account, or one with no way to sign in at all. The server does not look at how the account signs in, so neither the status, the body nor the copy reveals it. The copy works for each real case: a person with a password uses it; a person who signed up with the other provider uses that button again; either can set a password through the reset email. (The issue's copy told the person to use "your email and password", which a person who signed up with Google does not have; the owner ruled for this copy.)

A person who signed up with one provider and later uses the other gets a second, separate account only when the two providers report different emails (for example Apple's "Hide My Email"). When the emails are the same, the second provider is refused with the copy above, and the person signs in with the first. Nothing joins two identities until #475 (connecting a provider from a signed-in account, or after an emailed code) is built.

### 2. Server rules (`packages/auth`, `apps/auth`)

**Providers.** `google` and `apple` are each registered only when its ids are set. A deployment with none set (self-hosting, local development) behaves exactly as today, and the route answers 404 for that provider.

**Environment contract.** Five new optional variables for sign-in (S10 adds three more, for Apple revocation), defined in the env schema in `packages/auth/src/env.ts`, declared in `turbo.json` `globalEnv`, documented in `apps/auth/.env.example` and `docs/self-hosting.md`, and covered by `apps/auth/tests/env-templates.test.ts`:

| Variable | Meaning | Form |
|---|---|---|
| `GOOGLE_CLIENT_ID` | the Google Web client id | one value |
| `GOOGLE_IOS_CLIENT_ID` | Google iOS client ids | comma list |
| `GOOGLE_ANDROID_CLIENT_ID` | Google Android client ids (one per signing key) | comma list |
| `APPLE_CLIENT_ID` | the Apple Services ID (web) | one value |
| `APPLE_APP_BUNDLE_IDENTIFIER` | iOS bundle ids | comma list |

Every list is trimmed, de-duplicated and free of blanks; a blank value counts as unset.

The names `GOOGLE_CLIENT_ID` and `APPLE_CLIENT_ID` are kept as the issue has them (owner's ruling, 2026-12-08). Renaming them to `GOOGLE_WEB_CLIENT_ID` and `APPLE_SERVICES_ID`, to match the `EXPO_PUBLIC_*` names, was considered and not adopted.

- Google is enabled when `GOOGLE_CLIENT_ID` is set. Its accepted audiences are the web id first, then the iOS ids, then the Android ids. The order is fixed because better-auth treats the first entry as the primary client id.
- Apple is enabled when `APPLE_CLIENT_ID` or `APPLE_APP_BUNDLE_IDENTIFIER` is set. Its accepted audiences are the bundle ids and the Services ID, both in the list itself, because the list replaces the client id as the accepted audience.
- A half-configured provider (for example a Google native id with no web id) is not registered, and the service logs one warning at boot that names the missing variable and nothing else. It never fails boot.

**No provider secret is needed for sign-in.** Neither a Google client secret nor an Apple `.p8` key is configured for it. (Disconnecting Apple at deletion uses an Apple key; S10.)

**S1. One route, opened in the existing classification.** `POST /sign-in/social` with an ID token is the only OAuth surface. This builds on what #467 put in place (Current State): the three sets in `packages/auth/src/index.ts`, the frozen inventory in `routes.test.ts`, and the canonicalizing block in `blocked-paths.ts` with its variant matrix. None of that is new here. #466 makes one move in it.

*Which of the three refused paths #466 opens:*

| Path | After #466 | Why |
|---|---|---|
| `/sign-in/social` | **Opened**: `POST`, exact spelling only, ID-token mode only | The one route this design uses (section 1). S2 refuses a request without `idToken`, so the browser code flow it would otherwise start can never begin. |
| `/callback/:id` (every id, by prefix) | **Stays refused** | It completes the browser code flow, which this design never starts on any platform (Approach 1, owner's ruling, 2026-12-08). Opening it would also accept an authorization code with no ID-token nonce and no S2. |
| `/error` | **Stays refused** | It is better-auth's failure page for the callback flow (`callback.mjs:35`). The ID-token branch also redirects there when the database fails during the account or user lookup (fact table). No redirect may leave `/sign-in/social`: apps/auth answers the exact path itself, and any 3xx or 5xx from better-auth on that path becomes **503 with a fixed body** (`{"code":"SERVICE_UNAVAILABLE"}`, no `Location`, no cookie). The app shows "Couldn't reach Ansari" (section 1), and the answer is not counted as a refusal (S6). *(Corrected after approval: the approved row said nothing could redirect there.)* |

Every other refused path stays refused, `/link-social`, `/unlink-account`, `/list-accounts`, `/refresh-token`, `/get-access-token`, `/account-info` and `/expo-authorization-proxy` included. `/get-session` stays where #467 put it (kept, no client) until #474 refuses it; this work adds no caller to it (section 5).

*What moves `/sign-in/social` from refused to used:* the path moves from `UNUSED_AUTH_PATHS` to `USED_AUTH_PATHS`, and nothing else. Because `disabledPaths` and the middleware's exact set are built from `BLOCKED_AUTH_PATHS`, both stop refusing it in the same change and cannot drift apart. The comment above `UNUSED_AUTH_PATHS` is corrected: only `/sign-in/social` opens with social sign-in, and `/callback/:id` stays refused.

*Configuring the providers adds no route.* The inventory is the same with both providers configured as with none. `routes.test.ts` runs the classification on an instance with Google and Apple configured as well as on the unconfigured one, so a provider-dependent route fails it by name.

**The route itself has exactly one spelling.** Leaving the blocked list also takes `/sign-in/social` out of the middleware's variant refusal, which until now covered its case, slash, encoding and dot-segment variants. That cover must not be lost. S2 and the per-IP rule in S6 are matched by path, so a variant that reached the route under another spelling could skip them, start the browser code flow or store an unverified token. Therefore a request whose canonical path (the existing `canonicalPath`) is `/api/auth/sign-in/social`, but whose raw path is not exactly that string, still answers 404 with an empty body before better-auth sees it, whatever its method. Only the exact path reaches the route, and S2 and the per-IP rule apply to every request that does. Any method other than `POST` on the exact path is refused as better-auth refuses it today (the plan pins the status with a test).

*The query string.*
- **Path rule first.** The one-spelling comparison is on the path alone, without the query string, so `?…` never turns a variant into the exact path or the exact path into a variant. A variant with a query string is still the empty 404.
- **What reads the query today.** At 1.7.29 the route reads no query parameter: its endpoint declares a body schema and no query schema (`dist/api/routes/sign-in.mjs`). The only thing that reads one is Ansari's own `registeredVia` hook (`packages/auth/src/index.ts`), which takes `?src=` as the attribution fallback when `X-Ansari-Client` is absent.
- **So the query is refused, not ignored.** On the exact path, S2 refuses with 400 any query parameter other than one `src`. An empty query (`?` alone) counts as none.
- **Tests:**
  - `?src=askansari-web` reaches the route;
  - `?src=a&src=b`, `?foo=1`, and each OAuth field (`idToken`, `callbackURL`, `requestSignUp`, `scopes`) sent as a query parameter answer 400 and reach no verifier;
  - a variant spelling with `?src=…` answers the empty 404.

*Tests that change:*

- `packages/auth/tests/config/routes.test.ts`: the used set becomes eight paths, `/sign-in/social` added; `BLOCKED_AUTH_PATHS` goes from 43 to 42 (19 unused); the inventory stays at 53 and is also checked with both providers configured; `/callback/:id` and `/error` are asserted still refused.
- `apps/auth/tests/blocked-paths.test.ts`:
  - `/sign-in/social` leaves the unused-route variant cases. Its variants move to a new block for the one-spelling rule, which sends every variant in the matrix, absolute-form included, and expects the empty 404.
  - The block also shows the matrix is not vacuous: the exact path reaches the route.
  - The existing "open exactly when used or kept" and "used routes answer from better-auth" cases pick the path up from `USED_AUTH_PATHS` unchanged. The second sees S2's 400, not the block response.
  - The `/callback/*` and `/error` cases are unchanged.
- `apps/auth/tests/request-shapes.test.ts`: the new route's rows are S2's, stricter than the five existing routes. No `Content-Type`, an empty body, and every non-JSON type answer 400, whatever better-call 1.4.6 would admit.

**S2. Request shape, an allow-list** (owner's ruling, 2026-12-08). It is stricter than the issue's four named refusals: any key the app never sends is refused, so the route's accepted input equals S9's key set. Checked before any verification and before any outbound request. Anything else is 400:

- the `Content-Type` is the media type `application/json` (case-insensitive) with no parameter or with `charset=utf-8` only, and the body parses as a JSON object. Any other parameter or type is refused. *(Clarified after approval: React Native's Android networking may append `; charset=utf-8` to a string body; the Content-Type each platform really sends is recorded in the device check.)* A form-encoded, text or multipart body, or a missing content type, is refused, whatever it contains;
- the query string carries nothing except, optionally, one `src` (the existing attribution parameter). Any other query parameter, or `src` more than once, is refused, so no OAuth field can arrive there (S1, *The query string*);
- `provider` is `google` or `apple`;
- `idToken` is present (its absence would start the browser code flow);
- `idToken.token` is a string;
- `idToken.nonce` is a string of 32 to 128 characters;
- `idToken.user`, if present, holds only `name.firstName` and `name.lastName`, each a string of at most 100 characters;
- no other key at the top level or inside `idToken`. In particular `accessToken`, `refreshToken` and `expiresAt` (which the route would store unverified), `user.email`, `callbackURL`, `requestSignUp`, `scopes` and `additionalData` are refused.

**S3. Verification.** Ansari supplies the verifier for both providers. better-auth's built-in check has no `azp` rule and no key cache, so S3 and S6 cannot be met by configuration alone; better-auth's provider option for replacing the verifier is used, and the route, the account lookup and the session stay better-auth's. This makes the verifier security-critical code that Ansari owns and tests directly, and makes `jose` (which better-auth already uses) a direct dependency of `packages/auth`, at the repo's existing range for it (`^6.2.9`) *(corrected after approval: the approved text said pinned; an exact pin in one package would likely add a second copy)*. A token is accepted only when all of these hold:

- it is a signed JWT, with a signature that verifies against the provider's published keys;
- its algorithm is RS256;
- its issuer is the provider's;
- its audience is in the configured list;
- it carries `iss`, `sub`, `aud`, `exp` and `iat`; it is not expired, and it was issued at most one hour ago, each with a 30-second clock tolerance (the same values better-auth uses);
- its nonce is the request's (for Apple, an exact match or the SHA-256 hex of the request's nonce);
- for Google, `azp` is present and in the configured list (owner's ruling, 2026-12-08): a token with no `azp`, or with an `azp` that is not one of Ansari's client ids, is refused. Google's documentation does not promise `azp` on every token, so the first real sign-in on each device type records what Google sends before the rule is depended on, and a platform whose token omits it stops the work (section 6). An Android token's `aud` is the web client and only `azp` names the Android client that asked for it; without an `azp` rule any OAuth client in the same Google Cloud project could mint tokens the server accepts.

**S4. Identity is `(provider_id, sub)`, never the email.** A person whose email changed at the provider signs in to the same account, and the stored email does not move. The email in the token is used only when a new account is created and for the existing-email refusal (section 1).

**An email the provider does not vouch for is refused** (owner's ruling, 2026-12-08). A token whose `email_verified` is not true (possible for some non-Gmail Google accounts) gets 401 and creates nothing, so every account created through a provider has an address the provider vouched for. This keeps a later linking feature simple and stops a provider account from occupying someone else's address.

**Replay is accepted until the token is an hour old** (owner's ruling, 2026-12-08). The server checks the nonce the request carries and keeps no record of nonces. S2 makes the nonce mandatory, which binds a token to the request that carried it, but a captured token *with* its nonce stays usable until it is an hour old. The token travels only over TLS, to Ansari's own origin. There is no server-issued, single-use nonce and no route for one.

**S5. No provider token is stored.** After sign-up and after every later sign-in, the account row's `access_token`, `refresh_token`, `id_token`, their expiry columns and `scope` are null. This is enforced where the row is written, and by `updateAccountOnSignIn: false`.

**S6. Limits.**

- `/sign-in/social` gets explicit per-IP rules in `limits.ts`, each with its reasoning written beside it like every other number there (owner's ruling, 2026-12-08):
  - **Refused attempts: 10 per minute per IP.** Only requests that end in a refusal count; at the limit the route answers 429 for the rest of the window. A person who signs in successfully never spends it.
  - **All requests: 60 per minute per IP**, as a ceiling.
  - Why two numbers: `apps/api`'s legacy layer never calls this path, but the app does, directly, and many phones can share one public address behind a mobile carrier. A low limit on every request would lock out people who did nothing wrong; a limit on refusals bounds guessing and garbage without touching successful sign-ins.
- Each provider's key set is held in memory, per process, under these rules:
  - **Bound on outbound requests.** A fetch is attempted at most once per 30 seconds per provider, whether the last attempt succeeded or failed. Concurrent verifications share one fetch. A flood of garbage tokens therefore causes at most one outbound request per 30 seconds per provider per process.
  - **When a fetch happens.** When the cache is empty, when a token names a key the cached set does not hold, or when the cached set is more than 1 hour old.
  - **What counts as a success.** Only a 200 whose body is a valid key set. Anything else leaves the cache as it was and does not renew its age.
  - **Maximum age.** A cached key set is used for at most 1 hour without a successful refresh. If the refresh fails, the old set may be used for 1 more hour (one ID-token lifetime), and after that every token for that provider is refused until a fetch succeeds. A key the provider withdrew is therefore accepted for at most 1 hour after withdrawal while the endpoint answers, and at most 2 hours if it does not.
  - A restart starts with an empty cache.
- ~~If no usable key matches, the token is refused (401).~~ *(Corrected after approval, architect's ruling 2026-12-08.)* Two cases, kept apart:
  - **The keys cannot be had.** There is no cached set inside its maximum age plus grace, whether the fetch just failed or is inside its 30-second cooldown. This is an outage, not a refusal: the answer is the fixed 503 (section 1), it is not counted, and apps/auth warns at most once per cooldown, naming only the provider.
    - *(Clarified after approval, 2026-12-08.)* "At most once per cooldown" governs only that warning: the one line that names the provider, written by the availability check, once per 30 seconds per provider.
    - Each 503 is otherwise an ordinary 5xx of this path, logged by status like any other (the rule #470 sets for the whole service).
    - It is also reported under its own `where`, `social-sign-in-keys-<provider>`, so a key outage can be told apart from a database outage.
    - #470's reporter floors the events: the first in a window is sent and the rest are counted. Until #470 is in, the report is a no-op.
    - The before hook decides it, after S2's shape check and S8's origin rule, through the cache's one refresh path. A throw from the verifier would be swallowed into a 401 (`@better-auth/core` 1.7.29 `oauth2/verify-id-token.mjs:88-98`), while a before-hook error keeps its status (`dispatch.mjs:106-108`).
    - The check reads nothing of the token, so a garbage token cannot choose the 503.
  - **The keys are in hand.** A token naming a key not among them, and every other verification failure, is a 401 and counted. That includes a set that leaves its grace between the check and the verifier.
- The service never accepts a token it could not verify.
- A cached set keeps only the keys usable for RS256 and drops the others. It counts, replaces the old set and renews its age only if at least one key is kept *(architect's ruling, 2026-12-08)*.

**S7. Nothing sensitive in logs or Sentry**: no ID token, no nonce, no email, no name. `apps/auth/tests/sentry-request-data.test.ts` covers the new route's body. The two new log or event records hold only the fields named where they are defined: the verifier's role line (section 6) and S10's `apple-revoke-failed` alert. (S9, the client's key set, is in section 5.)

**S8. Existing gates hold on this path.** A banned user gets no session. A reserved address is never created, and is refused with the existing-email answer (section 1). `registered_via` is recorded from `X-Ansari-Client`. The origin check applies as it does to email sign-in.
  *(Clarified after approval: how this is enforced.)*
  - **The gap:** better-auth 1.7.29 attaches its origin and CSRF rule (`formCsrfMiddleware`) to `/sign-in/email` (`dist/api/routes/sign-in.mjs:246`) but not to `/sign-in/social`.
  - **The fix:** Ansari calls the library's own exported middleware in the route's before hook, after S2's shape check and before any outbound request. A later change to the rule therefore reaches both routes together.
  - **Its answer:** a 403 from it is a counted refusal, and the app shows section 1's generic provider line.
  - **The phones:** a request with no `Origin` and no Fetch-Metadata, which is what the phones send, passes, as it does for email.
  - **Pinned:** a test sends the same header sets to both routes and expects the same status for each.

**S10. Disconnecting Apple when an account is deleted** (D3, option b; owner's ruling, 2026-12-08, with the failure rules in section 5 as proposed). Guideline 5.1.1(v) requires in-app account deletion, which Ansari has. Apple's support page on account deletion adds that apps offering Sign in with Apple "should use the Sign in with Apple REST API to revoke user tokens". Ansari therefore stores nothing at sign-in, and at deletion a person whose account has an Apple identity confirms with Apple once more. The server revokes with that fresh code before the existing delete. Revocation is a step of its own, so the deletion path through `apps/api` (`DELETE /api/v2/users/me`) does not change at all, and S5 stays whole.

*Rejected:* (a) exchanging the code at sign-in and storing the refresh token, encrypted, until deletion, which breaks S5; (c) leaving revocation to a follow-up. *Dissent on record:* one reviewer recommended (c) on scope, because (b) is the largest separable piece of this work and 5.1.1(v) itself is met by the in-app deletion Ansari already has; the owner chose (b).

*Configuration and the key.*

- Three new optional variables, on apps/auth only:
  - `APPLE_TEAM_ID`, the Apple developer team id;
  - `APPLE_KEY_ID`, the id of a Sign in with Apple key;
  - `APPLE_PRIVATE_KEY`, that key's `.p8` content.

  They go into the Zod env contract (`packages/auth/src/env.ts`) as plain optional strings, and into `turbo.json` `globalEnv` (strict env mode), `apps/auth/.env.example`, `docs/self-hosting.md` and `env-templates.test.ts`. The Zod schema has no refinement on them that could fail boot or quote a value.
- **All three or none.**
  - With none set, revocation is off, silently (self-hosting, local development).
  - With some set, or any of them invalid, revocation is off and apps/auth logs **one warning at boot that names the variables at fault and nothing else**. The warning never includes a value, a fragment of one, or a parser's error message, which can quote its input.
  - Revocation is also off, with the same warning, when Apple sign-in itself is not configured (neither `APPLE_CLIENT_ID` nor `APPLE_APP_BUNDLE_IDENTIFIER` set).
  - A bad key never fails boot.
- **How the key is read at boot, once.**
  - The value is trimmed. A literal `\n` sequence is turned into a newline, so the key works whether the dashboard keeps real line breaks or escaped ones.
  - It must be a PKCS#8 PEM (`BEGIN PRIVATE KEY`) that Node's `crypto.createPrivateKey` accepts as an EC key on P-256.
  - The service then signs and verifies one throwaway ES256 JWT with it, as a self-test.
  - `APPLE_TEAM_ID` and `APPLE_KEY_ID` must each be 10 upper-case letters or digits.
  - The parsed key object is held in memory. The PEM is never logged, and neither is the key object.
- **The client secret is minted per request and never stored.**
  - It is an ES256 JWT with header `kid` = key id, and claims `iss` = team id, `iat` = now, `exp` = now + 5 minutes, `aud` = `https://appleid.apple.com`, `sub` = the client id in use.
  - It lives in memory for that one request, is never cached or written anywhere, and is never logged.

*The endpoint.* It is not a better-auth route. It sits in `apps/auth/src/routes/account.ts` beside `GET /me`, `POST /revoke-sessions` and `DELETE /`, behind the same `endpoint()` wrapper: apps/auth's own EdDSA JWT, then the per-user budget, then a live session.

```
POST {auth}/api/account/apple/revoke
Authorization: Bearer <JWT>
Content-Type: application/json
{ "code": "<Apple authorization code>", "client": "ios" | "web" }

204                      revoked
400                      bad shape, the caller's own account has no Apple identity, or (web) a missing or untrusted Origin (added after approval)
401                      no valid JWT, or its session has ended
404 (empty body)         revocation is off on this deployment, or a variant spelling of the path
409 APPLE_ID_MISMATCH    the code belongs to another Apple ID; nothing was revoked
429                      the per-user budget is spent
502                      Apple unreachable or refused; nothing was revoked
```

- **Order of checks**, cheapest first, nothing outbound until the last steps:
  1. off → 404;
  2. JWT → 401;
  3. budgets → 429;
  4. live session → 401;
  5. shape → 400: a JSON object with exactly `code`, a string of at most 512 characters, and `client`;
  6. for `client: "web"`, the request's `Origin` is one of the configured web origins (`CORS_ORIGIN`, compared as the CORS middleware compares, exactly) → otherwise 400 *(added after approval)*;
  7. the caller's own Apple identity → 400.

  Only then does the server exchange the code at Apple's token endpoint. `client: "ios"` selects the first bundle id in `APPLE_APP_BUNDLE_IDENTIFIER`, `"web"` the Services ID; the request never supplies an id itself. The ID token in Apple's answer is verified with S3's Apple verifier (signature, issuer, audience, expiry; no nonce). **The server revokes only when that token's `sub` equals the `account_id` of the caller's own Apple identity**; otherwise it answers 409 and sends no revoke request. It stores nothing in any case, and logs no code, token, client secret or Apple `sub`.

  *(Added after approval, from phase 4's stop rule and the architect's rulings, 2026-12-08.)*
  - **The redirect URI.**
    - Apple wants `redirect_uri` at the exchange only when the authorization request carried one.
    - The iPhone sheet carries none, so `client: "ios"` sends none; there the `Origin` header is neither required nor used.
    - Apple JS on the web is initialised with `redirectURI` = the page's own origin + the fixed path `/auth/apple`. For `client: "web"` the server therefore sends `redirect_uri` = the request's trusted `Origin` + the same path.
    - The path is one constant on each side, with a test that compares the two files. There is no configured URI, because the web app may be served from several origins.
    - The body stays exactly `{code, client}`: the request supplies no id and no URL of its own.
  - **No verified ID token, no revoke.**
    - Apple's ID token is the only proof of whose code this was.
    - An answer with no ID token, or one that fails the Apple checks, is the 502 path with nothing revoked.
  - **Which token is revoked.**
    - The refresh token (`token_type_hint=refresh_token`) when the answer has one, else the access token with its hint.
    - Neither present is the 502 path.
- **One spelling.** The path answers only as written. A request whose path differs from it only by case or a trailing slash answers 404 with an empty body. The existing account endpoints do *not* have one spelling today: measured on Express 5, `GET /api/account/ME`, `/API/ACCOUNT/me` and `/api/account/me/` each answer 200, because Express routers match without case and allow a trailing slash by default. They are bound to the caller's own JWT and budgeted per endpoint name, so a variant gains nothing. This work makes the whole account router answer only exact spellings. It is an adjacent fix, kept in #466 and named as such in the PR body, and it lands as **its own commit with its own test**, so it can be read and reverted alone. The test shows the three measured variants (`/api/account/ME`, `/API/ACCOUNT/me`, `/api/account/me/`) now answer 404. It also shows that apps/api's two calls (`GET /api/account/me`, `DELETE /api/account`) still answer, and that the released app's path through apps/api (`/v2/users` → `getAuthAccount` and `deleteAuthUser`) still works.
- **Budget.** The account endpoints' existing per-user rule (`ACCOUNT_ENDPOINT`, 60 a minute per user per endpoint) applies. A second rule of its own in `limits.ts` is added, with its reasoning beside it: **5 requests per hour per user**, every request counted. Each request can cost two outbound calls to Apple, and a person needs one, or two after a mistaken Apple ID.
- **No per-IP rule.** The account router is mounted outside better-auth's handler, so the router's per-IP limits never apply, and no per-IP rule is added for this path. The app calls it directly, not through apps/api, so apps/api's middleware is not in its path. This keeps arch-critical's client-IP fact intact: no rule on apps/auth keys on an IP that may be apps/api's egress address.
- **No oracle.** The server looks only at the caller's own account, the JWT's `sub`. The 400 for "no Apple identity" says only that the caller's own account has none, which `apple_linked` already tells the caller. The server never looks up the code's Apple `sub` anywhere else, so neither the 409 nor any other answer says whether that Apple ID belongs to some other Ansari account. The 409 body carries the code `APPLE_ID_MISMATCH` and nothing else.
- **The alert on 502.**
  - The revoke handler raises the alert itself, through `apps/auth/src/alerts.ts`, as the existing alerts do (`Sentry.captureMessage` plus a log line with the same fields).
  - It is a new kind, `apple-revoke-failed`, sent at most once per `EXCHANGE_ALERT_WINDOW`. It has **its own tally**, a window of its own under its own name, so it neither suppresses nor is suppressed by the other alert kinds that share `EXCHANGE_ALERT_WINDOW`. Its fields are `stage` (`token` or `revoke`), Apple's HTTP status (0 when Apple was unreachable) and `windowSeconds`, and nothing else: no code, token, client secret, Apple `sub`, email or user id. The request body never reaches the event (`scrubRequestEvent`).
  - It **does not depend on #470**: the 502 is a handled answer raised explicitly, and `captureMessage` already reaches Sentry today, as the existing alerts show. Every failure of either Apple call is caught inside the handler and becomes this 502.
  - Only a fault elsewhere in the handler (the database, for example) is a 500 through the wrapper. Such a 500 reaches Sentry only once #470 lands, and the app treats it like the 502 (section 5).
  - A test in the style of `apps/auth/tests/service-keys-sentry.test.ts`, with a recording transport and Apple's endpoints stubbed to fail, asserts one event with the message, the tag and exactly those fields. It also asserts that the serialized event contains none of the code, the Apple `sub`, the user id, the email, the JWT or the client secret. In the same window, a second `apple-revoke-failed` sends nothing, while another kind sharing the window still fires.
- **`apple_linked` on `GET /api/account/me`.**
  - One boolean is added: true only when revocation is on for this deployment *and* the caller's own account has an `account` row with provider `apple`.
  - It concerns only the caller's own account and only Apple. It says nothing about a password, Google, or any other way the account signs in. When revocation is off it is false, so the app does not ask.
  - The added field is tolerated everywhere. apps/api's `accountSchema` (`apps/api/lib/auth-service/client.ts`) is a non-strict `z.object`, which drops unknown keys, so `getAuthAccount` returns the same object as before and the field never leaves apps/api. The released mobile app never calls apps/auth; it reaches it only through apps/api's `/v2/users` layer. A test pins that `getAuthAccount` accepts a body with the field and returns it without the field.
  - The new app reads `GET {auth}/api/account/me` with its own JWT when the delete screen opens.
- **Stop rule.** Apple's token and revoke endpoints (their parameters, the client-secret claims above, the code's lifetime and single use, and the token to revoke) could not be loaded from Apple's documentation while writing this spec. The plan verifies them against Apple's documentation before the phase that builds S10, and any difference from this section comes back to the owner through the architect before that phase starts.

**Profile.**

- Google's `given_name` and `family_name` fill `first_name` and `last_name`.
- Apple's first-authorization name fills them when the client forwards it: `idToken.user.name.firstName` becomes `first_name` and `lastName` becomes `last_name`, each trimmed, taken as the two separate fields the request carries. A joined name is never split. (better-auth hands its profile mapper one joined string, so the two fields are read from the request.) Apple sends the name once; if that first request fails after Apple answered, the name is lost and the account has none. That is accepted.
- The provider's picture URL is not stored; `image` stays null.
- When no name is known, `first_name` and `last_name` are null and `name` is the fixed word `User`. The email's local part is never used as a name on this path, so a person who hides their email is not greeted by a relay address.
- A returning sign-in never changes the stored names or email.
- The stored email is lower-cased.
- A social sign-up never subscribes to the newsletter.

**Password reset for an account with no password.** A person whose account was created with Google or Apple may request a reset and set a password through the emailed link. The link proves control of the address, the reset ends every session as it does today, and the provider identity stays attached. This is how a person who signed up with Apple reaches the account on Android. A test pins it.

### 3. iOS and Android

- **Google, both platforms**: the system sheet through `react-native-nitro-google-signin` (Credential Manager on Android, the Google Sign-In SDK on iOS), at the version current at plan time for Expo SDK 58.
  - The module is configured before every attempt with the web client id, the iOS client id and a fresh nonce, because this library takes the nonce at configure time.
  - The library's cascade is walked in order: `signIn()`, then `createAccount()`, then `presentExplicitSignIn()`. A token is accepted only if its `nonce` claim is this attempt's. On iOS a restored session returns an older token; that moves the cascade on and is never sent.
  - On Android, Play Services are checked first.
- **Apple, iOS only**: `expo-apple-authentication`, with its config plugin and `ios.usesAppleSignIn`. Name and email are requested, Apple is given the SHA-256 hex of the nonce, and the server is sent the raw nonce. The name is forwarded only when Apple returns it.
- **Android has no Apple button.** There is no native Apple sheet on Android and no browser flow in this design.
- **Deleting an account with an Apple identity (S10).** On iOS the app asks `expo-apple-authentication` for a fresh authorization code (`signInAsync` with no scopes) and sends it with `client: "ios"`. On Android there is no Apple sheet, so such an account is deleted without revocation.
- **Nonce**: 32 random bytes, hex-encoded (64 characters), new for every attempt. On iOS and Android the bytes and Apple's SHA-256 come from `expo-crypto`'s native implementation; on web, from the browser's Web Crypto. `Math.random` is never used. With no generator available (for example new JavaScript on an older binary) the attempt ends as `unavailable`. The app never signs in without a nonce.
- **Results**: each provider module returns one of three results and never throws.
  - `token`: the ID token and nonce, ready to post.
  - `canceled`: the person dismissed the sheet. The app shows nothing.
  - `unavailable`: anything else before a token exists (module missing, not configured, Play Services missing, the sheet failed). The app shows "Sign in with {Provider} isn't available right now. Use your email below." and email stays usable.
  - **A cancel is recognized only by the provider's own cancel signal**: Apple's `ERR_REQUEST_CANCELED` code (or `1001`, `ASAuthorizationError.canceled`), the Google library's cancelled response or its `SIGN_IN_CANCELLED` status code. An error is never classed as a cancel because its message contains "cancel" or any other word; an unrecognized error is `unavailable`, which the person sees.
  - **No library or browser error text reaches the person.** Every result maps to the fixed copy in this section or section 1. The text of a thrown error is never shown and never chooses the copy.
- **Build configuration.**
  - The app config becomes dynamic, because the Google plugin's `iosUrlScheme` is the reversed iOS client id, read from `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`.
  - On iOS the Google SDK raises an exception JavaScript cannot catch when that URL scheme is missing from the binary. Three rules together prevent it: the scheme and the JavaScript read the *same trimmed* variable (blank counts as unset); the JavaScript never starts the iOS sheet without an iOS client id; and the `fingerprint` runtime policy keeps an over-the-air update built with the id off a binary built without the scheme.
  - Both native modules are loaded lazily, so JavaScript delivered over the air to an older binary degrades to `unavailable` and does not crash at launch.
  - The conversion to a dynamic config keeps every existing value exactly: the `ansarichat` scheme (apps/auth trusts that origin, and a mismatch fails origin validation in production), the slug, the EAS project id, the updates URL, the bundle id and package. A test compares the resolved config with today's `app.json`.
  - The new native modules are `expo-crypto`, `expo-apple-authentication`, `react-native-nitro-google-signin` and its peer `react-native-nitro-modules`. They need new store builds; an over-the-air update cannot deliver this feature. They also change the `fingerprint` runtime version, so binaries already released stop receiving over-the-air updates built from this branch onward, whatever those updates contain.
- **Sign-out and account deletion** also clear the Google SDK's remembered account, so the next tap shows the account chooser. That call never throws and is not made when a session ends because of a 401.

### 4. Web

**The web uses ID tokens too** (Approach 1, owner's ruling, 2026-12-08). better-auth's browser redirect flow is not used on the web or anywhere else.

- **Google**: Google Identity Services returns an ID token to the page, with the nonce passed at initialization. `aud` and `azp` are both the web client id.
  - **Only Google's rendered button is used.** The prompt flow (One Tap and `google.accounts.id.prompt()`) is not used on any page: it can be suppressed by Google without the person acting (cooldowns after a dismissal, browser settings), so a tap could end in silence, and its moment-notification results do not map cleanly onto `token`, `canceled` and `unavailable`.
- **Apple**: Sign in with Apple JS in popup mode, with the Services ID as the client id. Apple accepts only registered https origins, so on a plain-http origin the Apple button is not rendered.
- **Deleting an account with an Apple identity (S10).** The same popup returns a fresh authorization code, sent with `client: "web"`. On a plain-http origin, where Apple JS cannot run, the account is deleted without revocation.
- Both post to the same route through `lib/auth/api.ts`.
- No provider id has a built-in default. A provider whose id is unset is not offered (section 5), never started with a placeholder id.
- Google's library renders its own button for the ID-token flow, which may differ from the custom button in `AuthSheet`. The look of Google's rendered button on the web comes back to the owner with screenshots, light and dark, desktop and mobile, before release; the release does not go out until the owner has accepted it (section 6). This was promised with the ruling on the web flow.
- The two provider scripts load only when the sheet opens, from the providers' own origins. A script that fails to load (offline, blocked by an extension) ends the attempt as `unavailable`. Platform files keep the native modules out of the web bundle and the web scripts out of the native bundle.
- A dismissed popup is `canceled` only when the provider reports that signal (Apple JS's `popup_closed_by_user` error value); the error's text is never matched. For Apple, a popup the browser blocked is `unavailable`.
- **Google on the web is callback-shaped.** Google's rendered button owns the click and reports only a credential. A dismissed or blocked popup, or an in-app browser where Google refuses sign-in, produces no callback: the app sees nothing, shows nothing, and the button stays usable (Google shows its own message in the in-app case). The sheet's busy state, with every other control disabled, starts when the credential arrives and lasts until the server answers. A script that fails to load or initialize is `unavailable`. *(Corrected after approval: the approved text called a blocked popup and Google's in-app refusal `unavailable` and disabled the other controls from the tap; neither is observable with the rendered button.)*
- **Response headers.** This work adds no `Content-Security-Policy` and no `Cross-Origin-Opener-Policy`, on the web build or on apps/auth. If either is added later, the popup flows need the following, and the change must be checked against both buttons:
  - Google documents these CSP sources: `script-src https://accounts.google.com/gsi/client`, `frame-src https://accounts.google.com/gsi/`, `connect-src https://accounts.google.com/gsi/`, `style-src https://accounts.google.com/gsi/style`; and a `Cross-Origin-Opener-Policy` of `same-origin-allow-popups` where the browser does not use FedCM, otherwise the popup is blank.
  - Apple's script and popup come from `appleid.cdn-apple.com` and `appleid.apple.com`. Apple's requirements were not checked against its documentation here; the plan checks them before recording them in `arch.md`.

### 5. Shared client

- `lib/auth/api.ts` gains `signInWithProvider(provider, idToken)`, with the fixed copy in section 1, chosen from the status and `code` alone. Unlike the module's other calls it never shows the server's message: better-auth's own text ("account not linked") must not reach a person.
- `lib/auth/context.tsx` gains `loginWithProvider(provider)`: it runs the platform module, posts the token and calls `startSession(auth, false)`. It is the same principal transition as an email sign-in, the guest-to-account case included.
- **The flow is `POST /sign-in/social` → `startSession()` → `GET /token`, and nothing else.** The session token comes from the sign-in body, and the user from that body and the JWT. The client never calls `/get-session` for social sign-in or for anything else, because #474 will refuse that path. A test pins the exact request sequence of a social sign-in.
- **S9.** The app sends only the ID token, the nonce and Apple's first-authorization name. A test pins the exact key set. The nonce is required in the client's own types and request builder, not optional; a request without one cannot be built.
- **Account deletion with Apple (S10; owner's ruling, 2026-12-08, failure rules as proposed).** When the delete screen opens, the app reads `apple_linked` from `GET {auth}/api/account/me`. If it is false, or the read fails, or the build is Android, deletion is exactly as today. If it is true, on web and iOS the order is: ask Apple for a fresh code, call `POST {auth}/api/account/apple/revoke`, then call the existing `DELETE /api/v2/users/me`.
  - The person cancels Apple's sheet (Apple's own cancel code only, section 3): nothing is revoked or deleted, and they can try again.
  - 204: the app deletes.
  - 409 `APPLE_ID_MISMATCH` (they confirmed with a different Apple ID): nothing is deleted. The app says so and offers to try again, or to delete the account without disconnecting it from Apple.
  - 502, any other 5xx, or no answer: the app deletes anyway, and apps/auth raises the count-only alert (S10). A person's deletion is never held hostage to a provider outage.
  - 404 (revocation turned off since the screen opened): the app deletes as today. *(Added after the owner confirmed the failure rules; accepted by the architect.)*
  - 400 from revoke on web (a missing or untrusted page origin, which the person cannot change): treated like the 404, and the app deletes as today. *(Added after approval, architect's ruling 2026-12-08; tested with the deletion flow.)*
  - 400 from revoke on iOS (a malformed request, which is Ansari's own fault, or an Apple identity that went away after the screen opened): treated like the 404, and the app deletes as today, since the person can do nothing about it. *(Added after approval, architect's ruling 2026-12-08.)*
  - 429 (the five-an-hour budget, reachable after repeated mismatches): the same two choices as for 409. "Try again" is not offered when `X-Retry-After` is longer than a minute. *(Added after approval, architect's ruling 2026-12-08.)*
  - 401 (the session ended): the app's existing session-ended path, and nothing is deleted, since the delete itself would be refused. *(Added after approval, architect's ruling 2026-12-08.)*
  - Any other status: treated like a 5xx, and the app deletes, as for an outage. *(Added after approval, architect's ruling 2026-12-08.)*
  - Every status has a rule. The deletion flow's tests have one row per answer: 204, 400, 401, 404, 409, 429, 502, another 5xx, an unlisted 4xx, and no answer. *(Added after approval.)*
  - Apple's sheet fails without a cancel (`unavailable`): the app offers the same two choices as for 409, to try again or to delete without disconnecting. *(Added after the owner confirmed the failure rules; accepted by the architect.)*
  - Revoked, but the delete then fails: the account stays, the person is still signed in, and can retry the delete. A second revoke needs a fresh code. Nothing is lost, because Ansari stores no Apple token; the next Apple sign-in simply asks for consent again.
  - An older build that knows nothing of this deletes as today, without revocation.
  - Copy comes from the status and code alone, never from a server or library message.
- **No test switch in the shipped app.** No environment variable, build flag or code path in `apps/frontend` makes sign-in return a made-up session, skip a provider, skip the nonce check, simulate an answer or turn sign-out into a no-op. The only switches are the provider ids and `EXPO_PUBLIC_APPLE_SIGN_IN` in the `AuthSheet` table below, which decide whether a button is offered and nothing else. Tests stub at the module boundary inside the test runner (`vi.mock`), never through code compiled into the app. A test scans `apps/frontend` source outside test files for any such switch and is shown to fail on a planted one.
- `AuthSheet`:
  - A button renders only when its provider is configured for the platform. Every value is trimmed, and blank counts as unset:

    | Button | Web | iOS | Android |
    |---|---|---|---|
    | Apple | `EXPO_PUBLIC_APPLE_SERVICES_ID`, on an https origin | `EXPO_PUBLIC_APPLE_SIGN_IN` is `true` | never |
    | Google | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` and `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`, **and the Apple button renders** | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` |

  - `EXPO_PUBLIC_APPLE_SIGN_IN` is the one switch for Apple on iOS: the same variable turns on the Sign in with Apple capability in the iOS build and the button in the JavaScript. A self-hosted or unconfigured build leaves it unset and shows no Apple button.
  - On iOS, Google never renders without Apple (Guideline 4.8). Apple may render without Google. The rule is in the JavaScript, pinned by a test, and the iOS build configuration fails when the Google iOS client id is set and `EXPO_PUBLIC_APPLE_SIGN_IN` is not `true`.
  - With no provider button to show, the divider above the email form is not rendered either.
  - While one attempt is in flight, every other control in the sheet is disabled, and a second tap starts nothing.
  - On success the sheet closes without navigation, as for email.
  - If the sheet is closed or the app is backgrounded while an attempt is in flight, a result that arrives later is dropped unless it is a successful session, which is still applied.
- The four `EXPO_PUBLIC_*` variables are inlined at build time. They go into `turbo.json` `globalEnv`, the web image's build arguments and each EAS environment. They are public identifiers; no client secret ever enters `apps/frontend`.

**Mixed versions.** The server ships first and is inert until its ids are set. A web or store build made without the `EXPO_PUBLIC_*` ids shows no provider button. A build made with them against a server that has none shows the buttons and gets the 404 copy; the release order in section 6 avoids it. The released legacy mobile app never calls this route.

### 6. Operator setup and release

A runbook with these steps and no values is part of the work. Values never enter the repository.

- **Google Cloud** (consent screen with `openid email profile` only): one Web client with every web origin under "Authorized JavaScript origins"; one iOS client for `chat.ansari.app`; one Android client per signing key for `chat.ansari.app` (the EAS development key, the upload key, and the Play App Signing key).
- **Apple Developer**: the "Sign in with Apple" capability on the App ID; a Services ID for web with its domains and return URLs; the reset email's sending domain registered with Apple's private email relay (otherwise reset emails to "Hide My Email" addresses are dropped); a Sign in with Apple key for revocation (S10; steps below).
- **Each environment** sets the server variables on apps/auth, the `EXPO_PUBLIC_*` variables on the web build, and the same in its EAS environment.
- **Release order**: apps/auth first, then the web build, then the store builds. The iOS build ships Google and Apple together, never Google alone (Guideline 4.8).
- **The Apple signing key (S10)**, set up by the owner:
  - In Apple Developer, under Certificates, Identifiers & Profiles → Keys, create a key with **Sign in with Apple** enabled and configured with the app's primary App ID.
  - Download the `.p8` file. Apple offers it once, so keep it in the team's password manager, and revoke the key in the same place if it ever leaks.
  - Note the key's Key ID and the team's Team ID.
  - Set the three values on apps/auth in each environment that offers Apple: `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY` (the `.p8` content, with real or `\n` line breaks).
  - Staging and production may share the key or have one each.
  - Check apps/auth's boot log for the S10 warning. Its absence means revocation is on.
- **Release check on a real iPhone (S10):** make a test account with Apple, delete it in the app, and confirm that Ansari is gone from the Apple ID's Sign in with Apple list (Settings → the Apple ID → Sign-In & Security → Sign in with Apple).
- **Before release, two conditions the owner was promised with the 2026-12-08 rulings:**
  - **What Google's tokens carry, recorded first.** On staging, the first real Google sign-in on each device type (web, iOS, Android) records which claims Google sent, `azp` in particular, before anyone depends on the `azp` rule. The record is made by the verifier itself, so the token never leaves the request: for each Google token it checks, apps/auth logs one line holding only the `X-Ansari-Client` value, the role of `aud` and the role of `azp`. A role is `web`, `ios`, `android`, `not ours` or `absent`, found by comparing the claim with the configured lists. The line never holds the token, the nonce, `sub`, the email, a name or a client id value, and S7's test covers it. The three lines are copied into the review. If a platform's token has no `azp`, or roles that differ from the Assumptions table, the work stops there and the `azp` setting goes back to the owner.
  - **Google's web button, accepted by the owner.** Screenshots of the rendered Google button on the web, light and dark, desktop and mobile, go to the owner, and the web release waits for the owner's acceptance.

### 7. Prior work: PR #406

PR #406 (`iaser-ai/ansari`, head `c076d3dd`, opened 2026-11-17 against #324 by an outside contributor) implements the app side of social sign-in. It has no server work. **#466 supersedes it** (the owner's ruling, 2026-12-08: replace). #466 writes the app side to this spec's design and does **not** start from #406's branch. #406 is closed when #466 merges; how the contributor is told is the owner's to approve, separately from this work.

**Carried over, and only these three.** Each was read line by line against this spec. The changes below are the ones made in carrying it over; the plan repeats them and adds any found while writing the code.

(a) **The nonce helper and its test** (`lib/auth/crypto.ts`, `crypto.test.ts`):

- `generateNonce` takes no length argument: always 32 bytes, 64 hex characters, inside S2's 32 to 128.
- The random source is per platform (section 3): Web Crypto on web; on iOS and Android, `expo-crypto`'s native generator, always. #406 prefers `globalThis.crypto` everywhere and falls back to `expo-crypto`.
- No generator available, the `expo-crypto` module missing, or a native call that throws: the helper reports `unavailable` to its caller and never lets a raw error out. #406's fallback `require` can throw an uncaught module error.
- `sha256Hex` uses `expo-crypto` on iOS and Android and Web Crypto on web. On failure it reports `unavailable` instead of throwing #406's generic error. The output stays lower-case hex.
- The test keeps #406's three cases except the custom-length one, which goes with the argument. It adds: the native path draws from `expo-crypto` and never from `Math.random`; no generator gives `unavailable`; the hash of a known nonce equals its published SHA-256.

(b) **The Apple adapter for iPhone** (`lib/auth/nativeApple.ts`; #406's `nativeApple.web.ts` is not taken):

- The test-switch branch (`EXPO_PUBLIC_MOCK_AUTH`) is removed.
- The adapter returns section 3's three results and never throws. #406 returns `null` for a cancel and throws for everything else; here, a failed lazy import, `isAvailableAsync()` false, a failed nonce or hash, no `identityToken`, and any error that is not Apple's cancel code are all `unavailable`.
- The cancel check stays a code match (`ERR_REQUEST_CANCELED`, `1001`), as in #406, and returns `canceled`.
- Scopes (full name, email), the hashed nonce to Apple and the raw nonce to the server stay as #406 has them.
- The name: each part is trimmed and a blank part is dropped. A part longer than S2's 100 characters is dropped rather than sent, so it cannot fail the sign-in, and the account simply has no name, as when Apple sends none. Only `firstName` and `lastName` are forwarded, and only when Apple returns them.

(c) **The request shape.** #406's body, `{provider, idToken: {token, nonce, user}}`, is section 1's. Two changes: the nonce is required, where #406 sends it only when present; and the name parts are the adapter's cleaned ones. #406's other request code is not taken: its fallback that reads `firstName` from the server's user object, and its handling of errors.

**Not carried over, and excluded by this design.** Each exclusion is written into the section named:

| In #406 | Excluded by |
|---|---|
| A test switch compiled into the shipped app (`EXPO_PUBLIC_MOCK_AUTH`), which hands out a made-up session and makes sign-out a no-op | Section 5, "No test switch in the shipped app" |
| An optional nonce | S2 (nonce required); section 3, Nonce; section 5, S9 |
| Google on phones without checking the token's nonce (#406 takes `presentExplicitSignIn()`'s token as it comes) | Section 3: a token is used only if its `nonce` claim is this attempt's |
| Raw library error text shown to the person | Section 3, "No library or browser error text reaches the person"; section 5 (the server's message is never shown) |
| Google on the web through the prompt flow (One Tap) | Section 4, "Only Google's rendered button is used" |
| Any error whose text contains "cancel" treated as a silent cancel (#406's web Apple adapter) | Sections 3 and 4: a cancel is only the provider's own cancel signal |
| A placeholder iOS URL scheme hard-coded in `app.json`, and a built-in default Apple client id on web | Section 3, Build configuration (the scheme is the reversed iOS client id from the same trimmed variable); section 4 (no provider id has a default) |

Sections 3 to 6 already cover the iOS URL scheme in the app config (section 3, Build configuration) and clearing Google's remembered account on sign-out and on deletion (section 3, last bullet).

**Credit.** Each commit that carries over (a) or (b) has one `Co-authored-by:` trailer for the contributor, with the name from the PR author's GitHub profile and the address from the author field of their commits on #406 (the name in that field is a machine default, so it is not used). The name and address appear only in those trailers, never in the spec, plan or thread file. It is the only co-author line in this work; no other attribution is added. Nothing in this work comments on, pushes to or closes #406.

## Success Criteria

**Server** (a real database, real ID tokens signed by test keys, only the providers' key endpoints stubbed)

- [ ] Google tokens for the web, iOS and Android audiences are accepted.
- [ ] Each of these gets 401 and writes no row: a foreign `aud`; an `azp` outside the list; no `azp` (S3's `azp` rule); a wrong issuer; an expired token; a token older than one hour; a wrong algorithm; a bad signature; a string that is not a JWT.
- [ ] Apple tokens for the bundle id and for the Services ID are accepted; a foreign audience gets 401.
- [ ] Nonce: a missing or short nonce is 400; a mismatch is 401 with no user and no session; Apple's SHA-256 form is accepted.
- [ ] New person: one user row (lower-cased email, names, `registered_via`, no image), one account row with every token column null, one session. `/token` mints a `{sub, sid}` JWT that `apps/api` accepts on a thread route.
- [ ] New person with no name: `first_name` and `last_name` null, `name` is `User`.
- [ ] Returning person: the same user id; the user row's email and names and the account row are unchanged, also when the provider's email changed.
- [ ] Two concurrent first sign-ins with one identity create one user and one account row. The winner gets a session. The loser gets a session for the same user or a refusal, and the same request sent again then signs in. A refusal for the loser is accepted: the sheet's busy state prevents a double tap, so the race needs two devices in the same instant. The test pins the loser's actual status.
- [ ] The existing-email refusal (section 1) holds for a copied account, a post-cutover account, an account with a provider identity and no password (the other provider, same email), a guest account, a reserved address and a banned user, with no row changed on a refusal. The copied account (`email_verified` true) and the post-cutover account (`email_verified` false) are both refused. The answer for the first five (copied, post-cutover, provider-only, guest, reserved) is byte-identical: status, `Content-Type` and body. A reserved address reaches no account lookup, and the banned user gets its own 403.
- [ ] S1: `/sign-in/social` is the only path that moves, from `UNUSED_AUTH_PATHS` to `USED_AUTH_PATHS`. The 53-path inventory and its classification hold with both providers configured and with none. `/callback/*` (any id) and `/error` still answer the empty 404 in every variant, and every other refused path is unchanged.
- [ ] The route's one spelling: every variant of `/api/auth/sign-in/social` in the matrix answers 404 and reaches neither better-auth nor a verifier; the test proves the matrix is not vacuous by showing the exact path does reach the route.
- [ ] S2: every refused request shape is 400 and reaches no verifier and no outbound request, including a form-encoded body, a text body, a missing content type, `src` sent twice, any other query parameter, and each OAuth field sent in the query string; one `?src=` reaches the route; a variant spelling with a query string is the empty 404.
- [ ] S6: the refusal limit answers 429 at its limit and successful sign-ins do not spend it; the request ceiling answers 429 at its limit; a burst of tokens naming unknown keys causes at most one outbound key request per 30 seconds per provider, concurrent requests included; a failed fetch is not retried inside the 30 seconds; an unreachable key endpoint with no usable key is a 401.
- [ ] S6, key age: a new key is fetched once and then accepted; a key removed from the provider's set stops being accepted once the cached set is 1 hour old; with the endpoint down, a cached set keeps working until it is 2 hours old and is refused after; a 200 with a malformed body does not renew the age.
- [ ] S7: the Sentry request data for the route carries no token, nonce, email or name; the verifier's role line holds only the client header and the two roles.
- [ ] Configuration pins: the audiences equal the env-derived sets exactly (web first, no blanks, no duplicates); `accountLinking.disableImplicitLinking: true`; no provider's `requireEmailVerification` set; `updateAccountOnSignIn: false`; no provider registered when its ids are unset; a half-configured provider warns and is not registered.
- [ ] An account with no password can set one through the reset flow, then sign in with it, and its provider sign-in still reaches the same account.
- [ ] S10, server: 204 only when the exchanged token's `sub` equals the caller's own Apple `account_id`; another Apple ID is 409 `APPLE_ID_MISMATCH` with no revoke request sent and nothing deleted; Apple unreachable or refusing is 502 and raises one alert carrying only `stage`, Apple's status and `windowSeconds` (no code, token, client secret, Apple `sub`, email or user id), on its own tally, so another alert kind still fires in the same window; no Apple identity on the caller's own account is 400 before any outbound request; nothing about another account is ever read.
- [ ] S10, configuration: with the three variables unset the endpoint is 404, `apple_linked` is false and the app does not ask; with some set, or a malformed key, the same, boot succeeds, and one warning names only the variables at fault; the key, the client secret and the code never appear in a log or an event.
- [ ] S10, spelling and limits: every account path answers only its exact spelling (its own commit and test: `/api/account/ME`, `/API/ACCOUNT/me` and `/api/account/me/` answer 404), apps/api's two calls and the released app's `/v2/users` path still answer, the revoke budget answers 429 at its limit, and no per-IP rule applies to the account router.
- [ ] `apple_linked`: apps/api's `getAuthAccount` accepts a `/me` body carrying it and returns the same object as before; the field is false for an account without Apple and when revocation is off.

**Frontend** (vitest)

- [ ] Provider modules: every failure before a token returns `unavailable`; a cancel returns `canceled`; a Google token without this attempt's nonce is never sent; the payload key set is exact (S9).
- [ ] A contract test loads the installed Google library's JavaScript with only the native boundary stubbed, and pins the literals and methods the module relies on.
- [ ] A social sign-in sends exactly `POST /sign-in/social` then `GET /token`; no request names `/get-session`.
- [ ] `lib/auth/api.ts` against a real apps/auth, in `apps/auth/tests/frontend-client.test.ts`, for each answer in section 1; the server's message text is never shown.
- [ ] The resolved dynamic app config equals today's `app.json` in every existing field.
- [ ] `AuthSheet`: which buttons render per platform and configuration, the busy state, the copy for each failure, and closing on success.
- [ ] The trimmed-id rule: a blank or padded iOS client id never reaches the iOS sheet.
- [ ] Carried over from #406 with the changes in section 7: the nonce helper's tests, and the Apple adapter's three results (cancel code only; every other failure `unavailable`; names trimmed, blank or over 100 characters dropped).
- [ ] No test switch in the shipped app: the source scan finds none and fails on a planted one.
- [ ] A thrown error whose text contains "cancel" is `unavailable`, not `canceled`, on every platform file.
- [ ] Deletion with Apple (section 5), each rule: a cancel deletes nothing; 409 deletes nothing and offers retry or delete-without-disconnect; 502, another 5xx or no answer deletes and the alert is raised; 404 deletes as today; revoked-then-delete-fails leaves a working, signed-in account; Android deletes without revocation; an older build deletes as today; with the three variables unset the app does not ask.

**On real devices, against staging** (a passing suite is not evidence here; these modules run only on a device)

- [ ] **First, before the `azp` rule is depended on:** the first real Google sign-in on web, iPhone and Android each produces the verifier's role line (section 6), and the three are recorded in the review: the `X-Ansari-Client` value and the roles of `aud` and `azp`, with no token, email or client id. If a platform's token omits `azp` or differs from the Assumptions table, the work stops and the `azp` setting goes back to the owner.
- [ ] The owner has seen screenshots of Google's rendered web button (light and dark, desktop and mobile) and accepted its look before the web release.
- [ ] iPhone, Apple: a new account with the name stored; a returning sign-in; "Hide My Email"; a cancel.
- [ ] iPhone, Google: the system sheet, then signed in.
- [ ] Android, Google: on a build signed with the real key, and once from a Play internal-track install. A signing-key or OAuth-client mismatch on Android is reported exactly like a dismissed sheet, so nothing else reveals a missing Play App Signing client.
- [ ] Web: Google and Apple on desktop Chrome, Safari and Firefox, and on mobile Safari and Chrome.
- [ ] Sign out, then Google again: the account chooser appears.
- [ ] With the ids unset: no provider button, and email works as today.
- [ ] Deleting an account created with Apple on a real iPhone removes Ansari from the Apple ID's Sign in with Apple list (section 6).

**Documents**

- [ ] `arch.md` (Authentication); `arch-critical.md` if S1, S4 or S5 becomes an invariant; `docs/self-hosting.md`; the operator runbook; the per-environment release steps.

## Constraints

- Phones use the system sheets and never a browser (carried from #324). No browser redirect flow on any platform.
- The auth transport does not change: no cookies, `credentials: 'omit'`, the session token as a bearer, apps/auth's CORS with `credentials: false`.
- The contract of the released mobile app and of the `/v2/users` layer does not change. `apps/api`'s code is not changed by this work; it gains one test, pinning that `getAuthAccount` tolerates `apple_linked` (S10).
- A provider identity must never sign in to, link to or create a system account, a service account, a WhatsApp account, a guest account or any reserved address.
- Only apps/auth connects to the auth database. Schema changes follow the migration path and are human-applied; none is expected.
- Turborepo strict env mode: every new variable is declared in `turbo.json` `globalEnv`.
- App Store Review Guidelines 4.8 and 5.1.1(v), and Google's rule on authoritative emails. The issue cited these from memory; what each source says, and what could not be checked, is under References.
- No Ansari client calls `/get-session`; #474 will refuse it. Social sign-in is `POST /sign-in/social`, then `startSession()`, then `GET /token`.
- better-auth stays at the installed 1.7.29. This work changes no better-auth version; a bump is its own issue, as #467 was.
- The issue has no Baked Decisions section.

**Out of scope**: joining a provider identity to an existing account, from a signed-in session or after an emailed code (#475); unlinking a provider; other providers; email verification for password accounts; the privacy and terms pages (verbatim legal copy; whether they need a line about Google and Apple is a separate matter for the owner, outside this work).

## Assumptions

- The owner creates the Google and Apple clients and sets the values in each environment; the builder never sees them. Device checks against staging need those values and a signed build, so they are run with the owner.
- Google and Apple ID tokens always carry `sub`, and carry `email` when the email scope was granted. A token with no email is refused.
- **What each platform's Google token carries.** The `azp` rule rests on this table. Google's documentation does not state it: its claim table marks `aud` as always provided and `azp` as "only needed when the party requesting the ID token is not the same as the audience", and its iOS and Android pages only say `aud` is "one of your app's client IDs". So the table is an assumption until the first device check records the real values.

  | Platform | `aud` | `azp` |
  |---|---|---|
  | Web (Google Identity Services) | the web client id | the web client id |
  | Android (Credential Manager, web client id as the server client) | the web client id | the Android client id for the signing key |
  | iOS (Google Sign-In SDK, with the web client id as the server client) | the web client id, or the iOS client id | the iOS client id |

  Both iOS possibilities are accepted by the audience list. A platform whose token has no `azp` contradicts the table, and the `azp` setting goes back to the owner (section 6).
- `react-native-nitro-google-signin` (2.3.1 on the registry today; peers: Expo ≥ 49, React Native ≥ 0.76, `react-native-nitro-modules` ≥ 0.36) and `react-native-nitro-modules` build with Expo SDK 58 and its React Native version. The second is the likelier point of failure. The plan confirms this with a build before the native phase depends on it.
- Staging runs the same apps/auth image as production and can be given its own provider clients.
- The reset email's sending domain can be registered with Apple's private relay.

## Solution Approaches

### Approach 1: ID-token sign-in on every platform (chosen, owner's ruling, 2026-12-08)

The device obtains an ID token (the system sheet on phones, the provider's script on web) and posts it with a per-attempt nonce to better-auth's ID-token route. The server verifies it and answers with a session token in the body, exactly as email sign-in does.

- **For**: one server route; no cookies, redirects, callback routes or client secret; it fits the transport Ansari already has; it is the approach better-auth documents for native apps; the whole server path is testable with tokens signed by test keys.
- **Against**: two provider scripts on web, with Google's own button; Android has no Apple; replay protection rests on the client's nonce and the token's one-hour life (accepted; the replay rule after S4); Ansari owns the token verifier (S3).
- **Risk**: medium. The native modules run only on devices, so the device checks carry real weight.

### Approach 2: better-auth's browser redirect flow on web, ID tokens on phones (rejected)

- **For**: the standard web flow; Ansari's own button on web.
- **Against**: nothing in Ansari can run it today. It needs the session to reach the web app without a cookie (a new hand-off endpoint, or credentialed CORS), a state check that by default relies on a cookie a cross-origin `fetch` with `credentials: 'omit'` cannot set, the callback routes, and an Apple client secret rotated every six months. Two flows to secure and test.
- **Risk**: high. It opens the surface S1 exists to close.

### Approach 3: the redirect flow everywhere (rejected)

Ruled out by #324's constraint that phones never use a browser.

## Open Questions

None for the owner: every decision was ruled on 2026-12-08 (see the note at the top). What remains is verification the plan carries out before the phase that depends on it, each with a stop rule that brings a difference back to the owner through the architect: Apple's token and revoke endpoints (S10), what Google's tokens carry on each platform (section 6), the Google library's build on Expo SDK 58 (Assumptions), and the owner's acceptance of Google's web button (section 6).

## Test Scenarios

**Server**, against a real database with real signed tokens:

1. Google web, iOS and Android tokens: new person, then returning person.
2. Each Google refusal in the Success Criteria, asserting 401 and unchanged row counts.
3. Apple bundle-id and Services-ID tokens; hashed and raw nonce; foreign audience.
4. Apple first authorization with a name, then a later sign-in without one: names kept.
5. Apple with no name ever: `name` is `User`.
6. Email changed at the provider: same user, stored email unchanged.
7. Existing-email matrix (section 1, never joined at sign-in): copied account (`email_verified` true), post-cutover account (`email_verified` false), guest account, reserved address, banned user; and a person who signed up with Google, has no password, and taps Apple with the same email (and the reverse). The answer for the copied, post-cutover, provider-only, guest and reserved cases is compared byte for byte and is identical, the reserved one included. The refusal is identical to the one for an account with a password, and that person can then set a password through the reset flow.
8. Token with `email_verified` false (the unvouched-email rule); token with no email.
9. Two concurrent first sign-ins with one identity.
10. Every S2 shape, including non-JSON content types, OAuth fields in the query string, `src` twice and an unknown parameter; one `?src=` accepted; every S1 path in every variant; every variant of the route's own path, with and without a query string.
11. Per-IP limit; key-fetch bound under a concurrent burst; a failed fetch inside the cooldown; key endpoint down, with no cached set, with a fresh one, and with one older than 2 hours; a key added by the provider; a key removed by the provider; a malformed 200.
12. Providers unset: 404. Every existing suite unchanged except the S1 counts in `routes.test.ts` and the `/sign-in/social` cases S1 moves in `blocked-paths.test.ts`.
13. Reset adds a password to a provider-only account.
14. Sentry request data for the route.
15. S10, with Apple's token and revoke endpoints stubbed: a valid code for this account's Apple ID revokes (204); a code for another Apple ID is 409 and no revoke request is sent; an account with no Apple identity is 400 before any outbound request; Apple unreachable or refusing is 502 with one alert of exactly the allowed fields, a second in the same window suppressed while another kind still fires; no JWT or a dead session is refused; the per-user budget answers 429; variant spellings of every account path are 404; with the variables unset, partly set or with a malformed key, the endpoint is 404, `apple_linked` is false, boot succeeds and the one warning names variables only; nothing is stored or logged. In the app: cancel deletes nothing; 204 then delete; 409 offers retry or delete without disconnecting; 502, other 5xx and no answer delete anyway; 404 deletes as today; revoked-then-delete-fails leaves a working, signed-in account; Android and an older build delete as today; `apps/api`'s delete request is unchanged.

**Frontend**, in vitest:

16. Each provider module's `token`, `canceled` and `unavailable` results, on each platform file.
17. The Google cascade on iOS with a stale restored token.
18. `AuthSheet` rendering per platform and configuration; busy state; each copy; close on success; a late result after the sheet closed.
19. The client against a real apps/auth for each answer.
20. A social sign-in's request sequence (`/sign-in/social`, then `/token`; never `/get-session`).
21. The #406 carry-overs with section 7's changes; the source scan for test switches, with a planted one; an error whose text says "cancel" is `unavailable` on each platform file.
22. The deletion flow with Apple on web, iOS and Android, each failure rule in section 5.

**Non-functional**: the web bundle contains no native module and the native bundle no provider script; the provider scripts are not requested until the sheet opens.

**Device checks**: the list under Success Criteria.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Account takeover through an unproven email | Low | High | Never joined at sign-in (section 1); the unvouched-email refusal (S4); identity by `(provider, sub)` |
| A token minted for another client is accepted | Low | High | Exact audience lists; Google `azp`; configuration pins |
| A missing Play App Signing client looks like a cancel | High | Medium | The Play internal-track check; the runbook names all three Android clients |
| iOS crash from a missing URL scheme | Medium | High | The three build rules; the trimmed-id test; `fingerprint` runtime policy |
| An OTA update reaches a binary without the native modules | Medium | Medium | Lazy loading; `unavailable` result |
| A token flood becomes an outbound flood, or exhausts the limit for a shared address | Medium | Medium | Key cache with a fetch bound; refusals and requests limited apart |
| A withdrawn provider key stays accepted | Low | High | Maximum age on the cached key set |
| A bug in the verifier Ansari now owns | Low | High | Verified by tests with real signed tokens for every refusal; reviewed as security-critical code |
| The config rewrite changes the scheme or update settings | Low | High | A test compares the resolved config with today's `app.json` |
| A provider's keys are unreachable | Low | Medium | Cached keys keep working; otherwise 401 and email sign-in stays usable |
| An OAuth route is left open, or a later version adds one | Medium | High | S1's classification test fails on any unclassified route |
| Apple's name is lost when the first request fails | Low | Low | Accepted; `User` fallback |
| Reset emails to Apple relay addresses are dropped | Medium | Medium | Runbook step for the relay; device check with "Hide My Email" |
| Google refuses sign-in inside an in-app browser | Medium | Low | `unavailable`; email stays usable |
| The Google library does not build on Expo SDK 58 | Low | High | A build check before the native phase depends on it |
| App Review rejects the build (4.8 or 5.1.1(v)) | Medium | Medium | Google and Apple ship together on iOS; S10 |
| The Apple key, a code or a client secret leaks through a log or an event | Low | High | S10: the key is parsed once and never logged; the boot warning names variables only; the alert carries only stage, status and window; tests assert each |
| An Apple outage blocks a person's deletion | Low | Medium | S10 and section 5: a 502, any 5xx or no answer deletes anyway and raises the alert |
| Existing users find their email refused by Google or Apple and contact support | Medium | Low | The copy names both ways back (the old sign-in, or Forgot password); joining comes with #475 |

## References

- Issue #466 (this work); #475 (joining a provider identity to an existing account: from a signed-in account, or after a code emailed to the account's address; not part of #466); #324 (superseded); PR #406 (`iaser-ai/ansari`, head `c076d3dd`, opened 2026-11-17 against #324 by an outside contributor, app side only; superseded by #466, section 7); #245 (the sign-in sheet); spec 300 (Better Auth migration); spec 329 (service keys).
- `codev/resources/arch.md`, Authentication & Authorization; `codev/resources/lessons-learned.md`, Better Auth migration.
- better-auth 1.7.29 source, the installed version (first read at 1.7.30; the files below are byte-identical in the two): `dist/api/routes/sign-in.mjs`, `dist/api/routes/callback.mjs`, `dist/api/index.mjs`, `dist/oauth2/link-account.mjs`; `@better-auth/core` 1.7.29: `dist/social-providers/google.mjs`, `dist/social-providers/apple.mjs`, `dist/oauth2/verify-id-token.mjs`.
- #467 / PR #473 (the better-auth 1.7.29 upgrade and the route classification this spec builds on); #474 (refusing `/get-session`).

**External rules, checked against their sources on 2026-12-08**

| Claim in the issue | Source | Result |
|---|---|---|
| Guideline 4.8 means the iOS build must offer Apple wherever it offers Google | developer.apple.com/app-store/review/guidelines/ | **Checked, from a summary of the page, not its verbatim text.** 4.8 does not name Sign in with Apple. An app that uses a third-party login such as Google Sign-In "must also offer as an equivalent option another login service" that limits data collection to name and email, lets people keep their email private, and does not collect interactions for advertising without consent. Sign in with Apple is the service that meets this; email and password alone is not named as one. The page lists exceptions, none of which fits Ansari. The owner should read 4.8 on the live page before the iOS submission. |
| Guideline 5.1.1(v) asks for Apple token revocation on deletion | same page, and developer.apple.com/support/offering-account-deletion-in-your-app/ | **Partly as cited.** 5.1.1(v) itself requires that an app with account creation offers account deletion in the app. The revocation sentence is on the support page, verbatim: "Apps that support Sign in with Apple should use the Sign in with Apple REST API to revoke user tokens." It says "should", not "must". |
| Revocation needs an authorization code and a client secret made from a `.p8` key | Apple's REST API documentation | **Not verified.** The pages returned no body or a 404. S10 says so, and its stop rule makes the plan check it before that phase is built. |
| Google's email is authoritative only for `gmail.com` or when `hd` is present | developers.google.com/identity/gsi/web/guides/verify-google-id-token | **Verified.** Google is authoritative when the email ends in `@gmail.com`, or when `email_verified` is true and `hd` is set. Otherwise "Google is not authoritative and password or other challenge methods are recommended to verify the user". The page adds that `email_verified` can be true for an address whose ownership has since changed, and that the email must not be used as an identifier; `sub` is. This supports S4, its unvouched-email refusal and the never-joined rule (section 1). |
| Every Google ID token carries `azp` | developers.google.com/identity/openid-connect/openid-connect | **Not supported by the source**: see S3's `azp` rule, Assumptions and the first-sign-in record in section 6. |
| Google Identity Services takes the nonce at initialization | developers.google.com/identity/gsi/web/reference/js-reference | **Verified**: `initialize` accepts `nonce`. The page documents Google's rendered button and One Tap as the ways to get an ID token, and does not document a custom button, which is why the web button's look goes back to the owner before release (section 6). |
