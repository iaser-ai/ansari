# Review: Leaderboard endpoint takes a Better Auth service key (#441)

## Summary

`POST /api/v1/chat/completions` no longer compares a bearer against the static `LEADERBOARD_API_KEY` secret. It takes a `leaderboard` service key, one per harness, issued by `apps/auth/scripts/service-keys.ts` and verified at apps/auth on every request, as `/api/v2/mcp-complete` has done since #314. The verify route became generic over a closed registry of services, and a key at its own limit is answered 429 (not 401) so a harness waits instead of failing. Built in five phases, one PR, no database migration. The staging run (scenario 25) is in the verify phase, after the merge.

## Spec Compliance

- [x] A valid leaderboard key is served with today's body; `client` is the key's client id, `source = 'leaderboard'`, under the `leaderboard` system user (Phase 4)
- [x] Missing, malformed, unknown, revoked, WhatsApp, `ansari-mcp` keys and the old static secret get the same 401, with no thread and no model call; the other services' budgets are unspent (Phases 2, 4)
- [x] A leaderboard key at `/api/v2/mcp-complete` (enforce) gets 401 (Phases 2, 4)
- [x] While a key is at its window, repeated requests make no call to apps/auth and spend no budget beyond the first refusal per apps/api instance per window (Phases 3, 4)
- [x] Leaderboard traffic does not count against `mcp-complete`'s per-IP cap, and the reverse (Phase 4)
- [x] 429 `rate_limit_exceeded` with `Retry-After` at the window; 429 `insufficient_quota` at the budget; nothing persisted; the key row kept (Phases 2, 4)
- [x] apps/auth unreachable, timing out, 5xx or outside the contract → 503 `auth_unavailable` (Phases 3, 4)
- [x] The per-IP cap answers 429 before any call to apps/auth (Phase 4)
- [x] The verify route answers 400, no key touched, for any permission set that is not exactly one verifiable service's (Phase 2)
- [x] The verify answers for `ansari-mcp` are byte-for-byte what they were; no MCP test expectation changed (Phases 2, 3)
- [x] A key with a missing or off-rule client id is refused and raises `client-id-invalid`; the script refuses to create one (Phases 1, 2)
- [x] A key whose stored prefix names another environment is refused (Phase 2)
- [x] `service-keys.ts` creates, rotates, lists, updates and revokes leaderboard keys; `list` shows the client id (Phase 1; run against a throwaway database in Phase 5)
- [x] Leaderboard alerts fire with their own thresholds and tags; MCP alerts unchanged (Phase 2)
- [x] No response, log line, Sentry event or column holds a key or a 16-character window of it (leak scans, Phases 2 and 4)
- [x] `LEADERBOARD_API_KEY` appears nowhere current; a tested scan proves it (Phases 4, 5)
- [x] Both services boot under `NODE_ENV=production` from a cold build with the variable absent, and apps/api with it present (Phase 5)
- [ ] The staging run with an issued key: **not yet done.** Staging deploys from `develop`, so it runs in the verify phase and needs a staging key issued by the operator before the merge. Production's keys are issued only after it.
- [x] Runbook, self-hosting guide, arch docs and release notes updated (Phase 5)

### The removal scan (scenario 24)

`apps/api/tests/source-scan/removed-variable.test.ts`, over every file `git ls-files` prints:

```
[source-scan] LEADERBOARD_API_KEY: 0 hits in 1559 current files (2320 tracked, 761 historical records excluded, 3 of 3 allowances used)
```

