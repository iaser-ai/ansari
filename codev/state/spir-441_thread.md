# spir-441 thread: leaderboard endpoint → Better Auth service key (#441)

## 2026-12-01 — specify

No spec existed; drafted `codev/specs/441-leaderboard-endpoint-api-v1-ch.md` from the issue's six questions. The issue has no Baked Decisions section.

Decisions proposed in the draft (each open to the gate and the reviewers):

- New service `leaderboard`, permission `{ leaderboard: ['complete'] }`, prefix `ansari_lb_<environment>_`, `--client-id` required (`leaderboard` / `leaderboard-<suffix>`), one key per harness.
- Verify route becomes generic over a closed registry: the request's permission set must equal exactly one verifiable service's set (whatsapp is not verifiable), else 400.
- A key at its limit gets **429** in the OpenAI shape, not 401. This needs the verify route to disclose limit refusals for this service only (`{ valid: false, limited: 'rate' | 'budget' }`); MCP stays byte-identical.
- Per-IP cap of 600/min ahead of the verify (the route has none today).
- Hard switch, no dual-accept mode.
- Initial limits by judgement: 300/min, 50,000/day.

Plugin facts read from `@better-auth/api-key` 1.7.7 source (not from docs):

- verify order is lookup → enabled → expiry → permissions → budget → rate window, so **a RATE_LIMITED refusal has already spent one unit of the daily budget**;
- a refusal returns no key row, so owner and prefix cannot be checked on a limit refusal (stated as an accepted residual).

Worktree note: `node_modules` was absent at spawn; ran `pnpm install --frozen-lockfile`.

## 2026-12-01 — spec review, iteration 1

Gemini lane skipped (the `agy` CLI is not installed on this machine); Codex REQUEST_CHANGES, Claude COMMENT. All findings taken into the spec:

- `retry_after_ms` can be 0 at the window edge (plugin resets only when strictly past the window): contract is "zero or more", `Retry-After` floors at 1 s.
- Budget drain while waiting at the window: apps/api remembers a rate-limit answer per key hash for its stated time and refuses without a verify. The one exception to "no verdict cache"; it can only refuse.
- Per-IP counter is route-scoped (the limiter's store is one Map keyed by the caller's string; `mcp-complete` passes the bare IP) and per instance.
- Client-mismatch warning: at most once per key per 5 minutes.
- Alert semantics: a disclosed limit answer raises `key-refused` only, not `unauthorized-volume`; MCP unchanged.
- Relation check skipped for the two limit codes; `--daily` pinned for leaderboard keys (the plugin deletes a key that hits zero with no refill).

Rebuttal written; porch is at `spec-approval`. Waiting for the human's decision. Two questions are the owner's: hard switch vs a both-accepted period, and the limit numbers.

## 2026-12-01 — security architect's amendment to §7 (gate still pending)

§7 assumed apps/auth and apps/api deploy separately. They do not: both watch `packages/**`, so one merge deploys both. Rewritten: keys are issued **before** the merge from a checkout of the release commit (the Railway auth shell runs the old script, which does not know `leaderboard`); skipped → every harness gets 401 until ordinary issuance. The two deploys finish independently: new api ahead of new auth → 503 on keyed leaderboard requests until auth is live; MCP unaffected either way. Plan must confirm the pre-made rows are inert under the old apps/auth.

## 2026-12-01 — spec approved by the human (relayed by the security architect, 21:09Z)

Hard switch, limits 300/min and 50,000/day as proposed, two-way review accepted. `porch approve 441 spec-approval` was **blocked by the session's permission classifier** when I ran it; porch still shows the gate pending. Waiting for the human to run it or allow it.

