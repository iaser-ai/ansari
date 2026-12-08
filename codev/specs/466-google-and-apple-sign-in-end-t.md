# Specification: Google and Apple sign-in, end to end

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue #466 (supersedes #324). Protocol: SPIR. Areas: `packages/auth`, `apps/auth`, `apps/frontend`.

**Four decisions in this spec belong to the owner** (Open Questions, D1 to D4). The spec is written on the issue's recommendation for each one and says what changes under each alternative. Nothing is settled until the spec gate.

## Problem Statement

A person can only create or reach an Ansari account with an email and a password. The sign-in sheet (#245) already shows "Continue with Apple" and "Continue with Google", but both buttons only show a notice that the provider is not available yet. People who expect to sign in with the account their phone already holds have to make and remember another password, and the iOS app cannot offer Google without also offering Apple (App Store Review Guideline 4.8).

The work is security-sensitive: it adds a new way to obtain a session on the auth service, and the provider's claim about an email meets accounts whose email was never proven.

Affected: every person who signs in on the web, iOS or Android; the owner, who must configure both providers; and the released mobile app, which must keep working unchanged through the better-auth upgrade this work starts with.

## Current State

Checked on `develop` at `a715fce5`.

**Server**

- `createAuth()` (`packages/auth/src/index.ts`) configures `emailAndPassword` only. There is no `socialProviders` and no `account` block. Plugins: `expo()`, `bearer()`, `jwt()` (EdDSA, payload `{sub, sid}`), `admin()`, `apiKey()`.
- `better-auth`, `@better-auth/expo` and `@better-auth/api-key` are pinned at 1.7.7. The latest stable is 1.7.30 (registry, 2026-12-08); 1.8 is in beta.
- `auth.account` already has the provider columns, `unique(user_id, provider_id)` and `unique(provider_id, account_id)`.
- `databaseHooks.user.create.before` runs on every creation path: it refuses reserved addresses (`@system.ansari.chat`, `@noreply.askansari.ai`) with the same 409 as a taken address, derives `name`, and records `registered_via` from `X-Ansari-Client`.
- `deriveName()` falls back to the email's local part when no name is given.
- The env contract (`packages/auth/src/env.ts`) has no Google or Apple variable.
- `BLOCKED_AUTH_PATHS` and `apps/auth/src/middleware/blocked-paths.ts` refuse the admin and api-key surfaces, `/change-email`, `/update-user` and `/change-password`. No OAuth route is listed. better-auth's core router also serves `/callback/:id`, `/link-social`, `/unlink-account`, `/list-accounts`, `/refresh-token`, `/get-access-token` and `/account-info`; they answer today, though with no provider configured they can do nothing useful.
- `ROUTER_RULES` (`packages/auth/src/limits.ts`) switches the router's per-IP limiter off for exactly the five paths `apps/api`'s legacy layer calls. `/sign-in/social` is not one of them, so it falls under the default (100 per minute per IP).
- Account deletion is `DELETE /api/account` on apps/auth, bound to the person's own JWT and a live session.

**Frontend** (`apps/frontend`, one Expo SDK 58 app for web, iOS and Android)

- `components/AuthSheet.tsx`: the Apple and Google buttons render and only set a notice. `components/BrandMarks.tsx` has both marks.
- `lib/auth/api.ts`: email sign-in, sign-up, `/token`, sign-out and the two reset calls, through plain `fetch` with `credentials: 'omit'` and the session token as `Authorization: Bearer`. No cookie is used anywhere.
- `lib/auth/context.tsx`: `startSession()` mints the first JWT, stores both tokens and switches principal. A device with no account runs as an auto-provisioned guest (`guest_…@ansari.chat`).
- `app.json` is static. Bundle id and Android package are `chat.ansari.app`; `runtimeVersion.policy` is `fingerprint`. No Apple, Google or crypto module is installed.

**What better-auth does, read from the 1.7.30 source and compared with 1.7.7**

The issue's statements about 1.7.7 were re-read in the 1.7.30 packages (`better-auth/dist/oauth2/link-account.mjs`, `better-auth/dist/api/routes/sign-in.mjs`, `@better-auth/core/dist/social-providers/{google,apple}.mjs`, `@better-auth/core/dist/oauth2/verify-id-token.mjs`). All of them still hold. The plan re-reads them once more against the installed copy.

| Fact | 1.7.30 | Changed since 1.7.7? |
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

## Desired State

A person taps "Continue with Google" or "Continue with Apple", confirms in the provider's own sheet, and is signed in. A first-time person gets a new Ansari account; a returning person gets the same one. Everything after sign-in is unchanged: the same session token, the same `GET /api/auth/token` exchange, the same 15-minute JWT for `apps/api`, the same sign-out, refresh, deletion and guest fallback.

### 1. better-auth upgrade (lands and is verified before any sign-in work)

`better-auth`, `@better-auth/expo` and `@better-auth/api-key` move from 1.7.7 to the latest 1.7.x stable release (1.7.30 today; the plan re-checks the registry and never takes a beta). The three stay exact pins on one version in `packages/auth/package.json` and `apps/auth/package.json`, and `@better-auth/core` resolves to a single copy of the same version.

The upgrade is a commit of its own with its own verification, so that a behaviour change is attributed to the right cause:

- The release notes of every version from 1.7.8 to the target are read, and each change that touches something Ansari configures or relies on is listed in the review.
- Every claim the code makes about better-auth's internals is re-read at the new version (comments cite the installed source by file and line, for example the unsigned bearer rule and the exact-match rule for `disabledPaths`). Each comment is corrected, or the code is changed.
- The routed endpoints of the configured instance are enumerated at the new version, and a route the new version adds is classified before anything ships (S1).
- The Drizzle schema is re-checked against what the new version expects. A difference goes through the normal migration path (`drizzle-kit generate`, reviewed SQL, human-applied, `DEPLOYED_THROUGH`). None is expected.
- The whole existing suite passes with no test weakened, the cutover and legacy-layer contract suites included.
- The released mobile app's sign-in, refresh and reset are exercised against staging on the new version before production takes it.

If the upgrade cannot be made green without weakening a test or changing a contract the released app depends on, the work stops and the owner decides.

### 2. One route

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
| Request shape refused (S2) | 400 | "Couldn't sign in with {Provider}. Use your email below." |
| Provider not configured on this deployment | 404 | same as above |
| Token failed verification (S3), no email in the token, or email not vouched for (Q5) | 401 | same as above |
| The email already has an Ansari account (D1, option A) | 401 `OAUTH_LINK_ERROR` | "An Ansari account already uses this email. Sign in with your email and password." |
| The email is a reserved address | 409 `USER_ALREADY_EXISTS` | same as the line above, so the answer does not reveal which addresses are reserved |
| Banned user | 403 `BANNED_USER` | the existing copy for a banned email sign-in |
| Too many attempts | 429 | the existing "Too many attempts. Please wait a minute and try again." |
| Network failure, timeout or 5xx | none | the existing "Couldn't reach Ansari. Check your connection and try again." |

No refusal creates or changes a row in `users`, `account` or `session`.

### 3. Server rules (`packages/auth`, `apps/auth`)

**Providers.** `google` and `apple` are each registered only when its ids are set. A deployment with none set (self-hosting, local development) behaves exactly as today, and the route answers 404 for that provider.

**Environment contract.** Five new optional variables, defined in the env schema in `packages/auth/src/env.ts`, declared in `turbo.json` `globalEnv`, documented in `apps/auth/.env.example` and `docs/self-hosting.md`, and covered by `apps/auth/tests/env-templates.test.ts`:

| Variable | Meaning | Form |
|---|---|---|
| `GOOGLE_CLIENT_ID` | the Google Web client id | one value |
| `GOOGLE_IOS_CLIENT_ID` | Google iOS client ids | comma list |
| `GOOGLE_ANDROID_CLIENT_ID` | Google Android client ids (one per signing key) | comma list |
| `APPLE_CLIENT_ID` | the Apple Services ID (web) | one value |
| `APPLE_APP_BUNDLE_IDENTIFIER` | iOS bundle ids | comma list |

Every list is trimmed, de-duplicated and free of blanks; a blank value counts as unset.

- Google is enabled when `GOOGLE_CLIENT_ID` is set. Its accepted audiences are the web id first, then the iOS ids, then the Android ids. The order is fixed because better-auth treats the first entry as the primary client id.
- Apple is enabled when `APPLE_CLIENT_ID` or `APPLE_APP_BUNDLE_IDENTIFIER` is set. Its accepted audiences are the bundle ids and the Services ID, both in the list itself, because the list replaces the client id as the accepted audience.
- A half-configured provider (for example a Google native id with no web id) is not registered, and the service logs one warning at boot that names the missing variable and nothing else. It never fails boot.

**No provider secret is needed for sign-in.** Neither a Google client secret nor an Apple `.p8` key is configured for it. (D3 may bring the Apple key back for revocation.)

**S1. One route.** `POST /sign-in/social` with an ID token is the only OAuth surface. Every routed endpoint of the configured instance, plugins included, is in exactly one of two sets, and a test fails when a routed path is in neither:

- *Used*: the routes that answer today and stay, plus `/sign-in/social`.
- *Refused*: the existing blocked set, plus `/callback/:id` (every provider id), `/link-social`, `/unlink-account`, `/list-accounts`, `/refresh-token`, `/get-access-token`, `/account-info`, and any other OAuth or account-token route the enumeration finds, the Expo plugin's included.

Refusals go through `blocked-paths.ts` and `disabledPaths` from the one list, with the existing variant matrix: case, trailing slash, percent-encoding, backslashes, doubled slashes, dot segments and absolute-form targets. A refused path answers 404 with an empty body, as today. For `/callback/:id` the whole prefix is refused, so an id added later is covered.

**S2. Request shape.** The body is an allow-list, checked before any verification and before any outbound request. Anything else is 400:

- `provider` is `google` or `apple`;
- `idToken` is present (its absence would start the browser code flow);
- `idToken.token` is a string;
- `idToken.nonce` is a string of 32 to 128 characters;
- `idToken.user`, if present, holds only `name.firstName` and `name.lastName`, each a string of at most 100 characters;
- no other key at the top level or inside `idToken`. In particular `accessToken`, `refreshToken` and `expiresAt` (which the route would store unverified), `user.email`, `callbackURL`, `requestSignUp`, `scopes` and `additionalData` are refused.

**S3. Verification.** A token is accepted only when all of these hold:

- it is a signed JWT, with a signature that verifies against the provider's published keys;
- its algorithm is RS256;
- its issuer is the provider's;
- its audience is in the configured list;
- it is at most one hour old and not expired, within the verifier's 30-second clock tolerance;
- its nonce is the request's (for Apple, an exact match or the SHA-256 hex of the request's nonce);
- for Google, `azp` is present and in the configured list. An Android token's `aud` is the web client and only `azp` names the Android client that asked for it; without this rule any OAuth client in the same Google Cloud project could mint tokens the server accepts.

