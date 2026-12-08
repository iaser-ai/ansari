# PIR Review: better-auth 1.7.7 → 1.7.29, released on its own

Fixes #467

## Summary

`better-auth`, `@better-auth/expo` and `@better-auth/api-key` move from 1.7.7 to **1.7.29**, pinned
exactly. The owner chose 1.7.29 at the plan gate as the newest release at least a week old, over
1.7.30, which was one day old. The one intended behaviour change is the route classification the
issue asks for: each of the 53 routed Better Auth paths is now **used** (7), **kept, no client**
(1, `/get-session`) or **refused** (45: the 23 refused before, plus the 22 that no Ansari client
calls). A test fails when a routed path is in none of these sets. Everything else is the same as at
1.7.7: request shapes, schema, tokens and limits. That is shown by tests measured at 1.7.7 before
the pins moved and run unchanged after.

`/sign-in/social` and `/callback/*` are refused here; #466 will open them again when it adds
Google and Apple sign-in. `/error`, also refused here, is better-auth's default failure page for
that callback (`dist/api/routes/callback.mjs:35`); #466 decides whether it opens too.

## The target

| Package | Before | After | Lockfile `integrity` (equals the registry's `dist.integrity`) |
|---|---|---|---|
| `better-auth` | 1.7.7 | 1.7.29 | `sha512-UuLwvDBfg3dNMNfV8lubu13LNLhLtHMZbUVAn9nkTQ/a2pk+Keto+U7ZXbiP3k98GZ+fYWc/HX8Rv81iA+wGvg==` |
| `@better-auth/expo` | 1.7.7 | 1.7.29 | `sha512-gDVDRtc9RPVCrjvjjKsBDpicZqpYS53ys6+H8/e/n4nJFK63mXGjqttpt583tMuJ+TIj5K6XbzSDX1ribh06Qg==` |
| `@better-auth/api-key` | 1.7.7 | 1.7.29 | `sha512-Bp05fupTRBuncuTRX6JrR9Tz0oT4pSpgRR9MN61KOZZlWiXD+dbs441mEfmOZ7m+ZY46N0AncU27+sufzvqu7g==` |
| `@better-auth/core` | 1.7.7 | 1.7.29 | `sha512-zLDC4nUtBz7t3uPM+TG6OukkALYQYi+IxWjBNX59ynSiyHomXLj0q2dDe6k61y3mFzhSAdDYhjZ/0D0W/LGcyw==` |
| `@better-auth/drizzle-adapter` | 1.7.7 | 1.7.29 | `sha512-CiIWG+ahxEhVAKgOVHoclzPFrDEGJhTOPk/CvHRCnFS/06bVdk/bTXFd4U5NUfjeXnaA5W2A4A2+zOMCR9walg==` |
| `better-call` | 1.4.0 | 1.4.6 | `sha512-tJ3lkMFeQProwiuZiQApwgVmYmBfXM4sAP7HxMsnAFtl4NWZhamG+RGoMNgHwGYkmcB+3eWyo3vgt4sWUUSdQA==` |
| `@better-auth/utils` | 0.4.2 | 0.5.1 | `sha512-WETqw5vQ52uQ/xwWR4E8rTgT6fDEr/wnS+otDNkBCa/69281FCF32OKDdQUcahMCnjsvqXBNiEvAQHFB0EVRRg==` |
| `@better-fetch/fetch` | 1.3.2 | 1.3.3 | `sha512-U6SlDt/GUWtK2JAxS/NhdoYTEim+EL1G5byz2TUj83KjLZBUpYzb5SmX0aXaCnbGkAjFKnV/o/0+cyXMbEcqqg==` |

- **One copy.** `pnpm why -r` resolves one version of `better-auth`, `@better-auth/core`,
  `better-call` and `@better-auth/utils` for the workspace. Since 1.7.24, core, api-key and expo take
  `better-call` as a peer (`~1.4.5`), so plugins share the copy `better-auth` installs.
- **The pin test** (`packages/auth/tests/config/api-key.test.ts`, "better-auth version pin")
  writes the expected version once (`BETTER_AUTH_VERSION = '1.7.29'`). It asserts the three pins in
  `packages/auth`, the pin in `apps/auth`, and the **installed** version of `better-auth`,
  `@better-auth/expo`, `@better-auth/api-key` and `@better-auth/core`. Every one must be that
  version, with no range character. `packages/auth/turbo.json` lists `apps/auth/package.json` as an
  input of that test, so a change to the apps/auth pin invalidates its cache.
- **Upstream issues against 1.7.29**, searched on 2026-12-08 (`gh issue list -R
  better-auth/better-auth`, created since 2026-11-28, by version, "regression", drizzle, jwt,
  bearer, reset-password and expo). None names a feature Ansari configures and behaves differently
  at 1.7.29. One open issue, #13046 (database errors in `verifyApiKey` returned as invalid
  credentials), describes behaviour that `lessons-learned.md` already records at 1.7.7 and that
  `apps/auth/src/routes/service-verify.ts` handles: the relation is checked before a 401.

## Release notes, 1.7.8 to 1.7.29

Every entry of the 22 releases, as GitHub release notes `v1.7.8` … `v1.7.29`, restricted to the
packages Ansari installs (`better-auth`, `@better-auth/core`, `@better-auth/expo`,
`@better-auth/api-key`, `@better-auth/drizzle-adapter`, `@better-auth/telemetry`,
`@better-auth/test-utils`). An entry that upstream lists under several packages appears once, with
every package named, which gives 199 entries. Upstream's notes have no separate security section, so
every entry is listed, in upstream's words. The last column says only whether Ansari uses the
feature the entry names, and what was checked where it does.

<details>
<summary>All 199 entries</summary>

