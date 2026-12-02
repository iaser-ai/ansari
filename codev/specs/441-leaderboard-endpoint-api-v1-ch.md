# Specification: Leaderboard endpoint (`/api/v1/chat/completions`): a Better Auth service key replaces the static `LEADERBOARD_API_KEY`

> **Amended 2026-12-01 (owner, at the `pr` gate): see "Amendment A" at the end.** It replaces the `leaderboard` service with a generic `api` service, takes the stored `source` from the key's client id, and moves the per-IP cap into service-wide middleware. Where Amendment A and the text above it disagree, Amendment A wins.

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

## Problem Statement

`POST /api/v1/chat/completions` is the OpenAI-compatible endpoint that evaluation harnesses use, mainly the IslamicMMLU leaderboard. It is the last machine caller that does not authenticate with a Better Auth service key. It accepts one static shared secret, the `LEADERBOARD_API_KEY` variable on apps/api, compared in constant time inside the route.

What the static secret lacks, and the service-key system already gives the WhatsApp and MCP callers:

- **No limit.** There is no per-key rate limit and no daily budget. The route also has no per-IP limit, on purpose, because a run fires 10,000 or more requests. Every request runs the full facilitator, so a leaked secret is an uncapped model bill.
- **No rotation or revocation** short of editing the variable, which redeploys apps/api.
- **No key id.** Nothing attributes a request to a key, alerts on a key, or records a key in the key log.
- **No environment in the secret.** Nothing stops the same string being set on staging and production.
- **One secret for every harness** that is ever given access.

Who is affected: the owner (model spend, and the operator work of a leak), whoever runs a harness (they will hold a new key), and self-hosters who enable the endpoint.

Owner decision, 2026-11-26: remove the static secret and use the standard service-key approach, so there is one way a machine caller authenticates.

## Current State

**The route** (apps/api, `v1/chat/completions`):

1. `authorize()` reads `config.leaderboard.apiKey`. Unset → 503 `not_configured`. A missing or wrong bearer → 401 `invalid_api_key`. Both in the OpenAI error shape `{ error: { message, type, code } }`.
2. No per-IP limit runs, before or after authentication.
3. The body is validated (400), the model id is resolved, and letter-answer mode is decided.
4. One transaction writes a thread and the inbound messages under the `leaderboard` system user (resolved by `system_key`), with `source = 'leaderboard'` and `client` from `X-Ansari-Client` (NULL when absent). A failure to write is logged and the request is still served.
5. The facilitator runs to completion; the answer is saved and returned as a `chat.completion`.
6. `GET` on the same path is an unauthenticated health check.

**The service-key system** (specs 329 and 314):

- `SERVICES` in `packages/auth` lists `whatsapp` and `ansari-mcp`. Each entry fixes a permission set, a key prefix and bounds. A key's full prefix adds its environment: `ansari_<service>_<environment>_`.
- `apps/auth/scripts/service-keys.ts` is the only way a key is created, rotated, listed or revoked. For `ansari-mcp`, `--client-id` is required and must be `ansari-mcp` or `ansari-mcp-<suffix>`.
- `POST /api/service/verify-key` on apps/auth serves exactly `{ mcp: ['complete'] }` for the `ansari-mcp` service user. A request asking for any other permission set is 400 before any key is touched. Every refusal is the byte-identical `{ "valid": false }`.
- `verifyServiceKey` in apps/api sends `{ mcp: ['complete'] }` and accepts only an `ansari-mcp*` client id in the answer. Any answer outside the contract is `AuthServiceUnavailableError`, and the caller fails closed with 503.
- `/api/v2/mcp-complete` runs a per-IP cap (120 per minute), then the verify, then everything else. On a valid key the thread's `client` is the key's client id.

**Plugin behaviour on verify** (`@better-auth/api-key` 1.7.7, read from its source for this spec):

- The order is: hash lookup → enabled → expiry → permissions → daily budget → rate-limit window.
- **The budget is spent before the window is checked.** A verify refused as `RATE_LIMITED` has already spent one unit of `remaining`. A caller that keeps retrying against its window drains its daily budget.
- A `RATE_LIMITED` refusal carries `tryAgainIn` (milliseconds until the window frees). A `USAGE_EXCEEDED` refusal carries no time.
- A refusal returns no key row, so the route cannot check the owner or the prefix of a refused key.
- A limit refusal is only reachable by a key that exists, is enabled, is not expired and holds the requested permission.

**Who holds the current secret** is not recorded in the repository. It is set on production and staging (verified 2026-11-26: POST without a key is 401, not 503).

## Desired State

### 1. A `leaderboard` service

`SERVICES` gains a third entry:

| | |
|---|---|
| Name | `leaderboard` |
| Permission set | `{ leaderboard: ['complete'] }`, closed |
| Key prefix | `ansari_lb_<environment>_` (for example `ansari_lb_production_`) |
| Legacy prefixes | none: no unlabelled leaderboard key can exist, so the window is closed from the start |
| Client id | required on every key; `leaderboard`, or `leaderboard-` and a suffix (for example `leaderboard-islamicmmlu`), inside apps/api's client-id pattern, 64 characters at most |
| Bounds | its own constant in `limits.ts`, with the same wide ranges as the other two services |

Everything derived from the table follows it: the secret-scanning pattern, the script's pasted-key refusal, and the accepted-prefix check.

**One key per harness.** `create-key leaderboard` and `rotate leaderboard` refuse without a valid `--client-id`, with nothing written, as for `ansari-mcp`. Each harness can then be rotated, revoked and counted alone.

### 2. Limits sized for a benchmark run (question 1)

Initial values for a leaderboard key, by judgement, changed with `update-limits` and no deploy:

| Value | Initial | Why |
|---|---|---|
| Rate limit | 300 per 60 s | A harness running many workers in parallel stays under it; a leaked key is bounded to 300 facilitator runs a minute |
| Daily budget | 50,000 | Two full runs of a 10,000-question benchmark on each of the two served model ids, with room for retries |
| Alert: window volume | 200 in one window | Two thirds of the cap. A healthy run is expected to stay below it |
| Alert: daily volume | 30,000 since the last refill | Above one day's expected use (two runs), so an ordinary run raises nothing |
| Alert: refusals (`unauthorized-volume`) | 20 plain `{ "valid": false }` answers in 5 minutes | Same as `ansari-mcp`. A disclosed limit answer is not counted here (§3) |

The alert thresholds differ from the one-third rule used for WhatsApp and MCP. A benchmark run is a planned burst, and an alert that fires on every run would be ignored.

**What the harness sees at a limit.** A key at its window or its budget gets **429** in the OpenAI error shape, not 401:

| Cause | Status | `type` | `code` | `Retry-After` |
|---|---|---|---|---|
| The key's rate-limit window is full | 429 | `rate_limit_error` | `rate_limit_exceeded` | seconds until the window frees, rounded up |
| The key's daily budget is spent | 429 | `insufficient_quota` | `insufficient_quota` | none |
| The per-IP cap (§4) | 429 | `rate_limit_error` | `rate_limit_exceeded` | seconds until its window resets |