- Excluded by path: `codev/specs/`, `codev/plans/`, `codev/reviews/`, `codev/state/`, `codev/projects/`.
- Allowed, each by an explicit entry: the first line of `RELEASE.md` step 7 (exact line), `apps/api/tests/config.test.ts` and `apps/api/tests/boot-check.test.ts` (they pin that the variable, when still set, is ignored). The test fails when an allowance stops matching anything.
- Negative tests: the variable planted in `apps/api/.env.example` is reported under that file; `process.env.…`, a `globalEnv` entry, a docs table row and a lower-case mention are hits; the plan's near-miss `LEADERBOARD_API_KEYS_NOTE` is a hit **by design** (a longer name built on the removed one counts); `LEADERBOARD_KEY_INITIAL`, `LEADERBOARD_VERIFY_KEY_ALERT` and three other resembling names are not hits.
- Every scanned file is in the hash of `ansari-api#test` and `ansari-api#test:coverage` (0 of 1,559 missing, by `turbo --dry=json`); a test case asserts it file by file.

### Production-shaped boots (scenario 23)

Both from a removed build directory, built directly (no turbo cache), each process started with an explicit environment.

```
apps/auth (dist/index.mjs, scripts/probes/environment-boot-probe.ts, the variable absent):
PASS  NODE_ENV=production ENVIRONMENT=(absent) → refused (names: ENVIRONMENT)
PASS  NODE_ENV=production ENVIRONMENT=development → refused (names: ENVIRONMENT)
PASS  NODE_ENV=production ENVIRONMENT=prod → refused (names: ENVIRONMENT)
PASS  NODE_ENV=production ENVIRONMENT=staging → listened
PASS  NODE_ENV=production ENVIRONMENT=production → listened

apps/api (next start on the built app, env -i, NODE_ENV=production ENVIRONMENT=staging, a reachable database):
LEADERBOARD_API_KEY absent
  /api/health → 200
  GET /api/v1/chat/completions → {"object":"endpoint","name":"ansari-facilitator","models":["ansari-facilitator","ansari-facilitator-inkling"],"healthy":true} 200
  POST without a key → {"error":{"message":"Invalid or missing API key.","type":"invalid_request_error","code":"invalid_api_key"}} 401
LEADERBOARD_API_KEY set (not deleted yet)                      → the same three answers
LEADERBOARD_API_KEY set to a value the old schema refused      → the same three answers
control: ENVIRONMENT=development (the boot check must refuse)  → 500, 500, 500
```

The database was pglite served over TCP (`@electric-sql/pglite-socket`, installed in a scratch directory, not in the repository): this machine has no Postgres server. It answers the health route's `SELECT 1`; it says nothing about the real schema, which the staging run covers.

### Mutation checks (Phase 4)

Run in a scratch `git worktree`, one change at a time, the unchanged tree green first, the runner refusing an unknown mutation name.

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

17 of 18 caught. The survivor changes no answer (the body is read through a clone before the key is checked); the tests watch `request.json`, not a clone. Left as it is.

## Deviations from Plan

- **Phase 3:** the plan left the valid verify answer's schema as #314 shipped it (extra fields ignored). After Codex's review it is strict on both paths. An apps/auth that adds a field to any verify answer now gets 503 from both keyed routes until apps/api knows the field. The architect accepted this with the requirement that the two-release rule be documented (done in `arch.md`, `RELEASE.md` and the comment on `verifyServiceKey`).
- **Phase 2, the one place "the MCP path does not change" is not literal:** the verify route's relation check (the extra database read that turns an outage into a 500) is now skipped for the two limit codes (`RATE_LIMITED`, `USAGE_EXCEEDED`) for every service, `ansari-mcp` included. The spec says so (§3), and the MCP answers stay byte-identical: the plugin reports those codes only after reading the key's row, so they cannot be an outage in disguise. What changed for MCP is one database round trip fewer on a limit refusal, not any answer.
- **Phase 4:** the mismatch-warning map is its own module (`apps/api/lib/auth-service/mismatch-warnings.ts`), not in the route file: a Next.js route file may export only handlers and route config.
- **Phase 5:** the scan treats the plan's near-miss as a hit, and says so in the test. Current documents describe the removed variable without naming it, so that the scan needs one documentary allowance only (`RELEASE.md` step 7).
- **Phase 5:** `apps/api/turbo.json` gained about 60 inputs on each test task, so that every file the scan reads is in the hash. Not in the plan. Cost: a change under another app's tests, the frontend's source directories or `legacy/` now reruns the API tests from a local cache.
- **All phases:** porch's `tests` check ran under a worktree-only override (below), not the default root `npm test`.