For the plan (architect's ask), checked on the current tree: nothing in apps/auth acts on a service user it does not know. Every reader looks one service up by a fixed name (`whatsapp` in the exchange, `ansari-mcp` in the verify route, a validated name in the script); `boot.ts` only checks that `auth.apikey` exists and the `unique(provider_id, account_id)` constraint; nothing enumerates `service` account rows. Still to confirm against the revision production actually runs.

## 2026-12-01 — plan

The human ran `porch approve` for `spec-approval`. Plan drafted: five phases in one PR (registry and script; verify route and alerts; apps/api client and the rate-limit memory; the route with the removal; docs, release notes and boot checks).

Confirmed on `origin/main` at `3b77c3a8` (what production runs) as well as this tree: only by-name lookups of service users, so keys made before the merge are inert.

The staging run cannot happen before the PR merges (staging deploys from `develop`), so it is planned for the verify phase, and it needs a staging key issued by the operator.

## 2026-12-01 — plan review, iteration 1

Codex APPROVE, Claude REQUEST_CHANGES, Gemini skipped again. Taken in: the gate fails closed (503, OpenAI shape) on any throw, including `config.authService` throwing when `AUTH_*` is unset (the chat-completions handler has no top-level catch, and the key stub would have hidden this path); the plugin's wait is at `error.details.tryAgainIn`; one client-id rule per registry entry; alert thresholds live in the registry entry. Spec §4 gained one sentence for the unconfigured case.

## 2026-12-01 — plan review, iteration 2; at `plan-approval`

Codex APPROVE, Claude APPROVE (Gemini skipped). Claude's refinements folded in: phase 1 edits both runbook pattern tables and its gate is the full `pnpm test` (the tables are asserted from apps/api's tests); `bearerOf` is shared by both keyed routes and stays case-insensitive; test resets for the memory and the warning map; the removal scan walks tracked files only. Waiting for the human's decision on the plan.

2026-12-01: owner (via the security architect, 21:34Z): staging's auth database is reachable from an off-Railway shell over Tailscale, so the staging key can be issued before the merge to `develop` as planned. The plan's "no off-Railway route" risk does not apply to staging. Plan gate still pending.

## 2026-12-01 — plan approved; implement phase 1 (registry, limits, client-id rule, key script)

The human ran `porch approve` for `plan-approval`. Context was refreshed at the phase boundary; state came back from the state file.

Phase 1 built:

- `SERVICES.leaderboard` (`{ leaderboard: ['complete'] }`, `ansari_lb_`, its own bounds). Every entry now carries `clientId` (null for whatsapp; predicate and fixed refusal text for the other two) and `verify` (null for whatsapp; `discloseLimits` and the alert thresholds for the other two). `VerifiableServiceName` is derived from `verify`. Nothing reads `verify` yet: that is phase 2.
- The script's `clientIdFor` reads the registry rule. `MCP_CLIENT_ID_RULE` is now the registry entry's text, wording unchanged (a test pins the full sentence).
- Both runbook pattern tables gained the `ansari_lb_` row.

Two existing expectations had to change because `leaderboard` is now a service, not because any behaviour moved: the parser's "Unknown service" case used `leaderboard` as its unknown name (now `telegram`), and the `LEGACY_PREFIXES` pin lists the third entry.

Test-running notes for whoever comes next:

- `apps/auth/tests/service-verify.test.ts` calls `getEnv()` at collection time, so run alone it needs `apps/auth/.env.ci` loaded; without it the file fails with zero tests. Under the root `pnpm test` it is fine.
- I ran the root `pnpm test` under `apps/api/.env.ci` four times before reading the lesson that says it cannot pass that way (lessons-learned, "porch's `tests` check runs each app with its own env file, serially"). Each run died on one load timeout in a test this phase does not touch, with the load average near 19 on 4 cores: `apps/whatsapp/tests/pythonText.test.ts` (5 s), `apps/frontend/lib/worklets.test.ts` (5 s), then `packages/auth/tests/config/rate-limit.test.ts` (30 s) twice. That last file passes alone in 14 s.
- The passes that count for phase 1, each package run by itself with its own env: apps/api 1476 passed and 3 skipped; apps/auth 664; packages/auth 313; apps/frontend 813; apps/whatsapp 1086; eval 145. Lint, typecheck and build pass.

## 2026-12-01 — porch's tests check: worktree-only override (security architect's decision, 22:26Z)

`porch done 441` failed three times on the default tests check (root `npm test`, six packages in parallel on 4 cores): `@ansari/auth#test` exited 1 each time, the last from a 1-minute load of 2.97 that the check itself drove to about 16. The architect decided to restore the serial per-app check the owner approved on 2026-11-17 (pir-400 thread), which used to live in the main `.codev/config.json`; that file is absent from this checkout, and the architect is raising that with the owner.

What gates the phases of this project from here on: `.codev/config.local.json` in this worktree only (untracked, never staged), with the `tests` check set to five legs run one after the other, each `pnpm exec turbo run test --concurrency=1 --filter <app>... -- --maxWorkers=2` under that app's own `.env.ci`: api, auth, whatsapp, eval, frontend. The whatsapp leg is the architect's addition to the 2026-11-17 command.

Coverage, by `turbo --dry-run`: the legs run the same six test tasks as the root command (the auth leg carries both `ansari-auth` and `@ansari/auth`), none missing, none twice. The old check passed `--exclude='**/e2e/**'`; the new one does not, and no tracked path has an `e2e` directory but one file, so it can only run more.