Reason: OpenAI clients treat 429 as "wait and retry" and 401 as "the key is wrong, stop". A 401 at a rate limit would make a harness abort or record thousands of failed answers as the model's. The disclosure is safe: only a live key holding the leaderboard permission can reach a limit refusal, so it tells nothing to anyone who does not already hold a real key.

`Retry-After` is never below 1 second. The plugin can report zero milliseconds left at the exact edge of a window, and a zero would invite an immediate retry.

**The budget must not drain while a harness waits at its window.** The plugin spends one unit of budget on every verify it refuses for the window (Current State). A harness with many workers sits at its window for most of a run, so without a guard each refused attempt would cost a unit, the day's budget would run out mid-run, and `insufficient_quota` (no `Retry-After`, read by clients as final) would end the run. The guard is in apps/api:

- When apps/auth answers "limited: rate" for a key, apps/api remembers that for the stated time (at most the key's window), keyed by a hash of the key, in process.
- While it is remembered, a request with that key gets the same 429, with the remaining time as `Retry-After`, and **no call to apps/auth**, so nothing is spent.
- This can only refuse, never serve, and it expires by itself. It is the one exception to "no verdict cache" (§4). Its cost: a key revoked while it is remembered gets 429 instead of 401 until the window frees, at most one window.
- It is per apps/api instance and bounded in size. With several instances each learns separately, so a few refused attempts per window still reach apps/auth and spend a unit each. The daily budget's headroom (10,000 over two full runs on both model ids) covers that; the runbook states the cost so an operator sizes the budget with it in mind.
- A budget refusal is not remembered: an exhausted key spends nothing more when it is refused.

### 3. The verify route serves a closed list of services (question 6)

`POST /api/service/verify-key` becomes generic over the registry. It is not a route that verifies any key under any permission.

- **Which services it serves is part of each registry entry.** `ansari-mcp` and `leaderboard` are verifiable; `whatsapp` is not (its only consumer is the token exchange). The next machine caller is a registry entry and its tests, not a route change.
- **The request picks the service by its permission set.** The `permissions` field must equal, exactly, the closed set of one verifiable service. Anything else (WhatsApp's set, an empty object, an extra resource or action, a different order, a missing field) is the one 400, before any key is touched: no plugin call, no lookup, nothing spent.
- **Every check is then bound to that service:** the plugin verifies with that set; the key's owner must be that service's user; the stored prefix must be that service's and this deployment's environment; the client id must pass that service's rule.
- **Cross-service keys are refused.** A WhatsApp key or an `ansari-mcp` key presented for the leaderboard set lacks the permission and is `{ "valid": false }`; its budget is untouched. A leaderboard key presented for the MCP set is refused the same way.

**The response contract:**

| | |
|---|---|
| 200 valid | `{ "valid": true, "client_id", "key_id" }`, unchanged |
| 200 refused | `{ "valid": false }`, byte-identical, for: unknown, revoked, disabled, expired, wrong permission, another owner, another environment's prefix, a missing or off-pattern client id |
| 200 limited (leaderboard only) | `{ "valid": false, "limited": "rate", "retry_after_ms": <integer, zero or more> }` or `{ "valid": false, "limited": "budget" }` |
| 400, 500 | unchanged |

- **Whether a service's limit refusals are disclosed is a registry property.** It is on for `leaderboard` and off for `ansari-mcp`, whose limit refusals stay the plain `{ "valid": false }`. The MCP contract and `mcp-complete`'s behaviour do not change in this spec.
- **Accepted residual:** a limit refusal comes without a key row, so the owner and prefix are not checked on it. A key created outside the script, carrying the leaderboard permission but owned by another user, would be answered "limited" where it would otherwise be answered "refused". It is never served, and only someone with write access to `auth.apikey` can make one.
- **Alerts are per service.** The leaderboard gets its own thresholds (§2), its own message and its own `leaderboard-verify-*` tags, with the same kinds as MCP, including `client-id-invalid`. MCP's message and `mcp-verify-*` tags are unchanged. A refusal is counted for the service the request asked for.
- **What each answer raises, for the leaderboard:**
  - a plain `{ "valid": false }` counts toward `unauthorized-volume` (one event when the count reaches 20 in a 5-minute window);
  - a disclosed limit answer raises `key-refused` with its code (`RATE_LIMITED` or `USAGE_EXCEEDED`), once per 5-minute window per code, and is **not** counted toward `unauthorized-volume`: a burst at the window is expected and is not a sign of guessing;
  - a served key feeds `key-window-volume` and `key-daily-volume`.

  For `ansari-mcp` nothing changes: a limit refusal raises `key-refused` and also counts toward `unauthorized-volume`, as today.
- **The relation check is skipped for the two limit codes**, for any service. The plugin reports them only after reading the key's row, so they cannot be an outage in disguise, and the check would add a database round trip to every refused request during a burst. It still runs on every other refusal. No answer changes.
- **A leaderboard key always has a daily refill.** The plugin deletes a key that reaches zero with no refill amount. The script already requires `--daily` for every key; a test pins that a leaderboard key cannot be created without it.
- **Everything else holds as in spec 314:** public origin, outside Better Auth's handler, ahead of `corsFor`, no CORS headers, no per-IP rule on apps/auth, the relation check that turns an outage into a 500, and no key material in any response, log line or Sentry event.

### 4. The route verifies the key per request

Per request, in this order:

1. **Per-IP cap: 600 per minute**, twice a key's initial window, so a harness under its key's limit never meets it. It exists because every request with a bearer now costs a call to apps/auth and a database lookup there; without it, anyone can drive that load with garbage keys. Over the cap → 429 (§2), no call to apps/auth. The counter is this route's own (keyed by route and IP), separate from `mcp-complete`'s per-IP counter, so traffic on one never trips the other. (The two share only the limiter's overflow reset, which forgives and never refuses.) The limiter is in process, so the bound on what reaches apps/auth is 600 per minute per IP per apps/api instance.
2. **Bearer.** A missing or malformed `Authorization` header, or a token outside the envelope apps/auth reads (printable ASCII, 1 to 256 characters) → 401, no call.
3. **Verify** at apps/auth with the leaderboard permission set, through the existing client and its 3 s timeout:
   - valid → served;
   - refused → 401;
   - limited → 429 (§2);
   - no usable answer (no response, a timeout, a non-200, a body outside the contract, a client id off the leaderboard rule) → 503;
   - apps/auth not configured on this server (no `AUTH_URL`), or any unexpected failure in the check → the same 503. The gate never serves and never answers outside the OpenAI shape.
4. **Then** the body is read and validated, and today's behaviour runs unchanged.

**Responses**, all in the OpenAI error shape:

| Status | `type` | `code` | `message` |
|---|---|---|---|
| 401 | `invalid_request_error` | `invalid_api_key` | `Invalid or missing API key.` (today's body, one for every refusal) |
| 429 | see §2 | see §2 | names the limit, never a number of the key's |
| 503 | `server_error` | `auth_unavailable` | `Authentication service unavailable.` |

- **Fail closed.** On 401, 429 and 503, nothing is persisted and no model is called.
- **The 503 `not_configured` answer goes away**, with the variable. The old static secret, presented as a bearer, is an unknown key: 401.
- **No verdict cache**, with one exception. A valid or refused verdict is never remembered: each request is verified, so a revocation applies to the next request and the key's limits count served requests exactly. The exception is the rate-limit answer of §2, which can only refuse.
- **The verdict is recorded** on every request, as on `mcp-complete`: a log line and a Sentry tag with one of `valid`, `missing`, `refused`, `limited`, `unverified`, plus the key id when valid. Never the key.
- **`verifyServiceKey` takes the service as a parameter.** Each service has its own permission set, client-id rule and allowed answer shapes on the apps/api side, so an MCP verdict can never be read as a leaderboard verdict. The `limited` answers are accepted only for the leaderboard; from the MCP path they are outside the contract (503).
- `GET` stays an unauthenticated health check.

### 5. Attribution (question 4)

- On a valid key, the thread's and messages' `client` is **the key's client id**, never the header. It names the harness: `leaderboard-islamicmmlu`.
- `X-Ansari-Client`, when present and malformed or different from the key's id, raises a Sentry warning (`chat-completions client mismatch`, ids only) and is otherwise ignored. The warning is sent at most once per key per 5 minutes: a harness with a stale header sends it on every request of a run, and `mcp-complete`'s one-event-per-request behaviour would be thousands of events here.
- Threads keep landing under the single `leaderboard` system user, with `source = 'leaderboard'`. The key identifies an integration, not a person; no session or JWT is ever made for the service user.
- The `leaderboard` service user (auth database, `service` account row) and the `leaderboard` system user (app database, `system_key`) are different rows in different databases with different ids. Nothing joins them.
- #104 (model provenance on leaderboard assistant rows) is a separate axis and stays its own issue.

### 6. Load and failure during a run (question 2)

- **No limit in this repository throttles the verify path.** The route is outside Better Auth's handler, so no router rule or default applies, and apps/auth mounts no other limiter ahead of it. The only throttles are the key's own window and budget.
- **The edge is an inference, not a fact.** Whether Railway's edge limits apps/api's egress IP calling apps/auth cannot be read from the repository. The staging burst (Test Scenarios) is the proof, and the review records what it showed.
- **A brief apps/auth outage fails requests cleanly.** Each affected request is a 503 error envelope within the 3 s client timeout. It is never a 200 with an empty or partial answer, nothing is persisted and no model runs. Whether to retry is the harness's decision; OpenAI clients retry 5xx by default. A submission cannot be corrupted by an outage, only delayed.

### 7. Transition: a hard switch (question 3)

No period accepts both credentials, and no transition switch is added.

**One merge deploys both services.** apps/auth and apps/api both watch `packages/**`, and this change touches `packages/auth`, so a merge to `develop` redeploys staging's auth and api together, and a merge to `main` production's. There is no moment when the new apps/auth is live and the old apps/api still is, in which to issue keys. From the moment the new apps/api goes live, the old secret is dead. So the keys are made **before** the merge:

1. **Before the merge**, the operator issues the keys from a checkout of the release commit, in a shell that reaches that environment's auth database with apps/auth's env (the off-Railway shell the runbook already describes, with `ENVIRONMENT` exported as the service has it): `create-service leaderboard`, then one `create-key` per harness. The auth service's own Railway shell cannot do this yet: it runs the deployed code, whose script does not know the `leaderboard` service.
2. The operator hands each key to its harness operator, who holds it and keeps using the old secret. The new key does not work yet: the deployed apps/api still compares against the static secret, and the deployed verify route answers 400 to the leaderboard permission set.
3. **The merge.** Both services deploy. When the new apps/api is live, only the new key works, and `LEADERBOARD_API_KEY` is read by nothing. Each harness operator switches to the new key.
4. The owner deletes `LEADERBOARD_API_KEY` from the Railway variables.

Staging goes through all four steps and the staging run (Test Scenarios) before production's keys are issued.

**The rows made in step 1 are inert under the old code.** A `leaderboard` service user and its keys sit in the auth database while the deployed apps/auth does not know the service: the old verify route refuses the leaderboard permission set with 400 before any key is touched, and the WhatsApp exchange asks for a permission these keys lack. The plan confirms that nothing in the deployed apps/auth lists or acts on service users it does not know.

**If step 1 is skipped,** every harness request gets 401 `invalid_api_key` from the moment the new apps/api is live. Nothing is served and nothing is corrupted. The repair is the ordinary issuance, now possible in the auth service's Railway shell, and a handover; the endpoint is closed to harnesses until then. The old secret cannot be brought back without reverting the release.

**The two deploys finish at different times.** Railway builds the services independently, and the repository fixes no order between them:

- **New apps/auth first:** nothing changes for a caller until the new apps/api is live. The old apps/api never calls the verify route for this endpoint.
- **New apps/api first:** it asks the old apps/auth for the leaderboard permission set, gets 400, and answers every keyed leaderboard request with 503 `auth_unavailable` until the new apps/auth is live. Nothing is persisted and no model is called; an OpenAI client retries. If the apps/auth deploy fails its healthcheck, the 503 lasts until that is fixed, and it is loud.
- **`mcp-complete` is unaffected in either order.** Its request and its answers are byte-identical between the old and new code on both sides.

The release notes tell the operator to schedule the merge when no run is in flight, and to wait for both services to be live before telling harness operators to switch.

Why not a bounded both-accepted period: the endpoint has no end users, runs are started by an operator and can be scheduled around a deploy, and a dual mode would keep the uncapped shared secret alive and add a switch that needs its own removal. The cost of the hard switch is that a run in flight at step 3 gets 401 (or, in the window above, 503) until its key is swapped. The owner confirms this at the spec gate (Open Questions, Critical 1).

### 8. Removal

`LEADERBOARD_API_KEY` and the static comparison are removed everywhere: apps/api's config schema and `config.leaderboard`, `turbo.json` `globalEnv`, `apps/api/.env.example`, `docs/self-hosting.md`, and every test that sets it. No code path reads it afterwards. Historical specs, plans and builder threads that mention it are records and are left as they are.

### 9. Documentation

- `docs/cutover/service-keys-runbook.md`: a leaderboard section like the `ansari-mcp` one (issuance, the handoff to a harness operator, limits and the 429 behaviour, alerts, rotation, key log), and the secret-scanning pattern for `ansari_lb_`.
- `docs/self-hosting.md` (question 5): the endpoint no longer turns on with one variable. It needs a running apps/auth, the `leaderboard` service user and an issued key; the variable's row is removed.
- `codev/resources/arch.md` and `arch-critical.md`: apps/api accepts the JWT, except the two routes that take a service key. The hot-tier fact is reworded in place, inside its cap.
- `RELEASE.md`: the variable's removal, the keys-before-the-merge precondition and what happens if it is skipped, the 503 window while the two deploys finish, and the owner steps.
- Any other place that states the old behaviour (found by search in the plan, fixed everywhere in one change).

## Success Criteria

- [ ] A valid leaderboard key is served with today's `chat.completion` body. The thread and its messages carry `client` = the key's client id, `source = 'leaderboard'`, and belong to the `leaderboard` system user.
- [ ] A missing bearer, a malformed bearer, an unknown key, a revoked key, a WhatsApp key, an `ansari-mcp` key and the old static secret each get the same 401 body, with no thread and no model call. The WhatsApp and MCP keys' budgets are not spent.
- [ ] A leaderboard key presented to `/api/v2/mcp-complete` (in `enforce` mode) gets 401.
- [ ] While a key is at its window, repeated requests with it do not spend its daily budget beyond the first refusal per apps/api instance per window, and make no call to apps/auth.
- [ ] Leaderboard traffic from an IP does not count against `mcp-complete`'s per-IP cap for that IP, and the reverse.
- [ ] A leaderboard key at its rate-limit window gets 429 `rate_limit_exceeded` with a `Retry-After`; one at its daily budget gets 429 `insufficient_quota`. Nothing is persisted and no model is called. The key's row is kept and serves again after the window or the refill.
- [ ] apps/auth unreachable, timing out, answering 5xx or answering outside the contract → 503 `auth_unavailable` within the client timeout, with nothing persisted and no model call.
- [ ] The per-IP cap answers 429 before any call to apps/auth.
- [ ] The verify route answers 400, with no key touched, for every permission set that is not exactly one verifiable service's set, WhatsApp's included.
- [ ] The verify route's answers for an `ansari-mcp` request are byte-for-byte what they were, limit refusals included, and `mcp-complete`'s tests pass unchanged in behaviour.
- [ ] A leaderboard key whose client id is missing or off the `leaderboard` rule is refused and raises `client-id-invalid`. The script refuses to create one, with nothing written.
- [ ] A leaderboard key whose stored prefix names another environment is refused.
- [ ] `service-keys.ts` creates, rotates, lists, updates and revokes leaderboard keys; `list` shows each key's client id.
- [ ] Leaderboard verify alerts fire with leaderboard thresholds and tags; MCP alerts are unchanged.
- [ ] No response, log line, Sentry event or database column, in either app, contains a raw key or any 16-character window of its random part.
- [ ] `LEADERBOARD_API_KEY` appears nowhere in code, configuration, env templates, `turbo.json` or current docs. A scan proves it, with the scan itself tested against a known-bad line.
- [ ] apps/api and apps/auth both boot under `NODE_ENV=production` from a cold cache with `LEADERBOARD_API_KEY` absent, and apps/api still boots with it present (an operator who has not deleted it yet is not locked out).
- [ ] On staging, with an issued key: one multiple-choice question and one long-form question are answered through the endpoint, and a harness-sized burst shows the 429 and the alert. Recorded in the review, with no key in the record.
- [ ] The runbook, self-hosting guide, arch docs and release notes are updated (§9).

## Constraints

- **Two databases, one owner each.** apps/api never reads `auth.apikey`; it learns a verdict only over HTTP at apps/auth's public origin. No shared secret, no internal listener.
- **Spec 329 and 314 rules hold.** Keys are created only by `service-keys.ts`; `/api/auth/api-key/*` stays blocked; no session or JWT for a service user; the `{sub, sid}` JWT contract is untouched; errors are logged as `{name, code}` only; no per-IP rule on any apps/auth path apps/api calls.
- **The verify route stays closed.** It must not become a way to verify or spend any service's key under a caller-chosen permission.
- **The MCP path does not change behaviour.**
- **No database migration.** `auth.apikey` exists since `0001_api_key`.
- **Strict env mode.** Removing a variable touches the Zod schema, the config getter, `turbo.json` `globalEnv` and the documented env surface together.
- **The harness is not in this repository.** Its behaviour on 401, 429 and 503 is assumed from the OpenAI client conventions, not read from its code.
- **High risk tier:** security-model work in apps/auth's verify route, `packages/auth` and an apps/api auth path. Full 3-way review at spec, plan and PR.
- **Baked Decisions:** N/A — the issue has no such section.

## Assumptions

- The owner knows who runs each harness and can reach them to hand over a key.
- The operator can run the key script from a checkout against each environment's auth database before the merge (the off-Railway shell the runbook describes).
- A harness can change its API key between runs, and sends it as `Authorization: Bearer <key>` (the OpenAI convention it already follows).
- A benchmark run is in the order of 10,000 questions. The exact size and the harness's parallelism are not known here; the initial limits are judgement, and `update-limits` changes them without a deploy.
- A self-hoster who enables this endpoint already runs apps/auth: apps/api cannot verify any user's JWT without it.
- Railway's edge does not throttle apps/api's calls to apps/auth at benchmark rates. Unproven until the staging burst.

## Solution Approaches

### Approach 1 (recommended): a registry-driven verify route, per-request verify, limits disclosed as 429

What the Desired State describes. One registry entry per service decides its permission set, prefix, client-id rule, bounds, whether the verify route serves it and whether its limit refusals are disclosed.

- **Pros:** one way a machine caller authenticates; immediate revocation; the key's limits count requests exactly; the next service is a registry entry; a harness at its limit waits, it does not fail.
- **Cons:** the verify contract gains a second refusal shape (for one service); every leaderboard request now depends on apps/auth; the route touches code the MCP path shares, so MCP needs regression proof.
- **Risk:** medium. The pieces are proven by specs 329 and 314; the new surface is the registry dispatch and the limited answer.

### Approach 2: a second verify route for the leaderboard

Leave `/api/service/verify-key` as it is and add a sibling route for the leaderboard service.

- **Pros:** the MCP route is untouched.
- **Cons:** two near-copies of a security-sensitive route to keep in step; the next caller is a third copy; it does not answer the owner's "one way" decision.
- **Risk:** low now, growing with each caller. Not recommended.

### Approach 3: Approach 1 with one refusal for everything (401 at a limit)

Keep the byte-identical `{ "valid": false }` for every refusal and answer 401 at a limit, as `mcp-complete` does.

- **Pros:** no contract change; simplest.
- **Cons:** a harness cannot tell "slow down" from "your key is dead". A run that reaches its window either aborts or records failures as answers, which is the corruption question 2 asks to rule out. The only defence is limits so high they never bind, which removes the point of having them.
- **Risk:** low to build, high in use. Kept as the fallback if the reviewers reject the limited answer.

### Approach 4: key → short-lived JWT exchange

The harness trades its key for a JWT and calls the endpoint with it.

- **Cons:** needs code in a harness this project does not own; breaks the OpenAI "one static key" shape harnesses expect; needs a session or JWT for a service user, which spec 329 forbids; the key's budget would count exchanges, not requests. Rejected for the same reasons as in spec 314.

**Recommendation: Approach 1.**

## Open Questions

### Critical (owner decision at the spec gate)

1. **Hard switch, or a bounded period accepting both?** Recommended: the hard switch of §7. The alternative is a mode variable on apps/api that accepts the old secret or a new key, defaulting to new-key-only, with a removal issue due one week after the switch.
2. **The initial limits and alert thresholds** (§2): 300 per minute, 50,000 a day, alerts at 200 per window and 30,000 a day. The owner knows the real run size, the harness's parallelism and how often runs happen. The arithmetic behind the proposal:
   - served requests: 10,000 questions × 2 model ids × 2 runs = 40,000 a day, leaving 10,000 for retries and for the refused attempts that reach apps/auth (§2);
   - time: at 300 a minute a 10,000-question run takes at least 34 minutes; a harness that can go faster is held at the window by 429s;
   - worst case for a leaked key: 50,000 facilitator runs a day.

### Important (shapes design; raised for the reviewers)

1. **429 at a limit, with the verify route disclosing it for this service** (§2, §3). This departs from spec 314's single refusal body. Recommended, with Approach 3 as the fallback.
2. **A per-IP cap of 600 per minute on the route** (§4). It reverses "no per-IP limit on this route", at a number a keyed harness cannot reach. The alternative is no cap, which leaves apps/auth open to an unauthenticated flood relayed through apps/api.
3. **Names:** service `leaderboard`, permission `{ leaderboard: ['complete'] }`, prefix `ansari_lb_`, client ids `leaderboard` / `leaderboard-<suffix>`. The owner registers the `ansari_lb_` secret-scanning pattern (an owner step, as for the other two).

### Nice-to-know

1. Whether `mcp-complete` should also answer 429 at a key limit. Not in this spec; the registry property makes it a one-line decision later.
2. Whether the key id should be stored on the thread row. Not proposed: the log line and Sentry tag are enough, and it needs a migration.

## Test Scenarios

**apps/auth verify route** (pglite, real plugin, real `auth.apikey`, keys made through the script's code path):

1. A valid leaderboard key asked for the leaderboard set → `{ valid: true, client_id, key_id }`; `remaining` drops by 1.
2. Unknown, revoked and another-environment-prefix keys → the byte-identical `{ valid: false }`.
3. A WhatsApp key and an `ansari-mcp` key asked for the leaderboard set → `{ valid: false }`; their `remaining`, `requestCount` and `lastRequest` are unchanged. A leaderboard key asked for the MCP set → `{ valid: false }`, likewise unspent.
4. A leaderboard key at its window → `{ valid: false, limited: 'rate', retry_after_ms }` with an integer from zero to the window; at its budget → `{ valid: false, limited: 'budget' }`. Both rows are kept. Neither limit answer runs the relation check; an unknown key still does. Neither counts toward `unauthorized-volume`; each raises `key-refused` once per window. The pinned fact that a window refusal spends one unit of budget is asserted, so a plugin upgrade that changes it is seen.
5. An `ansari-mcp` key at its window and at its budget → the plain `{ valid: false }`, byte-identical to before.
6. Every permission set that is not exactly one verifiable service's (WhatsApp's, empty, both services' sets together, an extra action, a reordered or repeated action, missing) → 400; a real key sent with it is untouched.
7. A key with the leaderboard permission owned by a non-service user; a leaderboard key with no client id, or with `ansari-mcp-production` as its client id → `{ valid: false }`, and `client-id-invalid` for the last two.
8. The leaderboard service user missing or duplicated: a valid key → 500 and an alert; an unknown key → `{ valid: false }`.
9. `auth.apikey` dropped → 500, not a refusal, for a leaderboard request.
10. Alerts: each leaderboard kind fires once per window with leaderboard thresholds and tags; an MCP request in the same test raises only MCP-tagged alerts.
11. Script: `create-key leaderboard` and `rotate leaderboard` without `--client-id`, or with one off the rule, are refused with nothing written; a created key has the `ansari_lb_<environment>_` prefix and the leaderboard permission; `list` shows its client id; a pasted leaderboard key in a flag is refused; a leaderboard key cannot be created without `--daily`.
12. The secret-scanning pattern for `ansari_lb_` matches a real key of every environment and nothing unlabelled; the runbook prints exactly that pattern.
13. No capture (responses, logs, Sentry events) across these scenarios holds a key or a 16-character window of its random part.

**apps/api route** (pglite app database):

14. Against a **real apps/auth app in process** on pglite: a valid leaderboard key is served; a missing key, a revoked key, a WhatsApp key, an `ansari-mcp` key and the old static secret each get 401; a leaderboard key at `mcp-complete` gets 401. No thread and no facilitator call on any refusal.
15. apps/auth unreachable, past the 3 s timeout, 500, 429, a 200 with a malformed body, `valid: true` with a missing field or an `ansari-mcp*` client id → 503 `auth_unavailable`, nothing persisted, no facilitator call.
16. Limited answers → 429 with the §2 bodies; `Retry-After` is the rounded-up seconds, and 1 for `retry_after_ms: 0`. After a rate answer, further requests with the same key inside the stated time get 429 with no fetch; the first request after it is verified again; a different key is verified at once. A `limited` answer on the MCP path → 503 (outside its contract).
17. `Authorization: Basic …`, an empty bearer, a token with whitespace or over 256 characters → 401 with no fetch.
18. The per-IP cap → 429 with no fetch. Requests to this route do not move `mcp-complete`'s counter for the same IP, and the reverse.
19. A valid key with an invalid body → 400; no key with an invalid body → 401 (the key is checked first).
20. Attribution: `client` is the key's id with no header, with a matching header (no event), with a different header (one warning, both ids) and with a malformed header (one warning tagged `invalid`, the raw value never sent). Many mismatching requests with one key inside 5 minutes raise one warning.
21. Every response in 14 to 19 is the OpenAI error shape; the verdict log line and tag are present; no capture holds key material.
22. Config: `LEADERBOARD_API_KEY` set in the environment is ignored and does not fail validation; `config.leaderboard` no longer exists.

**Non-functional:**

23. Production-shaped boot of apps/api and apps/auth (`NODE_ENV=production`, cold cache) with `LEADERBOARD_API_KEY` absent, and apps/api with it present.
24. The removal scan (§8), negative-tested, reported as hit counts.
25. Staging, with an issued key: one multiple-choice and one long-form question; a burst past the key's window showing 429 with `Retry-After`, recovery in the next window, the `key-window-volume` and `key-refused` alerts, the key's `remaining` before and after the burst (the drop is close to the requests served, not the requests sent), and no throttling by anything other than the key; a revoked key → 401.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The merge deploys before any key is issued (step 1 of §7 skipped): every harness gets 401 and the old secret is gone | Medium | Medium | Keys issued from the release checkout and handed over before the merge, as a release-notes precondition; staging first; the failure is loud and immediate, never a wrong answer; repair is ordinary issuance in the auth shell |
| A run is in flight at the merge and fails with 401 | Medium | Medium | The merge is scheduled with the harness operators; they hold the new key beforehand |
| Making the verify route generic weakens the MCP gate or lets one service's key pass for another | Low | High | Exact-match dispatch on a closed registry; owner, prefix and client-id bound per service; cross-service tests both ways; MCP answers pinned byte-for-byte |
| The limited answer leaks key state | Low | Low | Reachable only by a live key holding the permission; off for MCP; residual stated in §3 |
| Limits too low stall a real run | Medium | Medium | 429 with `Retry-After` slows a run without failing it; alerts below the caps; `update-limits` without a deploy |
| A harness waiting at its window drains the daily budget and the run ends on `insufficient_quota` | Medium without a guard | High | apps/api remembers the rate answer and refuses without a verify (§2); `Retry-After` never below 1 s; budget headroom; a staging burst checks `remaining` before and after |
| A harness that sends a loosely formed header (extra spaces around the token) worked before and gets 401 after: the bearer must now be `Bearer <token>` with no other whitespace | Low | Medium | Stated in the runbook's handoff; seen at once on the first request of the staging run |
| An apps/auth outage now stops a run | Low | Medium | Accepted fail-closed posture; clean 503s the client retries; nothing persisted |
| The new apps/api goes live before the new apps/auth (one merge, two independent deploys) and every keyed leaderboard request is 503 | Medium | Low | Fail closed, nothing persisted; ends when apps/auth is live; `mcp-complete` unaffected; operators switch harnesses only after both are live |
| Railway's edge throttles apps/api → apps/auth at benchmark rates | Low | Medium | Staging burst before production; recorded as an inference until then |
| An unauthenticated flood on the route is relayed to apps/auth | Medium | Medium | Per-IP cap ahead of the verify; apps/auth's refusal-volume alert |
| The variable is removed from the schema but lingers in `turbo.json`, templates or docs | Medium | Low | The tested removal scan; the env-template tests |
| A leaderboard key leaks | Low | High | Per-key caps bound the spend; secret scanning on `ansari_lb_`; rotate and revoke per the runbook; one key per harness limits the blast radius |

## References

- Issue #441; related #314, #329, #320, #104, #409.
- `codev/specs/314-protect-v2-mcp-complete-with-b.md` and its review: the verify route and the `mcp-complete` gate this spec extends.
- `codev/specs/329-apps-auth-service-api-keys-bet.md` and its review (owner decision 4: the leaderboard migrates later).
- `docs/cutover/service-keys-runbook.md`, `docs/self-hosting.md`, `codev/resources/arch.md` (Authentication & Authorization).
- `packages/auth/src/service-users.ts`, `packages/auth/src/limits.ts`, `apps/auth/src/routes/service-verify.ts`, `apps/auth/src/alerts.ts`, `apps/auth/scripts/service-keys.ts`.
- `apps/api/src/app/api/v1/chat/completions/route.ts`, `apps/api/src/app/api/v2/mcp-complete/route.ts`, `apps/api/lib/auth-service/client.ts`, `apps/api/lib/config.ts`.
- `@better-auth/api-key` 1.7.7, `validateApiKey` (the verify order and refusal codes cited in Current State).

## Amendment A (2026-12-01): a generic `api` service, source from the key, a service-wide per-IP cap

**Decided by the owner** in the builder's session, at the `pr` gate, before any key was issued:

1. The endpoint is reached with an API key, and the leaderboard is one client among several. apps/api must not be written in leaderboard terms.
2. The stored `source` is the key's client id (its name), not a fixed word.
3. The per-IP rate limit is service-wide middleware, not code in one route.

Everything in the spec that this amendment does not name stands: the per-request verify, the gate order after the per-IP step, the answers (401, 429, 503) and their bodies, fail-closed, no verdict cache except the rate answer, the hard switch, the removal of the old variable, and the two-release rule.

### A1. The service: `leaderboard` becomes `api`

| | Before (never issued) | After |
|---|---|---|
| Service name (registry key, `--service`) | `leaderboard` | `api` |
| Permission set | `{ leaderboard: ['complete'] }` | `{ api: ['complete'] }` |
| Key prefix | `ansari_lb_<environment>_` | `ansari_api_<environment>_` |
| Service user (auth database) | `service-leaderboard` | `service-api` |
| Client id rule | `leaderboard` or `leaderboard-<suffix>` | A2 |

- **No key exists under the old name, permission or prefix** in any environment: issuance is step 1 of the release procedure and has not run. The rename therefore needs no migration, no compatibility window and no second secret-scanning pattern for `ansari_lb_`.
- **The verify route is unchanged in kind.** It stays a closed registry: the request's permission set must equal one served service's set exactly; the key's stored prefix must be that service's prefix for the running environment; the key must belong to that service's user; its client id must pass that service's rule. A WhatsApp or `ansari-mcp` key is refused on this endpoint as before, and an `api` key is refused on `mcp-complete` and the token exchange.
- **The endpoint serves one service, `api`.** It does not accept "any valid service key".
- Limits, bounds and alert thresholds (§2) keep their values under new names (`API_KEY_INITIAL` and so on). They are per key, stored on the key in Better Auth's api-key table, set at issuance and changed with `update-limits`; apps/api holds none of them and only relays apps/auth's answer.
- `discloseLimits` stays `true` for `api` and `false` for `ansari-mcp`. The MCP answers stay byte-identical.

### A2. The client id names the client, and it is the stored source

- **Rule (closed pattern, one definition in `packages/types`, used by the script at issuance, by apps/auth at verify and by apps/api on the answer):** 1 to 64 characters of `[a-z0-9._-]` starting with a letter or digit (the existing client-id pattern), and none of:
  - `invalid` (the malformed-header sentinel);
  - anything the `ansari-mcp` rule accepts (so one service's id never reads as the other's);
  - anything starting with `askansari-` (the first-party apps' ids);
  - a source name another writer already uses: `web`, `legacy`, `ai-skill`, `whatsapp`, `api`.
- `--client-id` is required at issuance; there is no default. Examples: `leaderboard` (the IslamicMMLU harness), `leaderboard-<name>` for a second harness, `<partner>` for another client.
- **On a valid key, the thread's and each message's `source` AND `client` are the client id from apps/auth's verify answer.** Nothing from the request decides either: not `X-Ansari-Client`, not the body, not the bearer's text. apps/api validates the id in the answer against the same pattern; an answer whose id fails it is outside the contract (503), as today.
- Consequence: the leaderboard's key, issued with `--client-id leaderboard`, keeps writing `source = 'leaderboard'`, so existing rows and new rows agree. A second client's traffic is its own source.
- The mismatch warning for `X-Ansari-Client` is unchanged.
- **Thread owner (owner's decision, 2026-12-01): one system user per client**, not one shared account. Each `api` key's threads belong to the system user of that key's client id. Two keys with the same client id share a user; two client ids never do.
  - **Only the verified client id picks the owner**: the id in apps/auth's verify answer, after apps/api has checked it against the client-id rule. No header, body field, query parameter or bearer text is read for it. A client id that fails the rule never reaches this step (the answer is outside the contract, 503), and the derivation re-checks the rule and throws rather than derive from anything else.
  - **Derivation.** For a client id `<id>`:

    | | Value |
    |---|---|
    | `system_key` | `client:<id>` |
    | `email` | `client-<id>@system.ansari.chat` |
    | `first_name` / `last_name` | `API Client` / `<id>` |
    | `users.source` | `<id>` |

    with **one fixed exception**, a table in code with a single row: client id `leaderboard` resolves to the existing system account (`system_key = 'leaderboard'`, `leaderboard@system.ansari.chat`). So the leaderboard key, issued with `--client-id leaderboard`, keeps writing under the user that owns the leaderboard's history, and `source` stays `leaderboard`: the history is continuous in both.
  - **No client id can resolve to a non-client system account** (`ai-skill` today, any added later), by namespace and not by a list that must be kept up to date:
    - a derived key always contains `:`, which no client id can contain (the pattern allows only `[a-z0-9._-]`), so two client ids never derive the same key and none can spell another account's key;
    - the system-account registry is the only source of non-client keys, and a test fails if any registry key starts with `client:` or any registry email's local part starts with `client-`: a future non-client account cannot be added inside the namespace;
    - the exception table may name only registry accounts marked as a client's account (`leaderboard` is the only one); a test fails if it names `ai-skill` or any unmarked account, or if a reserved client id appears in it;
    - `ai-skill` is in addition refused as a client id at issuance, at verify and on the answer (A2's reserved list), so that id never arrives at all.
  - **Created on first use, race-safe.** The first request of a new client inserts the row; `users.system_key` is unique, so of N concurrent first requests one insert wins and the others re-read the winner's row by `system_key` (the existing `getOrCreateSystemUser` path, generalised). A test on pglite fires concurrent first requests for one new client id and asserts one row and one owner id across all threads, and for two new client ids two rows. If the derived email is already held by a row with no `system_key`, provisioning fails as it does today, loudly; the request is still answered and its thread is not logged (today's non-fatal logging rule).
  - No migration: `system_key` and `email` are plain `text`; nothing constrains `system_key` to a list.
- **Facts behind this (read from the tree at `94a455b1`):**
  - `threads.source`, `messages.source`, `threads.client` and `messages.client` are plain `text` columns with no enum and no check constraint, so a new client id needs no migration.
  - No reader selects by the `leaderboard` system user or by `source = 'leaderboard'`: none in `apps/api/lib`, `apps/api/src`, `apps/api/scripts`, `apps/eval`, `apps/frontend`, `apps/auth` or `apps/whatsapp`. The only other mention is migration `0003`, a one-time backfill of `system_key` that has run.
  - The admin stats read `source` in two places (`lib/db/stats.ts`): threads-per-day pivots `web` and `legacy` only and ignores every other value (as it ignores `leaderboard` and `ai-skill` today); recent-messages passes `source` through as text. Neither breaks on an unknown value.
  - A system account is created on first use by `getOrCreateSystemUser` (`users.system_key`, unique index `idx_users_system_key`; `users.email` unique). The `@system.ansari.chat` domain is already reserved at sign-up, so no one can register a `client-…` address. Other readers of `system_key` only test whether it is set (`users/me` refuses to delete a system account; `resolve-user` reports a system email); both hold for a `client:` key.
- The Sentry tag `source` is the client id; `leaderboard_key_verdict` becomes `api_key_verdict`; `leaderboard_model` becomes `model`; log lines are prefixed `[chat-completions]`.

### A2a. One active key per client id (owner's decision, 2026-12-01)

Limits are per key, so a client with two live keys has twice its limits. Therefore, for the `api` service:

- **`create-key api --client-id <id>` refuses** when the environment's database already holds an active key of the `api` service with that client id. "Active" means `enabled = true`; keys have no expiry. A revoked key (`enabled = false`, row kept) does not count. The refusal names the existing key's id and the two ways forward, never a key; nothing is written.
- **Rotation is explicit: the existing `rotate` command**, not a new flag on `create-key`. `rotate api --client-id <id>` (same limit flags) issues a second key for a client id that already has an active one, and refuses when that client id has none ("use create-key"). It prints the `revoke` command for each old active key of that client id, as `rotate` does today. *(The architect's message says "an explicit rotation flag"; the script already has a rotation command with create-key's flags, so the amendment binds the rule to it rather than add a second way to do the same thing.)*
- **During the overlap the client has two sets of limits**: each key has its own window and its own daily budget until the old one is revoked. The runbook says so, and gives the order: `rotate`, the client switches to the new key, `revoke` the old key, `list` shows one active key for the client id.
- The rule is a registry property of the service (`api` only). `whatsapp` and `ansari-mcp` issuance and rotation are unchanged, and their tests are untouched.
- The check and the insert are not atomic across two operators running the script at the same moment; issuance is a manual, single-operator procedure, `list` shows every key, and the script's Sentry event records each write. Stated in the runbook, not engineered around.
- **Tested against the real script** on a throwaway database: a second `create-key` for the same client id is refused and writes nothing; a different client id is issued; `rotate` for a client id with an active key issues and prints the old key's revoke command; `rotate` for a client id with no active key is refused; after `revoke`, `create-key` for that client id is issued (a revoked key does not count); the refusal prints no key material.

### A3. The per-IP cap is service-wide middleware

Architect `main`'s route table and six middleware constraints (PR #457, issuecomment-7303536552) and architect `security`'s ruling on keyed routes are requirements here.

**Where.** `apps/api/src/middleware.ts` (Next.js middleware, declared Node runtime), matching `/api/:path*`. It runs before any route handler, so before a bearer is verified or a body is read. **It never calls apps/auth and never verifies a token**: it only counts. The cap is removed from the chat-completions route's own code.

**The client IP** is the single `X-Real-IP` Railway's edge stamps, read through the existing `getClientIp`; `X-Forwarded-For` is never read. **With no valid `X-Real-IP`** the request is not refused (apps/api has callers that may arrive without the edge, and local development has no edge): it is counted as `127.0.0.1`, so all such requests share one bucket per rule. That errs toward limiting, never toward serving unbounded.

**One number.** `API_IP_RATE_LIMIT_PER_MINUTE`, default **600**, an integer from 1 to 100,000, validated in `lib/config.ts`, declared in `turbo.json` `globalEnv`, `.env.example` and `docs/self-hosting.md`. It must stay above the largest window of any `api` key (300 at issue), so a valid run never meets it; the runbook says so beside `update-limits`.

**The rules, per route.** The first matching row decides.

| Request | Middleware | Bucket | 429 body |
|---|---|---|---|
| `OPTIONS` to anything | not counted (a preflight reaches no handler logic) | | |
| `GET /api/health` | **exempt** (Railway's health check; a 429 fails a deploy) | | |
| `POST /api/v2/users/refresh_token` | **exempt**: the middleware never answers this path with 429 (the released mobile app signs out on any non-OK refresh) | | |
| `POST /api/v2/mcp-complete` | **not counted by the middleware.** Its own 120 per minute per IP stays in the route, before its verify call, with its number, bucket (the bare IP) and `{ "error": "Rate limit exceeded" }` body unchanged. This keeps the MCP answers byte-identical and its tests untouched. | (route's own) | (route's own) |
| `/api/v1/chat/completions`, any method | **per IP, always**, whatever the bearer: the count runs before the route's verify call, so an unauthenticated flood reaches apps/auth at most 600 times a minute per IP per instance, as the approved spec had it. A caller with a valid key is counted too; 600 is twice its key's window, so a run never meets it. | `mw:keyed|<ip>` | OpenAI error, `rate_limit_error` / `rate_limit_exceeded`, today's message |
| any other `/api/*` request **with** an `Authorization: Bearer` token | **per IP and token**: the bucket is the IP and a SHA-256 of the bearer's text. apps/whatsapp reaches `/api/v2/threads*` server to server from one egress IP with each user's own JWT, so each WhatsApp user has their own bucket and the channel is not capped as a whole. The token is not verified here; see "What the per-token rule is" below. | `mw:token|<ip>|<hash>` | `{ "detail": "Too many requests" }` |
| any other `/api/*` request **without** a bearer (`login`, `register`, the two reset routes, anonymous reads, `/api/v2/_diag/client-ip`) | per IP | `mw:anon|<ip>` | under `/api/v2/users/` and the reset routes: the legacy 429 (`tooManyRequestsResponse`); elsewhere `{ "detail": "Too many requests" }` |

Every 429 carries `Retry-After` in whole seconds, at least 1. Nothing is persisted and no handler runs.

**How it combines with the existing per-IP limits: no double counting, no changed numbers.**
- `LEGACY_IP_LIMITS` in `lib/auth-service/limits.ts` (login 5/min, register 3/min, the two reset routes 5 per 15 min) are untouched: same numbers, same buckets (`legacy:<route>|<ip>`), same legacy 429, still run inside their routes. The middleware's `mw:anon` count on those paths is a separate, far looser budget; the route's rule always answers first, so those routes' answers do not change below 600 unauthenticated requests a minute from one IP.
- `mcp-complete` is not counted by the middleware at all.
- **Two stores, so made-up bearers cannot erase a per-IP count.** A token bucket's key holds a hash of an unverified bearer, so one address can create a new bucket with every request, and a limiter store is cleared whole above 10,000 entries. Therefore:
  - token buckets (`mw:token|…`) live in **their own store with their own overflow**; its overflow clears token buckets only;
  - `mw:keyed|<ip>` and `mw:anon|<ip>` live in a second store whose keys are only edge-stamped IPs;
  - neither is the routes' store (`legacy:…`, `mcp-complete`'s bare IP).
  A test sends 10,001 distinct bearers from one address and shows that address's `mw:keyed`, `mw:anon` and `legacy:login` counts unchanged.
- **A sign-in request that carries a bearer** (`login`, `register`, the reset routes with any `Authorization: Bearer`) falls in the token row, not `mw:anon`. That is not a bypass: `LEGACY_IP_LIMITS` runs in the route whatever the middleware counted, and answers first.
- The middleware's buckets carry the `mw:` prefix, so none can equal a route's bucket (`legacy:…`, or `mcp-complete`'s bare IP). They also live in the middleware's own module instance; the implementation records which runtime the middleware runs in on Next 15.5 and proves, in a production-shaped run, that a middleware count does not move a route's bucket.

**What the per-token rule is, and is not.** It stops one signed-in client from hammering the service, and it cannot be used against someone else: burning a user's bucket takes that user's token and their IP. It does not bound a flood of made-up tokens (each is its own bucket), which is what apps/api does today on these routes: they have no per-IP limit, and a made-up token fails JWT verification locally with no call to apps/auth. The limiter's store is cleared whole above 10,000 entries, which forgives and never refuses.

**Shared addresses.** Unauthenticated requests from many users behind one carrier NAT share `mw:anon|<ip>`: 600 a minute per instance, where today only the four `/v2/users` routes are limited. Raise the variable if that is ever met; the per-route sign-in limits are tighter and unchanged.

**In process, per instance**, like every limiter in apps/api: with N instances an IP gets up to N times the number.

**Verification** (architect `main`'s list, and architect `security`'s store test above): a test per row that drives the real middleware, each exemption proven to hold and proven to stop holding when the exemption is removed (mutation in a scratch worktree); a burst from one address through `threads/[id]/chat` with distinct users, sized like the WhatsApp service; a production-shaped run (`NODE_ENV=production`, cold cache) with the variable absent and with it set.

### A4. The two-release rule

The verify request body changes (`{ api: ['complete'] }` in place of the leaderboard set) and the answer shapes do not. Neither service has shipped the leaderboard contract, so both sides ship the `api` contract in this one release. One merge deploys both services and does not order them; "apps/auth first" is the release procedure's order. §7's window stands with the new name: where the new apps/api is live before the new apps/auth, it asks the old apps/auth for the `api` permission set, gets 400, and answers every keyed request 503 `auth_unavailable` until the new apps/auth is live, with nothing persisted and no model called. Any later change to an answer shape follows the two-release rule unchanged.

### A5. Documents and tests

The runbook, `docs/self-hosting.md`, `arch.md`, `arch-critical.md`, `RELEASE.md`, the README row and the lessons are rewritten for the `api` service, the client-id rule, the source rule and the middleware. Tests follow: the registry, issuance and verify tests under the new names; the client-id rule negative-tested on every reserved value; the route tests asserting `source` and `client` equal the key's client id for two different clients; middleware tests for every row of A3's table (each exemption, each bucket, each body), `X-Real-IP` only, and that the `/v2/users` and `mcp-complete` budgets are neither consumed nor changed. Staging run (scenario 25) is unchanged except for the key's service and prefix.

### A6. The leaderboard is derived like any other client (owner, 2026-12-02)

**Decided by the owner** in the builder's session, after the review round on `02ee70ee`. It replaces the "one fixed exception" of A2 and requirement (1) of the owner's earlier decision on per-client accounts.

- **No exception table.** Client id `leaderboard` derives `system_key` `client:leaderboard` and `client-leaderboard@system.ansari.chat`, exactly as any other id does. `clientSystemAccount` has one path.
- **The system-account registry holds `ai-skill` alone.** The `leaderboard` entry is removed from the code, with the `client` marker that existed only to guard the exception table.
- **Existing rows are not touched.** The row with `system_key = 'leaderboard'` and every thread it owns stay as they are: no migration, no reassignment. The leaderboard's history therefore has two owners (the old account before the release, `client:leaderboard` after it) and one `source` (`leaderboard`, before and after), so a query by `source` finds all of it. Nothing in the code reads threads by owner for a system account (A2's reader facts).
- **The old row stays a system account in the database**: its `system_key` is set, so `users/me` still refuses to delete it and `resolve-user` still reports its address as a system email. No code path can write under it again.
- The namespace proof gets simpler: every client account's key starts with `client:`, no registry key does, and there is no table through which a client id could reach a registry account.
- apps/api's source (`src`, `lib`, `db`) no longer contains the word at all; the scan asserts zero occurrences.
