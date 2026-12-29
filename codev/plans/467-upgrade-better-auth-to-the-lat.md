# PIR Plan: Upgrade better-auth 1.7.7 → 1.7.29 and release it on its own

**Target version: `1.7.29`** (the owner's choice at the plan gate, 2026-12-08, relayed by the
security architect: the newest release at least a week old, over 1.7.30, then one day old; see
"The target, and its age").

## Understanding

Issue #467 moves `better-auth`, `@better-auth/expo` and `@better-auth/api-key` from 1.7.7 to the
latest stable 1.7.x, and releases that alone, so #466 (Google and Apple sign-in) starts from it.
No behaviour of Ansari's auth service is meant to change, with one deliberate exception that the
issue itself asks for (work item 4): every routed endpoint is either used by an Ansari client or
refused, and a test fails when a routed path is in neither set.

What I checked, and where (every better-auth fact below is read from the registry tarball of the
exact version, installed in a scratch directory, or from this worktree's installed 1.7.7):

- **Target version.** `npm view` on 2026-12-08: `latest` is 1.7.30 for all three packages
  (published 2026-12-07). `beta` is 1.8.0-beta.13 and is not used. The owner chose **1.7.29**
  (published 2026-11-28). Every check below was first run at 1.7.30 and then re-run at 1.7.29
  from its registry tarball; "Re-run at 1.7.29" records that each result is the same.
- **Pins today.** `packages/auth/package.json:22-25` (three packages) and
  `apps/auth/package.json:24` (`better-auth`), all exact `1.7.7`. No other workspace package
  depends on them (`apps/api/tests/source-scan` forbids it for apps/api). This worktree's install
  has one copy each of `better-auth`, `@better-auth/core` and `better-call`.
- **Transitive moves.** 1.7.29 depends exactly on `@better-auth/utils` **0.5.1** (was 0.4.2),
  `better-call` **1.4.6** (was 1.4.0) and `@better-fetch/fetch` **1.3.3** (was 1.3.2)
  (`better-auth/package.json` at 1.7.29). `@better-auth/core`, `@better-auth/api-key` and
  `@better-auth/expo` now take `better-call` as a peer (`~1.4.5`) instead of a dependency, and core
  and api-key take `@better-auth/utils` as a peer (`^0.4.2 || ^0.5.0`) (each package's
  `package.json` at 1.7.29). 1.7.30 differs only in `@better-auth/utils` 0.5.2.
- **Routes.** better-call registers an endpoint when it has `options` and a `path` and is not
  `metadata.SERVER_ONLY` (`better-call/dist/router.mjs:21-24`, same at 1.4.0 and 1.4.6); the map
  is core plus every plugin's `endpoints` (`better-auth/dist/api/index.mjs`, `getEndpoints`).
  Applying that filter to `auth.api` gives **53 routed paths and 5 server-only endpoints at 1.7.7,
  1.7.29 and 1.7.30, with an empty diff between each pair**. The 1.7.7 list from the registry tarball equals the list from
  the real `createAuth()` in this worktree. The full list is in "Route classification" below.
- **Schema.** `getAuthTables()` for this configuration is identical at 1.7.7, 1.7.29 and 1.7.30 (7 models:
  users 13 fields, session 8, account 12, verification 5, jwks 6, apikey 21, rateLimit 3).
  The request-time check compares the Drizzle schema object with that model
  (`@better-auth/drizzle-adapter/dist/schema-check-*.mjs`, `findDrizzleSchemaProblems`). Since 1.7.28
  (release notes) its registry moved to a process global (`@better-auth/core/dist/db/schema-check.mjs`), so it runs
  even when two copies of core are resolved. No migration is expected.
- **Cited internals already known to have moved.** `disabledPaths` is still an exact match on the
  normalized path, now at `dist/api/index.mjs:169-171` (was 166-168). The unsigned-bearer rule is
  still at `dist/plugins/bearer/index.mjs:34-37`. Same lines at 1.7.29 and 1.7.30.

#### Re-run at 1.7.29 (2026-12-08)

The owner's target was re-checked from the 1.7.29 registry tarballs, installed in a scratch
directory with `better-auth`, `@better-auth/expo` and `@better-auth/api-key` at 1.7.29. **No
result differs from the 1.7.30 result.**

| Check | 1.7.29 result | Same as 1.7.30? |
|---|---|---|
| Installed versions | core 1.7.29, drizzle-adapter 1.7.29, utils 0.5.1, better-call 1.4.6, fetch 1.3.3; one copy each of core and better-call | yes, except utils (0.5.2 at 1.7.30) |
| Route enumeration | 53 routed, 5 server-only; diff against 1.7.7 empty | yes, identical list |
| Plugin hooks | expo has `onRequest` and two after hooks (one at 1.7.7); no plugin has `middlewares` | yes |
| `getAuthTables()` | byte-identical to 1.7.7 | yes |
| `disabledPaths` | `better-auth/dist/api/index.mjs:169-171`, exact match on the normalized path | yes |
| Bearer | `better-auth/dist/plugins/bearer/index.mjs:36`, unsigned token refused only when `requireSignature` | yes |
| Direct calls | `better-auth/dist/api/to-auth-endpoints.mjs:34-48`: `auth.api.*` runs the schema check and `dispatchAuthEndpoint`, never the router's `onRequest` | yes |
| `better-call` `getBody`, router | `dist/utils.mjs`, `dist/router.mjs` | byte-identical (same 1.4.6) |
| Schema check registry | `@better-auth/core/dist/db/schema-check.mjs` | byte-identical |

The whole `dist` of 1.7.29 differs from 1.7.30 in 9 `better-auth` files (the jwt plugin, the
verification store, the username plugin, `internal-adapter.mjs`, `package.mjs`), 3 in core, 4 in
api-key and 5 in expo, and in none of the drizzle adapter's; that matches the 1.7.30 notes below.

### The target, and its age

The owner chose at this gate between 1.7.30 and the newest release at least a week old, which
is 1.7.29, and **chose 1.7.29** (2026-12-08). The facts the choice was made on, from `npm view` on
2026-12-08:

| Version | Published (UTC) | Age on 2026-12-08 | npm provenance |
|---|---|---|---|
| 1.7.26 | 2026-11-18 17:56 | 20 days | yes |
| 1.7.27 | 2026-11-20 10:53 | 18 days | yes |
| 1.7.28 | 2026-11-24 15:16 | 14 days | yes |
| 1.7.29 | 2026-11-28 16:30 | 10 days | yes |
| 1.7.30 | 2026-12-07 09:46 | 1 day | yes |

Provenance is the registry's `dist.attestations.provenance`, present on `better-auth`,
`@better-auth/expo`, `@better-auth/api-key` and `@better-auth/core` at each of the five versions,
and on `better-call` 1.4.6, `@better-auth/utils` 0.5.1 and 0.5.2, `@better-fetch/fetch` 1.3.3 and
`@better-auth/drizzle-adapter` 1.7.29.

What 1.7.30 changes over 1.7.29, in the packages Ansari installs (release notes of v1.7.30), and
so what the chosen target does not carry:
- `better-auth`: verification kept only in secondary storage returns the documented error
  instead of a 500 (two entries; Ansari has no secondary storage); JWT plugin EdDSA and ECDSA keys
  created before 1.7.0 keep their own algorithm when `jwks.keyPairConfig.alg` changes (Ansari's
  keys were created at 1.7.7 and the algorithm has not changed); the JWKS endpoint no longer adds
  the configured `crv` to RSA keys (Ansari's keys are EdDSA); an admin `updateUser` fix for the
  username plugin (not installed, and the route is refused).
- `@better-auth/core`: a DPoP proof fix (not used).
- Dependencies: `@better-auth/utils` 0.5.1 → 0.5.2 (published 2026-12-04, 4 days old).
  `better-call` is 1.4.6 at both (published 2026-11-18).

Ansari uses the JWT plugin, but not in the configurations the two JWT entries name (its keys were
created at 1.7.7 with EdDSA and the algorithm has not changed; no RSA key). The other entries are
features Ansari does not use. A later 1.7.x upgrade picks them up.

Registry integrity of the target (`dist.integrity`), which the lockfile must carry unchanged; the
review prints the lockfile's lines beside these:

| Package | sha512 |
|---|---|
| `better-auth@1.7.29` | `UuLwvDBfg3dNMNfV8lubu13LNLhLtHMZbUVAn9nkTQ/a2pk+Keto+U7ZXbiP3k98GZ+fYWc/HX8Rv81iA+wGvg==` |
| `@better-auth/expo@1.7.29` | `gDVDRtc9RPVCrjvjjKsBDpicZqpYS53ys6+H8/e/n4nJFK63mXGjqttpt583tMuJ+TIj5K6XbzSDX1ribh06Qg==` |
| `@better-auth/api-key@1.7.29` | `Bp05fupTRBuncuTRX6JrR9Tz0oT4pSpgRR9MN61KOZZlWiXD+dbs441mEfmOZ7m+ZY46N0AncU27+sufzvqu7g==` |
| `@better-auth/core@1.7.29` | `zLDC4nUtBz7t3uPM+TG6OukkALYQYi+IxWjBNX59ynSiyHomXLj0q2dDe6k61y3mFzhSAdDYhjZ/0D0W/LGcyw==` |
| `@better-auth/drizzle-adapter@1.7.29` | `CiIWG+ahxEhVAKgOVHoclzPFrDEGJhTOPk/CvHRCnFS/06bVdk/bTXFd4U5NUfjeXnaA5W2A4A2+zOMCR9walg==` |
| `better-call@1.4.6` | `tJ3lkMFeQProwiuZiQApwgVmYmBfXM4sAP7HxMsnAFtl4NWZhamG+RGoMNgHwGYkmcB+3eWyo3vgt4sWUUSdQA==` |
| `@better-auth/utils@0.5.1` | `WETqw5vQ52uQ/xwWR4E8rTgT6fDEr/wnS+otDNkBCa/69281FCF32OKDdQUcahMCnjsvqXBNiEvAQHFB0EVRRg==` |
| `@better-fetch/fetch@1.3.3` | `U6SlDt/GUWtK2JAxS/NhdoYTEim+EL1G5byz2TUj83KjLZBUpYzb5SmX0aXaCnbGkAjFKnV/o/0+cyXMbEcqqg==` |

For the record, 1.7.30 (not chosen):

| Package | sha512 |
|---|---|
| `better-auth@1.7.30` | `bUt7ZTJzSMkfWRclG1BQavhI4JQnPyucsnL35e27se8n6hUcr7j08oZ7bO4jiT7A58D/4iQLF0d4+u2i/0ifeA==` |
| `@better-auth/expo@1.7.30` | `ed9hx8Y8XWqcUDzfMg9r7tMFzsKGpITQwy8WClTqbG1/27gtqMNXH9LuZU70t1IgzU/91FUtV+39IiQ4GdiGAA==` |
| `@better-auth/api-key@1.7.30` | `In3Wr/tRCb03TJeURpDJd2EZ1SdJhBa+xdMs4uimiw7AizjDiIpFnAbmU7blBypZ8/fcbeYQI82aO8ymM/BNfw==` |
| `@better-auth/core@1.7.30` | `Pt9k3Ovf23BTkBIJWmcC0DQtnE+5tkL6Tw5mIRCBQcd3qEos+Bfac23FYYlRM+vN3h8T3Fk6vuAuUGdInPNV/w==` |
| `better-call@1.4.6` | `tJ3lkMFeQProwiuZiQApwgVmYmBfXM4sAP7HxMsnAFtl4NWZhamG+RGoMNgHwGYkmcB+3eWyo3vgt4sWUUSdQA==` |
| `@better-auth/utils@0.5.2` | `EGmQ2H+kKxmGoCZdRJTwQXQfTxN7N8x+ILYxRv42EscBNtHIyvSTRzeB/8GNfq26O3AK0ypqGhLc2cVQAyw7og==` |

## Proposed Change

Five commits at least inside one PR, in this order: the request-shape measurement at 1.7.7,
then the version bump with whatever it forces (both phase 1), the comment and document corrections (phase 2), the route refusals (phase 3), the
records and release steps (phase 4). The whole suite is green at each commit, so a failure is
attributed to the bump or to the refusals, never to both.

### Phase 1: pins and lockfile

1. Set the four pins to `1.7.29`, exact. Run `pnpm install` and commit `pnpm-lock.yaml`.
2. Prove one copy: `pnpm why -r @better-auth/core better-auth better-call @better-auth/utils`
   and a listing of `node_modules/.pnpm`. If two copies of core or better-call resolve, fix it
   with the narrowest means (a `pnpm-workspace.yaml` override naming the consumer, in the style of
   the existing entries) and record why.
3. Replace the hard-coded `'1.7.7'` in the pin test (`packages/auth/tests/config/api-key.test.ts:82-83`)
   with a stronger test: the three pins in `packages/auth`, the pin in `apps/auth`, and the
   **installed** `version` of `better-auth`, `@better-auth/expo`, `@better-auth/api-key` and
   `@better-auth/core` are one exact version with no range character. The expected version is
   written once, as a constant in that test.
0. **Before the pins move: measure the request-shape contract at 1.7.7.** `better-call` changes
   how a request body is admitted between 1.4.0 and 1.4.6 (`better-call/dist/utils.mjs`,
   `getBody`): at 1.4.0 the media type before `;`, lowercased, must equal **or contain** an
   allowed type (lines 9-13); at 1.4.6 it must **equal** it (lines 9-11), and a request with no
   `Content-Type` whose body stream is empty is now admitted instead of answered 415
   (lines 12-17). Ansari's router allows `application/json` only
   (`better-auth/dist/api/index.mjs`, `allowedMediaTypes`). This is decided by tests, not by
   reading:
   - Find the exact `Content-Type` each caller sends on each used POST route, with any charset
     parameter and its letter case: apps/frontend's `customFetch`, apps/api's `authServiceFetch`
     (`lib/auth-service/client.ts:59` sets `content-type: application/json` when there is a
     body), and what the released mobile app sends to `/v2/users`, followed through the layer to
     what apps/api then sends apps/auth (the app's own header never reaches apps/auth; the test
     shows that from the layer's outgoing request). The review lists them per route.
   - New file `apps/auth/tests/request-shapes.test.ts`, real handler over HTTP on pglite
     (`startService`), a table of route × request shape. Routes: `POST /sign-in/email`,
     `/sign-up/email`, `/request-password-reset`, `/reset-password`, `/sign-out`. Shapes: each
     caller's exact header, plus `application/json; charset=utf-8`,
     `application/json;charset=UTF-8` and `Application/JSON`, each of which must be accepted with
     the same status and body shape as the plain header; plus a body-less POST with no
     `Content-Type`, and a body with no `Content-Type`.
   - The table is first run and committed **at 1.7.7**, with the measured answer of every cell as
     its expectation (commit 1). The pins then move (commit 2) and the same file runs unchanged.
     A cell that differs is not edited to pass: it is reported. If the differing cell is a shape
     the released app, the legacy layer or the frontend sends, the work stops for the owner. If
     it is a shape no caller sends (the body-less, header-less POST is the expected one), the
     review states the 1.7.7 answer, the new answer and that no caller sends it, and the
     expectation is changed in a commit of its own that says so.
4. Run the whole suite before touching anything else, so a failure is attributed to the version
   alone. A failure is investigated to its cause in the installed source. If green needs a
   weakened test or a changed contract, I stop and tell the architect (issue, last paragraph).

### Phase 2: release notes and cited internals

1. Read the release notes of 1.7.8 … 1.7.29 (22 releases; already downloaded from the GitHub
   releases). The review lists every entry that touches something Ansari configures or relies on,
   and every security fix in the range, each with the Ansari file it bears on and what I verified.
   From a first pass, the entries I will verify against the code and the suites are:
   - 1.7.8: cookie attributes aligned with RFC 6265bis (`advanced.defaultCookieAttributes`);
     failed resets no longer consume the link before the password is saved; resets do not keep the
     new password when session revocation fails (`revokeSessionsOnPasswordReset`, `resetGuard`).
   - 1.7.11: database rate limiting returned an excessive `X-Retry-After` (`rateLimit.storage:
     'database'`, the CORS-exposed header).
   - 1.7.12, 1.7.27: JWT plugin verifies with the stored key's algorithm, prefers the
     configured algorithm, and warns when signing without issuer or audience (`jwt()` EdDSA, `auth.api.signJWT` in `whatsapp.ts`, the
     JWKS apps/api verifies against).
   - 1.7.15: headers set by a non-returning `hooks.before` are kept (`extensions.before`, the
     limiter's `X-Retry-After`); the admin plugin rejects banned users when a session is created
     outside an endpoint (the WhatsApp exchange); api-key metadata as a parsed object
     (`service-users.ts` already reads both shapes).
   - 1.7.16, 1.7.17: trusted-origin wildcard and scheme matching (`trustedOriginsFor`:
     `ansarichat://`, `exp://`); user lookup by email on accent-insensitive collations; the expo
     authorization proxy.
   - 1.7.19: a failed join query no longer prints the raw database error with `console.error`
     (the `{name, code}` logging rule, `logger.ts`).
   - 1.7.21, 1.7.22, 1.7.28: when the schema check runs and that it survives two copies of core.
   - 1.7.24, 1.7.26: expired verification rows are deleted on lookup (`resetGuard` reads
     `findVerificationValue`).
   - 1.7.25: endpoint errors keep `Access-Control-Expose-Headers` (`mergeExposedHeaders`).
   - 1.7.28: user deletion reports success only when the user is deleted (`auth.api.deleteUser`
     in `apps/auth/src/routes/account.ts`).
   - 1.7.29: sign-up with an `input: false` field (`registered_via`); unique-violation detection
     by driver code (`hasAuthUniqueConstraint`, the first-use races).
   - `better-call` 1.4.1 … 1.4.6 (its own release notes, read for the same range and recorded in
     the same table): cookies get the required security attributes (1.4.1); `APIError` causes stay
     out of serialized bodies (1.4.3, 1.4.4); **allowed media types are matched exactly** and the
     router context is isolated per request (1.4.5); every cookie set by a middleware is kept and
     **a request without content or `Content-Type` is accepted** (1.4.6). The two in bold bear on
     the request shapes the released app and the legacy layer send, so the contract suites are
     read against them.
   - `@better-auth/utils` 0.4.3 … 0.5.1: HMAC signature encodings (0.4.3; the bearer plugin
     verifies the session token's HMAC), bigint typed arrays rejected in encoders (0.5.0), raw
     byte OTP secrets (0.5.1; OTP is not used). 0.5.2 is not in the range: the target pulls 0.5.1.
   - `@better-fetch/fetch` 1.3.2 → 1.3.3 (its own release notes): one fix, "Use absolute URLs as
     written and join paths onto the base URL". Ansari's code does not import it; better-auth's
     client side and server-side outbound fetches do.
   **How security fixes are written down.** In everything that goes to the repository (this plan,
   the review, commits, the PR, the thread file), a security fix in the range is recorded as:
   upstream's own wording, the version it shipped in, and whether Ansari uses the feature. No
   document in the repository assesses whether production is exposed to any of them today, and
   the same holds for the 23 unclassified routes, which are described as reachable and
   unclassified and nothing more: the repository is public and production stays on 1.7.7 until
   this is released. A conclusion of that kind goes to the architect by `afx send` only.
2. Re-read every claim about better-auth's internals at 1.7.29. The sweep list is every file that
   names better-auth (78 files today, found by a repository-wide search; listed under "Files to
   Change"). For each claim: open the cited file in the installed package, confirm or correct the
   file, the line and the statement. A claim that is no longer true changes the comment, or the
   code if the code relied on it. The review carries a table: claim, file, verdict, correction.
   Version labels are handled by one rule: a statement that is still true is relabelled to 1.7.29;
   a statement about history ("1.7.7 stored metadata as JSON text") keeps its version.
   Historical records are not rewritten: `codev/specs/`, `codev/plans/`, `codev/reviews/`,
   `codev/projects/`, `codev/state/` and the dated entries of `docs/cutover/release-record.md`
   describe what was true when written.
3. The scan that proves the sweep is complete is itself tested (lessons: a verification pattern is
   code): the pattern for stale citations is run against a known-bad line and a known-good near
   miss, and the review reports hit counts before and after.

### Phase 3: route classification and its test

This is the one intended behaviour change. The lists live in `packages/auth/src/index.ts`, next
to `BLOCKED_AUTH_PATHS`, so `disabledPaths`, the middleware and the tests read one source.

- `USED_AUTH_PATHS`: the routes an Ansari client calls over HTTP, each with its caller in a comment.
- `KEPT_AUTH_PATHS`: "kept, no client", each with its reason. One entry: `/get-session`.
- `BLOCKED_AUTH_PATHS` grows by the routes no client calls. The admin and api-key paths stay
  derived from the installed plugins, as today.
- `apps/auth/src/middleware/blocked-paths.ts` refuses the new exact paths through the existing
  canonicalization, and the two parametric routes by prefix, because `disabledPaths` is an exact
  match and can never match `/callback/google` or `/reset-password/<token>`: every path under
  `/api/auth/callback/` and every path under `/api/auth/reset-password/` (the bare
  `POST /api/auth/reset-password` stays used; a near-miss test pins that).

Tests (all against pglite through the existing harnesses, `packages/auth/tests/helpers` and
`apps/auth/tests/helpers/service.ts`; nothing touches a real database or account):

- `packages/auth/tests/config/routes.test.ts` (new), the test the acceptance criterion names:
  enumerates the routed paths of `createAuth()` with better-call's own filter and asserts
  (a) every routed path is in exactly one of the three sets (used; kept, no client; refused), so a
  path in none of them fails, (b) no set names a path that is not routed, (c) the server-only endpoints have no path, (d) the routed set equals a frozen
  inventory of 53 paths with their methods, so a plugin bump that adds a route fails here by name.
  Negative proof, run once and recorded in the review: removing one path from a list makes (a)
  fail; restoring it makes it pass.
- `apps/auth/tests/blocked-paths.test.ts`: the existing `variants()` matrix (case, trailing slash,
  percent-encoding, double encoding, backslash, doubled slashes, dot segments, query) plus the
  absolute-form raw request now run over **every** refused path, enumerated from the list, with a
  valid admin session as today. Parametric routes are driven with a concrete segment. New near
  misses: every used path still reaches Better Auth (not the block response).
- Existing tests that use a route that becomes refused are re-pointed, not weakened: the assertion
  stays, only the probe path changes. Each is named in the review.

#### Route classification (53 routed, identical at 1.7.7, 1.7.29 and 1.7.30)

**Used (7):** `POST /sign-in/email`, `POST /sign-up/email`, `GET /token`,
`POST /request-password-reset`, `POST /reset-password` (apps/frontend `lib/auth/api.ts` and
apps/api `lib/auth-service/legacy.ts`), `POST /sign-out` (apps/frontend), `GET /jwks` (apps/api
`lib/auth/verify-jwt.ts`).

**Refused today (23):** the admin plugin's 15 (`/admin/ban-user`, `create-user`, `get-user`,
`has-permission`, `impersonate-user`, `list-user-sessions`, `list-users`, `remove-user`,
`revoke-user-session`, `revoke-user-sessions`, `set-role`, `set-user-password`,
`stop-impersonating`, `unban-user`, `update-user`), the api-key plugin's 5 (`/api-key/create`,
`delete`, `get`, `list`, `update`), and `/change-email`, `/update-user`, `/change-password`.

**Routed, called by no Ansari client, not refused today (23):** `/account-info`, `/callback/:id`,
`/delete-user`, `/delete-user/callback`, `/error`, `/get-access-token`, `/get-session`,
`/link-social`, `/list-accounts`, `/list-sessions`, `/ok`, `/refresh-token`,
`/reset-password/:token`, `/revoke-other-sessions`, `/revoke-session`, `/revoke-sessions`,
`/send-verification-email`, `/sign-in/social`, `/unlink-account`, `/update-session`,
`/verify-email`, `/verify-password`, and the expo plugin's `/expo-authorization-proxy`.

**Server-only, no path (5):** `verifyApiKey`, `deleteAllExpiredApiKeys`, `signJWT`, `verifyJWT`,
`setPassword`.

**Plan for the 23** (the two open points were answered by the architect on 2026-12-08; the owner
sees them at this gate): refuse 22, keep 1.

1. `/get-session` is **kept in this PR**, in the third set, "kept, no client". Reason: no client
   calls it, but the existing suites use it as their session probe (the `set-auth-jwt` exposure
   in `public-face.test.ts`, the session slide, the default rate-limit rule, the api-key "a key is
   never a session" probe, the blocked-paths near miss), and re-pointing those probes is the
   larger risk in an upgrade that must not weaken a test. The architect files the follow-up that
   refuses it and re-points the probes.
2. `/ok` is **refused**, and `apps/auth/tests/client-ip.test.ts` moves its probe to
   `GET /api/auth/jwks`, which is also under the router's per-IP default rule (`JWKS_ROUTE` in
   `apps/auth/src/app.ts`). The buckets the test reads back from `auth.rate_limit` are keyed by
   path, so the expected keys name `/jwks`; the assertions are otherwise unchanged. The moved test is shown to still fail when the thing it guards is
   broken: with `requireClientIp` removed from the route in `app.ts` (and separately with the
   `ipAddressHeaders` setting changed), the test fails; restored, it passes. Both runs are
   recorded in the review.
3. `/sign-in/social` and `/callback/:id` are refused here, and **#466 will open them again** when
   it adds Google and Apple sign-in (and decides on `/link-social` and the expo authorization
   proxy). The review says the same, so nobody is surprised by the reversal.

#### Conditions on refusing the 22

**a. "No client calls it" covers every build in people's hands.** Searched the whole git history
(`git log -p`) of `apps/frontend`, `apps/api/lib`, `apps/api/src`, `apps/whatsapp/src`, `apps/mcp`
and the former `prototypes/` tree for every `/api/auth/…` string, every `url('/…')` of the
frontend auth client and every `authServiceFetch('…')`. The only better-auth paths any revision
ever called are the seven in the used list: `/sign-in/email`, `/sign-up/email`, `/token`,
`/sign-out`, `/request-password-reset`, `/reset-password`, `/jwks`. No revision used better-auth's
own client library (the `authClient.*` hits are apps/whatsapp's own class, which calls
`/api/whatsapp/session`). The released legacy mobile app reaches apps/auth only through
apps/api's `/v2/users` layer. The review reprints the search with its hit counts, and the scan is
negative-tested against a planted `/api/auth/list-sessions` call.

**b. Server-side callers are not broken.** Every `auth.api.*` call outside tests, and its endpoint:

| Call | Where | Endpoint | In the newly refused set? |
|---|---|---|---|
| `getJwks` | `apps/auth/src/routes/account.ts:77` | `GET /jwks` | no (used) |
| `verifyApiKey` | `apps/auth/src/routes/whatsapp.ts:117`, `service-verify.ts:223` | server-only, no path | no |
| `createApiKey`, `updateApiKey` | `apps/auth/scripts/service-keys.ts:394,541,561`, `scripts/probes/exchange-outage-probe.ts:83` | `/api-key/create`, `/api-key/update` | no (refused since spec 329) |
| `signJWT` | `packages/auth/src/whatsapp.ts:230`, the probes | server-only, no path | no |
| `signUpEmail` | `packages/auth/scripts/probes/library-probes.ts:60` | `POST /sign-up/email` | no (used) |

None is in the newly refused set. Account deletion and session revocation do not call
`auth.api`: `apps/auth/src/routes/account.ts` works on the database directly (its comment at
line 199 says why `auth.api.deleteUser` is not used), and reset runs inside the routed
`/reset-password`. A direct call cannot be affected in any case: at 1.7.29 (and 1.7.30) `disabledPaths` is read
in exactly one request path, the router's `onRequest` (`better-auth/dist/api/index.mjs:169-171`;
the only other readers are the open-api generator, `dist/plugins/open-api/generator.mjs:442,490`,
which Ansari does not install), while `auth.api.<name>()` is built by `toAuthEndpoints`
(`dist/api/to-auth-endpoints.mjs:34-48`) and goes to `dispatchAuthEndpoint` without the router;
the Express middleware sees HTTP requests only. The key script's `createApiKey` and
`updateApiKey`, whose paths are already refused, are the standing proof, and
`apps/auth/tests/service-keys.test.ts` exercises them against pglite. Since no call is in the
newly refused set, no new real-database test is owed under this condition; I add one anyway in
`routes.test.ts`, against pglite: with the grown `disabledPaths`, `auth.api.getSession` and
`auth.api.listSessions` (a refused path) still answer in process while the same path over the
handler is 404, so the rule is pinned rather than inferred.

**c. `/reset-password/*` by prefix.** New tests in `apps/auth/tests/reset.test.ts` (pglite, the
captured mailer the suite already uses):
- The link in a reset email sent today is `<FRONTEND_URL>/reset-password?token=…`
  (`packages/auth/src/reset-email.ts:21-23`): its origin is the frontend's, never apps/auth's, and
  its path is not under `/api/auth/`. The test requests a reset, takes the link from the captured
  email, asserts both, and asserts `isBlockedPath` is false for the link's path and for
  `/api/auth/reset-password?token=<token>`.
- Bare `POST /api/auth/reset-password` works in every form the callers send it: token in the body
  (apps/frontend `lib/auth/api.ts`, apps/api `legacy.ts:173`), and token in the query, which
  `resetGuard` also reads. Each ends with the new password signing in.
- The matrix: `/api/auth/reset-password/<token>` and its variants (case, encoded, double-encoded,
  backslash, doubled slash, dot segments, absolute-form) get the block response.
  `/api/auth/reset-password/`, `/api/auth/reset-password//` and `/api/auth/RESET-PASSWORD`
  canonicalize to the bare path, so they are **not** refused by the middleware; the test pins what
  Better Auth then answers for each (today a trailing slash on a route without one is a 404 from
  better-call, `dist/router.mjs:44`, since `skipTrailingSlashes` is unset), and pins that this is
  the same answer as before this change. `/api/auth/reset-password-x` is a near miss that passes.

### Phase 4: schema record, documents, release steps

1. **Schema.** Record in the review: the `getAuthTables()` diff between the versions (empty), the
   green run of `packages/auth/tests/schema/better-auth-model.test.ts` and `auth-schema.test.ts`
   at 1.7.29, and a request through the real handler that proves the request-time check passes
   against `schema.ts` (it runs on every routed request, so the HTTP suites already exercise it;
   I add one assertion that `validateSchema` is not disabled, so the check cannot pass by not
   running). `drizzle-kit generate` must produce no new file; if it does, the work follows the
   migration path and the release steps list it. `DEPLOYED_THROUGH` and `AUTH_DEPLOYED_THROUGH`
   do not move.
2. **Documents.** `codev/resources/arch.md` and `lessons-learned.md` wherever they name the
   version or an internal (the route rule becomes: every routed path is used or refused, with the
   test that enforces it). `packages/auth/README.md`, `docs/cutover/*.md` and `RELEASE.md` get the
   same correction wherever the same claim appears (lessons: fix a documentation defect everywhere).
3. **Release steps**, a new section in `RELEASE.md`, "The better-auth upgrade release (#467)",
   in the shape of the #441 section: one release per environment, staging at the merge to
   `develop`, production at the promotion that carries it. No migration, no new env var, no key
   to issue. It notes that `backend` redeploys too (it watches `packages/**`) although its code
   does not change. It lists the checks of the issue's acceptance, and rollback (revert the merge
   commit; no data change to undo). `apps/api/tests/release-doc.test.ts` constrains the section
   (only real `/api/auth/` endpoints, only existing files); it must stay green.

### After the PR: the release itself (outside the code change)

The staging and production checks need the owner or the architect: I have no access to the
environments, the released mobile app or the keys. Staging, on the new version: the released
mobile app signs in, refreshes and resets; the web app signs in, signs up, resets, signs out and
deletes an account; an API-key request and an MCP request are verified; an admin request is
authorized. Production: the same checks that are safe there. I record what was run, by whom and
the result, in the release record. Acceptance items 6 and 7 are open until then, and I say so.

## Files to Change

Phase 1
- `apps/auth/tests/request-shapes.test.ts`: new; committed at 1.7.7 with measured expectations, before the pins move.
- `packages/auth/package.json:22-25`, `apps/auth/package.json:24`: pins to `1.7.29`.
- `pnpm-lock.yaml`: regenerated by `pnpm install`. `pnpm-workspace.yaml` only if a second copy resolves.
- `packages/auth/tests/config/api-key.test.ts:79-85`: the stronger one-version pin test.

Phase 2 (each file is re-read; it changes only where a claim or a label is stale)
- Source: `packages/auth/src/{index,schema,service-users,limits,logger,db,env,lifetimes,name,password,rate-limit-store,reserved,reset-email,users,whatsapp}.ts`;
  `apps/auth/src/{app,index}.ts`, `src/limits/email-limiter.ts`,
  `src/middleware/{blocked-paths,client-ip,cors}.ts`, `src/routes/{account,whatsapp,service-verify}.ts`;
  `apps/auth/scripts/service-keys.ts`, `scripts/cutover/*`; `packages/auth/scripts/probes/*`;
  `apps/api/lib/auth-service/{client,legacy}.ts`, `lib/auth/verify-jwt.ts`,
  `src/app/api/v2/users/refresh_token/route.ts`; `apps/frontend/lib/api/wire-schemas.ts:140`,
  `lib/auth/api.ts`.
- Tests (comments only, unless a claim they pin has changed): `packages/auth/tests/**`,
  `apps/auth/tests/**`, `apps/api/tests/{auth,contract,source-scan}/**`,
  `apps/api/tests/{cutover-docs,release-doc}.test.ts`. The two fixtures at
  `apps/api/tests/source-scan/source-scan.test.ts:155,157` are sample input to a scanner, not a
  claim; they stay.
- Docs: `packages/auth/README.md`, `apps/{api,frontend}/README.md`, `docs/self-hosting.md`,
  `docs/cutover/{better-auth-cutover,deploy-guide,rehearsal,rollback,service-keys-runbook}.md`.

Phase 3
- `packages/auth/src/index.ts:147-220`: `USED_AUTH_PATHS`, `KEPT_AUTH_PATHS`, the grown `BLOCKED_AUTH_PATHS`, the comment.
- `apps/auth/src/middleware/blocked-paths.ts`: header comment, the two parametric prefixes.
- `packages/auth/tests/config/routes.test.ts`: new.
- `apps/auth/tests/blocked-paths.test.ts`: matrix over every refused path; new near misses.
- `apps/auth/tests/client-ip.test.ts:42`: probe moves from `/ok` to `/jwks`.
- `apps/auth/tests/reset.test.ts`: the reset-link, bare-path and prefix tests of condition c.
- `packages/auth/tests/config/sign-up.test.ts:374`: `/delete-user` is now refused by
  `disabledPaths`; the test keeps asserting the refusal and that the user remains.
- Any other test found calling a newly refused route when the suite runs; each named in the review.

Phase 4
- `codev/resources/arch.md`, `codev/resources/lessons-learned.md`; `arch-critical.md` and
  `lessons-critical.md` only if a hot-tier line names the version (none does today).
- `RELEASE.md`: the new release section.
- `codev/reviews/467-upgrade-better-auth-to-the-lat.md` (review phase),
  `codev/state/pir-467_thread.md`.

Build, packaging and CI: no new package, script, env var or turbo input. `apps/auth` bundles
with tsdown and its image installs from the lockfile, so the lockfile is the whole packaging
change; `pnpm build` and the apps/auth image build are run in phase 1. CI runs the same suites.

## Risks & Alternatives Considered

- **A recent release.** The owner chose 1.7.29 (10 days old at the gate) over 1.7.30 (1 day old)
  so the target has had time for regressions to be reported. Mitigation beyond that: the full
  suite, the staging checks before production, and a rollback that is a plain revert. Before the
  pins move I re-read the better-auth issue tracker for reports against 1.7.29 that touch a
  feature Ansari configures, and record what I found.
- **A second copy of `@better-auth/core` or `better-call`** after the peer-dependency change would
  break `APIError` identity (`tooManyRequests` in `index.ts`) and hook dispatch. Mitigation:
  phase 1 step 2, and the pin test asserts the installed versions.
- **The schema check starting to fail at request time** would be an outage at deploy, not a test
  failure, if the suites did not drive the real handler. They do (pglite, real `createAuth()`),
  and the image is exercised on staging first.
- **Refusing a route a client does call.** The used list is built from a search of every client
  (apps/frontend, apps/api's legacy layer and verifier, apps/whatsapp, which calls only
  `/api/whatsapp/session`, and apps/mcp, which calls none). The released mobile app reaches
  apps/auth only through apps/api's `/v2/users` layer, whose five calls are in the used list; the
  cutover and legacy-layer contract suites run unchanged. Staging exercises the released app
  before production.
- **A behaviour fix in the range changes a response the released app depends on** (reset, sign-in,
  refresh). Mitigation: the contract suites, and phase 2's entry-by-entry verification. If one
  does, the work stops for the owner.
- Alternative: refuse unused routes with one allow-list in the middleware instead of growing the
  block list. Rejected: the issue asks for the existing block list, and an allow-list would not
  set `disabledPaths`, so the library-level tests in `packages/auth` would not see the refusal.
- Alternative: bump and re-label version strings by search and replace. Rejected: the issue asks
  for each claim to be re-read at the new version.
- Alternative: split the route refusal into its own PR. Rejected: the issue makes the
  classification a condition of shipping the upgrade.

## Test Plan

Each acceptance criterion and the test or record that decides it:

| Acceptance | Decided by |
|---|---|
| One version, exact pins, single core | the pin test in `packages/auth/tests/config/api-key.test.ts`; `pnpm why` output in the review |
| Release notes and cited internals recorded | the two tables in `codev/reviews/467-…md`; the tested stale-citation scan with hit counts |
| Route enumeration, used / kept / refused, failing test | `packages/auth/tests/config/routes.test.ts`; the matrix in `apps/auth/tests/blocked-paths.test.ts`; the reset tests in `apps/auth/tests/reset.test.ts` |
| Request shapes answered as at 1.7.7 (Content-Type variants, body-less POST) | `apps/auth/tests/request-shapes.test.ts`, measured at 1.7.7 first; any differing cell reported, never edited to pass |
| Existing suites pass, none weakened | the porch `tests` check (api, auth, whatsapp, eval, frontend, repo-scans) and `pnpm typecheck`, `pnpm lint`, `pnpm build`; the review lists every test file changed and why |
| Schema check recorded | `better-auth-model.test.ts`, `auth-schema.test.ts`, `auth-journal-parity.test.ts`; `drizzle-kit generate` producing nothing |
| Staging and production | run with the owner after merge; recorded in the release record |
| `arch.md`, `lessons-learned.md` | the diff; `apps/api/tests/cutover-docs.test.ts` and `release-doc.test.ts` stay green |

At the `dev-approval` gate the reviewer can:

- `pnpm install --frozen-lockfile`, then `pnpm why -r @better-auth/core`: one version, 1.7.29.
- `pnpm --filter @ansari/auth test` and `pnpm --filter ansari-auth test`.
- Run apps/auth locally (`afx dev`, or `pnpm dev:auth` with a local auth database) and, with a
  signed-in session token: `GET /api/auth/token` → 200; `GET /api/auth/list-sessions`,
  `POST /api/auth/verify-password`, `GET /api/auth/callback/google`,
  `GET /api/auth/LIST-SESSIONS/`, `GET /api/auth/%6cist-sessions` → 404 with an empty body.
- Web app against that service: sign up, sign in, reset, sign out, delete the account.
- Production-shaped run (lessons: a production-only rule needs a production-shaped test): the
  built apps/auth image with `NODE_ENV=production` from a cold cache answers `/health`,
  sign-in and `/api/auth/token`.