| # | Version | Package | Upstream entry (verbatim) | Ansari uses the feature |
|---|---|---|---|---|
| 1 | 1.7.8 | `better-auth` | Aligned cookie security attributes with RFC 6265bis | yes: `advanced.defaultCookieAttributes` (`packages/auth/src/index.ts`); cookie assertions in `packages/auth/tests/auth.http.test.ts`, `apps/auth/tests/public-face.test.ts` |
| 2 | 1.7.8 | `better-auth` | Added SvelteKit 3 to the supported peer dependency range | no |
| 3 | 1.7.8 | `better-auth` | Fixed stale cookies persisting after `customSession` sessions expire or are revoked | no |
| 4 | 1.7.8 | `better-auth` | Fixed `customSession` treating session lookup errors as signed-out users | no |
| 5 | 1.7.8 | `better-auth`, `@better-auth/core` | Fixed sign-in failures, replay checks, and SIWE email handling with `generateId: "uuid"` | yes for sign-in (`advanced.database.generateId: 'uuid'`); SIWE no. Sign-in suites green |
| 6 | 1.7.8 | `better-auth` | Removed non-returned custom fields from inferred output schema types | yes (`user.additionalFields`); typecheck green |
| 7 | 1.7.8 | `better-auth` | Fixed Kysely migration foreign keys when custom table names match another model key | no |
| 8 | 1.7.8 | `better-auth` | Reduced organization plugin server bundles by excluding unused Zod locales | no |
| 9 | 1.7.8 | `better-auth`, `@better-auth/core`, `@better-auth/drizzle-adapter`, `@better-auth/api-key`, `@better-auth/telemetry` | Aligned `@better-auth/utils` and `better-call` dependency versions across official packages | yes: one copy of each, `pnpm why` below |
| 10 | 1.7.8 | `better-auth` | Fixed generic OAuth providers remaining unavailable after discovery fails at startup by retrying on subsequent requests | no |
| 11 | 1.7.8 | `better-auth` | Fixed `lastLoginMethod` sign-in failures when `cookieName` or `maxAge` is explicitly `undefined` | no |
| 12 | 1.7.8 | `better-auth` | Fixed magic link verification changing percent-encoded characters in callback URLs | no |
| 13 | 1.7.8 | `better-auth` | Fixed type errors when using `oauthProvider()` or `mcp()` with `exactOptionalPropertyTypes` | no |
| 14 | 1.7.8 | `better-auth` | Fixed organization plugin type errors in projects with `skipLibCheck: false` | no |
| 15 | 1.7.8 | `better-auth` | Fixed failed password resets consuming reset links or OTPs before the new password is saved | yes: password reset; `apps/auth/tests/reset.test.ts`, `packages/auth/tests/config/credentials.test.ts` |
| 16 | 1.7.8 | `better-auth`, `@better-auth/core` | Fixed password resets and changes retaining the new password when database session revocation fails | yes: `revokeSessionsOnPasswordReset: true`; reset suites green. Change-password: no (route refused since spec 300) |
| 17 | 1.7.8 | `better-auth` | Fixed phone number password resets to use a configured `verifyOTP` callback | no |
| 18 | 1.7.8 | `better-auth`, `@better-auth/core` | Fixed secondary-storage session failures leaving sign-ups, passkey registrations, or SSO sign-ins in an inconsistent state | no |
| 19 | 1.7.8 | `better-auth`, `@better-auth/core` | Fixed missing device sessions and failed automatic session switching after cache eviction | no |
| 20 | 1.7.8 | `@better-auth/core` | Fixed ID token sign-in failures caused by up to 30 seconds of clock difference with identity providers | no |
| 21 | 1.7.8 | `@better-auth/core` | Fixed Atlassian user info errors being mislabeled as Figma errors in logs | no |
| 22 | 1.7.8 | `@better-auth/core` | Fixed authentication requests hanging after interrupted async context initialization | yes (Node runtime, every request); whole suite green |
| 23 | 1.7.8 | `@better-auth/core` | Fixed recognition of valid `AsyncLocalStorage` initialized after importing Better Auth but before first use, and corrected misleading errors for invalid runtime-provided values in edge and browser fallbacks. | no |
| 24 | 1.7.8 | `@better-auth/core` | Fixed after hooks being skipped for writes retained after a failed request on adapters without transactions | yes (after hooks, Drizzle adapter); whole suite green |
| 25 | 1.7.8 | `@better-auth/core` | Fixed Microsoft Entra ID sign-in and account linking with ID tokens when signing keys omit `alg` | no |
| 26 | 1.7.8 | `@better-auth/core` | Fixed concurrent MongoDB writes failing with transaction conflicts by retrying transient errors | no |
| 27 | 1.7.8 | `@better-auth/core` | Added support for host-bearing custom-scheme redirect URIs for native OAuth clients | no |
| 28 | 1.7.8 | `@better-auth/drizzle-adapter` | Fixed Drizzle sign-in, session refresh, and date filtering with string-based date columns | Drizzle yes; string-based date columns no (`schema.ts` uses timestamps) |
| 29 | 1.7.9 | `better-auth` | Fixed `onAPIError.onError` handlers to finish before responses are sent and log failures without interrupting requests | no |
| 30 | 1.7.10 | `better-auth` | Fixed Captcha and OpenAPI plugin subpath imports and type resolution for `better-auth/plugins/multi-session` and `better-auth/test`. | no |
| 31 | 1.7.10 | `better-auth` | Fixed Google One Tap sign-ins not recording `google` as the last login method. | no |
| 32 | 1.7.10 | `better-auth` | Fixed imports from `better-auth/plugins/one-tap` failing with a not-exported error. | no |
| 33 | 1.7.10 | `better-auth` | Fixed Google One Tap ignoring plugin-level `autoSelect` and `cancelOnTapOutside` settings. | no |
| 34 | 1.7.10 | `better-auth` | Fixed Google One Tap sign-ins ignoring configured Google profile mapping and user info updates. | no |
| 35 | 1.7.10 | `better-auth` | Fixed Google One Tap calling a prompt method unsupported by FedCM and retrying skipped prompts. | no |
| 36 | 1.7.10 | `@better-auth/core` | Limited JWKS refetches for unknown key IDs to protect servers from repeated requests. | no |
| 37 | 1.7.10 | `@better-auth/core` | Fixed unreachable JWKS endpoints being reported as invalid tokens instead of server errors. | no |
| 38 | 1.7.11 | `better-auth` | Fixed repeated PostgreSQL migration diffs for `int8` columns. | no |
| 39 | 1.7.11 | `better-auth` | Fixed database-backed rate limiting returning an excessively large `X-Retry-After` value. | yes: `rateLimit.storage: 'database'`; `packages/auth/tests/config/rate-limit.test.ts`, `apps/auth/tests/limits.test.ts` |
| 40 | 1.7.11 | `@better-auth/core` | Fixed plugin `init` returns with `options: undefined` failing type checks under `exactOptionalPropertyTypes`. | no |
| 41 | 1.7.11 | `@better-auth/core` | Fixed ID token signature and claim validation for Twitch and Paybin sign-in. Custom Paybin issuers must publish RS256 signing keys at `<issuer>/.well-known/jwks.json`. | no |
| 42 | 1.7.11 | `@better-auth/core` | Reduced installation size while preserving OpenTelemetry instrumentation attributes. | no |
| 43 | 1.7.11 | `@better-auth/expo` | Fixed Expo social account linking with ID tokens when a session cookie is present. | no |
| 44 | 1.7.12 | `better-auth` | Fixed the JWT plugin to verify JWTs and session cookie-cache JWTs with the stored key's algorithm instead of the token header's, and to warn when signing or verifying a JWT without an issuer or audience | yes: `jwt()` with EdDSA; `/jwks` and the WhatsApp exchange's `signJWT` suites green |
| 45 | 1.7.12 | `better-auth` | Fixed OAuth callbacks completed through the OAuth proxy to run the same checks as the standard OAuth callback, including issuer and ID token nonce validation | no |
| 46 | 1.7.12 | `better-auth` | Fixed `auth.api.getSession()` to keep the original database error as `error.cause` when the session lookup fails | yes (session lookup) |
| 47 | 1.7.12 | `@better-auth/core` | Fixed `mapProfileToUser` failing to typecheck under `exactOptionalPropertyTypes` when it returns `undefined` for `name`, `email`, or `image` | no |
| 48 | 1.7.12 | `@better-auth/core` | Fixed ID token sign-in to reject tokens when the provider has no client ID, since their audience cannot be checked | no |
| 49 | 1.7.12 | `@better-auth/core` | Fixed a custom Facebook `getUserInfo` to no longer receive client-submitted access tokens issued to another Facebook app, and ID tokens missing `exp` or `iat` are now rejected | no |
| 50 | 1.7.12 | `@better-auth/core` | Restored the Twitch and Paybin ID token handling from before 1.7.11, which made account info fail once the ID token stored at sign-in expired | no |
| 51 | 1.7.12 | `@better-auth/core` | Added a `cause` option as a third argument to `APIError.from()` to keep the underlying error for server-side callers without exposing it in the response | `APIError.from` yes (`signUpGuard`, two arguments); the new third argument no |
| 52 | 1.7.13 | `better-auth` | Fixed type declarations so type-only exports are no longer listed as values, making a value import fail type checking instead of failing at runtime | yes; typecheck green |
| 53 | 1.7.13 | `@better-auth/core` | Added token endpoint authentication options to the Vercel social provider, including dynamic OIDC tokens and private key JWT client assertions, without replacing the built-in sign-in flow | no |
| 54 | 1.7.13 | `@better-auth/core` | Added `tokenEndpointAuth: { method }` to the Cloudflare provider and deprecated `tokenEndpointAuthMethod`, which remains supported | no |
| 55 | 1.7.14 | `better-auth` | Fixed two-factor TOTP to accept imported Base32 secrets stored as `base32:<secret>` | no |
| 56 | 1.7.14 | `@better-auth/core` | Fixed Kakao sign-in to forward `loginHint` so the Kakao Account login page opens with the ID field prefilled | no |
| 57 | 1.7.15 | `better-auth` | Fixed organization and API key metadata, and OAuth proxy sign-ins with a `constructor` field in `additionalData`, failing with a prototype pollution error | api-key metadata yes (`enableMetadata`, `{clientId}` only); OAuth proxy no |
| 58 | 1.7.15 | `better-auth` | Improved `BETTER_AUTH_SECRETS` error messages to report the entry position instead of including the entry value | no |
| 59 | 1.7.15 | `better-auth` | Fixed the admin `update-user` endpoint to reject `data.id` with a 400 error instead of attempting to change the user's primary key | admin plugin yes (role and ban columns); its routes are refused since spec 300 |
| 60 | 1.7.15 | `better-auth` | Fixed the admin plugin to reject banned users when a session is created outside an endpoint, such as through `internalAdapter.createSession` | yes: the admin plugin's ban; the WhatsApp exchange creates sessions (`packages/auth/src/whatsapp.ts`); whatsapp suites green |
| 61 | 1.7.15 | `better-auth` | Fixed headers and cookies set by a non-returning `hooks.before` hook being dropped from the response, with the endpoint's value winning when both set the same header or cookie | yes: `hooks.before` (`extensions.before`, the limiters' `X-Retry-After`); limiter suites green |
| 62 | 1.7.15 | `better-auth` | Fixed the Vue client's `useSession(useFetch)` returning no session during Nuxt SSR when `baseURL` is inferred from the environment | no |
| 63 | 1.7.15 | `better-auth` | Fixed the `genericOAuth` HubSpot helper truncating access tokens with reserved characters and now returning `null` instead of requesting `/access-tokens/undefined` when no token is present | no |
| 64 | 1.7.15 | `better-auth` | Fixed `/sign-in/username` and `/is-username-available` rejecting usernames that sign-up accepts when `validationOrder.username` is `post-normalization` | no |
| 65 | 1.7.15 | `@better-auth/api-key` | Fixed API keys in secondary storage failing to verify, load, and list when the storage client returns already-parsed JSON, such as `@upstash/redis` | no |
| 66 | 1.7.15 | `@better-auth/core` | Fixed built-in social providers following HTTP redirects on token exchange, refresh, verification, and JWKS signing key requests | no |
| 67 | 1.7.16 | `better-auth` | Fixed revoked sessions staying usable with secondary storage or the cookie cache. Bulk revocation now ends sessions missing from the cached list, and passkey registration, device authorization, two-factor, social account linking, and phone number changes check the session store | no |
| 68 | 1.7.16 | `better-auth` | Fixed phone numbers being stored before they are verified. Sign-up and sign-in reject a `phoneNumber` in the request, social profiles no longer set an unverified number, and verification codes use their own namespace | no |
| 69 | 1.7.16 | `better-auth` | Fixed `/admin/update-user` changing phone numbers without permission. It now requires `user:set-phone`, so add `set-phone` to custom access control statements | no |
| 70 | 1.7.16 | `better-auth` | Fixed email OTP accepting more guesses than `allowedAttempts` under concurrent requests, and bound email change codes to the requesting account | no |
| 71 | 1.7.16 | `better-auth` | Fixed user lookup by email matching a different address on accent-insensitive database collations | yes: sign-in and reset look a user up by email |
| 72 | 1.7.16 | `better-auth` | Fixed email verification and change email links working for an account other than the one they were issued to | no: `emailVerification.sendOnSignUp: false`, `changeEmail` disabled; `/verify-email` refused in this PR |
| 73 | 1.7.16 | `better-auth` | Fixed OAuth sign-in treating a string `email_verified` value such as `"false"` as verified, and bound generic OAuth profiles to the ID token subject | no |
| 74 | 1.7.16 | `better-auth` | Fixed organization roles with extra whitespace passing role checks, and limited pending invitations to members who can manage them | no |
| 75 | 1.7.16 | `better-auth` | Fixed wildcard trusted origins matching URLs outside the intended scheme, host, or path | no: no wildcard trusted origin (`trustedOriginsFor`) |
| 76 | 1.7.16 | `better-auth` | Fixed anonymous users being linked on a sign-in still waiting for a second factor | no |
| 77 | 1.7.16 | `@better-auth/core` | Fixed the Zoom provider ignoring `disableSignUp`, `requireEmailVerification`, and `overrideUserInfoOnSignIn` | no |
| 78 | 1.7.16 | `@better-auth/core` | Fixed string `email_verified` claims from Cognito and Microsoft Entra ID being read as verified | no |
| 79 | 1.7.16 | `@better-auth/expo` | Fixed the authorization proxy signing a state the server did not issue and redirecting to hosts that are not configured providers | no |
| 80 | 1.7.16 | `@better-auth/drizzle-adapter` | Fixed MySQL with `generateId: "serial"` returning another request's record on connection pools | no |
| 81 | 1.7.17 | `better-auth` | Fixed sessions created by a `session.delete.after` hook being treated as revoked during "revoke all sessions" when using `secondaryStorage` with `storeSessionInDatabase` | no |
| 82 | 1.7.17 | `better-auth` | Fixed remembered sign-ins and sign-ups to refresh their session even if an earlier sign-in in the same browser used `rememberMe: false` | no |
| 83 | 1.7.17 | `better-auth` | Fixed denying a device authorization request to reject a revoked session that is still in the cookie cache | no |
| 84 | 1.7.17 | `better-auth` | Fixed IP wildcard trusted origins such as `exp://192.168.*.*:*` matching custom-scheme hosts with out-of-range or zero-padded octets | no: no wildcard trusted origin (`exp://` is a development-only entry) |
| 85 | 1.7.17 | `better-auth` | Fixed the phone number plugin storing an empty `phoneNumber` on sign-up and replacing a verified number when linking an account with an empty phone number | no |
| 86 | 1.7.17 | `better-auth` | Fixed TOTP verification rejecting API key sessions so they can now finish two-factor enrollment | no |
| 87 | 1.7.17 | `better-auth` | Fixed trusted devices being ignored when an app runs the two-factor sign-in step from its own hook on another sign-in path, such as email OTP | no |
| 88 | 1.7.17 | `@better-auth/expo` | Fixed Expo social sign-in to reject authorization URLs without a `state` parameter when OAuth state is stored in a cookie | no |
| 89 | 1.7.18 | `better-auth` | Fixed "revoke all sessions" with `secondaryStorage` and `storeSessionInDatabase` to also revoke sessions created while the revocation is running, except sessions created by a `session.delete.after` hook, which stay active | no |
| 90 | 1.7.18 | `better-auth` | Fixed `getTestInstance` from `better-auth/test` to close its own Postgres connection pool and SQLite database when the test file finishes, while with Vitest's default `sequence.hooks: "stack"` your `afterAll` hooks still run first and can keep using the instance | no |
| 91 | 1.7.18 | `better-auth` | Fixed `getTestInstance` with `testWith: "mysql"` hanging, and added a separate database per instance so several instances can run in one test file | no |
| 92 | 1.7.18 | `@better-auth/core` | Fixed resource servers rejecting all introspected tokens when `verifyOptions.typ` is set together with `remoteVerify` | no |
| 93 | 1.7.19 | `better-auth` | Fixed `/admin/create-user` leaving a user without a credential account when creating that account failed, such as a database hook throwing, which made retrying with the same email fail with `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL` | no |
| 94 | 1.7.19 | `better-auth` | Fixed `/admin/create-user` leaving a user without a credential account when the password was rejected, such as by the Have I Been Pwned plugin, which made retrying with the same email fail with `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL` | no |
| 95 | 1.7.19 | `better-auth` | Fixed client actions ignoring the HTTP method passed in second-argument fetch options, and attaching a request body when the method was a lowercase `get` or `HEAD` | no |
| 96 | 1.7.19 | `better-auth` | Fixed plugin schema overrides (`modelName` and field names) leaking into other instances of the same plugin in one process | no: no plugin schema override |
| 97 | 1.7.19 | `better-auth` | Fixed `/device/token` returning `invalid_grant` instead of `invalid_client` when `validateClient` rejects the `client_id`, matching `/device/code` and RFC 6749 section 5.2 | no |
| 98 | 1.7.19 | `better-auth` | Fixed OAuth sign-in failing with `state_mismatch` during the daylight saving time fall-back hour when OAuth state is stored in the database and the server's time zone observes daylight saving time | no |
| 99 | 1.7.19 | `better-auth` | Fixed the OpenAPI schema to document query parameters for endpoints whose query schema is wrapped in `z.optional()`, such as `/get-session` and Stripe's `/subscription/list` | no |
| 100 | 1.7.19 | `better-auth` | Fixed `organization.getInvitation` to return the `INVITATION_NOT_FOUND` code for a missing, expired, or non-pending invitation | no |
| 101 | 1.7.19 | `better-auth` | Fixed `listMembers` failing with a syntax error on PostgreSQL and MSSQL when the filter matches no members or the offset is past the last member | no |
| 102 | 1.7.19 | `better-auth` | Fixed the `active-sessions` list in secondary storage being stored without an expiry when every remaining session had less than a second left | no |
| 103 | 1.7.19 | `better-auth` | Fixed SIWE sign-in leaving a user behind when creating its wallet address or account failed, which blocked that wallet from signing in again | no |
| 104 | 1.7.19 | `better-auth` | Fixed social sign-up hanging on single-connection databases when the username plugin is enabled and the provider profile maps a username | no |
| 105 | 1.7.19 | `@better-auth/core` | Fixed failed fallback join queries printing the raw database error, including SQL and bound values, with `console.error` in addition to the configured logger | Drizzle adapter yes; whether its fallback join path runs: not determined. The configured logger is redacted (`packages/auth/src/logger.ts`) |
| 106 | 1.7.19 | `@better-auth/core` | Fixed `getAccessToken` and `refreshToken` returning the expired access token when a provider refuses a token refresh with a 200 status, as GitHub does | no |
| 107 | 1.7.19 | `@better-auth/expo` | Fixed the Expo authorization proxy logging a provider configuration error on every OAuth sign-in when a social provider is set up for ID token sign-in only, such as Apple without a client secret | no |
| 108 | 1.7.20 | `@better-auth/core` | Added an `allowInsecureRedirectUri` option so OAuth provider deployments served over HTTP on private networks can accept `http` redirect URIs | no |
| 109 | 1.7.21 | `better-auth`, `@better-auth/api-key`, `@better-auth/expo` | Fixed plugin packages importing from the `better-auth` root, so bundlers no longer emit unused Kysely chunks when used with `better-auth/minimal` | yes: apps/auth is bundled (tsdown); build green |
| 110 | 1.7.21 | `better-auth`, `@better-auth/core` | Fixed magic link and email OTP sign-in failing with a 500 for users with an unverified email on Prisma with MongoDB when id columns use `@db.ObjectId` | no |
| 111 | 1.7.21 | `better-auth` | Fixed the device approval page showing a valid code as invalid when the same signed-in user looked it up twice at once, such as under React Strict Mode | no |
| 112 | 1.7.21 | `better-auth` | Fixed sign-ins with a `genericOAuth` provider using `discoveryUrl` and OAuth provider requests using `resources` hanging on Cloudflare Workers | no |
| 113 | 1.7.21 | `better-auth`, `@better-auth/core` | Fixed Generic OAuth to send `authorizationHeaders` on access token refresh, added an optional `headers` input to `refreshAccessToken` and `refreshAccessTokenRequest`, and prevented invalid combined headers with differently cased client authentication headers | no |
| 114 | 1.7.21 | `better-auth` | Fixed generic OAuth to send `discoveryHeaders` when fetching same-origin `jwks_uri` keys, and to follow discovery redirects only within the `discoveryUrl` origin | no |
| 115 | 1.7.21 | `better-auth` | Fixed intermittent `schema does not exist` and `relation does not exist` errors on PostgreSQL during the startup schema check and `npx auth@latest migrate` when other schemas are dropped concurrently | the request-time schema check yes; concurrent schema drops no |
| 116 | 1.7.21 | `better-auth` | Fixed email sign-up to keep database writes made while sending verification emails or running `onExistingUserSignUp` when using a background task handler with a transactional adapter | no |
| 117 | 1.7.21 | `better-auth` | Fixed SIWE verification to stop exposing internal error messages in its 401 response and log them on the server instead | no |
| 118 | 1.7.21 | `@better-auth/core` | Fixed `null` filters on `id` and reference fields being coerced to `0` when `advanced.database.generateId` is `"serial"` | no |
| 119 | 1.7.21 | `@better-auth/core` | Fixed authentication requests hanging on Cloudflare Workers when the request that started schema validation ended before validation finished | no |
| 120 | 1.7.21 | `@better-auth/core`, `@better-auth/telemetry` | Fixed telemetry to report Cloudflare Workers as `workerd` instead of `node` when `nodejs_compat` is enabled, and exported the runtime detection from `@better-auth/core/env` | no |
| 121 | 1.7.21 | `@better-auth/test-utils` | Fixed the adapter test for `findMany` with multiple operators to create users from generated data like other adapter tests | no |
| 122 | 1.7.22 | `better-auth` | Fixed verification value consumption hanging on Cloudflare Workers when an earlier request for the same identifier ended mid-query | no |
| 123 | 1.7.22 | `better-auth` | Fixed module-scope auth instances on Cloudflare Workers logging a schema validation error on every cold start by validating on first use | no |
| 124 | 1.7.22 | `better-auth` | Fixed `deferSessionRefresh` refresh requests failing with a 415 error in Next.js and Nuxt | no |
| 125 | 1.7.22 | `better-auth` | Fixed `ReferenceError: window is not defined` when a client session subscription is cleaned up after a test environment tears down its globals | no |
| 126 | 1.7.22 | `better-auth` | Fixed client session refresh listeners piling up on the server during SSR | no |
| 127 | 1.7.22 | `better-auth` | Fixed session polling never firing when the runtime's `navigator` does not report connectivity | no |
| 128 | 1.7.22 | `better-auth` | Fixed OAuth sign-up rejected by a `user.create.before` hook returning `false` logging a `TypeError` | no |
| 129 | 1.7.22 | `better-auth` | Fixed `deleteOrganization` clearing the session's active organization when a `beforeDeleteOrganization` hook rejected the delete | no |
| 130 | 1.7.22 | `better-auth` | Fixed `revokeSession`, `revokeSessions`, and `deleteUser({ token })` to expire session cookies when revoking the current session or deleting the user | no |
| 131 | 1.7.22 | `better-auth` | Fixed `getSession` to no longer leave an expired session in the request context after returning `null` | yes (session lookup) |
| 132 | 1.7.22 | `@better-auth/core` | Fixed introspected access tokens that fail `aud`, `iss`, `exp`, or `nbf` claim checks to return a 401 instead of a 500 | no |
| 133 | 1.7.22 | `@better-auth/core`, `@better-auth/drizzle-adapter` | Fixed `getSession` failing with "Failed to get session" when a `user.additionalFields` entry references a table outside the Better Auth schema | `user.additionalFields` yes; none references another table |
| 134 | 1.7.22 | `@better-auth/core` | Fixed resource-server challenges turning rejected requests into 500 errors, and added `invalid_token` error details when a presented token fails verification | no |
| 135 | 1.7.22 | `@better-auth/telemetry` | Fixed requests failing on Cloudflare Workers for module-scope auth instances when telemetry is enabled without a static `baseURL` | no |
| 136 | 1.7.23 | `better-auth` | Fixed `getTestInstance` sharing one MongoDB database across test files, so parallel tests no longer delete each other's data | no |
| 137 | 1.7.23 | `@better-auth/core` | Improved the `advanced.database.validateSchema` documentation to explain when validation runs and which adapters skip it | yes (documentation only); the check's state is pinned in `options.test.ts` |
| 138 | 1.7.23 | `@better-auth/core` | Fixed `requireMcpAuth` returning a 500 on runtimes that block requests to their own hostname, such as a single Cloudflare Worker | no |
| 139 | 1.7.24 | `better-auth` | Improved verification lookups to delete expired rows at most once a minute per server instance instead of on every lookup | yes: reset tokens are verification rows (`resetGuard` reads `findVerificationValue`) |
| 140 | 1.7.24 | `@better-auth/api-key`, `@better-auth/core` | Fixed official packages to accept any `better-call` 1.4 patch release from 1.4.5 as a peer, so plugins share one copy | yes: one copy of `better-call`, `pnpm why` below |
| 141 | 1.7.24 | `@better-auth/expo` | Fixed `@better-auth/expo` to use the `better-call` copy installed by `better-auth` instead of adding a second copy to Expo apps | yes: one copy of `better-call` |
| 142 | 1.7.25 | `better-auth` | Fixed endpoint errors dropping `Access-Control-Expose-Headers` names set earlier by a hook or the endpoint, so cross-origin browser clients keep access to exposed headers | yes: CORS exposed headers (`apps/auth/src/middleware/cors.ts`); `apps/auth/tests/public-face.test.ts` |
| 143 | 1.7.25 | `@better-auth/core` | Fixed authorization URLs re-encoding query parameters already present on the provider's authorization endpoint, such as `%20` becoming `+` | no |
| 144 | 1.7.25 | `@better-auth/core` | Fixed the default in-memory DPoP replay store slowing down as request volume grows | no |
| 145 | 1.7.25 | `@better-auth/core` | Fixed DPoP requests failing with a 500 error on deployments that keep verification values only in secondary storage | no |
| 146 | 1.7.26 | `better-auth`, `@better-auth/core` | Added a `getAccountFields` option to social providers for storing custom values on the provider account at sign-in | no |
| 147 | 1.7.26 | `better-auth` | Fixed expired verification values being returned to repeated lookups by deleting them when found | yes: reset tokens are verification rows |
| 148 | 1.7.26 | `better-auth` | Fixed two-factor sign-in to reject an expired challenge before sending an OTP or counting a failed attempt | no |
| 149 | 1.7.26 | `@better-auth/core` | Added ID token sign-in for Kakao, so ID tokens from Kakao's native SDKs can be passed to `signIn.social` | no |
| 150 | 1.7.26 | `@better-auth/core` | Fixed DPoP proof replay reservations to last through the full accepted window, so a proof can no longer be reused in its final second | no |
| 151 | 1.7.26 | `@better-auth/core` | Fixed authorization URLs to keep empty segments in the authorization endpoint's query, such as a trailing or doubled `&` | no |
| 152 | 1.7.26 | `@better-auth/core` | Fixed the host classifier treating non-global IPv6 addresses outside `2000::/3` as public, so they are now rejected as reserved | no |
| 153 | 1.7.26 | `@better-auth/core` | Fixed outbound checks rejecting NAT64 addresses that embed a public IPv4 address, which broke SSO discovery and CIMD fetches on DNS64 networks | no |
| 154 | 1.7.26 | `@better-auth/core` | Fixed IPv6 addresses with a dotted IPv4 tail being misread as IPv4-mapped, so they are now rejected as reserved | yes: the router's per-IP key uses `normalizeIP`; apps/auth's mirror (`apps/auth/src/middleware/client-ip.ts`) follows it in commit 87a4f353 |
| 155 | 1.7.26 | `@better-auth/core` | Fixed Kakao sign-in to use PKCE by sending `code_challenge` and `code_verifier` | no |
| 156 | 1.7.27 | `better-auth` | Fixed the phone number plugin returning a 500 instead of a 400 from `/update-user` when the request has no body | no |
| 157 | 1.7.27 | `better-auth` | Fixed the username plugin returning a 500 on `/sign-up/email` and `/update-user` when the request has no body; it now returns the same 400 as without the plugin | no |
| 158 | 1.7.27 | `better-auth` | Fixed `/sign-in/anonymous` to validate the request origin, returning a 403 for browser requests from origins outside `trustedOrigins` | no |
| 159 | 1.7.27 | `better-auth` | Fixed unpinned tokens such as ID tokens and session JWTs to prefer a key for the primary `jwks.keyPairConfig.alg` algorithm | yes: `jwt()`, one algorithm (EdDSA) |
| 160 | 1.7.27 | `better-auth` | Fixed `getTestInstance` from `better-auth/test` to run every instance cleanup even when one fails, so databases and connections are not left open | no |
| 161 | 1.7.27 | `better-auth` | Fixed `POST` requests without a body, such as `/sign-out` or `/revoke-sessions`, failing with a 415 on Deno, Next.js, Nuxt and other servers that pass an empty body stream | yes: `POST /sign-out`; `apps/auth/tests/request-shapes.test.ts` ran unchanged |
| 162 | 1.7.27 | `@better-auth/core` | Fixed valid access tokens being rejected when the JWKS refetch fails by falling back to a cached key set fetched less than 10 minutes ago | no |
| 163 | 1.7.27 | `@better-auth/core` | Fixed overlapping requests reading each other's request state in the edge and browser build by using the runtime's `AsyncLocalStorage` when available | no |
| 164 | 1.7.28 | `better-auth` | Fixed `/device/code` returning a 500 on a user or device code collision with the Drizzle adapter by retrying with a new code | no |
| 165 | 1.7.28 | `better-auth` | Fixed concurrent email OTP requests for the same address so both emails carry the same valid code on databases with a unique `verification.identifier` | no |
| 166 | 1.7.28 | `better-auth` | Fixed sending a new email OTP to replace the earlier code for that address so stale codes no longer cause refusals | no |
| 167 | 1.7.28 | `better-auth` | Fixed sending a new phone number OTP to replace the earlier code so a code sent during a check stays valid | no |
| 168 | 1.7.28 | `better-auth` | Fixed verifying an unregistered phone number without `signUpOnVerification` to return a 400 `PHONE_NUMBER_NOT_EXIST` error instead of a 500 | no |
| 169 | 1.7.28 | `better-auth`, `@better-auth/core` | Fixed user deletion to report success only when the user is actually deleted, returning `FAILED_TO_DELETE_USER` when a hook vetoes or the database skips the delete | yes: `apps/auth/src/routes/account.ts` calls `internalAdapter.deleteUser`; account deletion suites green. `/delete-user` no (disabled, refused in this PR) |
| 170 | 1.7.28 | `better-auth` | Fixed `/revoke-session` and `/admin/revoke-user-session` to stop reporting success when the session survives the revocation | no |
| 171 | 1.7.28 | `better-auth`, `@better-auth/core` | Fixed revoking all of a user's sessions to fail when `secondaryStorage` cannot clear the cached sessions, instead of reporting success | no |
| 172 | 1.7.28 | `better-auth` | Fixed `getSession` failing when a session cached in `secondaryStorage` is missing its user, by reading the user from the database | no |
| 173 | 1.7.28 | `better-auth` | Fixed revoked sessions staying valid in secondary storage when a database `after` hook throws during password reset or user deletion | no |
| 174 | 1.7.28 | `better-auth` | Fixed `generateBackupCodes` to read fresh user state so sessions cached before two-factor enrollment can generate codes and revoked sessions are rejected | no |
| 175 | 1.7.28 | `better-auth` | Fixed `/update-user` with the `username` plugin rejecting your own username as already taken when called with a bearer token | no |
| 176 | 1.7.28 | `@better-auth/core` | Fixed the Drizzle schema check being dropped when a project resolves two copies of `@better-auth/core` | yes: the request-time schema check; one copy of core, and `options.test.ts` pins that the check runs |
| 177 | 1.7.28 | `@better-auth/core` | Fixed after-commit hooks queued with `onError` not running when an earlier queued hook throws | no |
| 178 | 1.7.28 | `@better-auth/core` | Fixed a timed-out JWKS refresh blocking a refresh against a newer cached key set | no |
| 179 | 1.7.28 | `@better-auth/api-key` | Fixed API key reference list writes hanging on Cloudflare Workers when an earlier request ended without releasing its lock | no |
| 180 | 1.7.28 | `@better-auth/drizzle-adapter` | Fixed the `relations-v2` Drizzle adapter throwing `Unexpected 'undefined' in filter value` on drizzle-orm 1.0.0-rc.5 and later for joined `findMany` queries without a `where` | no |
| 181 | 1.7.29 | `better-auth` | Fixed email OTP and phone number codes resent during a wrong-guess check to no longer be replaced by the old code when verification uses only secondary storage | no |
| 182 | 1.7.29 | `better-auth` | Fixed two-factor OTP codes that were resent during a wrong-guess check being rejected in favor of the old code | no |
| 183 | 1.7.29 | `better-auth`, `@better-auth/core` | Fixed secondary storage failures to be logged and rethrown without the session tokens and cached sessions they were called with | no |
| 184 | 1.7.29 | `better-auth` | Fixed email OTP resends with `resendStrategy: "reuse"` to send a new code instead of repeating one that was already used or removed | no |
| 185 | 1.7.29 | `better-auth` | Fixed email OTP and phone number OTP to stop sending a code when a `verification.update.before` hook blocks it from replacing an earlier code | no |
| 186 | 1.7.29 | `better-auth` | Fixed `update.after` database hooks to skip updates that match no record instead of running with `null` | database hooks yes (`user.create.before` only); `update.after` no |
| 187 | 1.7.29 | `better-auth` | Fixed `verification.update` database hooks to run when verification values are kept in secondary storage | no |
| 188 | 1.7.29 | `better-auth` | Fixed email OTP and phone number OTP to stop sending codes that a `verification.create.before` hook kept from being stored | no |
| 189 | 1.7.29 | `better-auth` | Fixed magic link, password reset, account deletion, one-time token, SIWE nonce, and two-factor flows to stop handing out links, codes, or tokens that a `verification.create.before` hook kept from being stored | password reset yes; no `verification.create.before` hook |
| 190 | 1.7.29 | `better-auth` | Fixed sign-up failing or storing a wrong value when the request includes an `input: false` field with a function `defaultValue` | `input: false` yes (`registered_via`, set by `user.create.before`); function `defaultValue` no |
| 191 | 1.7.29 | `better-auth` | Fixed `oneTap({ disableSignUp: true })` being ignored so `/one-tap/callback` no longer creates new users when sign-up is disabled | no |
| 192 | 1.7.29 | `better-auth` | Fixed organization dynamic role names to be trimmed and to reject empty names or names containing a comma with `INVALID_ROLE_NAME` | no |
| 193 | 1.7.29 | `better-auth` | Fixed two-factor enable, disable and enrollment to keep the original session creation time when replacing the session, so `session.freshAge` is respected | no |
| 194 | 1.7.29 | `@better-auth/core` | Changed `InternalAdapter.updateVerificationByIdentifier` to be typed as returning `Promise<Verification \| null>`, resolving to `null` when a hook blocks the update or nothing is stored | InternalAdapter yes; `updateVerificationByIdentifier` no |
| 195 | 1.7.29 | `@better-auth/core` | Changed `InternalAdapter.createVerificationValue` to be typed as returning `Promise<Verification \| null>`, matching its existing `null` result when a hook returns `false` | yes in tests (`credentials.test.ts`); typecheck green |
| 196 | 1.7.29 | `@better-auth/core` | Fixed after-commit hooks to log later failures while still throwing the first when multiple hooks fail and no `onAfterCommitHookError` handler is set | no |
| 197 | 1.7.29 | `@better-auth/core` | Fixed after-commit hooks failing with `TypeError: hook is not a function` when an app loads more than one copy of `@better-auth/core` | no: one copy of `@better-auth/core` |
| 198 | 1.7.29 | `@better-auth/core` | Fixed database errors with a non-unique driver code to no longer be mistaken for unique violations because of their message text | yes: sign-up's duplicate-email path; suites green |
| 199 | 1.7.29 | `@better-auth/api-key` | Fixed API key plugin `customStorage` failures to be logged and rethrown without the keys and values they were called with | no |
</details>