Result for phase 1, one run: build pass, tests pass in 622.6 s. api 1476 passed and 3 skipped; apps/auth 664; packages/auth 313; whatsapp 1086; eval 145; frontend 813.

To list in the review: this override, and the three load-sensitive tests seen under the parallel command (`packages/auth/tests/config/rate-limit.test.ts`, `apps/whatsapp/tests/pythonText.test.ts`, `apps/frontend/lib/worklets.test.ts`).

## 2026-12-01 — phase 1 reviewed; implement phase 2 (verify route generic over the registry)

Phase 1 review: Codex APPROVE, Claude APPROVE, Gemini lane skipped (`agy` not installed). Claude's notes taken: the MCP refusal sentence is byte-identical to the pre-change file (checked against `47556d89~1`); a comment and a blank line tidied in `82b10e36`. One note carried to phase 5: `service-keys.test.ts` pins the runbook's `leaderboard` pattern row to exactly two occurrences, so the runbook section must not add a third row of that shape.

The context refresh offered at `plan-phase:phase_2` was refused (the state file was judged still being written, because I ran the execute step in the same batch as the write). Nothing was cleared; reported to the architect.

Phase 2 built:

- `apps/auth/src/routes/service-verify.ts`: the served list (`SERVED_SERVICES`) is built at run time from every registry entry whose `verify` is not null. A request's `permissions` must equal one served set exactly, which selects the service; owner, prefix and client-id rule are that service's. On the two limit codes there is no relation check for any service; a service with `discloseLimits` answers `{ valid: false, limited: 'rate', retry_after_ms }` or `{ valid: false, limited: 'budget' }` and is not counted as unauthorized; MCP keeps the plain body and its count.
- `retry_after_ms` is read from `error.details.tryAgainIn` through `unknown`, rounded up, clamped to zero and to the service's longest allowed window; no usable value is 0.
- `apps/auth/src/alerts.ts`: `createVerifyAlerts(service)` with thresholds from the registry entry and labels from `VERIFY_ALERT_LABELS` (exhaustive over `VerifiableServiceName`). `createMcpVerifyAlerts` is the MCP instance, same message and tags.
- `VerifyOptions.alerts` is now a per-service record. The one existing setup line in `service-verify.test.ts` changed to match; no MCP expectation changed.
- The failure log line is `<service> key verify failed:`; MCP's stays `mcp key verify failed:`.

How the "no relation check" claim is tested: the route's `now` option is read only by the relation check, so the new suite injects a counting clock and asserts the count does not move on a limit answer and does move on an unknown key.

Pinned plugin facts, against the real plugin (`service-verify-leaderboard.test.ts`): a window refusal spends one unit of `remaining`, returns `key: null`, and carries the wait at `error.details.tryAgainIn` as a number within the window.

Not done in this phase, on purpose: mutation checks of the dispatch. The plan schedules mutation checks in phase 4, in a scratch worktree; I will include the verify route's dispatch and disclosure there.

## 2026-12-01 — phase 2 checked and reviewed; implement phase 3 (apps/api verify client per service)