## Consultation Feedback

The Gemini lane was skipped in **every** round of this project (`agy` CLI not installed on this machine): verdict COMMENT, no content. Every round below was therefore a two-reviewer round. This is a high-risk-tier change that asked for a full three-way review.

### Specify (Round 1)

#### Codex (REQUEST_CHANGES) and Claude (COMMENT)
- **Concern**: `retry_after_ms` can be 0 at the window edge → **Addressed**: contract is "zero or more"; `Retry-After` floors at 1 s.
- **Concern**: a harness waiting at its window drains its daily budget (the plugin spends a unit on a window refusal) → **Addressed**: apps/api remembers a rate answer and refuses without a verify.
- **Concern**: the per-IP counter must not be shared with `mcp-complete` → **Addressed**: route-scoped bucket.
- **Concern**: one mismatch warning per request would be thousands of events in a run → **Addressed**: once per key per 5 minutes.
- **Concern**: alert semantics of a disclosed limit; relation check on limit codes; a key without a refill → **Addressed** in §3.

The security architect then amended §7: one merge deploys both services, so keys are issued before the merge.

### Plan (Round 1)

#### Codex (APPROVE)
- No concerns.

#### Claude (REQUEST_CHANGES)
- **Concern**: the gate must fail closed on any throw, `config.authService` throwing when `AUTH_*` is unset included → **Addressed** (plan and spec §4).
- **Concern**: where the plugin's wait time lives; one client-id rule per registry entry; thresholds in the registry → **Addressed**.

### Plan (Round 2)
- Codex APPROVE, Claude APPROVE. Claude's refinements folded in (phase 1 edits both runbook pattern tables; `bearerOf` shared; the scan walks tracked files only).

### Phase 1 (Round 1)
- Codex APPROVE, Claude APPROVE. Claude's notes taken (a comment, a blank line; the MCP refusal sentence checked byte-identical).

### Phase 2 (Round 1)
- Codex APPROVE, Claude APPROVE. Claude's notes taken (two comments, one new test, one test made time-independent).

### Phase 3 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: the valid answer's schema was not strict → **Addressed**: strict for both services.
- **Concern**: "an existing test fails because of it" → **Rebutted**: incorrect. The case it named had no `client_id` and was refused for that reason; the suite was green in porch's check.

#### Claude (APPROVE)
- **Concern**: the registry comparison should pin the order of the permission set; the memory's maximum hold should be pinned to the bounds → **Addressed**.

### Phase 3 (Round 2)
- Codex APPROVE, Claude APPROVE. One note taken: `rememberRateLimited(NaN)` would have stored an entry that never expires; it is now held for the minimum.

### Phase 4 (Round 1)
- Codex APPROVE (no issues), Claude APPROVE. Two notes taken in test files (a stated premise; the leak scan now covers every test's Sentry calls, not the last test's only). Left: a Sentry exception per keyed request while apps/auth is not configured (the plan asks for it; production cannot boot in that state).

### Phase 5 (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: tracked files outside the turbo inputs could replay a stale passing scan → **Addressed**: the scan's whole scope is in both task hashes, asserted per file.
- **Concern**: `/api/health` 200 was not shown (the first run used an unreachable database, 503) → **Addressed**: rerun against a reachable database, 200.