### The dependencies that moved with it

From each project's GitHub release notes, verbatim:

| Package | Version | Upstream entry | Ansari uses the feature |
|---|---|---|---|
| `better-call` | 1.4.1 | **cookie**: Apply required security attributes | yes: every cookie better-auth sets; cookie assertions in `auth.http.test.ts` |
| `better-call` | 1.4.2 | **types**: Support projects using exactOptionalPropertyTypes | no |
| `better-call` | 1.4.3 | **error**: Keep APIError cause out of serialized bodies | yes: error bodies (`{code, message}`, `apps/frontend/lib/auth/api.ts`) |
| `better-call` | 1.4.4 | **error**: Keep falsy APIError causes | yes (as above) |
| `better-call` | 1.4.5 | Match allowed media types exactly | yes: `application/json`; `apps/auth/tests/request-shapes.test.ts` |
| `better-call` | 1.4.5 | **router**: Isolate routerContext per request | yes (every request) |
| `better-call` | 1.4.6 | **middleware**: Keep every cookie set by middlewares | yes (hooks) |
| `better-call` | 1.4.6 | **router**: Accept a request without content or Content-Type | yes: `request-shapes.test.ts` (the header-less rows) |
| `@better-auth/utils` | 0.4.3 | Handle HMAC signature encodings correctly | yes: signed session cookies and the bearer plugin's signature check |
| `@better-auth/utils` | 0.4.3 | **binary**: Bind TextEncoder when encoding | yes (internal) |
| `@better-auth/utils` | 0.5.0 | **types**: Reject bigint typed arrays in encoders | no |
| `@better-auth/utils` | 0.5.1 | **otp**: Support raw byte secrets | no (no OTP) |
| `@better-fetch/fetch` | 1.3.3 | **fetch**: Use absolute URLs as written and join paths onto the base URL | no: Ansari's code does not import it; it is better-auth's client and outbound fetch |

