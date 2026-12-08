# pir-467 thread: better-auth 1.7.7 → latest 1.7.x (#467)

## 2026-12-08 plan phase

- Registry: `latest` is 1.7.30 for `better-auth`, `@better-auth/expo`, `@better-auth/api-key`
  (published 2026-12-07). `beta` is 1.8.0-beta.13, not used.
- Route enumeration (work item 4), read from the installed 1.7.7 and from the registry tarballs of
  1.7.7 and 1.7.30 with better-call's own filter (`dist/router.mjs:21-24`): 53 routed paths and 5
  server-only endpoints at both versions, empty diff. 7 are called by a client, 23 are refused
  today, 23 are routed with no client and not refused today. Full list sent to the architect and
  written in the plan.
- Two owner decisions asked for: `/get-session` (plan default: kept, the suites use it as their
  session probe) and `/ok` (plan default: refused).
- `getAuthTables()` for this configuration is identical at both versions; no migration expected.
- 1.7.30 moves `@better-auth/utils` to 0.5.2 and `better-call` to 1.4.6, and plugins take
  better-call as a peer; the single-copy check runs on the new lockfile in phase 1.
- Surprise: `afx` fails here with a better-sqlite3 ABI error under the default Node; putting the
  mise Node 22 bin directory first on PATH fixes it.