**S4. Identity is `(provider_id, sub)`, never the email.** A person whose email changed at the provider signs in to the same account, and the stored email does not move. The email in the token is used only when a new account is created and for D1's rule.

**S5. No provider token is stored.** After sign-up and after every later sign-in, the account row's `access_token`, `refresh_token`, `id_token`, their expiry columns and `scope` are null. This is enforced where the row is written, and by `updateAccountOnSignIn: false`.

**S6. Limits.**

- `/sign-in/social` gets an explicit per-IP rule in `limits.ts`: **10 requests per minute per IP**, with its reasoning written beside it like every other number there. A person makes one to three attempts; ten leaves room for a household or office behind one address. `apps/api`'s legacy layer never calls this path, so a per-IP rule is sound here (unlike the five paths in `ROUTER_RULES`).
- Outbound requests to a provider's key endpoint are bounded independently of inbound traffic: each provider's key set is held in memory and refetched at most once per 30 seconds when a token names a key the service does not hold. A flood of garbage tokens therefore causes at most two outbound requests per 30 seconds per provider per process. A restart starts with an empty cache.
- If a provider's key endpoint is unreachable and no cached key matches, the token is refused (401). The service never accepts a token it could not verify.

**S7. Nothing sensitive in logs or Sentry**: no ID token, no nonce, no email, no name. `apps/auth/tests/sentry-request-data.test.ts` covers the new route's body.