### The two entries that reached code or tests

- **1.7.26, `@better-auth/core`: "Fixed IPv6 addresses with a dotted IPv4 tail being misread as
  IPv4-mapped, so they are now rejected as reserved".** This is upstream's change at core 1.7.26.
  Its `normalizeIP` now rewrites a dotted IPv4 tail into two hex groups before grouping
  (`replaceDottedIPv4Tail`, `@better-auth/core/dist/utils/ip.mjs`). Bisected from the registry
  tarballs: absent at 1.7.25, present at 1.7.26. apps/auth keeps a mirror of the router's per-IP key
  (`ipBucket`, `apps/auth/src/middleware/client-ip.ts`), and a test feeds that mirror and the real
  router the same addresses and asserts the same bucket. Commit 87a4f353, on its own, makes the
  mirror follow the new rule. It adds dotted-tail cases (IPv4-mapped, non-mapped, `64:ff9b::`,
  `2001:db8::`, uppercase) to the table and to the real-router test, and leaves every existing case
  unchanged. Against the old mirror the new cases fail: **8 failed, 18 passed**. With the mirror
  updated: 49 of 49 in the file. No other copy of the mirror exists (apps/api keys on exact
  addresses).
- **better-call 1.4.5 / 1.4.6: media types matched exactly; a request without content or
  Content-Type accepted.** `apps/auth/tests/request-shapes.test.ts` (commit 89abea19) was measured
  and committed at 1.7.7, **before** the pins moved, and runs unchanged at 1.7.29. It covers the
  five used POST routes, each with six request shapes. Every caller sends exactly
  `application/json`: apps/frontend's `customFetch`, and apps/api's `authServiceFetch` when the
  request has a body. The released mobile app's own header never reaches apps/auth: the `/v2/users`
  layer sends its own. `application/json; charset=utf-8`, `application/json;charset=UTF-8` and
  `Application/JSON` answer the same as plain `application/json`. Neither header-less shape is a 415
  at 1.7.7, because better-call's Node adapter passes on no body when there is no `Content-Type` or
  a zero `Content-Length` (`dist/adapters/node/request.mjs`, `get_raw_body`). The route then answers
  with its own validation: 400, and 200 for sign-out. No cell changed.