Phase 2: `porch done` passed in one run (build pass, tests pass in 629.4 s under the serial check). Codex APPROVE, Claude APPROVE, Gemini lane skipped again (`agy` not installed). Review notes taken in `4703a4c9` (two comments, one new test, one test's key window made time-independent). That commit landed after porch's phase 2 check, so the first full check covering it is phase 3's. A context refresh ran at `plan-phase:phase_3`.

Phase 3 built:

- `apps/api/lib/auth-service/client.ts`: `verifyServiceKey(service, key)`. `SERVICE_VERIFY_CONTRACTS` holds, per service, the permission set sent, the client-id rule and whether limited answers are in contract. They are literals (apps/api may not import `@ansari/auth`); `verify-service-key.test.ts` compares them with the registry by relative import: the same service names as the entries with `verify !== null`, the same permission sets, `limited` equal to `discloseLimits`, and the client-id rule agreeing with the registry's on a list of samples.
- Verdicts: valid, refused, and for the leaderboard only `limited: 'rate'` with `retryAfterMs` (an integer of zero or more) or `limited: 'budget'`. The refusal and limited bodies are strict. On the MCP path a limited body or a `leaderboard*` client id throws `AuthServiceUnavailableError`; on the leaderboard path an `ansari-mcp*` client id throws. The `'ansari-mcp'` overload's return type has no limited verdict.
- One thing left as it was: the VALID answer's schema is not strict (an unknown extra field on a valid answer is ignored), as before this spec, for both services. Making it strict would change the MCP path's behaviour, which this phase must not. The refusal and limited shapes are the strict ones.
- `apps/api/lib/auth-service/limited-keys.ts` (new): `rememberRateLimited(key, retryAfterMs, now?)` and `rateLimitedFor(key, now?)`; keyed by SHA-256 hex of the key; held for the stated time, at least 1 s, at most 24 h; cleared when it reaches 10,000 entries; expired entries dropped on read; `resetLimitedKeys()` for tests. The clock is an optional `now` argument defaulting to `Date.now()`. `limitedKeyHashes()` is exported for the tests that check what is stored.
- `bearerOf` moved there from `mcp-complete/route.ts`, unchanged; `isServiceKeyShape` stays in `client.ts`. The route's one call is now `verifyServiceKey('ansari-mcp', token)`. Nothing else in the route changed.
- Existing MCP tests: `verify-service-key.test.ts` calls changed from `verifyServiceKey(KEY)` to `verifyServiceKey('ansari-mcp', KEY)` (forced by the signature); no expectation changed. `tests/helpers/mcp-key.ts` did not need a change.

Nothing calls the memory yet: the route gate that uses it is phase 4.

Checked by hand before `porch done`: `tsc --noEmit` in apps/api clean; eslint clean on the changed source; `verify-service-key`, `limited-keys`, `mcp-complete-key`, `mcp-complete`, `route-persistence-rollback` and the source-scan suites, 241 passed and 3 skipped.

## 2026-12-01 — phase 3 checked and reviewed (iteration 1)

`porch done` passed in one run: build 41.0 s, tests 549.9 s under the serial check. This run also covers `4703a4c9`.

Reviews: Claude APPROVE, Codex REQUEST_CHANGES, Gemini lane skipped (`agy` not installed).

- Codex: the valid answer's schema was not strict, so `{ valid: true, client_id, key_id, limited: 'rate' }` would be accepted with the extra field dropped. Codex also said an existing test fails because of it; that part is wrong (the case it names had no `client_id` and was refused for that reason; the suite was green in porch's check). The point itself stands and the plan does list "an extra field" as an error, so **the valid answer is now strict for both services**. This reverses the choice recorded in the phase 3 entry above. Effect on MCP: none against apps/auth as it is, whose valid body is exactly `{ valid, client_id, key_id }`; an apps/auth that ever adds a field to it would now get 503 from apps/api until both change together, which is the same rule the refusal body already had. No existing MCP test expectation changed; two cases were added on each path (a valid answer that also says limited, a valid answer with an extra field).
- Claude's notes taken: the registry comparison now also pins the order of the permission set (apps/auth matches it in order); a test pins `LIMITED_KEY_MAX_HOLD_MS` to the longest rate-limit window any verified service's bounds allow. Left as they are: `limited-keys.ts` also holding `bearerOf` (the plan's choice), and `>=` against `rate-limit.ts`'s `>` at the size bound.

## 2026-12-01 — phase 3 reviewed (iteration 2): approved

Porch's check on the strict-schema fix: build 38.5 s, tests 268.8 s (the legs for packages the fix did not touch were replayed from turbo's cache). Porch then opened iteration 2 and asked for the build signal again; that second check was a full cache replay (2.3 s), the tree being unchanged.

Iteration 2: Codex APPROVE, Claude APPROVE, Gemini lane skipped. One note taken after the check: `rememberRateLimited` given NaN would have stored an entry that never expires. Unreachable from the schema-validated caller, but it is now held for the minimum, with tests for NaN, a negative time and both infinities. That commit is after porch's phase 3 check; verified by `tsc`, eslint and the `limited-keys` suite alone, and first covered in full by phase 4's check.

For phase 5 and the PR body: the valid verify answer is strict on both paths, which is stricter than #314 shipped. apps/auth cannot add a field to it without both keyed routes answering 503 until apps/api changes too.

## 2026-12-01 — architect requirement for phase 5; refresh at phase_4 refused

From the security architect (2026-11-30 23:37Z), on the strict valid answer: accepted, with one requirement for phase 5. "The two change together" cannot happen in one step, because apps/auth and apps/api deploy independently: a field added to any verify answer on apps/auth turns every `mcp-complete` and leaderboard request into 503 until apps/api catches up. `arch.md`'s verify-route paragraph and the comment on `verifyServiceKey` must say that a contract change ships in two releases: apps/api accepting the new shape first, then apps/auth sending it.

The context refresh offered at `plan-phase:phase_4` was refused: I edited the state file to record that message just before the execute step, and the save was judged still being written. Nothing was cleared. Reported to the architect; continuing with context intact.