#### Claude (APPROVE)
- **Concern**: the 190-character `RELEASE.md` line → **Addressed** (wrapped; the allowance is the step's first line).
- **Concern**: file-count floors are coarse → **N/A**: the per-file coverage case is the stronger check.

### Phase 5 (Round 2)

#### Codex (REQUEST_CHANGES)
- **Concern**: `RELEASE.md` step 7 deleted the variable "on staging and on production" in a procedure run once per environment; at staging's release production still runs the old code, which needs it → **Addressed**: deleted in that environment only, after its release is settled; a doc test pins it. This was a real defect in the release notes.

#### Claude (APPROVE)
- Minor notes, no change.

### Phase 5 (Round 3)
- Codex APPROVE (no issues), Claude APPROVE. Claude's notes are in Follow-up Items.

### PR review (Round 1)

- Codex APPROVE (no issues), Claude APPROVE, Gemini skipped.
- **Concern** (Claude): `docs/self-hosting.md` said a revoked key stops at its next request, without the rate-answer memory's exception → **Addressed**: the exception is stated.
- **Concern** (Claude): `mcp-complete`'s client-mismatch warning is not deduplicated while the leaderboard's is; the `'ansari-mcp'` overload of `verifyServiceKey` is sound only while that service keeps `discloseLimits: false`; the turbo input list is maintenance → **N/A** for this PR: the MCP path must not change here; all three are in Follow-up Items.

### Integration review (security architect, PR comment)

- No blocking defect. Three changes wanted in the PR, all **Addressed**: a two-release comment at the verify answer sites in `apps/auth/src/routes/service-verify.ts` and beside the byte-identical assertions in both verify test files; the runbook says the 600 a minute cap is per client IP, per apps/api instance and shared by every harness behind that IP; the relation-check change on the MCP path is recorded under Deviations.
- The architect notes the Gemini lane reports `agy` as not found although `agy` 1.5.20 is on the PATH of the architect's shell, so the skip is a `consult` lookup problem in the builder's environment, not a missing install.
- For the staging run: bearer parsing is tighter than the old route's (`Bearer` followed by more than one space, or a tab, used to authenticate and is now 401).
- The architect files the two follow-ups (repo-wide scans out of a package's cached test task; shared keyed-route helpers and the throttle on `mcp-complete`).

## Lessons Learned

### What Went Well

- Reading the plugin's source before the spec found the fact that shaped the design: a verify refused for the rate window has already spent a unit of the daily budget.
- The registry carries every per-service difference (permission set, prefix, client-id rule, whether the verify route serves it, whether limits are disclosed, alert thresholds), and apps/api's literals are compared with it by a test.
- The real-apps/auth contract suite found the window-edge behaviour (a refusal with 0 ms left) that the stubbed suite could not.
- Codex caught a release-notes step that would have closed the production endpoint during staging's release.

### Challenges Encountered

- **The default porch `tests` check could not pass on this 4-core machine** (six packages in parallel; load near 16 to 19). The security architect restored the serial per-app check as a worktree-only override.
- **A whole-tree scan and a task cache pull against each other.** Putting the scan's scope into the task hash showed that a turbo input glob hashes git-ignored files, so broad globs were not usable.
- **No Postgres server on the machine** for the `/api/health` 200 check; resolved with pglite over TCP after one reviewer round.
- **Context refreshes were refused three times** (`plan-phase:phase_2`, the first attempt at `plan-phase:phase_4`, and `enter:review`), each as "the state file was still being written". The first two followed an edit close to the execute step. The third did not: the file had been written once and left untouched for 150 seconds.

### What Would Be Done Differently

- Read the lesson on the serial test check before running the root test command four times.
- Run the boot check against a reachable database the first time, instead of recording a deviation.
- Read each step of the release procedure against "what is the other environment running now".

### Methodology Improvements

- The Gemini lane skipped silently as COMMENT in every round. A high-risk project should stop, or at least tell the architect loudly, when a reviewer lane cannot run.
- `afx self-refresh` refused a state file that had been untouched for 150 seconds. The refusal's reason does not say what it measured.
- A removal or whole-tree scan would be better as its own small uncached task than as a test inside a cached 5-minute task.

## Architecture Updates

- Routed: hot — `arch-critical.md`, the JWT fact — reworded in place: two routes take a service key verified per request (`/v2/mcp-complete`, `/v1/chat/completions`, the latter 429 at the key's own limit). No new fact; 10 facts, 25 lines, inside the cap. The map's auth entry names "MCP and leaderboard verify".
- Routed: cold — `arch.md`, service-key paragraph — three services, three base prefixes.
- Routed: cold — `arch.md`, verify-route paragraph — the closed list by the registry's `verify` property, the exact-set dispatch, and the two-release rule for a contract change.
- Routed: cold — `arch.md`, new paragraph "The leaderboard key (#441)" — the request order, the limited answers, the one verdict memory and its cost, attribution, alerts.

## Lessons Learned Updates

- Routed: cold — `lessons-learned.md`, new section "Leaderboard service key (spec 441)" — eight lessons: a turbo input glob hashes ignored files; a whole-tree test needs the whole tree in its hash; a per-environment procedure must not act on another environment; a plugin can charge for a request it refuses; a window can report zero time left and still refuse; pglite over TCP for a production-shaped boot; what a Next.js route file may export; a removal scan's matching and allow-list.
- Routed: cold — `lessons-learned.md`, the (spec 314) lesson on pinning a verdict's shape — "both sides must change together" corrected to the two-release rule.
- Routed: hot — `lessons-critical.md`, the map only — the auth entry names this section and its consult-when triggers. No new hot lesson; 10 lessons, 34 lines.

## Flaky Tests

None failed under the serial check that gated every phase. Under the default parallel root `npm test` on this 4-core machine (load near 16 to 19), three pre-existing tests timed out; each passes alone. Left running, not skipped; the architect was told.

- `packages/auth/tests/config/rate-limit.test.ts` ("/sign-in/email: 101 requests from one X-Real-IP"): 30 s timeout, twice. Passes alone in 14 s.
- `apps/whatsapp/tests/pythonText.test.ts`: 5 s timeout, once.
- `apps/frontend/lib/worklets.test.ts`: 5 s timeout, once.

**The check that gated this project was not the default.** By the security architect's decision (2026-11-30 22:26Z), porch's `tests` check in this worktree ran five legs one after the other (api, auth, whatsapp, eval, frontend), each under its own `.env.ci`, from an untracked `.codev/config.local.json`. By `turbo --dry-run` it runs the same six test tasks as the root command. CI runs its own jobs and is unaffected.

## Follow-up Items

- **Verify phase:** the staging run of scenario 25 (one multiple-choice and one long-form question; a burst past the key's window; `remaining` before and after; the alerts; a revoked key; whether Railway's edge throttles apps/api's calls to apps/auth, which the repository cannot show). Record it here with no key in the record.
- **Owner steps** (`RELEASE.md`): issue keys before each merge; delete the variable per environment after that environment's release; register the `ansari_lb_` secret-scanning pattern.
- A dedicated uncached scan task, so the API test task's inputs can shrink again (Claude, phase 5 round 3).
- `legacy/*/*` and `legacy/*/.*` are broad input globs; safe today because `legacy/` apps are outside the workspace and are not built here (Claude, phase 5 round 3).
- `mcp-complete`'s client-mismatch warning fires once per request; the leaderboard's is deduplicated per key (Claude, PR review).
- The `'ansari-mcp'` overload of `verifyServiceKey` has no limited verdict; if `ansari-mcp` ever sets `discloseLimits`, the overload and its contract literal change with it (the registry comparison test fails first).
- Install the `agy` CLI so the Gemini lane runs, and decide whether this change needs a third review after the fact.
- Whether `mcp-complete` should also answer 429 at a key limit: one registry property (spec, nice-to-know).
- #104 (model provenance on leaderboard rows) stays its own issue.
- The main checkout has no `.codev/config.json` carrying the serial test check the owner approved on 2026-11-17; the architect is raising it with the owner.