## Cited internals, re-read at 1.7.29 (commit a3254fb9)

Every claim about better-auth's internals outside `codev/specs`, `codev/plans`, `codev/reviews`,
`codev/projects` and `codev/state` was opened in the installed 1.7.29 package. A statement still
true is relabelled to 1.7.29; a statement about history keeps its version.

| Claim | File at 1.7.29 | Verdict |
|---|---|---|
| `disabledPaths` is an exact match on the normalized path, in the router's `onRequest` | `better-auth/dist/api/index.mjs:169-171` | true; line moved from 166-168, corrected in `blocked-paths.ts` and `blocked-paths.test.ts` |
| The origin check is skipped only when `advanced.disableOriginCheck` is set | `dist/context/create-context.mjs:212` | true; line moved from 211, corrected in `auth.http.test.ts` |
| An unsigned bearer is accepted unless `requireSignature` | `dist/plugins/bearer/index.mjs:34-37` | true, relabelled (`packages/auth/src/index.ts`) |
| The session token is `generateId(32)` over `[A-Za-z0-9]` | `dist/db/internal-adapter.mjs`, `@better-auth/core/dist/utils/id.mjs` | true, relabelled (`email-limiter.ts`) |
| The api-key plugin throws its rate-limit wait under `details.tryAgainIn` | `@better-auth/api-key` dist | true, relabelled (`service-verify.ts`) |
| `verifyApiKey` is server-only, with no route | `@better-auth/api-key` dist; the route enumeration | true, 1.7.29 added to the list (`blocked-paths.test.ts`, `service-keys-runbook.md`) |
| Unknown body fields are dropped on sign-up | `api-key.test.ts` pins it against the real handler | true, relabelled (`api-key.test.ts`) |
| `schema.ts` follows better-auth's own generator | `getAuthTables()` | same model at 1.7.7 and 1.7.29; comment says so (`schema.ts`) |
| The JWT signing key is read through the adapter; `/jwks` creates one when empty | `dist/plugins/jwt/` | true, relabelled (`better-auth-cutover.md`) |
| Frontend wire schemas match apps/auth's responses | `apps/frontend/lib/api/wire-schemas.ts` | relabelled; the contract tests are unchanged and green |