**S8. Existing gates hold on this path.** A banned user gets no session. A reserved address is never created. `registered_via` is recorded from `X-Ansari-Client`. The origin check applies as it does to email sign-in.

**Profile.**

- Google's `given_name` and `family_name` fill `first_name` and `last_name`.
- Apple's first-authorization name fills them when the client forwards it. Apple sends the name once; if that first request fails after Apple answered, the name is lost and the account has none. That is accepted.
- The provider's picture URL is not stored; `image` stays null.
- When no name is known, `first_name` and `last_name` are null and `name` is the fixed word `User`. The email's local part is never used as a name on this path, so a person who hides their email is not greeted by a relay address.
- A returning sign-in never changes the stored names or email.
- The stored email is lower-cased.
- A social sign-up never subscribes to the newsletter.

**Password reset for an account with no password.** A person whose account was created with Google or Apple may request a reset and set a password through the emailed link. The link proves control of the address, the reset ends every session as it does today, and the provider identity stays attached. This is how a person who signed up with Apple reaches the account on Android. A test pins it.

### 4. iOS and Android

- **Google, both platforms**: the system sheet through `react-native-nitro-google-signin` (Credential Manager on Android, the Google Sign-In SDK on iOS), at the version current at plan time for Expo SDK 58.
  - The module is configured before every attempt with the web client id, the iOS client id and a fresh nonce, because this library takes the nonce at configure time.
  - The library's cascade is walked in order: `signIn()`, then `createAccount()`, then `presentExplicitSignIn()`. A token is accepted only if its `nonce` claim is this attempt's. On iOS a restored session returns an older token; that moves the cascade on and is never sent.
  - On Android, Play Services are checked first.
