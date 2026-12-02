# Plan: Leaderboard endpoint (`/api/v1/chat/completions`): a Better Auth service key replaces the static `LEADERBOARD_API_KEY`

**Specification**: [codev/specs/441-leaderboard-endpoint-api-v1-ch.md](../specs/441-leaderboard-endpoint-api-v1-ch.md)

## Executive Summary

The spec's Approach 1: a third registry entry (`leaderboard`), a verify route that is generic over the registry's closed list of verifiable services, a per-request verify in apps/api, and limits answered as 429. The owner approved the hard switch and the initial limits (300 per minute, 50,000 a day) on 2026-11-30.

The work goes from the inside out, so each phase leaves the tree green and nothing is served differently until phase 4:

1. the registry entry, its limits, its client-id rule and the key script;
2. the verify route and its alerts;
3. apps/api's client for the verify route, and the memory of a rate-limit answer;
4. the route itself, with the static secret removed in the same commit;
5. the documents, the release notes and the production-shaped checks.

All five phases are commits in one PR. `mcp-complete` must behave exactly as before after every phase; its existing suites are the proof, and no expectation in them is changed except where a function's signature changes.

**Confirmed for this plan (security architect's ask, 2026-11-30):** nothing in apps/auth acts on a service user it does not know, on this tree and on the revision production runs (`origin/main` at `3b77c3a8`). Every reader looks one service up by a fixed name: `whatsapp` in the exchange, `ansari-mcp` in the verify route, a validated name in the script. `boot.ts` checks only that `auth.apikey` exists and that `unique(provider_id, account_id)` is present. Nothing enumerates `service` account rows. So the `leaderboard` service user and keys made before the merge (spec §7, step 1) are inert under the deployed code.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Leaderboard service: registry entry, limits, client-id rule and key script"},
    {"id": "phase_2", "title": "Verify route generic over the registry, with per-service alerts"},
    {"id": "phase_3", "title": "apps/api verify client per service, and the rate-limit answer memory"},
    {"id": "phase_4", "title": "Route key gate, attribution, and removal of LEADERBOARD_API_KEY"},
    {"id": "phase_5", "title": "Runbook, self-hosting, architecture docs, release notes and boot checks"}
  ]
}
```

## Phase Breakdown

### Phase 1: Leaderboard service: registry entry, limits, client-id rule and key script

**Dependencies**: None

#### Objective

An operator can create the `leaderboard` service user and issue, rotate, list, update and revoke its keys. Nothing verifies such a key yet.

#### Files to Create / Modify

- `packages/types/src/attribution.ts`: `LEADERBOARD_CLIENT_ID_PATTERN` and `isLeaderboardClientId` (`leaderboard`, or `leaderboard-` and a suffix; 64 characters at most; inside `CLIENT_ID_PATTERN`), beside the MCP pair.
- `packages/auth/src/index.ts`: re-export the two.
- `packages/auth/src/limits.ts`: `LEADERBOARD_KEY_INITIAL` (300 per 60 s, 50,000 a day), `LEADERBOARD_KEY_BOUNDS` (the same wide ranges, its own constant), `LEADERBOARD_VERIFY_KEY_ALERT` (200), `LEADERBOARD_VERIFY_DAILY_ALERT` (30,000), `LEADERBOARD_VERIFY_UNAUTHORIZED_ALERT` (20 per `EXCHANGE_ALERT_WINDOW`).
- `packages/auth/src/service-users.ts`:
  - `SERVICES.leaderboard`: `{ permissions: { leaderboard: ['complete'] }, prefix: 'ansari_lb_', bounds }`;
  - each entry gains **one** client-id rule, `clientId`: `null` for `whatsapp` (free, defaulting to the service name, as today); for `ansari-mcp` and `leaderboard`, the predicate and the fixed refusal text. The script (at creation) and the verify route (at verify) both read this one field, so they cannot disagree;
  - each entry gains `verify`: `null` for `whatsapp`; for `ansari-mcp` and `leaderboard`, `{ discloseLimits, alerts: { keyWindow, daily, unauthorized } }` with the numbers from `limits.ts` (`discloseLimits` is `false` for MCP, `true` for the leaderboard). This is the single place that says which services the verify route serves, and a type (`VerifiableServiceName`) is derived from it;
  - `LEGACY_PREFIXES.leaderboard = []`, and the leaderboard entries of `SECRET_SCANNING_PATTERNS` and `LEGACY_SCANNING_PATTERNS`.
- `apps/auth/scripts/service-keys.ts`: `clientIdFor` reads the rule from the registry instead of naming `ansari-mcp`; the refusal text is the entry's own. The exported `MCP_CLIENT_ID_RULE` stays, with its wording unchanged, as the `ansari-mcp` entry's text (the existing assertions on it pass untouched), and `LEADERBOARD_CLIENT_ID_RULE` is added beside it; the usage text and header comment cover `leaderboard`.
- `apps/auth/scripts/probes/service-keys-demo.ts`: only if it enumerates services.
- `docs/cutover/service-keys-runbook.md`: the secret-scanning section gains the `ansari_lb_` pattern in **both** of its tables (the patterns to register now, and the ones for after the legacy window closes), each as a last row, in registry order. Only these rows move here, because `apps/api/tests/cutover-docs.test.ts` asserts both tables against the registry with exact equality; the rest of the runbook is phase 5.
- Tests: `apps/auth/tests/service-keys.test.ts`, `apps/auth/tests/limits.test.ts`, `packages/auth/tests/unit/helpers.test.ts` (or where the attribution rules are tested), `packages/auth/tests/config/api-key.test.ts` if it pins prefixes.

#### Deliverables

- [ ] The `leaderboard` registry entry, limits and alert numbers.
- [ ] The client-id rule in `packages/types`, re-exported by `packages/auth`.
- [ ] The script issues leaderboard keys and refuses one without a valid `--client-id`.
- [ ] The `ansari_lb_` secret-scanning pattern, printed in the runbook.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] `create-service leaderboard` and `create-key leaderboard … --client-id leaderboard-islamicmmlu` produce a key with prefix `ansari_lb_<ENVIRONMENT>_`, permission `{ leaderboard: ['complete'] }` and that client id in its metadata; `list` prints it.
- [ ] `create-key` and `rotate` for `leaderboard` without `--client-id`, with `ansari-mcp-production`, or with `leaderboard_x` are refused with nothing written (row counts unchanged).
- [ ] A leaderboard key cannot be created without `--daily` (pins the plugin fact that a key with no refill is deleted at zero).
- [ ] A pasted `ansari_lb_…` key in `--name` or `--client-id` is refused.
- [ ] The leaderboard scanning pattern matches a key of every environment and no unlabelled `ansari_lb_<64 letters>`; the runbook contains its source.
- [ ] `ansari-mcp` and `whatsapp` script behaviour is unchanged: their existing tests pass untouched.
- [ ] `pnpm lint`, `pnpm typecheck` and the full `pnpm test` pass. The full suite, not only auth and packages: the runbook tables are asserted from apps/api's tests.

#### Test Plan

- **Unit:** `isLeaderboardClientId` accepts `leaderboard`, `leaderboard-islamicmmlu`, a 64-character id; refuses `leaderboards`, `leaderboard_`, `Leaderboard-x`, `ansari-mcp`, 65 characters, non-strings. Limits constants equal the approved numbers. Registry: `verify` is null for `whatsapp` only; `discloseLimits` is true for `leaderboard` only.
- **Integration (pglite, the script's real code path):** the acceptance cases above, written into the existing `service-keys.test.ts` tables so every service-wide loop (patterns, prefixes, pasted-key refusal) now includes `leaderboard`.

### Phase 2: Verify route generic over the registry, with per-service alerts

**Dependencies**: Phase 1

#### Objective

`POST /api/service/verify-key` answers for the `leaderboard` service as the spec's §3 describes, and for `ansari-mcp` exactly as it does today.

#### Files to Create / Modify

- `apps/auth/src/routes/service-verify.ts`:
  - the served sets are built once from the registry (every entry whose `verify` is not null);
  - the request's `permissions` must equal one of them exactly (same resource, same actions, same order, nothing else), which selects the service; otherwise the one 400, before any key is touched;
  - the plugin call, the owner (`findServiceUser`), the prefix (`isAcceptedKeyPrefix`) and the client-id rule all use the selected service;
  - on a plugin refusal with code `RATE_LIMITED` or `USAGE_EXCEEDED`: no relation check (any service); for a service with `discloseLimits`, answer `{ valid: false, limited: 'rate', retry_after_ms }`, read from `verified.error.details.tryAgainIn` (milliseconds; in 1.7.7 the plugin throws it under `details` and `verifyApiKey` spreads the error body, so it is one level down and not in the plugin's return type: it is read through a narrowing check on `unknown`, never a cast), as an integer clamped to zero or more and to the bounds' longest window or `{ valid: false, limited: 'budget' }`, raise `key-refused`, and do not count `unauthorized`; for a service without it, today's path (`key-refused`, `unauthorized`, the plain body);
  - a `RATE_LIMITED` refusal with no usable `tryAgainIn` is answered with `retry_after_ms: 0`, never a 500;
  - the header comment is rewritten for the registry.
- `apps/auth/src/alerts.ts`: `createVerifyAlerts(service)` builds a service's alerts from the thresholds in its registry entry (`verify.alerts`) and from `VERIFY_ALERT_LABELS: Record<VerifiableServiceName, { message, tagPrefix }>` in this file. The record is exhaustive by type, so a new verifiable registry entry does not compile until it has thresholds and labels; the route itself needs no change for it. `createMcpVerifyAlerts` stays as the MCP instance (same message `auth: MCP key verify alert`, same `mcp-verify-*` tags, same floor). The leaderboard instance uses `auth: leaderboard key verify alert` and `leaderboard-verify-*`, with the same 5-minute floor on window-volume alerts.
- `apps/auth/src/app.ts`: `VerifyOptions.alerts` becomes per service (tests inject one or both); the mount is unchanged.
- Tests: `apps/auth/tests/service-verify.test.ts`, `apps/auth/tests/service-verify-sentry.test.ts`, `apps/auth/tests/blocked-paths.test.ts` (unchanged, must pass), `apps/auth/tests/helpers/leak-scan.ts` if it lists prefixes.

#### Deliverables

- [ ] Registry dispatch on the exact permission set.
- [ ] Limit disclosure for the leaderboard; MCP bodies byte-identical.
- [ ] Per-service alerts.
- [ ] The relation check skipped for the two limit codes.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Spec test scenarios 1 to 10 and 13 pass.
- [ ] Every existing `service-verify` test for `ansari-mcp` passes with no changed expectation. A new test pins the raw response text of an MCP key at its window and at its budget as exactly `{"valid":false}`.
- [ ] The pinned plugin facts are asserted against the real plugin: a window refusal spends one unit of `remaining`; a refusal returns no key row; the wait is at `error.details.tryAgainIn` and is a number from zero to the window. A plugin upgrade that moves the field fails this test; without it every `Retry-After` would quietly become 1 s.
- [ ] A leaderboard key refused for its window with a full window still to wait answers `retry_after_ms` close to the window (not 0), proving the field is really read.
- [ ] `pnpm lint`, `pnpm typecheck` and the auth suite pass.

#### Test Plan

- **Integration (pglite, real plugin, keys through the script):**
  - valid leaderboard key → `valid: true`, `remaining` down by one;
  - unknown, revoked, and a leaderboard key whose stored prefix is another environment's → plain refusal;
  - cross-service, all three directions that matter: WhatsApp key and MCP key for the leaderboard set, leaderboard key for the MCP set → plain refusal, and the presented key's `remaining`, `requestCount` and `lastRequest` are unchanged;
  - window and budget: the two limited bodies, rows kept, no relation-check query (counted through the injected clock and a query spy on the relation check), `key-refused` once per window per code, `unauthorized-volume` not advanced;
  - the 400 table: WhatsApp's set, `{}`, both verifiable sets together, an extra action, a reordered or repeated action, a missing field; a real leaderboard key sent with each is untouched;
  - a hand-made key with the leaderboard permission owned by a non-service user; a leaderboard key with no client id and with `ansari-mcp-production` → plain refusal, and `client-id-invalid` for the last two;
  - the leaderboard service user missing or duplicated → 500 for a valid key, plain refusal for an unknown one;
  - `auth.apikey` dropped → 500 for a leaderboard request;
  - alerts: leaderboard window volume at 200, daily at 30,000 (by setting `remaining`), refusals at 20; an MCP request in the same test raises only `mcp-verify-*`.
- **Leak scan:** every response, log line and Sentry event of the above holds no key and no 16-character window of its random part.

### Phase 3: apps/api verify client per service, and the rate-limit answer memory

**Dependencies**: Phase 2 (the contract)

#### Objective

apps/api can ask about a key for a named service and gets one of four verdicts, with MCP's call site unchanged in behaviour.

#### Files to Create / Modify

- `apps/api/lib/auth-service/client.ts`:
  - `verifyServiceKey(service, key)`, where `service` is `'ansari-mcp' | 'leaderboard'`;
  - a per-service table on the apps/api side: the permission set sent, the client-id rule, and whether limited answers are inside the contract. apps/api may not import `@ansari/auth` (source-scan 3), so the sets are literals here, and a test compares them with the registry;
  - verdicts: `{ valid: true, clientId, keyId }`, `{ valid: false }`, and for the leaderboard only `{ valid: false, limited: 'rate', retryAfterMs }` or `{ valid: false, limited: 'budget' }`. `retry_after_ms` is accepted as an integer of zero or more;
  - the schemas stay strict: a limited body on the MCP path, an unknown `limited` value, an extra field, or a client id of the other service's shape is `AuthServiceUnavailableError`.
- `apps/api/lib/auth-service/limited-keys.ts` (new): the memory of a rate-limit answer.
  - `rememberRateLimited(key, retryAfterMs)` and `rateLimitedFor(key)` (remaining milliseconds, or null);
  - keyed by SHA-256 of the key, never the key; held for `max(retryAfterMs, 1000)`, capped at 24 hours (the bounds' longest window);
  - bounded like `lib/rate-limit.ts` (cleared when it passes a fixed size); expired entries are dropped on read;
  - an injectable clock and an exported `resetLimitedKeys()` for tests, so no test inherits another's memory;
  - `bearerOf(request)` moves here from `mcp-complete/route.ts`, beside `isServiceKeyShape`, unchanged (scheme case-insensitive, one token, no whitespace), so both keyed routes share one rule.
- `apps/api/src/app/api/v2/mcp-complete/route.ts`: the one call becomes `verifyServiceKey('ansari-mcp', token)`, and `bearerOf` is imported instead of defined here. Nothing else.
- Tests: `apps/api/tests/auth/verify-service-key.test.ts`, a new `apps/api/tests/auth/limited-keys.test.ts`, `apps/api/tests/helpers/mcp-key.ts` only if the signature change reaches it.

#### Deliverables

- [ ] `verifyServiceKey` per service, with the limited verdicts.
- [ ] The rate-limit answer memory.
- [ ] `mcp-complete` on the new signature.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The request body for each service is exactly its permission set; a test reads the registry (`packages/auth`, relative import, tests only) and fails if the literals drift.
- [ ] MCP path: a limited body, and a `leaderboard-*` client id, each throw `AuthServiceUnavailableError`. Leaderboard path: an `ansari-mcp*` client id throws.
- [ ] `retry_after_ms: 0` is a limited verdict, not an error; a negative, fractional or string value is an error.
- [ ] Memory: remembered for the stated time and at least one second; gone after it; a different key is not affected; the stored map holds no key text; size is bounded.
- [ ] Every `mcp-complete` suite passes with no changed expectation.
- [ ] `pnpm lint`, `pnpm typecheck` and the api suite pass (env loaded from `apps/api/.env.ci`).

#### Test Plan

- **Unit:** the verdict table against a stubbed `fetch` (every contract shape, every off-contract shape, non-200, network error, timeout); the memory with a fake clock.
- **Regression:** `mcp-complete-key.test.ts`, `mcp-complete.test.ts`, `route-persistence-rollback.test.ts` untouched and green.

### Phase 4: Route key gate, attribution, and removal of `LEADERBOARD_API_KEY`

**Dependencies**: Phase 3

#### Objective

`POST /api/v1/chat/completions` accepts a leaderboard service key and nothing else, and the static secret is gone from code and configuration. This is the commit that changes what a caller sees.

#### Files to Create / Modify

- `apps/api/src/app/api/v1/chat/completions/route.ts`:
  - `authorize()` and `timingSafeEqualStr` are deleted;
  - the gate, in order: per-IP cap (`checkRateLimit('chat-completions:' + ip, 600)`, its own bucket) → bearer (the shared `bearerOf`: the scheme stays case-insensitive, as today and as on `mcp-complete`) → the memory (`rateLimitedFor`) → `verifyServiceKey('leaderboard', token)`;
  - answers in the OpenAI shape: 401 `invalid_api_key` (today's body), 429 `rate_limit_exceeded` with `Retry-After` (seconds, rounded up, never below 1) for the per-IP cap, the memory and a rate verdict, 429 `insufficient_quota` for a budget verdict, 503 `auth_unavailable` for `AuthServiceUnavailableError`. A rate verdict is remembered before answering. The `type` and `code` of each answer are copied from the spec's §2 and §4 tables;
  - **the gate fails closed on anything unexpected.** The verify call sits in a `try`: `AuthServiceUnavailableError` is verdict `unverified`; any other throw is too, with a log line of `{name}` only and a Sentry exception. The case that matters: `config.authService` throws a plain `Error` when `AUTH_URL` and its companions are unset (a development or self-hosted server without apps/auth), and `authServiceFetch` reads it outside its own `try`. Without this, the caller would get the framework's bare 500 where today they get a clean 503. With it they get 503 `auth_unavailable` in the OpenAI shape, and the server log says `apps/auth is not configured`. The caller's body is the same as for an outage, so nothing about the server's configuration is disclosed to someone without a key;
  - the verdict (`valid`, `missing`, `refused`, `limited`, `unverified`) on a log line and a Sentry tag, with the key id when valid;
  - attribution: `client` is the key's client id; the header is parsed alone (`parseClientId`), and a malformed or different one raises `chat-completions client mismatch` at most once per key id per 5 minutes (a small bounded in-process map with an injectable clock and an exported reset for tests), with ids only;
  - the limiter's store is one map that is cleared whole when it passes 10,000 entries, so a flood of distinct IPs on either route also resets the other's counters. That can only forgive, never refuse; the counters themselves are separate. Stated in the route's comment;
  - the stale comment about authenticated callers bypassing the IP limiter is replaced; the file header says how the route authenticates.
- `apps/api/lib/config.ts`: `LEADERBOARD_API_KEY` leaves the schema; `config.leaderboard` is deleted.
- `turbo.json`: `LEADERBOARD_API_KEY` leaves `globalEnv`.
- `apps/api/.env.example`: its block is replaced by one line saying the endpoint takes a service key (see the runbook). `docs/self-hosting.md`: the variable's table row is removed here, so the schema and its documented surface change in one commit. No test forces this (`self-hosting-docs.test.ts` only checks that every schema key is documented, not the reverse); the phase 5 scan is what would catch a leftover. The prose is phase 5.
- Tests:
  - `apps/api/tests/helpers/leaderboard-key.ts` (new): the key stub for suites that test something else about the route, in the shape of `helpers/mcp-key.ts`;
  - `apps/api/tests/openai-compat.test.ts`: authenticates through the stub; the three static-secret tests and the 503 `not_configured` test are replaced by the gate's cases; the two attribution tests are rewritten for key attribution;
  - `apps/api/tests/chat-completions-key.test.ts` (new): the gate against the stubbed contract (spec scenarios 15 to 21), with `resetRateLimitStore()` between tests, and one group that runs with the `AUTH_*` variables **absent** (the shared key stub sets them, so this group does not use it);
  - `apps/api/tests/contract/leaderboard-key.test.ts` (new): the real apps/auth in process over pglite (`startAuth`), keys made with the plugin as the script makes them (spec scenario 14);
  - `apps/api/tests/auth/layer.test.ts`: the "leaderboard key on a JWT route" case presents a leaderboard-shaped key and no longer sets the variable;
  - `apps/api/tests/config.test.ts`, `apps/api/tests/boot-check.test.ts`: the variable present is ignored; absent boots;
  - `apps/api/tests/rate-limit.test.ts` or the new gate suite: the two routes' per-IP buckets are separate, using the real limiter;
  - `apps/api/tests/route-persistence-rollback.test.ts`: it posts to this route with a bearer and mocks `@/lib/config` by hand; it takes the key stub and loses the `leaderboard` config member;
  - any other suite that sets the variable or calls the route (found by search before the phase starts).

#### Deliverables

- [ ] The key gate with its four answers and the verdict record.
- [ ] Key attribution and the deduplicated mismatch warning.
- [ ] `LEADERBOARD_API_KEY` removed from the schema, `turbo.json`, the env template and the env table.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Spec test scenarios 14 to 22 pass.
- [ ] Against the real apps/auth: a valid key is served and the thread carries the key's client id, `source = 'leaderboard'`, the `leaderboard` system user; a missing key, a revoked key, a WhatsApp key, an `ansari-mcp` key and the old static secret each get the same 401 with no thread and no facilitator call; the WhatsApp and MCP keys' `remaining` are unchanged; a leaderboard key at `mcp-complete` (enforce) gets 401.
- [ ] Against the real apps/auth, a key with a small window: the first refused request is 429 with `Retry-After`; the next requests inside the window are 429 with no request reaching apps/auth and `remaining` unchanged; after the window the key is served again.
- [ ] apps/auth stopped (`deadUrl`), slower than the timeout, answering 500 or 429, and off-contract bodies → 503 `auth_unavailable`, nothing persisted, no facilitator call.
- [ ] With `AUTH_URL` and its companions unset, a request with a well-formed bearer → 503 `auth_unavailable` in the OpenAI shape (not a bare 500), nothing persisted, no facilitator call, and a log line naming the missing configuration; a request with no bearer → 401.
- [ ] A valid key with an invalid body → 400; no key with an invalid body → 401.
- [ ] A budget verdict is not remembered: the next request with that key calls apps/auth again. After a rate verdict, the first request past the stated time is verified again (the suite advances the memory's clock and resets the memory, the limiter and the warning map between tests).
- [ ] 2,000 mismatching requests with one key inside 5 minutes raise one warning; a second key raises its own.
- [ ] No capture (responses, console, Sentry) in the gate suites holds a key or a 16-character window of its random part.
- [ ] `GET` is still 200 without a key.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass.

#### Test Plan

- **Integration, stubbed contract** (pglite app database, real `verifyServiceKey` and `authServiceFetch`, facilitator spy, captured Sentry and console): the full answer table, the order of the gate (per-IP before bearer before memory before verify before body), the memory's effect on fetch counts, attribution and its warning.
- **Integration, real apps/auth** (`startAuth` over pglite, real plugin): the cross-service and revocation cases and the window case, where the stub would only prove the stub.
- **Mutation checks** on the gate, run in a scratch copy of the tree (a second `git worktree` under the scratchpad, removed afterwards), never by editing and reverting this worktree: serve on `AuthServiceUnavailableError`; treat a limited verdict as valid; drop the per-IP check; take `client` from the header. Each must turn at least one test red. The review reports which test caught which.

### Phase 5: Runbook, self-hosting, architecture docs, release notes and boot checks

**Dependencies**: Phase 4

#### Objective

Every document says what the code now does, the release can be run by an operator from `RELEASE.md` alone, and the removal and the production boot are proven by checks that can fail.

#### Files to Create / Modify

- `docs/cutover/service-keys-runbook.md`: a section "The `leaderboard` key (#441)" in the shape of the `ansari-mcp` one:
  - issuance, one key per harness, the required `--client-id`, the initial values;
  - **the first issuance happens before the merge**, from a checkout of the release commit in an off-Railway shell with `ENVIRONMENT` exported (spec §7), and why the Railway shell cannot do it yet;
  - the handoff to a harness operator: the header is exactly `Authorization: Bearer <key>`;
  - limits and what a harness sees (the 429 table, `Retry-After`, `insufficient_quota`), and that a refused attempt that reaches apps/auth spends one unit of budget;
  - alerts (`leaderboard-verify-*`), rotation, key log, the accepted residual on limit refusals.
  - The title and intro stop saying the runbook is about two services.
- `docs/self-hosting.md`: the endpoint needs a running apps/auth, the `leaderboard` service user and an issued key; that without the `AUTH_*` settings every keyed request is 503 `auth_unavailable`; and a pointer to the runbook for issuing a key. The `create-service` / `create-key` command lines themselves appear only in the runbook and `RELEASE.md`: `cutover-docs.test.ts` refuses them in any other `docs/cutover/*.md`.
- `codev/resources/arch.md`: the service-key paragraph covers both routes, the registry's `verify` property, the limited answer and the memory in apps/api.
- `codev/resources/arch-critical.md`: the JWT fact is reworded in place to name both exceptions, inside the cap (no new fact).
- `RELEASE.md`: a section for this release: keys issued before the merge as a precondition, what a harness sees if that is skipped, the window where the new apps/api is ahead of the new apps/auth (503), schedule the merge when no run is in flight, tell harness operators to switch only when both services are live, delete `LEADERBOARD_API_KEY` from Railway (owner), register the `ansari_lb_` secret-scanning pattern (owner).
- `apps/api/README.md`, `CONTRIBUTING.md`, `apps/api/CLAUDE.md` / `AGENTS.md` and any other current document that describes the endpoint's authentication or the list of services (found by search; all fixed in this commit).
- `apps/api/tests/source-scan/` (or `release-doc.test.ts` / `cutover-docs.test.ts`, whichever owns such checks): a removal scan asserting `LEADERBOARD_API_KEY` appears in no code, configuration, env template, `turbo.json` or current document. It walks tracked files only (`git ls-files`), so builder scratch files at the root of a worktree are not read. Historical records are excluded by path: `codev/specs/`, `codev/plans/`, `codev/reviews/`, `codev/state/`, `codev/projects/`, and the release-notes line that tells the owner to delete the variable (matched by an explicit allow-list entry, not a pattern).
- `apps/auth/scripts/probes/environment-boot-probe.ts` and apps/api's boot check: run, not changed, unless a case for the absent variable is missing.
- `codev/state/spir-441_thread.md`.

#### Deliverables

- [ ] The runbook's leaderboard section.
- [ ] Self-hosting, arch, arch-critical, README and release notes updated.
- [ ] The removal scan, negative-tested.
- [ ] Production-shaped boot evidence for both services.

#### Acceptance Criteria

- [ ] The removal scan passes; with a `LEADERBOARD_API_KEY` line planted in `apps/api/.env.example` it fails and names the file; with the near-miss `LEADERBOARD_API_KEYS_NOTE` in a scanned file it behaves as designed (stated in the test). Hit counts are reported in the review.
- [ ] apps/auth: the boot probe passes (`NODE_ENV=production`, a child process, cold `.turbo` and `.next` caches removed first) with `LEADERBOARD_API_KEY` absent.
- [ ] apps/api: `pnpm build` from a cold cache, then `next start` under `NODE_ENV=production` with the variable absent → `/api/health` 200 and `GET /api/v1/chat/completions` 200; repeated with the variable set → the same. Output recorded in the review.
- [ ] The existing doc tests (`cutover-docs.test.ts`, `release-doc.test.ts`, `env-templates.test.ts`, the runbook pattern tests) pass.
- [ ] `arch-critical.md` is still within its cap (10 facts, 35 lines).
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass.

#### Test Plan

- **Automated:** the removal scan and its negative tests; the doc tests.
- **Manual, recorded:** the two production-shaped boots; a read-through of the runbook section against the script's real output (run locally against pglite or a local Postgres, `ENVIRONMENT=development`).
- **After the merge to `develop` (the verify phase):** the staging run of spec scenario 25: one multiple-choice and one long-form question, a burst past the key's window, `remaining` before and after, the alerts, a revoked key. It needs a staging key issued by the operator before the merge and handed to whoever runs the burst; the builder has no access to staging's auth database. The review records the result with no key in it. Production's keys are issued only after this.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The registry refactor changes an MCP answer | Low | High | MCP suites untouched and green after every phase; raw-body pins for MCP limit refusals; `createMcpVerifyAlerts` keeps its message and tags |
| The exact-match dispatch accepts a near-miss permission set | Low | High | A table of near-misses in phase 2, each with a real key that must stay unspent |
| apps/api's permission literals drift from the registry | Low | Medium | A test compares them (phase 3) |
| The memory refuses a key that should be served | Low | Medium | Held only for the time apps/auth stated, at least 1 s; keyed per key; fake-clock tests; the real-apps/auth window test shows recovery |
| The memory or the warning map grows without bound | Low | Low | Fixed size cap, as in `lib/rate-limit.ts`; tested |
| A suite that sets the variable or calls the route is missed and fails late | Medium | Low | Search before phase 4; the full `pnpm test` is that phase's gate |
| The removal breaks an env-surface test in another package | Medium | Low | Schema, `turbo.json`, template and table row change in one commit (phase 4) |
| The staging run cannot be done before the PR merges | Certain | Medium | It is planned for the verify phase; production waits on it; stated to the architect |
| The operator has no off-Railway route to an auth database, so keys cannot be made before the merge | Low | Medium | Raised with the architect before the PR; the fallback is the spec's "step skipped" path: the endpoint is closed to harnesses until ordinary issuance |
| A check passes without running (a filter matching nothing, a warm cache) | Medium | Medium | Negative test on the scan; mutation checks on the gate; cold caches for the boot checks |

## Documentation Updates

- `docs/cutover/service-keys-runbook.md`: the leaderboard section and the `ansari_lb_` pattern.
- `docs/self-hosting.md`: the variable removed; what the endpoint now needs.
- `codev/resources/arch.md` and `codev/resources/arch-critical.md`: two routes take a service key.
- `RELEASE.md`: the release procedure and owner steps.
- `apps/api/README.md`, `CONTRIBUTING.md`, `apps/api/.env.example`, and any other current statement of the old behaviour.
- `codev/resources/lessons-learned.md`: in the review phase, if the work yields a lesson.

## Amendment A plan (2026-12-01)

Implements spec Amendment A. These are commits in PR #457 after the five phases, not new porch phases: the machine-readable phase list above is unchanged, and porch stays in `review`. Code starts only after the owner approves Amendment A.

### A-1. The `api` service (packages/types, packages/auth, apps/auth)

- `packages/types/src/attribution.ts`: `isApiClientId` replaces the leaderboard rule: the client-id pattern minus `API_CLIENT_ID_RESERVED` (`invalid`, `web`, `legacy`, `ai-skill`, `whatsapp`, `api`), minus anything starting with `askansari-` or `ansari-mcp`.
- `packages/auth`: registry entry `api` (permission `{ api: ['complete'] }`, prefix `ansari_api_`), constants renamed `API_KEY_*` / `API_VERIFY_*` with their values unchanged, scanning patterns, exports.
- `apps/auth`: alert message and tag prefix (`api-verify`), script wording and the client-id refusal, verify-route comments. No change to the verify route's logic or answers.
- **One active key per client id (spec A2a).** Registry: `api` carries `oneActiveKeyPerClientId: true` (the others `false`). `apps/auth/scripts/service-keys.ts`: for such a service, `create-key` refuses when an enabled key of the service has the same client id (read with `clientIdOf` from the keys the script already lists), naming the key id and the `rotate` and `revoke` commands; `rotate` requires `--client-id`, counts only enabled keys of that client id as "live", refuses when there is none, and prints revoke commands for those keys only. Tests run the real script against a throwaway database: refusal with nothing written, another client id issued, rotate issuing beside an active key, rotate refused with none, create-key issued after revoke, no key material in any refusal, and the `whatsapp` / `ansari-mcp` paths unchanged. Runbook: the rotation order and the two-sets-of-limits overlap.
- Tests: the existing registry, script, verify and alert tests under the new names; the client-id rule negative-tested on every reserved value, each prefix, and near-misses that must pass (`leaderboard`, `leaderboard-x`, `webapp`, `api-partner`); MCP expectations untouched.

### A-2. The generic gate and the route (apps/api)

- `lib/auth-service/api-key-gate.ts`: `checkApiKey(request, route)` returns a verdict (`valid` with the key, `missing`, `refused`, `limited` with its limit, `unverified`) and records it (`api_key_verdict` tag, `[api-key] <route> key verdict` log); `apiKeyClient` returns the key's client id and raises the mismatch warning. No error shape in the gate: the route maps verdicts to OpenAI errors.
- `lib/auth-service/client.ts`: service `api` in the contracts table.
- `v1/chat/completions/route.ts`: uses the gate; `source` and `client` are the key's client id; owner is the system user of the key's verified client id (below); the per-IP code is removed; no leaderboard wording.
- **One system user per client (owner, 2026-12-01).** `lib/auth/system-accounts.ts` gains `clientSystemAccount(clientId)`: re-checks `isApiClientId` (throws otherwise), returns the registry's `leaderboard` account for client id `leaderboard` (the one-row exception table; the registry marks that account as a client's), else `{ systemKey: 'client:<id>', email: 'client-<id>@system.ansari.chat', firstName: 'API Client', lastName: '<id>', source: '<id>' }`. `lib/db/users.ts`: `getOrCreateSystemUser` takes an account record, so the registry path and the client path share the one insert-then-re-read-on-unique-violation code. The route calls it with the gate's client id only, and caches ids per client id in a bounded map.
- Tests for it: the derivation table; the leaderboard client resolves to the row with `system_key = 'leaderboard'` and writes under an existing such row without creating another; every reserved id and every off-pattern value throws; no registry key starts with `client:` and no registry email local part with `client-`; the exception table names only client-marked registry accounts and never `ai-skill`; no two of a generated set of client ids derive the same key or email; on pglite, 20 concurrent first requests for one new client id leave one user row and one owner id on all 20 threads, and two new client ids leave two rows; a derived email already held by a row with no `system_key` fails loudly, the request is still answered and no thread is written; a request's header, query and body naming another client or `ai-skill` change neither the owner nor `source`.
- Tests: the route suite and the contract suite under the new names; two keys with different client ids each write their own `source` and `client` on thread and messages; a request header, body field or bearer text never decides either; the per-IP cases move to the middleware suite; a source scan asserts no `leaderboard` in `apps/api/src` and `apps/api/lib` outside the retained system-account entry and two comments in the facilitator, with hit counts and a negative test.

### A-3. The middleware (apps/api)

- `src/middleware.ts` (`runtime: 'nodejs'`, matcher `/api/:path*`) over a pure rule module `lib/ip-rate-limit.ts` (classify a request into exempt, keyed, token, anon; choose the 429 body), so the table is testable without Next.
- `lib/rate-limit.ts`: the fixed-window counter becomes a small factory so the middleware can hold two stores of its own (IP-keyed, token-keyed), each with its own 10,000-entry overflow; the routes' existing store and `checkRateLimit` signature are unchanged.
- `lib/config.ts`: `API_IP_RATE_LIMIT_PER_MINUTE` (integer, 1 to 100,000, default 600); root `turbo.json` `globalEnv`; `.env.example`; `.env.ci` only if a test needs a value.
- **Every middleware 429 carries the CORS headers** `next.config.ts` adds to `/api/*` today (the three `Access-Control-*` headers, from one shared constant so the two cannot drift), and a preflight to a rate-limited path answers as today.
- **No `X-Real-IP`:** such requests share `127.0.0.1` on `mw:anon` and on `mw:keyed`, and stay per token on the token row. Stated in the runbook (a private-network caller of an anonymous or keyed route would share that bucket) and tested.
- Tests driving the real middleware function, one per row of A3's table: `OPTIONS`, health, `refresh_token` (never 429 past the cap), `mcp-complete` (not counted; its own 120 unchanged and its bucket unmoved), keyed per IP whatever the bearer, token per IP and token, anon per IP, each 429 body (OpenAI, legacy, `{ detail }`) with `Retry-After` and CORS headers; `X-Forwarded-For` ignored; the no-header bucket; 10,001 distinct bearers from one address leave that address's `mw:keyed`, `mw:anon` and `legacy:login` counts unchanged; a WhatsApp-sized burst from one address through `threads/[id]/chat` with distinct users, none refused; the limit read from config (absent → 600, set → that number, invalid → boot refuses).
- Mutation checks in a scratch worktree: remove each exemption in turn and show its test fails.

### A-4. Production-shaped run

`NODE_ENV=production`, cold cache, pglite over TCP, as phase 5: with the variable absent and with it set to a small number. Recorded: the runtime the middleware runs in; a 429 from the `mw:token` row and from the `mw:anon` row each showing `Access-Control-Allow-Origin`; a preflight to a rate-limited path; `/api/health` never limited; a middleware count not moving a route's bucket (`legacy:login` still answers on its 6th request, not earlier or later, after a flood through the middleware).

### A-5. Documents

Runbook (the `api` key section: issuance with `--client-id`, the client-id rule, source, limits, the cap variable and that it must stay above the largest key window, the no-`X-Real-IP` note), `docs/self-hosting.md`, `arch.md` ("Rate limits and client IP", service keys), `arch-critical.md` (the JWT fact, the per-IP fact, the system-accounts fact), `RELEASE.md`, `apps/api/README.md`, lessons. The removal scan and doc tests follow.

- **`docs/cutover/edge-check.md`, the two-client distinctness row** (owed by the owner, needs a second network): this change widens what rests on it from the four sign-in limits to every unauthenticated request. `RELEASE.md` gets a step before production: close that row, or the owner records that it is accepted open. The builder cannot close it.

### A-6. Review record and re-review

The review document gains an Amendment A section (what changed, the runs above, mutation results); the thread is updated; the architects run a full review on the new head before the `pr` gate returns to the owner.

### A-7. The leaderboard derived like any other client (spec A6, 2026-12-02)

`lib/auth/system-accounts.ts`: remove `CLIENT_ACCOUNT_EXCEPTIONS`, the `client` marker and the `leaderboard` registry entry; `clientSystemAccount` has one path. Tests: the derivation for `leaderboard` is `client:leaderboard`; against the real database, a pre-existing `system_key = 'leaderboard'` row is left untouched and the key's threads land under a new `client:leaderboard` row with `source = 'leaderboard'`; the registry is `ai-skill` alone; the wording scan asserts zero occurrences in `src`, `lib` and `db`. Runbook, `RELEASE.md`, `arch.md`, `arch-critical.md` and the review follow.