**The scan that proves the sweep complete** was tested before it was trusted. It matched 2 of 2
planted known-bad lines, and 1 of 3 near misses; that one, "better-auth 1.7.7 era" prose, is a true
positive of the pattern. Hits: **18 before, 9 after**. The 9 are deliberate:
- the request-shape table's 1.7.7 measurement;
- four `lessons-learned.md` entries, rewritten in phase 4 to say "still true at 1.7.29";
- `service-users.ts`'s version history of api-key metadata.

## Route classification (commit 0a538424)

At 1.7.7, 1.7.29 and 1.7.30 there are **53 routed paths and 5 server-only endpoints, with an empty
diff between each pair**. That is better-call's own filter (`dist/router.mjs:21-24`, the same at
1.4.0 and 1.4.6) applied to the real `createAuth()`. Upgrading changed no route; the 22 newly
refused routes were all routed at 1.7.7 too.

| Set | Paths |
|---|---|
| **Used (7)** | `POST /sign-in/email`, `POST /sign-up/email`, `GET /token`, `POST /request-password-reset`, `POST /reset-password`, `POST /sign-out`, `GET /jwks` |
| **Kept, no client (1)** | `/get-session`: the suites' session probe. A follow-up, #474, refuses it and re-points the probes |
| **Refused before this PR (23)** | the admin plugin's 15, the api-key plugin's 5, `/change-email`, `/update-user`, `/change-password` |
| **Refused here, exact (20)** | `/account-info`, `/delete-user`, `/delete-user/callback`, `/error`, `/expo-authorization-proxy`, `/get-access-token`, `/link-social`, `/list-accounts`, `/list-sessions`, `/ok`, `/refresh-token`, `/revoke-other-sessions`, `/revoke-session`, `/revoke-sessions`, `/send-verification-email`, `/sign-in/social`, `/unlink-account`, `/update-session`, `/verify-email`, `/verify-password` |
| **Refused here, by prefix (2)** | `/callback/:id`, `/reset-password/:token`: `disabledPaths` cannot match a concrete parametric path, so apps/auth refuses every path under `/api/auth/callback/` and `/api/auth/reset-password/`. The bare `POST /reset-password` stays used |
| **Server-only (5)** | `verifyApiKey`, `deleteAllExpiredApiKeys`, `signJWT`, `verifyJWT`, `setPassword` |

The lists live in `packages/auth/src/index.ts` (`USED_AUTH_PATHS`, `KEPT_AUTH_PATHS`,
`UNUSED_AUTH_PATHS`, `UNUSED_PARAMETRIC_AUTH_PATHS`). `disabledPaths`, the apps/auth middleware
and the tests all read that one source.

- **`packages/auth/tests/config/routes.test.ts`** (new) fails when:
  - a routed path is in none of the sets, or in more than one;
  - a set names a path that is not routed;
  - a server-only endpoint has a path;
  - the routed set differs from the frozen 53-path inventory with methods.

  It also pins that refusing a path changes only HTTP: `/list-sessions` over the handler is 404,
  while `auth.api.listSessions` still answers in process.
  - Negative proof: `/verify-password` removed from its list → the "exactly one set" test fails
    naming it (2 failed, 5 passed); restored → 7 of 7.