- **Apple, iOS only**: `expo-apple-authentication`, with its config plugin and `ios.usesAppleSignIn`. Name and email are requested, Apple is given the SHA-256 hex of the nonce, and the server is sent the raw nonce. The name is forwarded only when Apple returns it.
- **Android has no Apple button.** There is no native Apple sheet on Android and no browser flow in this design.
- **Nonce**: 32 random bytes from the platform's cryptographic generator, hex-encoded (64 characters), new for every attempt. With no generator available the attempt ends as `unavailable`. The app never signs in without a nonce.
- **Results**: each provider module returns one of three results and never throws.
  - `token`: the ID token and nonce, ready to post.
  - `canceled`: the person dismissed the sheet. The app shows nothing.
  - `unavailable`: anything else before a token exists (module missing, not configured, Play Services missing, the sheet failed). The app shows "Sign in with {Provider} isn't available right now. Use your email below." and email stays usable.
- **Build configuration.**
  - The app config becomes dynamic, because the Google plugin's `iosUrlScheme` is the reversed iOS client id, read from `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`.
  - On iOS the Google SDK raises an exception JavaScript cannot catch when that URL scheme is missing from the binary. Three rules together prevent it: the scheme and the JavaScript read the *same trimmed* variable (blank counts as unset); the JavaScript never starts the iOS sheet without an iOS client id; and the `fingerprint` runtime policy keeps an over-the-air update built with the id off a binary built without the scheme.
  - Both native modules are loaded lazily, so JavaScript delivered over the air to an older binary degrades to `unavailable` and does not crash at launch.
  - New native modules need new store builds. An over-the-air update cannot deliver this feature.
- **Sign-out and account deletion** also clear the Google SDK's remembered account, so the next tap shows the account chooser. That call never throws and is not made when a session ends because of a 401.

### 5. Web

