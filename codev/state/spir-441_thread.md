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

## 2026-12-01 — phase 4 built (route key gate, attribution, `LEADERBOARD_API_KEY` removed)

A context refresh ran at `plan-phase:phase_4` before any phase 4 work (the redo the architect advised).

Built, in `08fc6a3c`:

- `apps/api/src/app/api/v1/chat/completions/route.ts`: `authorize()` and `timingSafeEqualStr` are gone. POST runs the per-IP cap (`checkRateLimit('chat-completions:' + ip, 600)`), then the gate: `bearerOf` → `rateLimitedFor` → `verifyServiceKey('leaderboard', token)`, with a rate answer remembered before it is returned. Answers, all `{ error: { message, type, code } }`: 401 `invalid_request_error` / `invalid_api_key` (today's body); 429 `rate_limit_error` / `rate_limit_exceeded` with `Retry-After` (per-IP cap, the memory, a rate verdict); 429 `insufficient_quota` / `insufficient_quota` with no `Retry-After` (budget); 503 `server_error` / `auth_unavailable`. The verdict (`valid`, `missing`, `refused`, `limited`, `unverified`) is on the log line `[leaderboard] chat-completions key verdict` and the Sentry tag `leaderboard_key_verdict`, with the key id when valid. A request stopped by the per-IP cap records no verdict (the key is never looked at), as on `mcp-complete`.
- Fail closed: the memory read and the verify sit in one `try`. `AuthServiceUnavailableError` → `unverified` with a warn line carrying the status. Any other throw → the same 503, a `console.error` with the error's name only, and a Sentry exception. When the cause is that `AUTH_URL` and its companions are unset, the log line says `apps/auth is not configured (AUTH_URL and its companions)`; the route learns that by asking `config.authService` again, not by reading the error's message.
- Attribution: `client` is the key's client id. The header is parsed alone; a malformed or different one raises `chat-completions client mismatch` with tags `{ client, header_client }`, at most once per key id per 5 minutes. `?src=` is ignored.
- `LEADERBOARD_API_KEY` left `apps/api/lib/config.ts` (schema and `config.leaderboard`), `turbo.json` `globalEnv`, `apps/api/.env.example` (one line pointing at the runbook) and the env table in `docs/self-hosting.md`. The self-hosting prose is phase 5.

One choice that departs from the plan's wording: the plan puts the mismatch-warning map "in the route" with "an exported reset for tests". A Next.js route file may export only its handlers and route config, so the map is its own module, `apps/api/lib/auth-service/mismatch-warnings.ts` (`shouldWarnMismatch(keyId, now?)`, `resetMismatchWarnings()`), beside `limited-keys.ts`. It is cleared whole at 1,000 key ids, which costs one extra warning per key.

Tests:

- `tests/chat-completions-key.test.ts` (new, 60 cases): the gate against the stubbed contract, with the real verify client, limiter, memory and warning map; scenarios 15 to 21, including the group with `AUTH_*` absent, both directions of the per-IP bucket separation against `mcp-complete` with the real limiter, 2,000 mismatching requests, and a leak scan with its negative control.
- `tests/contract/leaderboard-key.test.ts` (new, 11 cases): the real apps/auth in process over pglite, keys made with the plugin using the body the script sends. Served key and its thread; missing, unknown, revoked, WhatsApp, `ansari-mcp` and the old static secret → the same 401, the other services' key rows unchanged; a leaderboard key at `mcp-complete` → 401, unspent; a key with a window of 2; a key at its budget; apps/auth stopped → 503.
- `tests/auth/mismatch-warnings.test.ts` (new); `tests/helpers/leaderboard-key.ts` (new stub, which answers only the leaderboard's permission set and passes anything else on, so it can sit after the MCP stub in a suite that calls both routes).
- Changed: `openai-compat.test.ts` (through the stub; the three static-secret tests and the 503 `not_configured` test replaced; the two attribution tests rewritten for the key), `route-persistence-rollback.test.ts` (the stub; `leaderboard` gone from its config mock), `auth/layer.test.ts` (a leaderboard-shaped key; the variable no longer set), `config.test.ts` and `boot-check.test.ts` (the variable set is ignored, even at a value the old schema refused; absent boots). No MCP test expectation changed.

A plugin fact the real-auth suite found and now pins: the plugin's window frees strictly after `lastRequest + window`, and at exactly that millisecond it refuses with zero milliseconds left. `Retry-After` is rounded up to whole seconds, so a caller that waits exactly the stated seconds and lands on that millisecond gets one more 429 with `Retry-After: 1`, and that verify costs one unit of budget. A real caller arrives later than the edge by its own latency. This is the zero the spec's "never below 1 second" rule exists for. For the phase 5 runbook: worth one sentence.

Mutation checks, run in a scratch `git worktree` under the scratchpad (removed afterwards), one change at a time, the unchanged tree green first and the runner refusing an unknown name:

| Mutation | Result | First test that caught it |
|---|---|---|
| Gate serves on `AuthServiceUnavailableError` | caught, 17 tests | "a 500 → 503 auth_unavailable, no thread, no model call" |
| A limited verdict treated as valid | caught, 14 | "rate, 1500 ms left → 429 rate_limit_exceeded with Retry-After 2" |
| Per-IP check dropped | caught, 3 | "600 a minute per IP, then 429 before the bearer is read and with no fetch" |
| `client` taken from the header | caught, 4 | "a different X-Ansari-Client → the key's client, one warning with both ids" |
| Rate answer not remembered | caught, 6 | "after a rate answer the key is refused with no fetch until the stated time…" |
| Memory not read | caught, 6 | same |
| Budget answer remembered | caught, 2 | "budget → 429 insufficient_quota with no Retry-After, and it is not remembered" |
| No warning deduplication | caught, 1 | "2,000 mismatching requests with one key inside 5 minutes raise one warning…" |
| `Retry-After` without the floor of 1 | caught, 2 | "rate, 0 ms left → 429 rate_limit_exceeded with Retry-After 1" |
| One per-IP bucket for both routes | caught, 2 | "this route's requests do not move mcp-complete's counter for the same IP, and the reverse" |
| Unexpected error rethrown (bare 500) | caught, 2 | "any other failure of the check → the same 503 (never a bare 500)…" |
| A refused verdict remembered | caught, 1 | the leak scan's sequence (its fetch count) |
| An invalid body answered 400 before the key | caught, 4 | "a request without a key is refused before the body is read…" |
| The body read (through a clone) before the key, no answer changed | **not caught** | none: no response differs, and the tests watch `request.json`, not a clone |
| Verify route: limits disclosed for MCP | caught, 5 | "an MCP key at its window and at its budget → exactly {"valid":false}…" |
| Verify route: a disclosed limit counted as unauthorized | caught, 1 | "neither limit answer counts toward unauthorized-volume…" |
| Verify route: relation check on a limit code | caught, 3 | "at its window → { valid: false, limited: "rate", retry_after_ms }…" |
| Verify route: a permission set that merely contains a served resource | caught, 4 | "an extra permission → the one 400, no plugin call, the key row unchanged" |

17 of 18 caught. The one that survived changes no answer; I left it.

Checked by hand before `porch done`: `tsc --noEmit` in apps/api clean; eslint clean on `src/app/api/v1`, `lib/auth-service` and `lib/config.ts` (the tests directory is outside the lint config); the new and changed suites, and the doc, source-scan, env and MCP suites (24 files, 550 passed, 3 skipped). `4df132a5` (the NaN hold, committed after phase 3's last check) is first covered in full by this phase's `porch done`.

## 2026-12-01 — phase 4 checked and reviewed (iteration 1): approved

`porch done` passed in one run: build 44.2 s, tests 633.9 s under the serial check. This run is also the first full check covering `4df132a5`.

Reviews: Codex APPROVE (no issues), Claude APPROVE (five comments, none blocking), Gemini lane skipped (`agy` not installed).

Claude's notes taken, in test files only, after porch's check (verified by `tsc --noEmit` and the two suites alone, 46 passed; first covered in full by phase 5's check):

- `auth/layer.test.ts`: the "a user JWT is never verified" case now states its premise, that a JWT is longer than `SERVICE_KEY_MAX_LENGTH`, so the route refuses it before any call.
- `contract/leaderboard-key.test.ts`: the leak scan now covers every test's Sentry calls. They were cleared before each test, so only the last test's were scanned.

Left as they are: a Sentry exception on every keyed request while apps/auth is not configured (the plan asks for it; production cannot boot in that state, and the per-IP cap bounds it); the mismatch warning firing before the body is validated (the gate comes first, on purpose).

**For phase 5:** the removal scan must allow `apps/api/tests/config.test.ts` and `apps/api/tests/boot-check.test.ts` by name. They hold the literal `LEADERBOARD_API_KEY` because this phase's acceptance criteria require a test that the variable, when set, is ignored. Two named entries with the reason, not a looser pattern.

## 2026-12-01 — phase 5 built (docs, release notes, removal scan, boot checks)

Written after a context refresh, from the state file and the plan.

Docs:

- `docs/cutover/service-keys-runbook.md`: the title and intro name three services; a new section "The `leaderboard` key (#441)" (issuance before the merge from an off-Railway checkout, the handoff to a harness operator, limits and the answer table, what a refusal costs, alerts, rotation, key log). It states the three facts the plan does not: the header is exactly `Bearer <key>`; with several apps/api instances a few refused attempts per window still spend a unit each; the window edge (one more 429 with `Retry-After: 1`). The alerts text names `auth: leaderboard key verify alert` and `leaderboard-verify-<kind>`. No third pattern row was added (apps/auth's test pins two).
- `docs/self-hosting.md`: a section for the endpoint (apps/auth, the service user, an issued key; 503 without the `AUTH_*` settings; a pointer to the runbook, no command lines). The verify-route paragraph of the MCP section no longer says the route serves one permission set.
- `codev/resources/arch.md`: the service paragraph names three services; the verify-route paragraph describes the closed list by the registry's `verify` property; a new paragraph for the leaderboard key (the limited answer, the memory, attribution, alerts). `arch-critical.md`: the JWT fact reworded in place for two keyed routes (10 facts, 25 lines).
- The architect's requirement of 2026-11-30: a verify-contract change ships in two releases (apps/api accepting first, then apps/auth sending). Stated in `arch.md`, in `RELEASE.md` and in the comment on `verifyServiceKey`.
- `RELEASE.md`: "The leaderboard key release (#441)", eight ordered steps and the skipped-step, rollback and two-release notes. `apps/api/README.md`: the endpoint's row. `CONTRIBUTING.md` and `apps/api/CLAUDE.md` / `AGENTS.md` say nothing about the endpoint's authentication; unchanged.

The removal scan (`apps/api/tests/source-scan/removed-variable.test.ts`, helpers in `scan.ts`) reads every file `git ls-files` prints. Result on the tree: **0 hits in 1,558 current files (2,319 tracked, 761 historical records excluded by path, 3 of 3 allowances used)**. The allowances are the one exact `RELEASE.md` line that tells the owner to delete the variable, and `config.test.ts` and `boot-check.test.ts` by name. The test fails if an allowance stops being needed. Negative tests: the variable planted in `apps/api/.env.example` (in memory) is reported under that file; the plan's near-miss `…S_NOTE` is a hit by design (any name built on the removed one counts, in any case); `LEADERBOARD_KEY_INITIAL` and four other resembling names are not hits. To keep the name out of current docs, the runbook, the self-hosting guide and `arch.md` describe the variable without naming it.

A cache fact: a scan over the whole tree is only as fresh as its turbo inputs. `apps/api/turbo.json` (both lists, pinned equal) gained the root and per-app markdown, the env templates, the Dockerfiles and `codev/resources`. A tracked file outside the inputs is read on a cold run but does not rerun the scan from a warm cache; the test's header says so.

Doc tests added: the runbook's leaderboard section and the release section (`cutover-docs.test.ts`, 8 cases, values read from `limits.ts`, the route and `alerts.ts`), the self-hosting section (2 cases).

Production-shaped boots, both from a removed build directory, built directly (no turbo cache involved), each process started with an explicit environment:

```
apps/auth (dist/index.mjs, environment-boot-probe.ts, unreachable database, the variable absent):
PASS  NODE_ENV=production ENVIRONMENT=(absent) → refused (names: ENVIRONMENT)
PASS  NODE_ENV=production ENVIRONMENT=development → refused (names: ENVIRONMENT)
PASS  NODE_ENV=production ENVIRONMENT=prod → refused (names: ENVIRONMENT)
PASS  NODE_ENV=production ENVIRONMENT=staging → listened
PASS  NODE_ENV=production ENVIRONMENT=production → listened

apps/api (next start on the built app, env -i, NODE_ENV=production ENVIRONMENT=staging, unreachable database):
LEADERBOARD_API_KEY absent                          → /api/health 503, GET /api/v1/chat/completions 200, POST without a key 401 invalid_api_key
LEADERBOARD_API_KEY set (not deleted yet)           → the same three answers
LEADERBOARD_API_KEY set to a value the old schema refused ("short") → the same three answers
control, ENVIRONMENT=development (boot check must refuse) → 500 on all three, 12 validation lines in the log
```

**Deviation from the plan's wording:** the plan asks for `/api/health` 200. That needs a Postgres server; this machine has none (no server binaries, and the Docker socket is not permitted to this user). The run uses an unreachable database, as #314's review did: 503 is the health route's answer for "booted, database down", and the control case shows what a failed boot check looks like (500). The 200 is for the staging run in the verify phase.

The runbook section was read against the script's real output: every leaderboard command run against a throwaway in-process database (a temporary copy of `service-keys-demo.ts`, removed afterwards). The refusals without `--client-id` (on `create-key` and `rotate`), with an `ansari-mcp-*` id and without `--daily`, the `ansari_lb_development_` prefix, `list` printing `client_id`, and `update-limits` setting today's remaining budget all match what the section says.

Checked by hand before `porch done`: `pnpm lint` and `pnpm typecheck` (8 of 8 tasks each); apps/api's doc, scan and turbo-input suites (9 files, 245 passed); apps/auth's `service-keys.test.ts` (156 passed).

## 2026-12-01 — phase 5 checked; reviews iteration 1: Codex requested two changes, both made

`porch done` passed in one run (build 40.0 s, tests 334.3 s). Reviews: Claude APPROVE (four comments, none blocking), Codex REQUEST_CHANGES (two issues), Gemini lane skipped (`agy` not installed).

**Codex 1, the scan's cache inputs: accepted.** The first version listed only the likely places and said in a comment that a file outside them could be replayed stale. Now every scanned file is in the hash of both `ansari-api#test` and `ansari-api#test:coverage`. Measured with `turbo run test test:coverage --filter ansari-api --dry=json`: 1,559 scanned files, 0 missing from either task's inputs. A new test asserts it file by file and names any file no glob covers, so a new top-level directory fails the scan instead of sitting outside the hash.

What I learned doing it: **a turbo input glob hashes files git ignores.** `apps/*/*` took in `apps/api/tsconfig.tsbuildinfo`, `.claude/**` the worktree's local settings and hooks, and `$TURBO_ROOT$/*.md` the builder's own scratch files. Any of those would make the API test task miss its cache after every typecheck or state write. So the globs are shaped after tracked files (by extension, by name, by source directory), and the comment in `apps/api/turbo.json` says not to widen one over a directory that holds build output. One generated file is still hashed (`apps/frontend/uniwind-types.d.ts`, stable content); the `packages/**` entry that predates this work already hashes a few `node_modules/.bin` and `.turbo` files.

Also verified: CI restores no turbo cache (`ci.yml` caches the pnpm store only), so every CI run reads every tracked file whatever the inputs say.

**Codex 2, `/api/health` 200: accepted, and done.** There is still no Postgres server on this machine, but pglite can be served over TCP: `@electric-sql/pglite-socket`, installed into the scratchpad (nothing added to the repository), listening on 127.0.0.1. apps/api rebuilt from a removed `.next`, then `next start` with an explicit environment:

```
apps/api (next start, env -i, NODE_ENV=production ENVIRONMENT=staging, DATABASE_URL = the pglite socket server):
LEADERBOARD_API_KEY absent                                           → /api/health 200, GET /api/v1/chat/completions 200, POST without a key 401 invalid_api_key
LEADERBOARD_API_KEY set (not deleted yet)                            → 200, 200, 401
LEADERBOARD_API_KEY set to a value the old schema refused ("short")  → 200, 200, 401
control, ENVIRONMENT=development (the boot check must refuse)         → 500, 500, 500
```

This replaces the deviation recorded in the entry above: the plan's criterion is met as written. (My first try at it answered 503 because the server had failed to bind a port still in use; the script now waits for `select 1` before starting.)

**Claude's comments.** Taken: the `RELEASE.md` owner step is wrapped like the rest of the file, and the allowance is its first line (the only one that names the variable). Left: the file-count floors stay plain numbers (the new coverage test is the stronger check); the variable being named in one current place only is the scan's intent.

Scan result after these changes: 0 hits in 1,559 current files (2,320 tracked, 761 records excluded, 3 of 3 allowances used).

## 2026-12-01 — phase 5, reviews iteration 2: one real defect in the release notes, fixed

Porch's check on the iteration 1 fixes passed in one run (build 40.2 s, tests 334.0 s). Reviews: Claude APPROVE, Codex REQUEST_CHANGES, Gemini skipped.

Codex found a defect I wrote: `RELEASE.md` step 7 told the owner to delete the variable "on staging and on production" in a procedure that runs once per environment. Done at staging's release, that would have removed the secret the old code still serving production compares against, and closed the production endpoint. The step now deletes it in that environment only, after its release is settled, and says production's stays set until production's own release. A doc test pins it.

## 2026-12-01 — phase 5 approved (reviews iteration 3)

Porch's check passed in one run (build 38.3 s, tests 332.7 s). Codex APPROVE (no issues), Claude APPROVE, Gemini skipped. Claude's two non-blocking notes, for the review document: the wide inputs make `ansari-api#test` miss its local cache on almost any change, so a dedicated uncached scan task is worth considering later; `legacy/*/*` and `legacy/*/.*` are the broad shape the comment warns against (accepted there because `legacy/` apps are outside the workspace and are not built here).

## 2026-12-01 — review phase: review document, lessons, PR

The context refresh offered at `enter:review` was refused ("still being written when the wait expired"), though the state file had been written once and left untouched for 150 seconds before the execute step. Nothing was cleared; reported to the architect. This is the third refusal of the project and the first without an edit near the execute step.

Written: `codev/reviews/441-leaderboard-endpoint-api-v1-ch.md` (spec compliance, the scan's counts, both boot outputs, the mutation table, every review round, the flaky tests and the check override). Lessons routed to `lessons-learned.md` as a new section (eight lessons), the (spec 314) "change together" lesson corrected to the two-release rule, and the hot map entry extended in place. The one open criterion is the staging run, which is the verify phase's.

## 2026-12-01 — at the `pr` gate; the architect's integration review

PR #457 opened against `develop`. PR reviews: Codex APPROVE, Claude APPROVE, Gemini skipped. One doc sentence corrected from Claude's notes (a key revoked while remembered as rate-limited gets 429 until the time passes). CI green.

The security architect's integration review (PR comment) found no blocking defect and asked for three comment-and-doc changes, all made: the two-release rule stated at the verify answer sites in `service-verify.ts` and beside the byte-identical assertions in both verify test files; the runbook says the 600 a minute cap is per client IP, per apps/api instance and shared by every harness behind that IP; the review records that the relation check is skipped for the limit codes on the MCP path too. The architect files the two follow-ups. For the staging run: the bearer parser is tighter than the old route's (several spaces or a tab after `Bearer` used to pass).

## 2026-12-01 — Amendment A: the owner's redesign at the `pr` gate

The owner asked, in my session, for three changes before the gate: the endpoint is reached with an API key and the leaderboard is one client among several (no leaderboard wording in apps/api); the stored `source` comes from the key; the per-IP limit is service-wide middleware. The security architect withdrew the `pr` gate on `62cb70c1` and asked for a spec amendment first. Further owner decisions arrived through the architect: one system user per client (not one shared account), and one active key per client id.

Spec Amendment A and its plan were written and approved by the owner as a whole at `76065ee3` (commits `2d92c143`, `94a455b1`, the design-review amendment, `b7fc012b`, `76065ee3`). Rulings on the way: `mcp-complete` keeps its limit in its route (byte-identical answers); rotation is bound to the script's existing `rotate` command, not a new flag; the non-atomic one-active-key check is accepted as stated; token buckets get a store of their own (security architect's required change); middleware 429s carry the CORS headers, the no-`X-Real-IP` bucket is stated and tested, and the edge-check two-client row becomes a release step (architect main).

What was built:

- **Service `api`** replaces `leaderboard` everywhere it was a service: registry entry, permission `{ api: ['complete'] }`, prefix `ansari_api_`, constants `API_KEY_*` / `API_VERIFY_*`, alert message and tags. No key was ever issued under the old names. The client-id rule is now "names the client": the client-id pattern minus a reserved list (`invalid`, `web`, `legacy`, `ai-skill`, `whatsapp`, `api`) and the `askansari-` and `ansari-mcp` prefixes.
- **One live key per client id**: registry flag `oneActiveKeyPerClientId` (true for `api` only); `create-key` refuses, `rotate` counts only that client's enabled keys.
- **apps/api**: a generic gate `lib/auth-service/api-key-gate.ts` (verdicts, no error shape); the route maps verdicts to OpenAI errors; `source` and `client` are the key's client id; the owner is that client's system user (`clientSystemAccount`: `client:<id>`, with client id `leaderboard` sent to the existing account), cached per client in `lib/db/client-owners.ts`.
- **Middleware** `src/middleware.ts` over `lib/ip-rate-limit.ts`, two stores from a new `createRateLimiter` factory, `API_IP_RATE_LIMIT_PER_MINUTE` in config, `turbo.json` and `.env.example`, CORS headers from one constant shared with `next.config.ts`.

Surprises:

- **A spec-300 test pinned "there is no Next.js middleware in front of the routes"** (`tests/auth/layer.test.ts`). The owner's request contradicts it directly. I replaced it with what it protected: the one middleware imports nothing that authenticates and calls nothing (an import list and a pattern scan). Told the architects.
- The spec said `{ "detail": "Too many requests" }` outside `/api/v1/`. The legacy layer's own 429 text is `Too many requests. Please try again later.`; I used that one text everywhere outside `/api/v1/`, so there is one `{detail}` body and the sign-in clients see the string they already parse. A test pins the two equal.
- An existing source scan forbids the word "whatsapp" anywhere in apps/api `src` and `lib`; my first comment in the rule module named the service and failed it. Reworded.
- `API_IP_RATE_LIMIT_PER_MINUTE=0` in a production-shaped run: the boot check refuses ("Failed to prepare server … Environment validation failed", naming the variable), and, as for every invalid env on this server, the process stays up answering 500 to everything, the health check included. So a deploy with a bad value never goes live. I had written "does not boot"; the accurate words are "the boot check refuses and the health check fails".
- A 64-character client id gives a 71-character email local part for the derived account. Nothing validates it: `users.email` is `text`, apps/auth holds no account for the address, and nothing mails `@system.ansari.chat`. Stated in the code and tested.
- `refresh_token` with an empty body answers 500 (an unparseable body falls into the route's catch-all). Pre-existing and unrelated to the middleware; seen in the first production-shaped run, where I had sent no body. Not changed here.

## 2026-12-01 — Amendment A: the review round on `02ee70ee`

Both architects reviewed `02ee70ee` (Codex and Claude lanes each; Gemini skipped again). Security: nothing blocking, four small fixes. Main: changes requested, design accepted, three required items. All done in one head.

- **Path variants of the keyed route (main's question).** A production-shaped run with each request under a different made-up bearer showed that only the canonical spelling reaches the handler: encoded letters, an encoded slash, upper case, dot segments and a malformed escape are 404 from the router; doubled and trailing slashes are a 308 to the canonical path; `/API/V1/…` is 404 and never enters the middleware (the matcher is case-sensitive). So there was no bypass. I changed the classification anyway so the bound does not rest on the router: everything under `/api/v1/`, on the path decoded, lower-cased and with slashes and dot segments resolved, is keyed, and an undecodable path is keyed too. The exempt paths stay exact matches, where a variant only loses the exemption.
- **Three stores**, one per rule: anonymous buckets grow with real traffic, and 10,000 distinct addresses would have cleared the keyed count with them.
- **Rates per minute.** The cap is per minute and a key's window is 1 s to 24 h, so "`--rate-max` below 600" was the wrong rule: 500 per 5 s is 6,000 a minute. The script now prints an `api` key's rate per minute and warns when it is not below the default cap. It warns and does not refuse: apps/auth cannot read apps/api's variable, and the operator may already have raised it.
- A refusal by the middleware is logged at most once per rule per minute.
- The removal scan's `RELEASE.md` allowance no longer pins the step number.

Two slips of mine, both harmless and both in the session shell: a `pkill -f` whose pattern matched its own shell killed a compound command before it ran (twice; nothing was half-done either time), and a heredoc without quotes ran backticks from a document as commands and failed before writing anything. After the first I wrote such scripts to files.

A mutant inside `packages/auth` did not take effect in the scratch worktree, because its `node_modules` symlinks resolve `@ansari/auth` to this worktree. The mutant was moved to the caller in apps/auth, where it is caught.

## 2026-12-02 — A6: the leaderboard is derived like any other client

The owner, reading `system-accounts.ts` in my session, asked what the `client` flag was for, then what system accounts are for at all, and decided: the leaderboard should be derived like any other client. That reverses requirement (1) of the decision relayed on 2026-12-01 (the leaderboard key keeps writing under the existing `leaderboard` system user).

Done: the exception table, the `client` marker and the registry's `leaderboard` entry are gone; `clientSystemAccount` has one path; the registry is `ai-skill` alone. No data is touched: the old row and its threads stay, the new threads go under `client:leaderboard`, and `source` is `leaderboard` on both sides of the release. apps/api's `src`, `lib` and `db` no longer contain the word at all.

The owner also asked whether `ai-skill` (the owner of `/v2/mcp-complete`'s threads) should become a client too. Answered, not acted on: it would change `mcp-complete`'s stored `source` and owner, and the standing order is that `mcp-complete` and its tests stay untouched in this PR. It belongs with the follow-up that converges the two keyed routes (#459).

## 2026-12-02 — merged; verify

The owner approved the `pr` gate on `eacca4a1`; `porch approve` worked in this session this time. Porch then pushed its own status commit, which restarted CI; I merged PR #457 (regular merge commit `5db988f8`) once CI was green on that head.

Staging's key was issued after the merge, by the owner's choice (no API clients on staging). My outside checks before the key existed (health 200, keyless POSTs 401) could not tell the new code from the old, and I said so rather than call the deploy confirmed. A probe I tried for that purpose, 40 keyless POSTs on the theory that the old route limited them at 30 a minute, proved nothing: the old route had no such limit. I should have read the old route before sending them.

The owner then reported, through the architect: "created and tested service key in staging". That is the staging run on record. The owner did not itemise it, and the review lists each of scenario 25's items and the streamed chat turn as not itemised. I ran none of them: no staging key was given to me.

From 2026-12-02 the owner wants no AI attribution on commits or PR text. The commits after the merge carry none.

The commits made after the merge (porch's status commits, the review's verify record, this entry) are on `builder/spir-441` and reach `develop` through a small follow-up PR: the first PR is merged and cannot carry them.

The owner then itemised the run through the architect: normal requests with the new key, served; the burst to 429, the revoked key and the streamed chat turn not run. The review now lists those three as open before production and none as passed. The owner also states the removed variable was never set on staging, only on production: the spec's line that it was set on both was an inference from a 401 and is noted as contradicted. Follow-up PR #461 carries the post-merge commits to `develop`.
