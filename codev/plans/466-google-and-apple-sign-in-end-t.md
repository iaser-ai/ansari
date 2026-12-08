# Plan: Google and Apple sign-in, end to end

**Specification**: [codev/specs/466-google-and-apple-sign-in-end-t.md](../specs/466-google-and-apple-sign-in-end-t.md) (approved by the owner at `c6e55058`; recorded as `cff4d9b8`; Current State corrected after approval at `47e644c8`, see below)

## Executive Summary

The spec's Approach 1, chosen by the owner: every platform obtains a provider ID token on the device and posts it to better-auth's existing `POST /sign-in/social` in ID-token mode. The verifier is Ansari's own, and the session is better-auth's. Disconnecting Apple at deletion (S10) is a separate step on apps/auth's account router.

The phases follow the architect's order, so that each kind of risk lands, and can be reviewed and reverted, on its own:

1. the account router's exact spelling (an adjacent fix, its own commit);
2. the server's provider configuration and verifier, while the route is still refused;
3. opening the route, with its shape, spelling and limit rules;
4. S10, revocation;
5. the shared client and web sign-in;
6. native iOS and Android sign-in;
7. deletion with Apple in the app (web and iOS), which needs phases 4–6;
8. docs, the runbook and the release steps.

Splitting sign-in (phases 5–6, which need only phase 3) from deletion (phase 7, which needs phase 4) keeps the two chains separate: a delay in S10 never holds sign-in. The device checks and the owner's checks run against staging after phase 8 and are recorded in the review.

All phases are commits inside one PR. Two stop rules gate phases: Apple's documentation before phase 4, and a native build check before phase 6. A difference goes to the architect before that phase starts.

**Correction found while planning.** The approved Current State said `/sign-in/social` falls under the router's default of 100 per minute per IP. At 1.7.29 a built-in special rule covers every path starting with `/sign-in`: 3 requests per 10 seconds per IP (`dist/api/rate-limiter/index.mjs:305-311`). S6's design is unchanged, because a `customRules` entry is applied after the special rules and replaces them (`:262-278`). The spec was corrected in `47e644c8` and the architect told.

### Where the better-auth facts were read