- **Google**: Google Identity Services returns an ID token to the page, with the nonce passed at initialization. `aud` and `azp` are both the web client id.
- **Apple**: Sign in with Apple JS in popup mode, with the Services ID as the client id. Apple accepts only registered https origins, so on a plain-http origin the Apple button is not rendered.
- Both post to the same route through `lib/auth/api.ts`.
- Google's library renders its own button for the ID-token flow, which may differ from the custom button in `AuthSheet`. The plan shows, with screenshots in light and dark, what the Google button looks like on web, and the owner accepts the look at the plan gate.
- The two provider scripts load only when the sheet opens, from the providers' own origins. A script that fails to load (offline, blocked by an extension) ends the attempt as `unavailable`. Platform files keep the native modules out of the web bundle and the web scripts out of the native bundle.
- A dismissed popup or prompt is `canceled`. A popup the browser blocked, or an in-app browser (a social app's web view) in which Google refuses sign-in, is `unavailable`.

### 6. Shared client

- `lib/auth/api.ts` gains `signInWithProvider(provider, idToken)`, with the fixed copy in section 2.
- `lib/auth/context.tsx` gains `loginWithProvider(provider)`: it runs the platform module, posts the token and calls `startSession(auth, false)`. It is the same principal transition as an email sign-in, the guest-to-account case included.
- **S9.** The app sends only the ID token, the nonce and Apple's first-authorization name. A test pins the exact key set.
- `AuthSheet`:
  - A button renders only when its provider is configured for the platform:

    | Button | Web | iOS | Android |
    |---|---|---|---|
    | Google | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` and `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` |
    | Apple | `EXPO_PUBLIC_APPLE_SERVICES_ID`, on an https origin | always (the capability is in the binary) | never |

  - With no provider button to show, the divider above the email form is not rendered either.
  - While one attempt is in flight, every other control in the sheet is disabled, and a second tap starts nothing.
  - On success the sheet closes without navigation, as for email.
  - If the sheet is closed or the app is backgrounded while an attempt is in flight, a result that arrives later is dropped unless it is a successful session, which is still applied.
- The three `EXPO_PUBLIC_*` variables are inlined at build time. They go into `turbo.json` `globalEnv`, the web image's build arguments and each EAS environment. They are public identifiers; no client secret ever enters `apps/frontend`.

**Mixed versions.** The server ships first and is inert until its ids are set. A web or store build made without the `EXPO_PUBLIC_*` ids shows no provider button. A build made with them against a server that has none shows the buttons and gets the 404 copy; the release order below avoids it. The released legacy mobile app never calls this route.

### 7. Operator setup and release

A runbook with these steps and no values is part of the work. Values never enter the repository.

- **Google Cloud** (consent screen with `openid email profile` only): one Web client with every web origin under "Authorized JavaScript origins"; one iOS client for `chat.ansari.app`; one Android client per signing key for `chat.ansari.app` (the EAS development key, the upload key, and the Play App Signing key).
- **Apple Developer**: the "Sign in with Apple" capability on the App ID; a Services ID for web with its domains and return URLs; the reset email's sending domain registered with Apple's private email relay (otherwise reset emails to "Hide My Email" addresses are dropped); a Sign in with Apple key only if D3 is a or b.
- **Each environment** sets the server variables on apps/auth, the `EXPO_PUBLIC_*` variables on the web build, and the same in its EAS environment.
- **Release order**: apps/auth first, then the web build, then the store builds. The iOS build ships Google and Apple together, never Google alone (Guideline 4.8).

## Success Criteria

**Upgrade**

- [ ] `better-auth`, `@better-auth/expo`, `@better-auth/api-key` and `@better-auth/core` resolve to one version, the latest 1.7.x stable, with exact pins.
- [ ] The existing suites pass with no test weakened. The release-notes review and the re-read of cited internals are recorded in the review.
- [ ] The released mobile app signs in, refreshes and resets against staging on the new version.

**Server** (a real database, real ID tokens signed by test keys, only the providers' key endpoints stubbed)

- [ ] Google tokens for the web, iOS and Android audiences are accepted.
- [ ] Each of these gets 401 and writes no row: a foreign `aud`; an `azp` outside the list; no `azp`; a wrong issuer; an expired token; a token older than one hour; a wrong algorithm; a bad signature; a string that is not a JWT.
- [ ] Apple tokens for the bundle id and for the Services ID are accepted; a foreign audience gets 401.
- [ ] Nonce: a missing or short nonce is 400; a mismatch is 401 with no user and no session; Apple's SHA-256 form is accepted.
- [ ] New person: one user row (lower-cased email, names, `registered_via`, no image), one account row with every token column null, one session. `/token` mints a `{sub, sid}` JWT that `apps/api` accepts on a thread route.
- [ ] New person with no name: `first_name` and `last_name` null, `name` is `User`.
- [ ] Returning person: the same user id; the user row's email and names and the account row are unchanged, also when the provider's email changed.
- [ ] Two concurrent first sign-ins with one identity create one user and one account row; each request ends in a session for that user or a refusal, never a second user.
- [ ] D1's rule holds for a copied account, a post-cutover account, a guest account, a reserved address and a banned user, with no row changed on a refusal.
- [ ] S1: every routed path is classified, and every refused route answers 404 in every path variant.
- [ ] S2: every refused request shape is 400 and reaches no verifier and no outbound request.
- [ ] S6: the per-IP rule answers 429 at its limit; a burst of tokens naming unknown keys causes no more outbound key requests than the bound; an unreachable key endpoint is a 401.
- [ ] S7: the Sentry request data for the route carries no token, nonce, email or name.
- [ ] Configuration pins: the audiences equal the env-derived sets exactly (web first, no blanks, no duplicates); the `accountLinking` settings; `updateAccountOnSignIn: false`; no provider registered when its ids are unset; a half-configured provider warns and is not registered.
- [ ] An account with no password can set one through the reset flow, then sign in with it, and its provider sign-in still reaches the same account.

**Frontend** (vitest)

- [ ] Provider modules: every failure before a token returns `unavailable`; a cancel returns `canceled`; a Google token without this attempt's nonce is never sent; the payload key set is exact (S9).
- [ ] A contract test loads the installed Google library's JavaScript with only the native boundary stubbed, and pins the literals and methods the module relies on.
- [ ] `lib/auth/api.ts` against a real apps/auth, in `apps/auth/tests/frontend-client.test.ts`, for each answer in section 2.
- [ ] `AuthSheet`: which buttons render per platform and configuration, the busy state, the copy for each failure, and closing on success.
- [ ] The trimmed-id rule: a blank or padded iOS client id never reaches the iOS sheet.

**On real devices, against staging** (a passing suite is not evidence here; these modules run only on a device)

- [ ] iPhone, Apple: a new account with the name stored; a returning sign-in; "Hide My Email"; a cancel.
- [ ] iPhone, Google: the system sheet, then signed in.
- [ ] Android, Google: on a build signed with the real key, and once from a Play internal-track install. A signing-key or OAuth-client mismatch on Android is reported exactly like a dismissed sheet, so nothing else reveals a missing Play App Signing client.
- [ ] Web: Google and Apple on desktop Chrome, Safari and Firefox, and on mobile Safari and Chrome.
- [ ] Sign out, then Google again: the account chooser appears.
- [ ] With the ids unset: no provider button, and email works as today.
- [ ] Deleting an account created with Apple, per D3.

**Documents**

- [ ] `arch.md` (Authentication); `arch-critical.md` if S1, S4 or S5 becomes an invariant; `docs/self-hosting.md`; the operator runbook; the per-environment release steps.

## Constraints

- Phones use the system sheets and never a browser (carried from #324). No browser redirect flow on any platform.
- The auth transport does not change: no cookies, `credentials: 'omit'`, the session token as a bearer, apps/auth's CORS with `credentials: false`.
- The contract of the released mobile app and of the `/v2/users` layer does not change.
- A provider identity must never sign in to, link to or create a system account, a service account, a WhatsApp account, a guest account or any reserved address.
- Only apps/auth connects to the auth database. Schema changes follow the migration path and are human-applied; none is expected.
- Turborepo strict env mode: every new variable is declared in `turbo.json` `globalEnv`.
- App Store Review Guideline 4.8 (Apple offered wherever Google is, on iOS) and 5.1.1(v) (account deletion, D3).
- better-auth stays on the 1.7 line. 1.8 and any pre-release are out of scope.
- The issue has no Baked Decisions section.

**Out of scope**: linking or unlinking a provider from a signed-in session; other providers; email verification for password accounts; the privacy and terms pages (verbatim legal copy; whether they need a line about Google and Apple is the owner's call).

## Assumptions

- The owner creates the Google and Apple clients and sets the values in each environment; the builder never sees them. Device checks against staging need those values and a signed build, so they are run with the owner.
- Google and Apple ID tokens always carry `sub`, and carry `email` when the email scope was granted. A token with no email is refused.
- `react-native-nitro-google-signin` (2.3.1 on the registry today; peers: Expo ≥ 49, React Native ≥ 0.76, `react-native-nitro-modules` ≥ 0.36) works with Expo SDK 58. The plan confirms this with a build before the native phase depends on it.
- Staging runs the same apps/auth image as production and can be given its own provider clients.
- The reset email's sending domain can be registered with Apple's private relay.

## Solution Approaches

### Approach 1: ID-token sign-in on every platform (recommended)

The device obtains an ID token (the system sheet on phones, the provider's script on web) and posts it with a per-attempt nonce to better-auth's ID-token route. The server verifies it and answers with a session token in the body, exactly as email sign-in does.

- **For**: one server route; no cookies, redirects, callback routes or client secret; it fits the transport Ansari already has; it is the approach better-auth documents for native apps; the whole server path is testable with tokens signed by test keys.
- **Against**: two provider scripts on web, with Google's own button; Android has no Apple; replay protection rests on the client's nonce and the token's one-hour life (D4).
- **Risk**: medium. The native modules run only on devices, so the device checks carry real weight.

### Approach 2: better-auth's browser redirect flow on web, ID tokens on phones

- **For**: the standard web flow; Ansari's own button on web.
- **Against**: nothing in Ansari can run it today. It needs the session to reach the web app without a cookie (a new hand-off endpoint, or credentialed CORS), a state check that by default relies on a cookie a cross-origin `fetch` with `credentials: 'omit'` cannot set, the callback routes, and an Apple client secret rotated every six months. Two flows to secure and test.
- **Risk**: high. It opens the surface S1 exists to close.

### Approach 3: the redirect flow everywhere

Ruled out by #324's constraint that phones never use a browser.

## Open Questions

### Critical: the owner's decisions at the spec gate

**D1. An ID token whose email already has an Ansari account.**

By default better-auth links the new identity to the existing user when the provider vouches for the email and the user's `email_verified` is true, and refuses otherwise. In Ansari, accounts created since the cutover have `email_verified = false` (no verification email is ever sent) and would be refused, while accounts copied at the cutover have `email_verified = true` although no email was ever proven and would be linked silently. If someone registered another person's address before the cutover, the real owner's first Google sign-in would land in that account while the first person keeps a working password and live sessions.

- **A. Never link at sign-in** (`accountLinking.disableImplicitLinking`). An email that already has an account is refused with fixed copy. Nothing crosses between accounts and nothing is destroyed. Cost: existing users cannot use Google or Apple for their existing account until linking from a signed-in session exists (a follow-up issue).
- **B. Link, and treat the provider's verified email as a completed password reset**: delete the account's password and every session, then link. Seamless, with two hazards. A provider's "verified" is weaker than a fresh emailed code for addresses the provider does not host (Google documents the email as authoritative only for `gmail.com` or when `hd` is present), so the wrong person could take over an account and read its history. And a real user loses their password and other devices' sessions on first use, the released mobile app included.

**Recommendation: A for the first release**, with explicit linking as its own issue. B only if the owner wants seamless linking, and then only for authoritative addresses. This spec is written for A. Under B, section 2's "already has an account" row becomes a sign-in, and the criteria gain the password and session deletion and the authoritative-address rule.

**D2. The web flow.** Approach 1 (recommended) or Approach 2. This spec is written for Approach 1.

**D3. Apple token revocation when an account is deleted.** Apple's guidance for Guideline 5.1.1(v) asks an app that offers Sign in with Apple to revoke the person's Apple tokens on account deletion. Revocation needs Apple's authorization code and a client secret made from an Apple `.p8` key (`APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, on apps/auth only).