- Plan committed; waiting at `plan-approval`.
- Architect's answers (2026-12-08): `/get-session` kept in a third set, "kept, no client" (a
  follow-up will refuse it); `/ok` refused, the client-ip probe moves to `/jwks`. Conditions added
  to the plan: client history search (only the seven used paths were ever called), the table of
  in-process `auth.api` calls (none in the newly refused set; `disabledPaths` is read only in the
  router's `onRequest`), reset-link and prefix tests, `/sign-in/social` refused until #466, at
  least two commits, and the target's age: 1.7.30 is one day old, 1.7.29 is the newest release at
  least a week old; the owner chooses at the plan gate.
- Plan additions asked by the architect while at the gate: a request-shape table (Content-Type
  variants and body-less POST on the five used POST routes) measured at 1.7.7 first and run
  unchanged after the bump, because better-call 1.4.6 matches the media type exactly and admits an
  empty body with no Content-Type; and the rule for how security fixes are written in the repo
  (upstream's wording, version, whether Ansari uses the feature).
- Owner's decision at the plan gate (2026-12-08, relayed by the architect): target **1.7.29**
  (10 days old) over 1.7.30 (1 day old). Re-ran at 1.7.29 from its registry tarballs: routes (53
  routed, 5 server-only, empty diff vs 1.7.7), `getAuthTables()`, the cited lines (disabledPaths,
  bearer, to-auth-endpoints, better-call getBody and router) all match the 1.7.30 result. 1.7.29
  pulls `@better-auth/utils` 0.5.1 (not 0.5.2), `better-call` 1.4.6, `@better-fetch/fetch` 1.3.3.
  Release-notes range is now 1.7.8 to 1.7.29.

## 2026-12-08 implement phase

- Commit 89abea19: `apps/auth/tests/request-shapes.test.ts`, the five used POST routes x six
  request shapes, measured at 1.7.7 and frozen. Every caller sends exactly `application/json`.
  All four JSON spellings answer 200; neither header-less shape is a 415 at 1.7.7, because
  better-call's Node adapter hands on no body when there is no Content-Type or a zero
  Content-Length (`dist/adapters/node/request.mjs`, `get_raw_body`), so the route answers with its
  own validation (400; sign-out 200). The adapter is unchanged in 1.4.6.
- Commit 2337f497: pins to 1.7.29. One copy each of core 1.7.29, better-call 1.4.6, utils 0.5.1,
  fetch 1.3.3; lockfile integrity equals the registry for all eight. Whole porch suite green at
  1.7.29 with nothing cached; the request-shape table passed unchanged.
- ipBucket mirror (`apps/auth/src/middleware/client-ip.ts`): @better-auth/core 1.7.26 shipped
  "Fixed IPv6 addresses with a dotted IPv4 tail being misread as IPv4-mapped, so they are now
  rejected as reserved"; its `normalizeIP` now rewrites a dotted IPv4 tail into two groups
  (`replaceDottedIPv4Tail`, `dist/utils/ip.mjs`). Bisected: absent in core 1.7.25, present in
  1.7.26. Added dotted-tail cases (mapped, non-mapped, `64:ff9b::`, `2001:db8::`, uppercase) to the
  bucket table and to the test that feeds the real router. Against the old mirror: **8 failed,
  18 passed** (every pre-existing case passed; the `64:ff9b::` and `2001:db8::` forms pass either
  way because the tail is outside the /64). With the mirror updated: 49 of 49 in the file, 755 of
  755 in apps/auth. No other copy of the mirror in the tree (apps/api keys on exact addresses).

## 2026-12-08 phase 2 and phase 3 (in progress)

- Commit a3254fb9: every better-auth citation outside the specs/plans/reviews re-read in the
  installed 1.7.29 package; two moved lines corrected (`dist/api/index.mjs:169-171`,
  `create-context.mjs:212`), still-true statements relabelled 1.7.29, history left as written.
  Stale-citation scan: 18 hits before, 9 after (the 9 are deliberate: the request-shape table's
  1.7.7 measurement, four lessons-learned entries rewritten in phase 4, and `service-users.ts`'s
  version history). Scan negative-tested: 2 of 2 known-bad lines hit, 1 of 3 near misses hit
  (the third, "better-auth 1.7.7 era" prose, is a true positive of the pattern).
- Condition a, client history scan (`git log -p` of apps/frontend, apps/api/lib, apps/api/src,
  apps/whatsapp/src, apps/mcp, prototypes; `/api/auth/…` strings, the frontend client's
  `url('/…')`, `authServiceFetch('/…')`). Negative test: a planted `/api/auth/list-sessions`,
  `authServiceFetch('/revoke-session')` and `url('/get-access-token')` all hit; `/api/authority`
  and `/api/account/me` do not. On origin/develop (387 commits touching those paths; origin/main is
  an ancestor): token 11, sign-in/email 8, request-password-reset 8, sign-up/email 6,
  reset-password 6, sign-out 4, jwks 2; nothing else. This PR refuses `/sign-in/social` and
  `/callback/*`; #466 opens them again.
- Phase 3: USED_AUTH_PATHS (7), KEPT_AUTH_PATHS (`/get-session`, with its reason),
  UNUSED_AUTH_PATHS (20 exact, into BLOCKED_AUTH_PATHS and so `disabledPaths`), and
  UNUSED_PARAMETRIC_AUTH_PATHS (`/callback/:id`, `/reset-password/:token`) refused in apps/auth by
  prefix. New `packages/auth/tests/config/routes.test.ts`: frozen 53-path inventory, every routed
  path in exactly one set, no stray entry, server-only endpoints have no route, and a refused
  path (`/list-sessions`) is 404 over the handler while `auth.api.listSessions` answers in process.
  Negative proof: `/verify-password` removed from the list → "exactly one set" fails naming it
  (2 failed, 5 passed); restored → 7 of 7.
- Probes moved off `/ok` (refused) to `GET /jwks`, assertions unchanged: apps/auth
  `client-ip.test.ts`, packages/auth `rate-limit.test.ts` and `rate-limit-store.test.ts` (the last
  two were found during the work, beyond the plan's one). Negative proofs: `requireClientIp`
  removed from the auth route → 6 failed / 43 passed in client-ip; `ipAddressHeaders` set to
  x-forwarded-for → 15 failed / 34 passed in client-ip and 4 failed / 8 passed in rate-limit;
  the retention rule's window set to 1 → rate-limit-store 1 failed. All restored and green.
- Condition c in `apps/auth/tests/reset.test.ts`: the emailed link is the frontend's
  (`/reset-password?token=…`), not under /api/auth, not refused; bare POST works with the token
  in the body and in the query; GET `/reset-password/<token>` and 13 variants are an empty 404
  with no redirect and leave the token unspent; `/reset-password/`, `//`, `RESET-PASSWORD` and
  `Reset-Password/` pass the middleware and Better Auth answers an empty 404 without spending the
  token. Those four were also run against the pre-change middleware: 5 of 5 pass, same answer.
- Phase 3 committed as 0a538424 (whole suite green: api 1767+3 skipped, @ansari/auth 343,
  ansari-auth 807, whatsapp 1086, eval 145, frontend 813, repo-scans 17; lint and typecheck 0).

## 2026-12-08 phase 4

- Schema: `drizzle-kit generate` → "No schema changes, nothing to migrate"; `getAuthTables()`
  identical at 1.7.7, 1.7.29, 1.7.30. New assertion in `options.test.ts`: `validateSchema` is
  not set and the router's `ctx.checkSchema()` resolves clean against `schema.ts`. Negative
  proofs: `validateSchema: false` → fails; `users.banned` removed from `schema.ts` → fails with
  SCHEMA_MISMATCH missing-column users.banned. Both restored. (Dropping the column in the
  database instead does not trip it: the drizzle adapter's check compares schema.ts with the
  model, not the live database; the auth-schema tests cover the database.)
- Docs: arch.md (the route classification rule), lessons-learned.md (four 1.7.7 entries marked
  still true at 1.7.29 where a passing test pins them; new #467 section), lessons-critical.md
  map line, RELEASE.md "The better-auth upgrade release (#467)"; release-doc test 17/17.

## 2026-12-08 review phase

- dev-approval approved by the owner (04:29 UTC, recorded by the architect as 9aed409f).
- Review written: the release-notes table of all 199 entries of 1.7.8 to 1.7.29 (packages Ansari
  installs, deduplicated across packages) in upstream's words with whether Ansari uses each
  feature; better-call 1.4.1-1.4.6, utils 0.4.3-0.5.1 and fetch 1.3.3 from their own release
  notes; lockfile integrity per package; the cited-internals table; route sets; schema record;
  the tests changed and the negative proofs.
- Upstream issue scan against 1.7.29 (the plan's step, done at review): nothing on a feature
  Ansari configures behaving differently at 1.7.29.