Every citation below is into the published better-auth 1.7.29 packages, the installed version (`packages/auth/package.json`, `apps/auth/package.json`), unpacked from the registry tarballs, and into `better-call` 1.4.6. Paths are relative to each package's `dist/`. Each phase lists the facts it relies on. The phase's first test pins each fact that could change silently, so a future bump fails by name.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Account router answers exact spellings only"},
    {"id": "phase_2", "title": "Provider configuration and Ansari's ID-token verifier"},
    {"id": "phase_3", "title": "Open POST /sign-in/social with its shape, spelling and limit rules"},
    {"id": "phase_4", "title": "Disconnect Apple at account deletion (S10, server)"},
    {"id": "phase_5", "title": "Shared client and web sign-in"},
    {"id": "phase_6", "title": "Native iOS and Android sign-in"},
    {"id": "phase_7", "title": "Deletion with Apple on web and iOS"},
    {"id": "phase_8", "title": "Docs, operator runbook and release steps"}
  ]
}
```

## What needs the owner, asked for in one go and early

These steps cannot be done by the builder: they need the owner's accounts, devices or eyes. The builder sends this list to the architect as soon as the plan is approved, so the owner can be asked for all of them at once and they can be gathered while phases 1–4 are built.

| # | Needed from the owner | Needed by | Why |
|---|---|---|---|
| O1 | Google Cloud: consent screen (`openid email profile`); one Web client with every web origin; one iOS client for `chat.ansari.app`; one Android client per signing key (EAS development key, upload key, Play App Signing key). The client ids only, per environment | Phase 6 build check (iOS client id for the URL scheme); staging check | The builder never sees credentials. Client ids are public identifiers, but the owner creates them |
| O2 | Apple Developer: the Sign in with Apple capability on the App ID; a Services ID for web with its domains and return URLs; the reset email's sending domain registered with Apple's private relay | Phase 5 web check; phase 6 build | The capability and Services ID exist only in the owner's account |
| O3 | Apple: a key with Sign in with Apple enabled, its Key ID, the Team ID, set as `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` on staging's apps/auth (and later on production) | Staging check of S10 | The `.p8` never passes through the builder |
| O4 | Staging values: the five server variables on staging's apps/auth, the four `EXPO_PUBLIC_*` on the staging web build and the EAS preview environment | Staging checks | Values never enter the repository |
| O5 | An EAS development build for iOS and Android of this branch (or permission to trigger `eas-build.yml` for it) | Phase 6 build check (stop rule) | iOS needs macOS and the owner's Apple credentials; this machine is Linux |
| O6 | Real devices: an iPhone and an Android phone with the staging build; a Play internal-track install | Device checks | The native modules run only on devices |
| O7 | The azp record: the first real Google sign-in on web, iPhone and Android on staging, after which the builder copies the three role lines from staging's log into the review | Before the `azp` rule is depended on in production | The owner's condition with the Q8 ruling |
| O8 | Acceptance of Google's rendered web button from screenshots (light and dark, desktop and mobile) | Before the web release | The owner's condition with the D2 ruling |
| O9 | The iPhone release check: delete an Apple-made test account and confirm that Ansari is gone from the Apple ID's Sign in with Apple list | Before the iOS release | S10's release check |
| O10 | Reading Guideline 4.8 on the live page before the iOS submission | Before the iOS submission | The spec could check it only from a summary |

## Credit for the pieces carried over from PR #406

Two commits carry code carried over from PR #406, and each ends with one `Co-authored-by:` trailer for the contributor. The trailer takes the name from the PR author's GitHub profile and the address from the author field of their commits on #406. Both are looked up at commit time (`gh pr view 406 --json author`; `git log` on the PR's head). They are never written into the spec, this plan, the thread file or the PR body.

- The **phase 5** commit, which carries the nonce helper and its test (`apps/frontend/lib/auth/crypto.ts`, `crypto.test.ts`).
- The **phase 6** commit, which carries the iPhone Apple adapter (`apps/frontend/lib/auth/providers/apple.ios.ts`).

No other commit has a co-author line, and nothing carries AI attribution.

**Merging.** The PR must be merged in a way that keeps both trailers. A merge commit or a rebase merge keeps them as they are. A squash merge drops them unless the squash message carries the trailer, so the PR body says so for whoever merges. Nothing in this work comments on, pushes to or closes PR #406, and no text says it closes #406.

## Phase Breakdown

### Phase 1: Account router answers exact spellings only

**Dependencies**: None

#### Objective

`/api/account/*` answers only the exact spellings its routes declare. This is the adjacent fix S10 named, in its own commit so it can be read and reverted alone. Measured on Express 5: `GET /api/account/ME`, `/API/ACCOUNT/me` and `/api/account/me/` each answer 200 today, because routers match without case and accept a trailing slash by default.

#### Files to Create / Modify

- `apps/auth/src/routes/account.ts`: one mechanism, an exact-path guard ahead of the router. It answers 404 with an empty body for any path under `/api/account` (matched case-insensitively, as Express mounts it) whose raw path, without the query, is not one of the declared spellings: `/api/account`, `/api/account/me`, `/api/account/revoke-sessions`; `/api/account/apple/revoke` joins in phase 4. No `Router` options: the mount in `app.ts` matches without case whatever the router's own options, so the guard alone carries the rule.
- `apps/auth/src/app.ts`: only if the guard sits at the mount.
- `apps/auth/tests/account.test.ts`: a new `describe` block.

#### Deliverables

- [ ] The exact-spelling guard and its test, one commit, named in the PR body as an adjacent fix.

#### Acceptance Criteria

- [ ] `GET /api/account/ME`, `GET /API/ACCOUNT/me` and `GET /api/account/me/` answer 404 with an empty body, with and without a valid JWT, and consume no budget.
- [ ] `GET /api/account/me`, `POST /api/account/revoke-sessions` and `DELETE /api/account` answer as before.
- [ ] apps/api's two calls still work against the real service: `getAuthAccount` and `deleteAuthUser` (`apps/api/lib/auth-service/client.ts:96,130`), so the released app's `/v2/users` path is unchanged.
- [ ] The full apps/auth and apps/api suites pass unchanged.

#### Test Plan

- In `apps/auth/tests/account.test.ts`, against `startService()` (`apps/auth/tests/helpers/service.ts`, a real HTTP listener on pglite). Each variant answers 404, and in the same test the exact spelling answers 200, so the assertion is not vacuous. The variants answered 200 on the parent commit (measured while writing the spec).
- apps/api's suites for the layer and the account client run unchanged: `apps/api/tests/auth/layer.test.ts` and `apps/api/tests/auth/auth-service-client.test.ts`. A new case in `apps/auth/tests/account.test.ts` calls `getAuthAccount` and `deleteAuthUser` against the running service.

### Phase 2: Provider configuration and Ansari's ID-token verifier

**Dependencies**: Phase 1 (ordering only)

#### Objective

Configure Google and Apple in `createAuth()` with Ansari's own verifier, profile mapping and account rules. `/sign-in/social` stays refused over HTTP in this phase, so nothing is reachable from outside. Every server rule that does not depend on the HTTP edge is proven in-process.

#### better-auth facts this phase relies on (1.7.29)

- `verifyProviderIdToken` calls `options.verifyIdToken(token, nonce, ctx)` when the provider sets it, instead of the built-in check (`@better-auth/core oauth2/verify-id-token.mjs:85-95`, override at `:89`).
- `getUserInfo` calls `options.getUserInfo(token)` when set (`core social-providers/google.mjs:118-119`, `apple.mjs:61-62`). Neither provider has `getUserInfoFromIdToken`, so the route always calls `getUserInfo` (`better-auth api/routes/sign-in.mjs:171`), with `token.user` carrying the request's `idToken.user` (`:166-170`).
- An APIError thrown from `getUserInfo` is not caught by the route (`sign-in.mjs:171`). The dispatcher answers with that error's own status (`api/dispatch.mjs:252-259`). An after hook that replaced an error would keep the handler's original status (`dispatch.mjs:264-267` with `better-call to-response.mjs`, `status: init?.status ?? data.statusCode`), so no error is mapped in an after hook.
- Apple's built-in audience is `audience`, else `appBundleIdentifier`, else `clientId` (`apple.mjs:50`). It does not matter once the verifier is replaced, but the provider's `audience` is still set to the same list, so no fallback path ever differs.
- `accountLinking.disableImplicitLinking: true` refuses an email match that has no account row for `(provider, sub)`, before any write (`oauth2/link-account.mjs:169-177`). It is skipped only for `opts.selectedUser`, which the ID-token branch never passes (`sign-in.mjs:183-200`). The route answers `APIError.from("UNAUTHORIZED", { message: "account not linked", code: "OAUTH_LINK_ERROR" })` (`sign-in.mjs:210-213`; `core error/index.mjs:19-30` gives the body `{message, code}`).
- The new account row is written with `idToken` and the body's tokens (`link-account.mjs:305-314`, created through `internalAdapter.createAccount` → `createWithHooks` in `db/internal-adapter.mjs:218-219`, so `databaseHooks.account.create.before` runs). On a returning sign-in nothing is written when `account.updateAccountOnSignIn` is `false` (`link-account.mjs:244-262`).
- The user is created from `getUserInfo`'s `user`: `name`, `image`, the additional fields that pass `parseAdditionalUserInputFromProviderProfile` (`db/schema.mjs:120-131`; Ansari's `first_name`/`last_name` are input fields, `packages/auth/src/index.ts:333-335`), the lower-cased email and `emailVerified` (`link-account.mjs:303-323`). `databaseHooks.user.create.before` runs (`internal-adapter.mjs:188-216`).
- A returning sign-in may set a local `email_verified` from false to true when the provider vouches and the emails are equal (`link-account.mjs:224`, `:282`). That is accepted (spec fact table).
- 403 `EMAIL_NOT_VERIFIED` needs the provider's own `requireEmailVerification` (`link-account.mjs:363-368`). It stays unset, and a configuration test pins that.

#### Files to Create / Modify

- `packages/auth/src/env.ts`: `GOOGLE_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID`, `APPLE_CLIENT_ID`, `APPLE_APP_BUNDLE_IDENTIFIER`, all optional strings; lists trimmed, de-duplicated, blanks dropped.
- `packages/auth/src/social/config.ts` (new): resolves the env into the provider configuration (Google audiences web, then iOS, then Android; Apple audiences bundle ids, then Services ID), or `null` plus one boot warning naming the missing variable for a half-configured provider.
- `packages/auth/src/social/verify.ts` (new): the S3 verifier on `jose` (`jwtVerify` with an explicit `algorithms: ['RS256']`, issuer, audience list, `requiredClaims: ['iss','sub','aud','exp','iat']`, `maxTokenAge: '1h'`, `clockTolerance: 30`). It also checks the nonce (Apple: exact or SHA-256 hex) and Google's `azp`, which must be present and in the configured list.
- `packages/auth/src/social/jwks-cache.ts` (new): the S6 key cache. Per provider: one fetch per 30 s (succeeded or failed), with concurrent callers sharing one in-flight fetch; a fetch when empty, on an unknown `kid`, or when the set is more than 1 h old; only a 200 with a valid JWK set counts; a 1 h maximum age, plus 1 h on failed refresh; then refuse. Redirects are refused. Fetch and clock are injected for tests. Per process, in memory.
- `packages/auth/src/social/profile.ts` (new): the `getUserInfo` override for both providers. In order:
  1. refuse with the `OAUTH_LINK_ERROR` error built from the same `APIError` copy the route uses when the email is reserved (`isReservedAddress`, `packages/auth/src/reserved.ts`);
  2. refuse with 401 when `email_verified` is not true, or there is no email;
  3. map Google's `given_name` and `family_name`, or Apple's `token.user.name.firstName` and `lastName`, trimmed, never split;
  4. set `image` to null;
  5. set `name` to the two names joined, or `User`;
  6. lower-case the email.
- `packages/auth/src/social/role-log.ts` (new): the section 6 role line: `X-Ansari-Client`, plus the role of `aud` and of `azp` (`web` / `ios` / `android` / `not ours` / `absent`). Nothing else. It is logged only for Google sign-ins and is kept after the O7 record. It is the only signal if a platform starts omitting `azp`, which the strict rule would then refuse, and it carries no personal data. `arch.md` says so; removing it would be a separate decision.
- `packages/auth/src/index.ts`:
  - `socialProviders` from `social/config.ts`, each with `verifyIdToken`, `getUserInfo` and `disableImplicitSignUp` left default;
  - `account: { accountLinking: { disableImplicitLinking: true }, updateAccountOnSignIn: false }`;
  - `databaseHooks.account.create.before`, which nulls `accessToken`, `refreshToken`, `idToken`, both expiry columns and `scope`;
  - the comment above `UNUSED_AUTH_PATHS` corrected (only `/sign-in/social` opens, in phase 3);
  - the `registeredVia` attribution unchanged.
- `packages/auth/package.json`: `jose` as a direct dependency, `^6.2.9`, the repo's convention for `jose` (`apps/api/package.json:36`, `apps/auth/package.json:28`). Only the better-auth family is exact-pinned, and a caret keeps one `jose` copy in the lockfile. `pnpm-lock.yaml` updated.
- `turbo.json` `globalEnv`: the five names. `apps/auth/.env.example`. `docs/self-hosting.md`. `apps/auth/tests/env-templates.test.ts`.
- Tests (new): `packages/auth/tests/social/verify.test.ts`, `jwks-cache.test.ts`, `profile.test.ts`, `config.test.ts`; `packages/auth/tests/social/sign-in.integration.test.ts` (in-process `auth.api.signInSocial` on pglite).
- `packages/auth/tests/config/options.test.ts`: configuration pins.

#### Deliverables

- [ ] Provider config, verifier, key cache, profile mapping, account rules, role line.
- [ ] Tests for each.

#### Acceptance Criteria

- [ ] **Verifier**, with real RS256 tokens signed by test keys and the key endpoint stubbed through the injected fetch:
  - accepted: Google tokens for the web, iOS and Android audiences; Apple tokens for the bundle id and the Services ID;
  - 401 and no row written: a foreign `aud`; `azp` outside the list; no `azp`; a wrong issuer; expired; older than 1 h; `alg` other than RS256 (HS256 and `none` included); a bad signature; not a JWT; a nonce mismatch;
  - accepted: Apple's SHA-256-hex nonce.
- [ ] **Key cache (S6):**
  - a burst of 100 concurrent tokens naming an unknown `kid` causes one outbound fetch; a failed fetch is not retried inside 30 s;
  - a new key is fetched once and then accepted; a removed key stops being accepted once the cached set is 1 h old;
  - with the endpoint down, a cached set works until it is 2 h old and is refused after;
  - a malformed 200 does not renew the age; a redirect is refused;
  - an unreachable endpoint with no usable key gives 401.
- [ ] **New person:** one user row (lower-cased email, names, `registered_via` from `X-Ansari-Client`, `image` null), one account row with every token column null, one session. No name gives `first_name`/`last_name` null and `name` = `User`.
- [ ] **Returning person:** the same user id; the user row's email and names and the account row are byte-for-byte unchanged, also when the provider's email changed (S4, S5).
- [ ] **Never joined at sign-in:** a copied account (`email_verified` true) and a post-cutover account (false), a provider-only account (the other provider, same email) and a guest account each get 401 `OAUTH_LINK_ERROR` with no row changed. A reserved address gets the identical error from the profile step and reaches no account lookup (asserted with a spy on `internalAdapter.findUserByEmail`). A banned user gets 403 `BANNED_USER` and no session.
- [ ] **Unvouched email** (`email_verified` false) and **no email**: 401, no row.
- [ ] **Two concurrent first sign-ins** with one identity: one user and one account row. The loser's actual status is pinned, and the same request sent again signs in.
- [ ] **A provider-only account can set a password** through the reset flow, then sign in with it, and its provider sign-in still reaches the same account.
- [ ] **Configuration pins** (`options.test.ts`):
  - audiences equal the env-derived lists exactly, web first, with no blanks and no duplicates;
  - `disableImplicitLinking: true`, `updateAccountOnSignIn: false`, no `requireEmailVerification` on either provider;
  - with no ids set, no provider is registered and every existing suite is unchanged;
  - a half-configured provider is not registered, and one warning names only the variable.
- [ ] **The role line** holds exactly the three fields, and a serialized line never contains the token, nonce, `sub`, email, a name or a client id value.
- [ ] Still refused over HTTP: `routes.test.ts` and `blocked-paths.test.ts` unchanged and green.

#### Test Plan

- **Unit:** `verify.test.ts`, `jwks-cache.test.ts` (fake clock, counting fetch), `profile.test.ts`, `config.test.ts`.
- **Integration:** `sign-in.integration.test.ts` calls `auth.api.signInSocial` in process. A refused path still answers an in-process call (`routes.test.ts` already pins this for 1.7.29; `api/to-auth-endpoints.mjs` bypasses the router). The database is a real pglite through `packages/auth/tests/helpers/auth-db.ts`. Test keys are generated in the test; nothing touches the network.
- **Fact pins:** one test per fact above that could change silently. For example, an extra field in `idToken.user` reaches `getUserInfo`'s `token.user`, and a returning sign-in with `updateAccountOnSignIn: false` writes no account update.

### Phase 3: Open POST /sign-in/social with its shape, spelling and limit rules

**Dependencies**: Phase 2

#### Objective

Move `/sign-in/social` from refused to used, and put S1's one-spelling rule, S2's allow-list, S6's two per-IP limits and S7's log rules in front of it. After this phase the server half is complete and reachable.

#### better-auth facts this phase relies on (1.7.29)

- `disabledPaths` matches the exact normalized path only (`api/index.mjs:169-171`), so the one-spelling rule lives in apps/auth's middleware.
- Before hooks run before better-call validates the body (`api/dispatch.mjs:231` versus `better-call endpoint.mjs:14`). `hooks.before` therefore sees the router-parsed body with every key, which the S2 allow-list needs. Zod would strip unknown keys after.
- The body schema admits `idToken.{token, nonce, accessToken, refreshToken, expiresAt, user}` (`sign-in.mjs:61-90`); S2 refuses all but `token`, `nonce` and `user.name.{firstName,lastName}`.
- better-call 1.4.6 admits a JSON media type only when it equals an allowed one, and admits an empty body with no `Content-Type` (pinned by `apps/auth/tests/request-shapes.test.ts`). S2's content-type and query checks therefore run in Express before better-auth, on headers and URL only, without reading the body.
- The router limiter keys by the normalized client IP and path (`api/rate-limiter/index.mjs:237-249`). A special rule of 3 per 10 s covers `/sign-in*` (`:305-311`). `customRules` is applied after it (`:262-278`), so a `'/sign-in/social': { window: 60, max: 60 }` entry is the 60-a-minute ceiling.
- The route never reads the query (no query schema at `sign-in.mjs`). Only Ansari's `registeredVia` reads `?src=` (`packages/auth/src/index.ts:129-133`).
- **An error thrown in a before hook never reaches the after hooks.** `runBeforeHooks` rethrows it (`api/dispatch.mjs:105-108`), and dispatch exits before the handler and `runAfterHooks` (`:231`, `:266`). `email-limiter.ts:192-195` relies on the same behaviour. So S6's refusal count cannot be taken only in `after`: each layer that refuses also records the refusal (below).
- better-auth's origin check applies to `/sign-in/social` as to `/sign-in/email`; `apps/auth/tests/public-face.test.ts` pins it for email sign-in.

#### Files to Create / Modify

- `packages/auth/src/index.ts`: `/sign-in/social` moves from `UNUSED_AUTH_PATHS` to `USED_AUTH_PATHS`. `hooks.before` gains the S2 body allow-list for that path, answering 400 with a fixed body.
- `packages/auth/src/limits.ts`:
  - `ROUTER_RULES` widens its type to `Record<string, false | LimitRule>` and adds `'/sign-in/social': SIGN_IN_SOCIAL_PER_IP` (60/min). The comment says why this one per-IP rule is safe: apps/api's layer never calls the path.
  - `SIGN_IN_SOCIAL_REFUSED_PER_IP` (10/min) is added, with its reasoning.
- `apps/auth/src/middleware/social-sign-in.ts` (new), mounted right after `blockedPaths` in `app.ts`, for every request whose `canonicalPath` is `/api/auth/sign-in/social`. In order:
  1. **Refusal limit:** if this IP's refusal count is at 10 in the window, answer 429 with `X-Retry-After`.
  2. **One spelling:** a raw path (query removed) other than the exact string gets the empty 404, and is recorded as a refusal.
  3. **On the exact path:** a `Content-Type` that is not exactly `application/json`, or a query with any parameter but one `src`, gets 400 with a fixed body before better-auth, and is recorded as a refusal.

  "Exactly `application/json`" is stricter than the five existing routes, which admit `application/json; charset=utf-8` and `Application/JSON` (`request-shapes.test.ts:48-51`). The one caller sends the bare type (`apps/frontend/vendor/api-client-react/custom-fetch.ts:345`). The plan states the strictness here and in `arch.md` because a future proxy that adds a charset would trip it.
- `apps/auth/src/limits/social-limiter.ts` (new): `check(ip)` and `record(ip)` on `auth.rate_limit` (`peekWindow` and `consumeWindow`, like `email-limiter.ts`), keyed by `ipBucket` (`apps/auth/src/middleware/client-ip.ts:88`). With no `X-Real-IP`, the key is one shared `no-ip` bucket. Production never gets there, because `requireClientIp` answers 400 first; outside production this matches better-auth's own fallback. Every refusal class is counted where it is raised:
  - the middleware's 404s and 400s, above;
  - S2's body allow-list in `hooks.before`, which calls `record` before it throws;
  - verifier, profile, link, ban and origin refusals, through `after`, on `isAuthError(ctx.context.returned)`.

  A successful sign-in is never counted.
- `apps/auth/src/limits/email-limiter.ts`: `createPerimeterHooks` composes the social limiter's `before` and `after` with the existing ones. `AuthExtensions` takes one of each, and `createServiceAuth` (`app.ts:47-53`) already passes both. `ServiceAuthOptions` gains an injectable `now` for tests.
- `packages/auth/tests/config/routes.test.ts`: eight used, 42 blocked (19 unused); the inventory is also checked on an instance with both providers configured.
- `apps/auth/tests/blocked-paths.test.ts`: `/sign-in/social` leaves the unused-route cases, and a new one-spelling block is added. The `/callback/*` and `/error` cases are unchanged.
- `apps/auth/tests/request-shapes.test.ts`: S2's rows.
- `apps/auth/tests/sentry-request-data.test.ts`: the route's body.
- `apps/auth/tests/social-sign-in.test.ts` (new): the HTTP path end to end, with the key endpoint stubbed.
- `packages/auth/tests/config/rate-limit.test.ts`: the new rules.

#### Deliverables

- [ ] Route opened; one-spelling rule; S2 in two layers; S6 limits; tests.

#### Acceptance Criteria

- [ ] S1:
  - `/sign-in/social` is the only path that moves;
  - the 53-path inventory and its classification hold with providers configured and with none;
  - `/callback/*` (any id) and `/error` still answer the empty 404 in every variant of the matrix;
  - every other refused path is unchanged.
- [ ] One spelling:
  - every variant in the matrix (case, trailing slash, percent-encoding, backslash, doubled slash, dot segments, absolute-form) answers the empty 404, with and without a query string, and reaches neither better-auth nor a verifier (a counting spy on the verifier);
  - the exact path reaches the route, so the matrix is shown not to be vacuous;
  - a method other than `POST` on the exact path gets better-auth's own answer, pinned.
- [ ] S2:
  - each of these answers 400 and reaches no verifier and no outbound request:
    - a form-encoded, text or multipart body; a missing content type; an empty body;
    - `src` twice; any other query parameter; each OAuth field in the query;
    - a missing `idToken`; a non-string token; a nonce shorter than 32 or longer than 128;
    - any extra key at either level, in particular `accessToken`, `refreshToken`, `expiresAt`, `user.email`, `callbackURL`, `requestSignUp`, `scopes`, `additionalData`;
    - a name part over 100 characters;
  - one `?src=` is accepted and sets `registered_via` when the header is absent.
- [ ] S6:
  - refusals of every class count toward the 10: a variant spelling, a bad content type, a bad query, a bad body (S2 in `hooks.before`), a failed verification and an existing email. The 10th is answered, and the 11th request of any kind gets 429 for the rest of the window. Successful sign-ins never count;
  - the 61st request in a minute gets 429;
  - two IPs have separate budgets.
- [ ] Section 1's table: each row's status and code over HTTP. The answer for the copied, post-cutover, provider-only, guest and reserved cases is byte-identical (status, `Content-Type`, body).
- [ ] S7: the Sentry request data for the route carries no token, nonce, email or name.
- [ ] S8, origin: a trusted `Origin` reaches the route, and an untrusted one (`https://evil.example`) gets better-auth's 403, as `public-face.test.ts` pins for email sign-in. That 403 shows section 1's generic provider copy ("Couldn't sign in with {Provider}…").
- [ ] A fact-pin test: a request refused in `hooks.before` never reaches `after` (so the record-before-throw is needed).
- [ ] `/token` mints a `{sub, sid}` JWT for the new session that apps/api accepts on a thread route (apps/api's JWKS verification against the running apps/auth, as the cutover suites do).

#### Test Plan

- **Integration over HTTP:** `startService()` with providers configured from test env. Test keys are served through the injected fetch, so there is no network.
- **Unit:** the middleware's path comparison, on the same table the block list uses.
- **Non-vacuity:** every refusal test also shows the exact, well-formed request reaching the route (a counting spy on the verifier).

### Phase 4: Disconnect Apple at account deletion (S10, server)

**Dependencies**: Phases 1 and 2. **Stop rule first.**

#### Step 0: stop rule (before any code)

Verify against Apple's documentation, and record in the review:

- the token endpoint (`https://appleid.apple.com/auth/token`): parameters for `grant_type=authorization_code`, `client_id`, `client_secret`, `code`; the response fields; whether `redirect_uri` is required for a native or popup code;
- the client secret's required header and claims, and its maximum lifetime;
- the revoke endpoint (`/auth/revoke`): parameters, which token to revoke (refresh or access), `token_type_hint`, the success status;
- the authorization code's lifetime and single use.

If anything differs from S10, the architect is told and this phase waits.

#### Objective

S10's server half:

- the three variables, and the key parsed and self-tested at boot;
- `POST /api/account/apple/revoke`, with its order of checks, one spelling and two budgets;
- `apple_linked` on `GET /api/account/me`;
- the `apple-revoke-failed` alert on its own tally.

#### Files to Create / Modify

- `packages/auth/src/env.ts`: `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` as plain optional strings, with no refinement.
- `apps/auth/src/apple/revocation-config.ts` (new): all three or none, plus Apple sign-in configured. Handles `\n` normalization, PKCS#8 PEM, `crypto.createPrivateKey` as EC P-256, and a sign-and-verify self-test. On any failure: off, with one warning naming the variables at fault.
- `apps/auth/src/apple/client.ts` (new): mints the client secret per request (ES256, `kid`, `iss`, `iat`, `exp` = +5 min, `aud`, `sub`); exchanges the code; verifies Apple's returned ID token with phase 2's Apple verifier (no nonce); revokes. Fetch is injected. Nothing is logged but `{name, code}`.
- `apps/auth/src/routes/account.ts`:
  - `POST /apple/revoke` behind `endpoint()` (JWT, then `ACCOUNT_ENDPOINT`, then live session), plus the second budget. `endpoint()` gains the request as a handler argument; no existing handler's behaviour changes;
  - the body: apps/auth runs no body parser before its routers (`app.ts:88`), so the handler reads the body itself, only after the off, JWT, budget and live-session checks. The read is bounded: `Content-Type` exactly `application/json`, at most 2 KB, a JSON object with exactly `code` (a string of at most 512) and `client` (`ios` or `web`). Malformed JSON, a wrong type, an oversized body or a bad shape each get the same 400 with a fixed body, and nothing outbound happens;
  - the 404-when-off check runs first, before the wrapper;
  - `GET /me` gains `apple_linked`;
  - the phase 1 guard's spelling list gains `/api/account/apple/revoke`.
- `packages/auth/src/limits.ts`: `APPLE_REVOKE_PER_USER` (5 per hour per user), with its reasoning.
- `apps/auth/src/alerts.ts`: the fixed-window `tally` now private inside `createKeyAlerts` (`alerts.ts:253-264`) is extracted as an exported `createFixedWindowTally(windowMs, now)`. `createKeyAlerts` uses it unchanged, and the existing alert tests pass as they are. Then `APPLE_REVOKE_ALERT_MESSAGE`, kind `apple-revoke-failed` with `{stage, appleStatus, windowSeconds}`, on a tally of its own.
- `turbo.json` `globalEnv`, `apps/auth/.env.example`, `docs/self-hosting.md`, `env-templates.test.ts`: the three names.
- Tests (new): `apps/auth/tests/apple-revoke.test.ts`, `apple-revoke-sentry.test.ts`, `apple-revocation-config.test.ts`. In apps/api: a case in `apps/api/tests/auth/auth-service-client.test.ts`.

#### Deliverables

- [ ] Config, client, endpoint, `apple_linked`, alert, tests.

#### Acceptance Criteria

- [ ] 204 only when the exchanged token's `sub` equals the caller's own Apple `account_id`.
- [ ] Another Apple ID: 409 `APPLE_ID_MISMATCH`, no revoke request sent (the stubbed revoke endpoint records zero calls), nothing deleted.
- [ ] No Apple identity on the caller's own account: 400 before any outbound request. The server never reads another account (a spy on the account lookups shows only the caller's `user_id`).
- [ ] Apple unreachable or refusing, at either stage: 502, and one alert whose `extra` is exactly `{kind, stage, appleStatus, windowSeconds}`. The serialized event contains none of the code, the Apple `sub`, the user id, the email, the JWT or the client secret. A second failure in the window sends nothing, while another alert kind (for example an exchange alert) still fires in the same window. The test uses the recording-transport pattern of `apps/auth/tests/service-keys-sentry.test.ts`.
- [ ] No JWT or a dead session: 401. Over budget: 429 (`ACCOUNT_ENDPOINT` and the 5-per-hour rule each shown).
- [ ] Body: malformed JSON, a wrong content type, more than 2 KB, an extra key, a missing key, a `code` over 512 characters and an unknown `client` each get the same 400 with no outbound request. A request refused earlier (off, JWT, budget, session) never reads the body.
- [ ] Variants `/api/account/apple/REVOKE` and `/api/account/apple/revoke/`: empty 404.
- [ ] Configuration:
  - unset: the endpoint is 404, `apple_linked` false, and no warning;
  - one or two set, a malformed key, a key on the wrong curve, a bad team or key id, or Apple sign-in unconfigured: the same, boot succeeds, and exactly one warning naming only the variables (asserted against a captured console, with the PEM's body absent from all output).
- [ ] The client secret's header and claims equal the documented ones (from step 0), and its `exp` is at most 5 minutes ahead. Nothing caches it (two requests mint two secrets).
- [ ] apps/api: `getAuthAccount` accepts a `/me` body with `apple_linked` and returns the same object as before; `/v2/users` responses are unchanged.

#### Test Plan

- **Integration:** `startService()` with Apple's endpoints stubbed through the injected fetch, and a test P-256 key generated in the test.
- **Sentry:** a recording transport.
- **apps/api:** a unit test of `getAuthAccount` with a stubbed `authServiceFetch`.

### Phase 5: Shared client and web sign-in

**Dependencies**: Phase 3

#### Objective

The app-side sign-in contract shared by every platform, and the web's two providers. The nonce helper carried over from #406 lands here, with its co-author trailer. Deletion is not part of this phase (phase 7), so this phase depends only on the server's sign-in half.

#### How each provider reports to the sheet

Not every provider can be driven the same way, so the shared contract is a result that arrives through one function, `submitProviderToken(provider, { token, nonce, user? })`, plus a sheet-level `unavailable(provider)`:

- **Apple (web and iOS) and native Google** are promise-shaped. The sheet's button starts the attempt (busy state on), awaits the module's `ProviderResult` (`token` / `canceled` / `unavailable`), and then submits, shows nothing, or shows the copy.
- **Google on the web** is callback-shaped. GIS draws and owns its button and supplies only a credential callback. A dismissed popup produces no callback, so it is not observable and needs no state: nothing is shown and the sheet is never busy. When the sheet opens, GIS is initialized with the web client id and a fresh nonce, and the button is rendered. When the callback delivers a credential, the sheet turns busy and calls `submitProviderToken('google', { token, nonce })`. After any submission, GIS is re-initialized with a new nonce before the button can be used again, so no nonce is reused. A callback that arrives after the sheet unmounted is ignored. The observable failures are: the script failing to load, or GIS failing to initialize (`unavailable`, with the copy shown in place of the button), and every server answer (section 1's copy). An in-app browser where Google refuses shows Google's own message inside its popup; the app sees nothing, which the spec lists as accepted.

#### Files to Create / Modify

- `apps/frontend/lib/auth/crypto.ts` and `crypto.test.ts`: carried over from #406 with section 7's changes.
  - `generateNonce()`: 32 bytes, hex; Web Crypto on web.
  - `sha256Hex`.
  - Both return a typed `unavailable` result rather than throw.
  - The native implementation comes in phase 6, as `crypto.native.ts`. Until then the native platforms have none, so a native attempt ends `unavailable`.
- `apps/frontend/lib/auth/providers/types.ts` (new): `ProviderResult = { kind: 'token'; token; nonce; user? } | { kind: 'canceled' } | { kind: 'unavailable' }`.
- `apps/frontend/lib/auth/providers/google.web.tsx` (new): the GIS button component and its loader, as above. It never calls `prompt()`.
- `apps/frontend/lib/auth/providers/apple.web.ts` (new):
  - Apple JS in popup mode with the Services ID;
  - the script loads when the sheet opens;
  - the only cancel signal is the `popup_closed_by_user` error value, never matched text;
  - on a plain-http origin the provider is not offered.
- `apps/frontend/lib/auth/providers/google.ts`, `apple.ts` (new): the default (native) placeholders, returning `unavailable` until phase 6.
- `apps/frontend/lib/auth/api.ts`: `signInWithProvider(provider, { token, nonce, user? })` builds exactly S9's key set, with the nonce required in its type. Copy comes from status and `code` only (section 1's table).
- `apps/frontend/lib/auth/context.tsx`: `submitProviderToken` posts, then calls `startSession(auth, false)`. It never calls `/get-session`.
- `apps/frontend/components/AuthSheet.tsx`:
  - the button table for web (the iOS and Android cells are wired, inert until phase 6);
  - the busy state;
  - the late-result rule;
  - no divider without buttons;
  - Google's rendered button in place of the custom one on web.
- `apps/frontend/.env.local.example`: the four `EXPO_PUBLIC_*` names (`turbo.json` already covers `EXPO_PUBLIC_*`, line 178).
- `apps/frontend/Dockerfile.web`: four `ARG`s.
- `apps/frontend/scripts/check-web-env.test.mjs` (existing): a new case pins that the required set (`check-web-env.mjs:29`) and the production pairing rule are unchanged, since the provider ids are optional.
- `apps/auth/tests/frontend-client.test.ts`: `signInWithProvider` against a real apps/auth, for each answer in section 1.
- `apps/frontend/tests/no-test-switch.test.ts` (new): a scan of `apps/frontend` source outside tests for a mock or test switch (`MOCK_AUTH`, and environment branches in `lib/auth` and `components` that return made-up sessions). It is negative-tested on a planted line and a near miss, and reports hit counts.
- `apps/frontend/tests/bundle-providers.test.ts` (new), run on `expo export` output for `web` and `ios`:
  - the web bundle names no native module (`react-native-nitro-google-signin`, `expo-apple-authentication`);
  - the native bundle names no provider script URL (`accounts.google.com/gsi/client`, `appleid.cdn-apple.com`).

  Each check is negative-tested on a planted string. `expo export` builds JavaScript only, so it runs on Linux.
- **Apple's web requirements (the spec's obligation):** before anything goes into `arch.md`, the plan checks Apple's documentation for what Sign in with Apple JS needs if a CSP or COOP is added later (script and connect origins, popup behaviour under `Cross-Origin-Opener-Policy`). The result is recorded in the review and carried to `arch.md` in phase 8. Anything that cannot be confirmed is written there as unconfirmed.

#### Deliverables

- [ ] Shared client, web providers, sheet, tests. The commit carries the #406 trailer.

#### Acceptance Criteria

- [ ] Provider modules:
  - every failure before a token returns `unavailable`, and a cancel returns `canceled`;
  - an error whose text contains "cancel" is `unavailable`;
  - the payload key set is exact (S9).
- [ ] Web Google:
  - a credential callback submits with that attempt's nonce, and the next attempt uses a new nonce;
  - a callback after unmount is ignored;
  - a script load failure shows the `unavailable` copy;
  - `prompt` is never called (a spy on the GIS stub).
- [ ] A social sign-in sends exactly `POST /sign-in/social` then `GET /token` (a recorded fetch), and no request names `/get-session`.
- [ ] `lib/auth/api.ts` against a real apps/auth: each answer in section 1 shows its fixed copy, and the server's message is never shown.
- [ ] `AuthSheet`:
  - web buttons per configuration;
  - Apple absent on plain http;
  - busy state;
  - the copy for each failure;
  - closes on success;
  - a late result after the sheet closed is dropped unless it is a session.
- [ ] The nonce helper: section 7's tests (no `Math.random`; no generator gives `unavailable`; a known SHA-256 vector).
- [ ] The test-switch scan finds none, and fails on a planted one.
- [ ] The bundle checks pass both ways, and the provider scripts are not requested until the sheet opens (a jsdom test on script insertion).
- [ ] The web bundle's size before and after is recorded in the review.

#### Test Plan

- **vitest (jsdom)** for modules and components, with native and provider SDKs replaced by `vi.mock` at the module boundary only.
- **`frontend-client.test.ts`** against a real apps/auth.
- **Manual on staging (with O2, O4):** desktop Chrome, Safari, Firefox; mobile Safari and Chrome; screenshots of Google's button for O8.

### Phase 6: Native iOS and Android sign-in

**Dependencies**: Phase 5. **Stop rule first.**

#### Step 0: stop rule (before any code that depends on it)

Add `react-native-nitro-google-signin` (current at this point; 2.3.1 when the spec was written) and `react-native-nitro-modules` to a throwaway branch with the config change below. Then:

- `expo prebuild`;
- build an Android debug APK locally if the Android SDK is present;
- for iOS, and for Android if not, an EAS development build (O5).

Record the versions and the result in the review. If either does not build on Expo SDK 58 / React Native 0.88.1, the architect is told, and this phase waits.

#### Objective

Native Google on iOS and Android, native Apple sign-in on iOS (the adapter carried over from #406, with its co-author trailer), the native nonce, the app config with the iOS URL scheme, and sign-out clearing.

#### Files to Create / Modify

- `apps/frontend/app.config.ts` (new) **beside the kept `app.json`**. Expo passes `app.json`'s contents to `app.config.ts` as `config`; the function returns `{ ...config, ... }` with additions only:
  - the Google plugin, with `iosUrlScheme` = the reversed iOS client id from the trimmed `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` (omitted when blank);
  - `expo-apple-authentication` and `ios.usesAppleSignIn` when `EXPO_PUBLIC_APPLE_SIGN_IN` is `true`;
  - a thrown error when the Google iOS client id is set and `EXPO_PUBLIC_APPLE_SIGN_IN` is not `true`.

  `app.json` stays the source of every existing value, so `lib/page-metadata.test.ts` (which reads `app.json`), `README.md` and `PERFORMANCE.md` stay right. The diff is additions only.
- `apps/frontend/package.json`, `pnpm-lock.yaml`: `expo-crypto`, `expo-apple-authentication`, `react-native-nitro-google-signin`, `react-native-nitro-modules`, at the versions confirmed in step 0.
- `apps/frontend/lib/auth/crypto.native.ts` (new): `expo-crypto`, lazily required; `unavailable` when absent.
- `apps/frontend/lib/auth/providers/google.native.ts`: configured before every attempt (web id, iOS id, fresh nonce). Then:
  - the cascade: `signIn()`, then `createAccount()`, then `presentExplicitSignIn()`;
  - a token is used only if its `nonce` claim is this attempt's;
  - Play Services are checked first on Android;
  - a cancel is the library's cancelled response or its `SIGN_IN_CANCELLED` code;
  - the module is loaded lazily.
- `apps/frontend/lib/auth/providers/apple.ios.ts`: carried over from #406's `nativeApple.ts` with section 7's changes (no test switch; three results; never throws; cancel by code; names trimmed, blank or over-100 parts dropped). Lazily loaded.
- `apps/frontend/lib/auth/context.tsx`: sign-out calls the Google module's sign-out, never on a 401-ended session, and never throwing.
- `apps/frontend/components/AuthSheet.tsx`: the iOS and Android cells of the button table go live. On iOS, Google never renders without Apple.
- Tests:
  - `apps/frontend/app.config.test.ts`: the resolved config (Expo's config resolution over `app.json` plus `app.config.ts`) equals `app.json` in every existing field, and differs only by the additions; the scheme is present exactly when the trimmed id is; the 4.8 rule throws;
  - `providers/*.native.test.ts`, `apple.ios.test.ts`;
  - a Google library contract test that loads the installed package's JavaScript with only the native boundary stubbed, pinning the literals and methods used.

#### Deliverables

- [ ] Native modules, config, providers, sign-out clearing, tests. The commit that adds `apple.ios.ts` carries the #406 trailer.

#### Acceptance Criteria

- [ ] The resolved config equals `app.json` in every existing field (`ansarichat` scheme, slug, EAS project id, updates URL, bundle id, package, `runtimeVersion.policy: fingerprint`) and adds only the plugin entries and `usesAppleSignIn`.
- [ ] The trimmed-id rule: a blank or padded iOS client id never reaches the iOS sheet, and the scheme is absent from the config.
- [ ] The Google cascade on iOS with a stale restored token moves on and never sends the stale token.
- [ ] Every native failure before a token is `unavailable`; a lazy import failure (an older binary) is `unavailable` and does not crash.
- [ ] On every native platform file, an error whose text contains "cancel" is `unavailable`, not `canceled`.
- [ ] On iOS, Google renders only with Apple, and the config rule throws as specified.
- [ ] Sign-out clears Google's remembered account; a 401-ended session does not call it.
- [ ] The Apple adapter's tests (section 7) pass.
- [ ] A dev build signs in on a real iPhone (Apple, Google) and Android (Google), against staging (O5, O6). Recorded in the review.

#### Test Plan

- **vitest** with the native modules mocked at the boundary.
- **The contract test** on the installed Google library.
- **Device checks** with the owner (O5, O6) per the spec's list.

### Phase 7: Deletion with Apple on web and iOS

**Dependencies**: Phases 4, 5 and 6

#### Objective

Section 5's deletion flow in the app. When the delete screen opens, it reads `apple_linked`. On web and iOS it asks Apple for a fresh code, calls the revoke endpoint, then the unchanged delete. Every failure rule applies. Google's remembered account is cleared on deletion.

#### Files to Create / Modify

- `apps/frontend/lib/auth/api.ts`: `getAppleLinked(jwt)` (`GET {auth}/api/account/me`); `revokeApple(jwt, code, client)`.
- `apps/frontend/lib/auth/apple-code.web.ts`, `apple-code.ios.ts` (new): a fresh authorization code. On web, the Apple JS popup; on iOS, `signInAsync` with no scopes. Each returns `{ code } | canceled | unavailable`. On Android and plain http the result is "not offered".
- `apps/frontend/lib/auth/delete-with-apple.ts` (new): the orchestrator. It wraps the unchanged `deleteAccountRequest()` (`lib/auth/delete-account.ts`).
- `apps/frontend/app/delete-account.tsx`, `components/DeleteAccountScreen*`: the screen states (asking Apple; mismatch with retry or delete-without-disconnect; the same choice when Apple's sheet is `unavailable`).
- `apps/frontend/lib/auth/context.tsx`: deletion clears Google's remembered account.
- Tests: `delete-with-apple.test.ts`, `DeleteAccountScreen.test.tsx` (extended).

#### Deliverables

- [ ] The orchestrator, the platform code helpers, the screen states, tests.

#### Acceptance Criteria

- [ ] Each rule in section 5:
  - cancel deletes nothing;
  - 204, then delete;
  - 409 deletes nothing and offers retry or delete without disconnecting;
  - 502, another 5xx or no answer deletes anyway;
  - 404 deletes as today;
  - an `unavailable` Apple sheet offers the 409 choices;
  - revoked, then a failed delete, leaves a signed-in, working account;
  - `apple_linked` false, or the read failing, deletes as today;
  - Android and plain http delete without revocation.
- [ ] `apps/api`'s delete request is byte-identical to today's (a recorded fetch).
- [ ] Copy comes from status and code only.
- [ ] The iPhone release check (O9) on a staging build: Ansari is gone from the Apple ID's Sign in with Apple list. Recorded in the review.

#### Test Plan

- **vitest** with the network and the Apple modules mocked at the boundary.
- **The O9 device check.**

### Phase 8: Docs, operator runbook and release steps

**Dependencies**: Phases 1–7

#### Objective

The written record: architecture, self-hosting, the operator runbook, and the per-environment release steps with the owner's two conditions and the iPhone check.

#### Files to Create / Modify

- `codev/resources/arch.md`, Authentication & Authorization:
  - the one social route and its classification;
  - the verifier and the key cache;
  - never joined at sign-in;
  - S5;
  - S10's endpoint and `apple_linked`;
  - the account router's exact spelling;
  - the exact `application/json` rule on `/sign-in/social`, and why;
  - Apple JS's requirements for a future CSP or COOP, from phase 5's check, marked as unconfirmed where they are;
  - the role line, and why it stays;
  - the `/sign-in` special rate rule.
- `codev/resources/arch-critical.md`: S1/S4/S5 as an invariant, only if it displaces a weaker fact (via the `update-arch-docs` rules).
- `docs/self-hosting.md`: the eight server variables and the four client variables, all optional, and what each turns on.
- `docs/social-sign-in-runbook.md` (new): section 6's steps with no values:
  - Google Cloud clients;
  - Apple capability, Services ID and private relay;
  - the Apple key;
  - per-environment variables;
  - the release order.
- `RELEASE.md`: a "Social sign-in release (#466)" section with:
  - the order (apps/auth, then web, then store builds);
  - the azp record (O7) and the stop rule if a platform omits `azp`;
  - the owner's acceptance of the web button (O8);
  - the iPhone deletion check (O9);
  - reading 4.8 (O10);
  - a note that the new native modules change the `fingerprint` runtime version.
- `apps/api/tests/cutover-docs.test.ts` or the docs tests that pin `RELEASE.md`: extended only if they enumerate sections.
- `codev/reviews/466-google-and-apple-sign-in-end-t.md`: written in the review phase, with the step-0 records, the role lines (O7) and the device results.

#### Deliverables

- [ ] The docs above, each checked against the code it describes.

#### Acceptance Criteria

- [ ] Every variable named in the docs exists in `env.ts` or `EXPO_PUBLIC_*` use, and every new variable is named in the docs (`env-templates.test.ts` covers the server side).
- [ ] A defect found in a doc is fixed everywhere it appears.

#### Test Plan

- The existing docs tests; a search for each variable name across `docs/`, `apps/*/.env.example` and `RELEASE.md`.

## Build, packaging and CI

- **New dependencies:**
  - `jose` (direct in `packages/auth`, already in the lockfile through better-auth);
  - `expo-crypto`, `expo-apple-authentication`, `react-native-nitro-google-signin`, `react-native-nitro-modules` (apps/frontend, phase 6).

  `pnpm-lock.yaml` is updated in the phase that adds each.
- **The apps/auth image** ships `packages/` already (arch-critical), so no Dockerfile change. **The web image** gains four `ARG`s.
- **CI:** `ci.yml` runs the vitest suites; nothing native. Native builds run through `eas-build.yml` (owner-triggered). The native modules change the `fingerprint` runtime version, so OTA updates built from this branch onward do not reach older binaries. This is stated in `RELEASE.md`.
- **Turbo:** the eight server names go into `globalEnv`; the four client names are covered by `EXPO_PUBLIC_*`. Each is derived four ways (Zod schema, static access, dynamic access, docs) per arch-critical.
- **Measurement:**
  - the web bundle's size before and after phase 5 (`expo export --platform web`), recorded in the review;
  - the number of outbound key fetches under a token flood, measured by the phase 2 test.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A better-auth internal this plan cites behaves differently than read | Low | High | Each phase's first tests pin the facts it relies on, at 1.7.29 |
| The Google library does not build on Expo SDK 58 | Low | High | Phase 6 step 0, before any dependent code |
| Apple's token or revoke API differs from S10 | Medium | Medium | Phase 4 step 0; the architect decides before code |
| An after-hook error mapping that keeps the wrong status | Low | High | No error is mapped in an after hook (phase 2 facts); the reserved case is refused at the source |
| The S2 allow-list misses a key because validation stripped it | Low | High | S2 runs in `hooks.before`, before validation (`dispatch.mjs:231`); a test sends each extra key |
| Owner steps arrive late and hold the device checks | Medium | Medium | O1–O10 asked for in one go, right after plan approval |
| A squash merge drops the co-author trailers | Medium | Low | The PR body states how to merge |

## Documentation Updates

`codev/resources/arch.md` (Authentication & Authorization); `arch-critical.md` only by displacement; `docs/self-hosting.md`; `docs/social-sign-in-runbook.md` (new); `RELEASE.md`; `apps/auth/.env.example`; `apps/frontend/.env.local.example`; the review.