- **a.** Exchange the code at sign-in and store the refresh token, encrypted, until deletion. This breaks S5.
- **b.** Store nothing. At deletion, an Apple-linked person confirms with Apple once more, and the server revokes with that fresh code before the existing delete. **Recommended**: it keeps S5 whole.
- **c.** Leave it to a follow-up, with the owner's explicit acceptance recorded.

This spec assumes **b**. What b adds:

- The three variables above, optional, in the same env contract; with them unset, deletion works as today and revokes nothing.
- `GET /api/account/me` says whether the account has an Apple identity, so the app knows to ask.
- `DELETE /api/account` accepts an optional Apple authorization code and the id of the client that obtained it (the bundle id or the Services ID, checked against the configured list). The server exchanges the code, revokes the resulting token, and then deletes.
- If the person cancels Apple's sheet, nothing is deleted and they can try again.
- If Apple cannot be reached or refuses the code after the person confirmed, the account is still deleted and a count-only alert is raised. A person's deletion is never held hostage to a provider outage.
- On Android there is no Apple sheet, so an Apple-linked account is deleted without revocation.

The two failure rules above are the builder's proposal; the owner confirms them with D3.

**D4. Replay.** The server checks the nonce the request carries and keeps no record of nonces. S2 makes the nonce mandatory, which binds a token to the request that carried it, but a captured token *with* its nonce stays usable until the token is an hour old.

