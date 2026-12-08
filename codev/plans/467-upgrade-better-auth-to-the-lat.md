# PIR Plan: Upgrade better-auth 1.7.7 → 1.7.30 and release it on its own

## Understanding

Issue #467 moves `better-auth`, `@better-auth/expo` and `@better-auth/api-key` from 1.7.7 to the
latest stable 1.7.x, and releases that alone, so #466 (Google and Apple sign-in) starts from it.
No behaviour of Ansari's auth service is meant to change, with one deliberate exception that the
issue itself asks for (work item 4): every routed endpoint is either used by an Ansari client or
refused, and a test fails when a routed path is in neither set.

What I checked, and where (every better-auth fact below is read from the registry tarball of the
exact version, installed in a scratch directory, or from this worktree's installed 1.7.7):

- **Target version.** `npm view` on 2026-12-08: `latest` is **1.7.30** for all three packages
  (published 2026-12-07). `beta` is 1.8.0-beta.13 and is not used. I re-check the registry at the
  start of the implement phase; if a newer 1.7.x stable exists, I tell the architect before moving.
- **Pins today.** `packages/auth/package.json:22-25` (three packages) and
  `apps/auth/package.json:24` (`better-auth`), all exact `1.7.7`. No other workspace package
  depends on them (`apps/api/tests/source-scan` forbids it for apps/api). This worktree's install
  has one copy each of `better-auth`, `@better-auth/core` and `better-call`.
- **Transitive moves.** 1.7.30 depends on `@better-auth/utils` 0.5.2 (was 0.4.2), `better-call`
  1.4.6 (was 1.4.0) and `@better-fetch/fetch` 1.3.3. The plugins now take `better-call` as a peer
  (`~1.4.5`) instead of a dependency (each package's `package.json`).
- **Routes.** better-call registers an endpoint when it has `options` and a `path` and is not
  `metadata.SERVER_ONLY` (`better-call/dist/router.mjs:21-24`, same at 1.4.0 and 1.4.6); the map
  is core plus every plugin's `endpoints` (`better-auth/dist/api/index.mjs`, `getEndpoints`).
  Applying that filter to `auth.api` gives **53 routed paths and 5 server-only endpoints at both
  versions, with an empty diff**. The 1.7.7 list from the registry tarball equals the list from
  the real `createAuth()` in this worktree. The full list is in "Route classification" below.
- **Schema.** `getAuthTables()` for this configuration is identical at both versions (7 models:
  users 13 fields, session 8, account 12, verification 5, jwks 6, apikey 21, rateLimit 3).
  The request-time check compares the Drizzle schema object with that model
  (`@better-auth/drizzle-adapter/dist/schema-check-*.mjs`, `findDrizzleSchemaProblems`). At 1.7.30
  its registry moved to a process global (`@better-auth/core/dist/db/schema-check.mjs`), so it runs
  even when two copies of core are resolved. No migration is expected.
- **Cited internals already known to have moved.** `disabledPaths` is still an exact match on the
  normalized path, now at `dist/api/index.mjs:169-171` (was 166-168). The unsigned-bearer rule is
  still at `dist/plugins/bearer/index.mjs:34-37`.

## Proposed Change

Four commits inside one PR, in this order. Each uses only what the earlier ones delivered.

### Phase 1: pins and lockfile

1. Set the four pins to `1.7.30`, exact. Run `pnpm install` and commit `pnpm-lock.yaml`.
2. Prove one copy: `pnpm why -r @better-auth/core better-auth better-call @better-auth/utils`
   and a listing of `node_modules/.pnpm`. If two copies of core or better-call resolve, fix it
   with the narrowest means (a `pnpm-workspace.yaml` override naming the consumer, in the style of
   the existing entries) and record why.
3. Replace the hard-coded `'1.7.7'` in the pin test (`packages/auth/tests/config/api-key.test.ts:82-83`)
   with a stronger test: the three pins in `packages/auth`, the pin in `apps/auth`, and the
   **installed** `version` of `better-auth`, `@better-auth/expo`, `@better-auth/api-key` and
   `@better-auth/core` are one exact version with no range character. The expected version is
   written once, as a constant in that test.
4. Run the whole suite before touching anything else, so a failure is attributed to the version
   alone. A failure is investigated to its cause in the installed source. If green needs a
   weakened test or a changed contract, I stop and tell the architect (issue, last paragraph).

### Phase 2: release notes and cited internals

1. Read the release notes of 1.7.8 … 1.7.30 (23 releases; already downloaded from the GitHub
   releases). The review lists every entry that touches something Ansari configures or relies on,
   and every security fix in the range, each with the Ansari file it bears on and what I verified.
   From a first pass, the entries I will verify against the code and the suites are:
   - 1.7.8: cookie attributes aligned with RFC 6265bis (`advanced.defaultCookieAttributes`);
     failed resets no longer consume the link before the password is saved; resets do not keep the
     new password when session revocation fails (`revokeSessionsOnPasswordReset`, `resetGuard`).
   - 1.7.11: database rate limiting returned an excessive `X-Retry-After` (`rateLimit.storage:
     'database'`, the CORS-exposed header).
   - 1.7.12, 1.7.27, 1.7.30: JWT plugin verifies with the stored key's algorithm, prefers the
     configured algorithm, keeps the algorithm of keys created before 1.7.0, and warns when
     signing without issuer or audience (`jwt()` EdDSA, `auth.api.signJWT` in `whatsapp.ts`, the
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
2. Re-read every claim about better-auth's internals at 1.7.30. The sweep list is every file that
   names better-auth (78 files today, found by a repository-wide search; listed under "Files to
   Change"). For each claim: open the cited file in the installed package, confirm or correct the
   file, the line and the statement. A claim that is no longer true changes the comment, or the
   code if the code relied on it. The review carries a table: claim, file, verdict, correction.
   Version labels are handled by one rule: a statement that is still true is relabelled to 1.7.30;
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
  (a) every routed path is in exactly one of the two lists, (b) neither list names a path that is
  not routed, (c) the server-only endpoints have no path, (d) the routed set equals a frozen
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

#### Route classification (53 routed, identical at 1.7.7 and 1.7.30)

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

**Plan for the 23:** refuse 21. Two need the owner's decision (sent to the architect with the
full list on 2026-12-08):

1. `/get-session`. No client calls it, but the existing suites use it as their session probe (the
   `set-auth-jwt` exposure in `public-face.test.ts`, the session slide, the default rate-limit
   rule, the api-key "a key is never a session" probe, the blocked-paths near miss).
   **Default in this plan: kept**, listed in `USED_AUTH_PATHS` with that reason stated, because
   re-pointing those probes is the larger risk in an upgrade that must not weaken a test.
2. `/ok`. No client calls it (the health probe is `/health`). **Default: refused**, and
   `apps/auth/tests/client-ip.test.ts` moves its probe to `GET /api/auth/jwks`.

If the owner decides otherwise on either, only the two lists and the re-pointed probes change.

### Phase 4: schema record, documents, release steps

1. **Schema.** Record in the review: the `getAuthTables()` diff between the versions (empty), the
   green run of `packages/auth/tests/schema/better-auth-model.test.ts` and `auth-schema.test.ts`
   at 1.7.30, and a request through the real handler that proves the request-time check passes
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
- `packages/auth/package.json:22-25`, `apps/auth/package.json:24`: pins to `1.7.30`.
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
- `packages/auth/src/index.ts:147-220`: `USED_AUTH_PATHS`, the grown `BLOCKED_AUTH_PATHS`, the comment.
- `apps/auth/src/middleware/blocked-paths.ts`: header comment, the two parametric prefixes.
- `packages/auth/tests/config/routes.test.ts`: new.
- `apps/auth/tests/blocked-paths.test.ts`: matrix over every refused path; new near misses.
- `apps/auth/tests/client-ip.test.ts:42`: probe moves from `/ok` to `/jwks`.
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

- **1.7.30 is one day old.** A regression in it would not have been reported yet. Mitigation: the
  full suite, the staging checks before production, and a rollback that is a plain revert. The
  issue fixes the target as the latest stable; if the owner prefers 1.7.29 (2026-11-28), only the
  constant changes. I raise it at this gate rather than choose.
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
| Route enumeration, used or refused, failing test | `packages/auth/tests/config/routes.test.ts`; the matrix in `apps/auth/tests/blocked-paths.test.ts` |
| Existing suites pass, none weakened | the porch `tests` check (api, auth, whatsapp, eval, frontend, repo-scans) and `pnpm typecheck`, `pnpm lint`, `pnpm build`; the review lists every test file changed and why |
| Schema check recorded | `better-auth-model.test.ts`, `auth-schema.test.ts`, `auth-journal-parity.test.ts`; `drizzle-kit generate` producing nothing |
| Staging and production | run with the owner after merge; recorded in the release record |
| `arch.md`, `lessons-learned.md` | the diff; `apps/api/tests/cutover-docs.test.ts` and `release-doc.test.ts` stay green |

At the `dev-approval` gate the reviewer can:

- `pnpm install --frozen-lockfile`, then `pnpm why -r @better-auth/core`: one version, 1.7.30.
- `pnpm --filter @ansari/auth test` and `pnpm --filter ansari-auth test`.
- Run apps/auth locally (`afx dev`, or `pnpm dev:auth` with a local auth database) and, with a
  signed-in session token: `GET /api/auth/token` → 200; `GET /api/auth/list-sessions`,
  `POST /api/auth/verify-password`, `GET /api/auth/callback/google`,
  `GET /api/auth/LIST-SESSIONS/`, `GET /api/auth/%6cist-sessions` → 404 with an empty body.
- Web app against that service: sign up, sign in, reset, sign out, delete the account.
- Production-shaped run (lessons: a production-only rule needs a production-shaped test): the
  built apps/auth image with `NODE_ENV=production` from a cold cache answers `/health`,
  sign-in and `/api/auth/token`.