- **`apps/auth/tests/blocked-paths.test.ts`** runs the path-variant matrix over every refused path.
  The parametric routes are driven with a concrete segment. The variants are case, trailing slash,
  percent-encoding, double encoding, backslash, doubled slashes, dot segments, query, and the
  absolute-form request target. New near misses: every used path still reaches Better Auth.
- **"No client calls it" covers every revision.** The history scan used `git log -p` over
  apps/frontend, apps/api/lib, apps/api/src, apps/whatsapp/src, apps/mcp and the former prototypes
  tree. It looked for `/api/auth/…` strings, the frontend client's `url('/…')` and
  `authServiceFetch('/…')`.
  - The scan was negative-tested first. A planted `/api/auth/list-sessions`,
    `authServiceFetch('/revoke-session')` and `url('/get-access-token')` all hit;
    `/api/authority` and `/api/account/me` do not.
  - On origin/develop (387 commits touching those paths; origin/main is an ancestor), the hits
    were: `/token` 11, `/sign-in/email` 8, `/request-password-reset` 8, `/sign-up/email` 6,
    `/reset-password` 6, `/sign-out` 4, `/jwks` 2. Nothing else.
- **Server-side callers are unaffected.** `disabledPaths` is read in one request path, the router's
  `onRequest`. `auth.api.*` goes through `toAuthEndpoints` (`dist/api/to-auth-endpoints.mjs:34-48`)
  without it. No `auth.api` call outside tests is in the newly refused set.
- **Reset links** (`apps/auth/tests/reset.test.ts`):
  - The emailed link is the frontend's (`/reset-password?token=…`), not under `/api/auth/`.
  - The bare POST works with the token in the body and in the query.
  - `GET /api/auth/reset-password/<token>` and 13 variants are an empty 404 with no redirect, and
    leave the token unspent.
  - `/reset-password/`, `//`, `RESET-PASSWORD` and `Reset-Password/` pass the middleware, and
    better-call answers an empty 404 without spending the token. The same assertions run against
    the pre-change middleware pass 5 of 5, so the answer is unchanged.

## Schema (commit bc9c648f)

- `getAuthTables()` for this configuration is byte-identical at 1.7.7, 1.7.29 and 1.7.30.
- `drizzle-kit generate`: "No schema changes, nothing to migrate". `DEPLOYED_THROUGH` and
  `AUTH_DEPLOYED_THROUGH` do not move.
- `better-auth-model.test.ts`, `auth-schema.test.ts` and `auth-journal-parity.test.ts` are green
  at 1.7.29.
- New assertion in `packages/auth/tests/config/options.test.ts`: `advanced.database.validateSchema`
  is not disabled, and the router's request-time check (`(await auth.$context).checkSchema()`)
  resolves clean against `schema.ts`. Negative proofs, both restored:
  - `validateSchema: false` → fails;
  - `users.banned` removed from `schema.ts` → fails with SCHEMA_MISMATCH (missing column
    `users.banned`).

  Dropping the column in the database instead does not trip the check: the Drizzle adapter compares
  `schema.ts` with better-auth's model, not with the live database. The auth-schema tests cover
  the database.

## Tests changed, and why

No assertion was weakened or removed.