- **Accept that** (recommended; the token travels only over TLS, to Ansari's own origin).
- **Or** a server-issued, single-use nonce: one more route, one more round trip, one row per attempt.

### Important

**Q5. A provider token whose email is not vouched for** (`email_verified` false; possible for some non-Gmail Google accounts). better-auth would create the account. Proposed: refuse it (401), so that every account created through a provider has an address the provider vouched for. This keeps a later linking feature simple and stops a provider account from occupying someone else's address. The owner may prefer to accept such accounts, as email sign-up does.

**Q6. The per-IP number** (10 per minute) is the builder's proposal, sized by judgement like the other numbers in `limits.ts` before their baselines. The owner may set another.

**Q7. S2 as an allow-list** is stricter than the issue's four named refusals: it also refuses any body key the app never sends. It makes the route's accepted input equal to S9's key set. Raised because it is a tightening the issue did not state.

### Nice-to-know

- Whether Google's rendered web button can be made to match the custom button closely enough; the plan's screenshots answer it.
- Whether the privacy and terms pages need a line about Google and Apple (the owner's call; out of scope).

## Test Scenarios

**Server**, against a real database with real signed tokens:

1. Google web, iOS and Android tokens: new person, then returning person.
2. Each Google refusal in the Success Criteria, asserting 401 and unchanged row counts.
3. Apple bundle-id and Services-ID tokens; hashed and raw nonce; foreign audience.
4. Apple first authorization with a name, then a later sign-in without one: names kept.
5. Apple with no name ever: `name` is `User`.
6. Email changed at the provider: same user, stored email unchanged.
7. Existing-email matrix (D1): copied account, post-cutover account, guest account, reserved address, banned user.
8. Token with `email_verified` false (Q5); token with no email.
9. Two concurrent first sign-ins with one identity.
10. Every S2 shape; every S1 path in every variant.
11. Per-IP limit; key-fetch bound under a burst; key endpoint down, with and without a cached key; a provider key rotation (a new `kid` is fetched once and then accepted).
12. Providers unset: 404, and every existing suite unchanged.
13. Reset adds a password to a provider-only account.
14. Sentry request data for the route.
15. D3b: deletion with a valid code revokes then deletes; a cancel deletes nothing; Apple unreachable still deletes and alerts; Apple's token and revoke endpoints are stubbed.

**Frontend**, in vitest:

16. Each provider module's `token`, `canceled` and `unavailable` results, on each platform file.
17. The Google cascade on iOS with a stale restored token.
18. `AuthSheet` rendering per platform and configuration; busy state; each copy; close on success; a late result after the sheet closed.
19. The client against a real apps/auth for each answer.

**Non-functional**: the web bundle contains no native module and the native bundle no provider script; the provider scripts are not requested until the sheet opens.

**Device checks**: the list under Success Criteria.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| The upgrade changes behaviour the released app depends on | Medium | High | Its own commit and verification; contract suites unchanged; staging check with the released app before production |
| Account takeover through an unproven email | Low under A | High | D1 option A; Q5; identity by `(provider, sub)` |
| A token minted for another client is accepted | Low | High | Exact audience lists; Google `azp`; configuration pins |
| A missing Play App Signing client looks like a cancel | High | Medium | The Play internal-track check; the runbook names all three Android clients |
| iOS crash from a missing URL scheme | Medium | High | The three build rules; the trimmed-id test; `fingerprint` runtime policy |
| An OTA update reaches a binary without the native modules | Medium | Medium | Lazy loading; `unavailable` result |
| A token flood becomes an outbound flood, or exhausts the limit for a shared address | Medium | Medium | Key cache with a refetch bound; explicit per-IP rule |
| A provider's keys are unreachable | Low | Medium | Cached keys keep working; otherwise 401 and email sign-in stays usable |
| An OAuth route is left open, or a later version adds one | Medium | High | S1's classification test fails on any unclassified route |
| Apple's name is lost when the first request fails | Low | Low | Accepted; `User` fallback |
| Reset emails to Apple relay addresses are dropped | Medium | Medium | Runbook step for the relay; device check with "Hide My Email" |
| Google refuses sign-in inside an in-app browser | Medium | Low | `unavailable`; email stays usable |
| The Google library does not build on Expo SDK 58 | Low | High | A build check before the native phase depends on it |
| App Review rejects the build (4.8 or 5.1.1(v)) | Medium | Medium | Google and Apple ship together on iOS; D3 |

## References

- Issue #466 (this work); #324 (superseded); #245 (the sign-in sheet); spec 300 (Better Auth migration); spec 329 (service keys).
- `codev/resources/arch.md`, Authentication & Authorization; `codev/resources/lessons-learned.md`, Better Auth migration.
- better-auth 1.7.30 source: `dist/api/routes/sign-in.mjs`, `dist/oauth2/link-account.mjs`; `@better-auth/core` 1.7.30: `dist/social-providers/google.mjs`, `dist/social-providers/apple.mjs`, `dist/oauth2/verify-id-token.mjs`.
- App Store Review Guidelines 4.8 and 5.1.1(v); Apple's "Sign in with Apple" token revocation guidance; Google's ID-token validation guidance (`aud`, `azp`, `hd`, `email_verified`).