| File | Change |
|---|---|
| `apps/auth/tests/request-shapes.test.ts` | new, measured at 1.7.7 (above) |
| `packages/auth/tests/config/routes.test.ts` | new (above) |
| `packages/auth/tests/config/api-key.test.ts` | the hard-coded `'1.7.7'` replaced by the stronger pin test (above); two comments relabelled |
| `apps/auth/tests/client-ip.test.ts` | dotted-tail cases (87a4f353); the probe moved from `/ok` (now refused) to `GET /jwks`, also under the router's per-IP default rule; assertions unchanged |
| `packages/auth/tests/config/rate-limit.test.ts`, `rate-limit-store.test.ts` | probe moved from `/ok` to `/jwks`; assertions unchanged (found during the work, beyond the plan's one) |
| `apps/auth/tests/blocked-paths.test.ts` | matrix over every refused path; near misses; absolute-form; one citation |
| `apps/auth/tests/reset.test.ts` | the reset-link, bare-path and prefix tests (above) |
| `packages/auth/tests/config/options.test.ts` | the exact `disabledPaths` list now includes the 20; the schema-check assertion |
| `packages/auth/tests/auth.http.test.ts` | one citation line |

The moved probes were shown to still fail when what they guard breaks. Each was restored and green
afterwards:
- `requireClientIp` removed from the auth route → 6 failed in `client-ip.test.ts`;
- `ipAddressHeaders` set to `x-forwarded-for` → 15 failed in `client-ip.test.ts` and 4 failed in
  `rate-limit.test.ts`;
- the retention rule's window set to 1 → `rate-limit-store.test.ts` 1 failed.

`packages/auth/tests/config/sign-up.test.ts` (the `/delete-user` refusal and the surviving user)
is unchanged and green. `/delete-user` is now refused by `disabledPaths` as well as by
`deleteUser.enabled: false`.

## Files Changed

`git diff --stat` against the merge base with `develop` (a715fce5):

- `RELEASE.md` (+37 / -0)
- `apps/auth/package.json` (+1 / -1)
- `apps/auth/src/limits/email-limiter.ts` (+1 / -1)
- `apps/auth/src/middleware/blocked-paths.ts` (+13 / -5)
- `apps/auth/src/middleware/client-ip.ts` (+21 / -4)
- `apps/auth/src/routes/service-verify.ts` (+1 / -1)
- `apps/auth/tests/blocked-paths.test.ts` (+86 / -3)
- `apps/auth/tests/client-ip.test.ts` (+38 / -17)
- `apps/auth/tests/request-shapes.test.ts` (+220 / -0)
- `apps/auth/tests/reset.test.ts` (+95 / -0)
- `apps/frontend/lib/api/wire-schemas.ts` (+1 / -1)
- `codev/plans/467-upgrade-better-auth-to-the-lat.md` (+512 / -0)
- `codev/projects/467-upgrade-better-auth-to-the-lat/status.yaml` (+22 / -0)
- `codev/resources/arch.md` (+1 / -1)
- `codev/resources/lessons-critical.md` (+1 / -1)
- `codev/resources/lessons-learned.md` (+16 / -4)
- `codev/reviews/467-upgrade-better-auth-to-the-lat.md` (new, this file)
- `codev/state/pir-467_thread.md` (+111 / -0)
- `docs/cutover/better-auth-cutover.md` (+1 / -1)
- `docs/cutover/service-keys-runbook.md` (+1 / -1)
- `packages/auth/package.json` (+3 / -3)
- `packages/auth/src/index.ts` (+71 / -1)
- `packages/auth/src/schema.ts` (+2 / -1)
- `packages/auth/tests/auth.http.test.ts` (+1 / -1)
- `packages/auth/tests/config/api-key.test.ts` (+63 / -9)
- `packages/auth/tests/config/options.test.ts` (+23 / -3)
- `packages/auth/tests/config/rate-limit-store.test.ts` (+2 / -2)
- `packages/auth/tests/config/rate-limit.test.ts` (+9 / -8)
- `packages/auth/tests/config/routes.test.ts` (+200 / -0)
- `packages/auth/turbo.json` (+3 / -1)
- `pnpm-lock.yaml` (+113 / -135)

## Commits

- `89abea19` [PIR #467] Request-shape contract of the used POST routes, measured at better-auth 1.7.7
- `2337f497` [PIR #467] better-auth, @better-auth/expo and @better-auth/api-key 1.7.7 -> 1.7.29
- `87a4f353` [PIR #467] ipBucket follows @better-auth/core 1.7.26's dotted IPv4 tail rule
- `a3254fb9` [PIR #467] Re-read better-auth citations at 1.7.29
- `0a538424` [PIR #467] Classify every routed better-auth path; refuse the 22 no client calls
- `bc9c648f` [PIR #467] Schema record, docs and release steps for better-auth 1.7.29
- the plan commits and porch's state commits

## Test Results

- `pnpm build`: ✓, and porch's `build` check passed at dev-approval.
- Tests: ✓. At the phase 3 commit the full run was:
  - api 1767 passed, 3 skipped;
  - `@ansari/auth` 343;
  - `ansari-auth` 807;
  - whatsapp 1086;
  - eval 145;
  - frontend 813;
  - repo-scans 17.

  Porch's `tests` check passed on the final implement commit with nothing cached.
- `pnpm lint`, `pnpm typecheck`: exit 0.
- `apps/api/tests/release-doc.test.ts`: 17 of 17, with the new `RELEASE.md` section.
- At dev-approval the owner reviewed the running implementation and approved it.

## Architecture Updates

COLD, `codev/resources/arch.md` (Authentication & Authorization): the route-classification rule.
Every routed Better Auth path is used, kept with a reason, or refused. `routes.test.ts` enforces
it, and parametric routes are refused by prefix in apps/auth.

HOT, `arch-critical.md`: no change. No hot fact names the version, and the classification rule is
reference detail.

## Lessons Learned Updates

COLD, `codev/resources/lessons-learned.md`: a new section, "better-auth 1.7.7 → 1.7.29 (issue
#467)". It covers:
- Decide a request-shape question by measuring at the old version before the pins move.
- A copy of a dependency's logic drifts in a patch release; keep it next to an agreement test fed
  by the real implementation (it caught the core 1.7.26 change).
- A refused path stops being a rate-limit probe, because `disabledPaths` answers before the
  limiter.
- Classify every route and freeze the inventory.
- `disabledPaths` is an exact match, so parametric routes are refused by prefix, with near misses
  pinned.
- A "who calls this" history scan covers the release line, not every ref.

Four 1.7.7 entries are marked still true at 1.7.29 where a passing test pins them.

HOT, `lessons-critical.md`: the map line for the Better Auth group now names the #467 section and
its triggers (upgrading better-auth, classifying its routes, mirroring a dependency's logic).

## Things to Look At During PR Review

- **Refusing 22 routes is a behaviour change.** It rests on the history scan above and on the
  released mobile app reaching apps/auth only through apps/api's `/v2/users` layer. The staging
  checks with the released app are the real test, so they come before production.
- **`/sign-in/social` and `/callback/*` are refused here, and #466 opens them again.** `/error`
  is better-auth's default failure page for that callback (`dist/api/routes/callback.mjs:35`);
  #466 decides whether it opens too.
- **The prefix refusal of `/api/auth/reset-password/`** sits beside the used bare
  `POST /api/auth/reset-password`. The near-miss tests and the four canonicalizing forms are the
  place to check.
- **The `/ok` → `/jwks` probe moves** are in three files, not the one the plan named. Each is
  backed by a negative proof.
- **Two consultation notes, known and left as the owner approved the code:**
  - `UNUSED_AUTH_ROUTE_PREFIXES` derives each prefix with `slice(0, indexOf(':'))`, which would be
    wrong for a path without `:` or with a parameter mid-path. Left: `routes.test.ts` freezes the
    derived array, so any drift fails there by name.
  - `replaceDottedIPv4Tail` (`apps/auth/src/middleware/client-ip.ts`) assumes an address that
    contains a colon. Left: it is unreachable with anything else, because `ipBucket` and
    `mappedIPv4` call it only for IPv6.
- **The target is 1.7.29, not the latest (1.7.30).** The difference is listed in the plan
  ("The target, and its age"); a later 1.7.x upgrade picks it up.

## How to Test Locally

- **View diff**: VSCode sidebar → right-click builder pir-467 → **View Diff**.
- **Run dev**: VSCode sidebar → **Run Dev**, or `afx dev pir-467`.
- **What to verify**:
  - `pnpm install --frozen-lockfile && pnpm why -r @better-auth/core`: one version, 1.7.29.
  - `pnpm --filter @ansari/auth test` and `pnpm --filter ansari-auth test`.
  - Against a local apps/auth, with a signed-in session token: `GET /api/auth/token` → 200.
    These are 404 with an empty body: `GET /api/auth/list-sessions`,
    `POST /api/auth/verify-password`, `GET /api/auth/callback/google`,
    `GET /api/auth/LIST-SESSIONS/`, `GET /api/auth/%6cist-sessions`.
  - Web app: sign up, sign in, reset, sign out, delete the account.

## Release

`RELEASE.md`, "The better-auth upgrade release (#467)", sets out the release:
- one release per environment: staging at the merge to `develop`, production at the promotion
  that carries it;
- no migration, no new env var, no key to issue; `backend` redeploys too, because it watches
  `packages/**`;
- rollback is a revert of the merge commit, with no data change to undo.

The staging and production checks that need an account or a key are the owner's: the released
mobile app, the web app, an API-key request, an MCP request and an admin request. What was run, by
whom and with what result is recorded below, as `RELEASE.md` asks. No key, email address or IP
address is in this record.

### Staging (2026-12-08)

**Deployed at the merge.** PR #473 merged to `develop` as `9f3299a5` at 04:56 UTC. Staging served
the new version from 05:05 UTC.

**Account-free checks** (the security architect, 05:05 UTC, against staging's auth service):

- `/health` 200; `/api/auth/jwks` 200 with one Ed25519 key.
- Refused routes, each an empty 404 with no `Location`: `/ok`, `/error`, `/callback/google`,
  `/reset-password/<token>`, `/sign-in/social`, `/list-sessions`.
- Kept or used routes answer as before: `/get-session` 200; `/sign-in/email` and
  `/reset-password` their own 400 to an empty request; `/sign-out` 200.

**The owner's run, in the owner's words** (in chat to the security architect, 08:20 UTC):
**"staging check works"**. The owner did not say which of the signed-in checks in `RELEASE.md`
were run, so none of them is recorded here as run on that statement alone.

**Through the `/v2/users` layer** (the main architect, 08:26 UTC, a throwaway account deleted
afterwards): register, login, `users/me`, refresh and `users/me` again, all 200; the admin
statistics route 403 as a non-admin; delete 200; then login 401 and the old token 401.

### Production release (2026-12-08)

**Released, on the owner's word** ("release to production", in chat, 08:25 UTC). The main architect
pushed `develop` `9f3299a5` to `main` as a fast-forward from `22ebe3e3`, at 08:26:40 UTC. No
migration. Railway's statuses on that commit: mcp success 08:27:21Z, auth-prod 08:27:39Z, api
08:28:44Z. whatsapp and the legacy frontend were not redeployed (their watch paths did not change).

The promotion carried four other merges besides this one: #463, #464, #349 and #443.

**Probes after the push** (the main architect):

- api health 200 on both api domains; auth `/health` 200; `/api/auth/jwks` 200 with a key.
- `GET /api/auth/ok`: an empty 404. It answered 200 before the push, so production was serving the
  new version.
- `/api/v1/chat/completions`: `GET` 200; `POST` with no key 401.

**Production smoke** (the main architect, a throwaway account deleted afterwards), through the
`/v2/users` layer: register, login, `users/me`, refresh and `users/me` again, all 200; the admin
statistics route 403 as a non-admin; delete 200; then login 401 and the old token 401.

**The security architect's independent probes** (08:30 UTC, against production's auth service):
`/health` 200; `/api/auth/jwks` 200; `/api/auth/get-session` 200; an empty 404 with no `Location`
for `/ok`, `/error`, `/callback/google`, `/sign-in/social` and `/list-sessions`.

**The owner's run on production, in the owner's words** (in chat to the security architect,
about 08:42 UTC): **"test web and app in production, pass"**. The owner did not itemise which
flows of the web app and of the mobile app were exercised, so the table below records the two
as passed on the owner's statement and does not claim each listed step.

### The checks in `RELEASE.md`, item by item

| Check (`RELEASE.md`, "The better-auth upgrade release (#467)", step 2) | Staging | Production |
|---|---|---|
| The released mobile app signs in, refreshes and resets a password | **Not run as such.** Its path, the `/v2/users` layer, was run by the main architect: login and refresh 200. No password reset | **Passed, on the owner's statement** ("test web and app in production, pass"; steps not itemised). Its path, the `/v2/users` layer, was also run by the main architect: login and refresh 200 |
| The web app signs in, signs up, resets a password, signs out and deletes an account | **Not recorded.** The owner reports "staging check works", not itemised | **Passed, on the owner's statement** (the same words; steps not itemised) |
| JWKS answers 200 with a key, and a signed-in request to `backend` is served | **Done** (security architect; main architect: `users/me` 200) | **Done** (main architect and security architect; `users/me` 200) |
| An API-key request to `/v1/chat/completions` is verified | **Not run** | **Not run** with a key. Without one: `POST` 401 |
| An MCP request to `/v2/mcp-complete` is verified | **Not run** | **Not run** |
| An admin request is authorized | **Not run** as an admin. As a non-admin: 403 | **Not run** as an admin. As a non-admin: 403 |
| A refused route answers an empty 404 (`GET /ok`) | **Done** (security architect) | **Done** (main architect and security architect) |

**Still open after production's release (2026-12-08):**

- Which steps of the web app and the mobile app the owner's production run covered: a password
  reset by either path is not confirmed by anyone.
- A keyed `/v1/chat/completions` request, and an MCP request to `/v2/mcp-complete`. Both verify a
  service key at apps/auth on every request, so the first real request from each client is the
  check.
- An admin request as an admin.
- The 15-minute Sentry watch after the promotion was not kept by anyone.

Acceptance items 6 and 7 are met for the rows marked done, and stay open for the rows above until
a run is recorded here.
