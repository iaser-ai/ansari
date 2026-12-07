# Review: Leaderboard endpoint takes a Better Auth service key (#441)

> **Read "Amendment A" (the next section) first.** At the `pr` gate the owner asked for a redesign: the `leaderboard` service became a generic `api` service, the stored `source` and the thread owner come from the key's client id, and the per-IP cap moved into service-wide middleware. Everything below "Amendment A" is the record of the five phases as they were built and reviewed; where it names the `leaderboard` service, its prefix `ansari_lb_`, the route's own 600-a-minute cap or the `leaderboard_key_verdict` tag, Amendment A replaced it.

## Amendment A (2026-12-01): a generic `api` service, source and owner from the key, a service-wide per-IP cap

### What changed and who decided

The owner, in the builder's session at the `pr` gate, and then through the security architect: (1) the endpoint is reached with an API key and the leaderboard is one client among several, with no leaderboard wording in apps/api; (2) the stored `source` is the key's client id; (3) the per-IP limit is service-wide middleware; (4) one system user per client, not one shared account; (5) one active key per client id. The spec's Amendment A and the plan's were approved by the owner as a whole at `76065ee3`. Architect rulings folded in: `mcp-complete` keeps its limit in its route; rotation is the script's existing `rotate` command; token buckets have a store of their own; middleware 429s carry the CORS headers; the no-`X-Real-IP` bucket is stated and tested; the edge-check row is a release step.

Commits: `4b50f3f3` (the `api` service, the client-id rule, one live key per client id), `7a65819e` (the gate, source and owner, the middleware, the documents), and the commit carrying this section.

### What was built

| Area | Change |
|---|---|
| `packages/types` | `isApiClientId`: the client-id pattern minus `invalid`, `web`, `legacy`, `ai-skill`, `whatsapp`, `api`, and anything starting `askansari-` or `ansari-mcp`. |
| `packages/auth` | Registry entry `api` (`{ api: ['complete'] }`, `ansari_api_`), constants renamed with their values unchanged, `oneActiveKeyPerClientId` (true for `api` only). |
| `apps/auth` | Script: `create-key` refuses a client id with an enabled key; `rotate` counts only that client's enabled keys. Alert message `auth: api key verify alert`, tags `api-verify-*`. The verify route's logic and answers are unchanged. |
| `apps/api` gate | `lib/auth-service/api-key-gate.ts`: `checkApiKey` returns a verdict and records it; the route maps verdicts to OpenAI errors. |
| `apps/api` attribution | `source` and `client` are the verified key's client id; the owner is `clientSystemAccount(clientId)` (`client:<id>`, `client-<id>@system.ansari.chat`), with client id `leaderboard` sent to the existing account. |
| `apps/api` middleware | `src/middleware.ts` (Node runtime) over `lib/ip-rate-limit.ts`; `API_IP_RATE_LIMIT_PER_MINUTE` (default 600); three stores from `createRateLimiter`, one per rule; CORS headers from `lib/cors-headers.ts`, shared with `next.config.ts`. |

Test counts on the final code, from one serial run of the porch check's command: apps/api 1,773 passed and 3 skipped in 107 files; `@ansari/auth` 335; apps/auth 741; apps/whatsapp 1,086; apps/eval 145; apps/frontend 813. Lint and typecheck: 8 of 8 tasks. The first full run had one failure, a real one: `tests/auth/limited-keys.test.ts` pins the SHA-256 of a sample key, and the sample's prefix changed with the rename. The new digest was computed independently with `node -e` before the expectation was changed.

### Deviations from the amendment

- **The 429 body outside `/api/v1/`** is `{ "detail": "Too many requests. Please try again later." }`, the legacy layer's own text, not the shorter `Too many requests` the amendment wrote. One `{detail}` body everywhere outside `/api/v1/`, and the sign-in clients see the string they already parse. A test pins it equal to `LEGACY_DETAIL.tooManyRequests`.
- **A spec-300 test pinned "there is no Next.js middleware in front of the routes"** (`tests/auth/layer.test.ts`). The owner's decision contradicts it. It now pins what it protected: the one middleware and the modules it loads import nothing that authenticates and call nothing (an exact import list per file and a pattern scan).
- **The owner-id cache** is `lib/db/client-owners.ts`, not in the route file: a Next route file may export only handlers, and the tests need to reset it.
- **"Invalid value → the server does not boot"** is, on this server, "the boot check refuses and every request, the health check included, answers 500" (run C below). That is the existing behaviour for any invalid env; a deploy with a bad value never goes live.
- **The wording scan** counts the word in `src`, `lib` and `db`: 9 occurrences in 2 files, both about the retained `leaderboard` system account (`lib/auth/system-accounts.ts` 8, `db/schema/users.ts` 1). Two facilitator comments were reworded so that no other file has it.
- **The WhatsApp-sized burst** is driven through the real middleware with the path of `threads/[id]/chat` and 200 distinct bearers (1,000 requests from one address, none refused), not through the route handler: the middleware is the only limiter on that path, and the route has none to exercise.

### The 71-character local part (architect's question)

A 64-character client id gives `client-` plus 64, a 71-character email local part, past the 64 of RFC 5321. Nothing validates it. `users.email` is a `text` column with a unique index and no check; the row is inserted by `getOrCreateSystemUser`, which runs no email validation; apps/auth holds no account for the address (the `@system.ansari.chat` domain is refused at sign-up and reset); and nothing sends mail to that domain. The address is an identifier. Stated in `clientSystemAccount`'s comment and pinned by a test.

### Production-shaped run (plan A-4)

A removed `.next`, `pnpm build`, then `next start` with `env -i`, `NODE_ENV=production`, `ENVIRONMENT=staging`, pglite over TCP as the database, `AUTH_URL` pointing at a closed port (so a route that reaches apps/auth answers 503). Script: `mw-run.sh` in the session scratchpad. Run on the final code (after the review round below). Output, unedited:

```
== A. API_IP_RATE_LIMIT_PER_MINUTE absent (default 600)
ready line: 1
health x700, no X-Real-IP:     700 200;
refresh_token x700 from 198.51.100.9:     700 503;
anon: GET /api/v2/_diag/client-ip x600 from 198.51.100.1:     600 200;
anon 601st:
HTTP/1.1 429 Too Many Requests
access-control-allow-origin: *
retry-after: 55
{"detail":"Too many requests. Please try again later."}
anon: X-Forwarded-For does not buy a new bucket:       3 429;
preflight to the rate-limited path:
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: *
token: GET /api/v2/threads x600, bearer t1, from 198.51.100.2:     600 401;
token 601st, bearer t1:
HTTP/1.1 429 Too Many Requests
access-control-allow-origin: *
retry-after: 55
{"detail":"Too many requests. Please try again later."}
token: bearer t2, same IP (its own bucket):       3 401;
keyed: POST /api/v1/chat/completions x600, no key, from 198.51.100.3:     600 401;
keyed 601st, with a garbage bearer (no call to apps/auth is possible: answered at once):
HTTP/1.1 429 Too Many Requests
access-control-allow-origin: *
retry-after: 55
{"error":{"message":"Rate limit reached for requests from this IP address. Retry after the time in the Retry-After header.","type":"rate_limit_error","code":"rate_limit_exceeded"}}
mcp-complete x120 from 198.51.100.4:     120 401;
mcp-complete 121st (the route's own limit and body):
HTTP/1.1 429 Too Many Requests
Access-Control-Allow-Origin: *
retry-after: 59
{"error":"Rate limit exceeded"}
a middleware count does not move a route's bucket: 300 anon requests from 198.51.100.5, then login x5:       5 503;
login 6th (the route's own 5/min, legacy body):
HTTP/1.1 429 Too Many Requests
Access-Control-Allow-Origin: *
retry-after: 60
{"detail":"Too many requests. Please try again later."}
runtime: "runtime": "nodejs"
== B. API_IP_RATE_LIMIT_PER_MINUTE=20
anon x25 from 198.51.100.1:      20 200;      5 429;
health x100:     100 200;
== C. API_IP_RATE_LIMIT_PER_MINUTE=0 (invalid: the boot check must refuse, as for any invalid env)
health: 500 (a failing health check: the deploy never goes live)
boot log: 2 'Failed to prepare server' line(s); names the variable: 8
== D. API_IP_RATE_LIMIT_PER_MINUTE=5: path variants of the keyed route, each request with a DIFFERENT made-up bearer
   (a 429 after 5 means the per-IP keyed bucket counted them; 503 = the handler ran and asked apps/auth, which is down here)
canonical                          /api/v1/chat/completions                       → 503 503 503 503 503 429 429
percent-encoded letter             /api/v1/chat/completion%73                     → 404 404 404 404 404 429 429
encoded slash                      /api/v1/chat%2Fcompletions                     → 404 404 404 404 404 429 429
upper-case segment                 /api/v1/CHAT/completions                       → 404 404 404 404 404 429 429
upper-case prefix                  /API/V1/chat/completions                       → 404 404 404 404 404 404 404
doubled slash                      /api/v1//chat/completions                      → 308 308 308 308 308 308 308
dot segment                        /api/v1/./chat/completions                     → 404 404 404 404 404 429 429
dot-dot segment                    /api/v1/x/../chat/completions                  → 404 404 404 404 404 429 429
encoded dot-dot                    /api/v1/x/%2e%2e/chat/completions              → 404 404 404 404 404 429 429
two trailing slashes               /api/v1/chat/completions//                     → 308 308 308 308 308 308 308
one trailing slash                 /api/v1/chat/completions/                      → 308 308 308 308 308 308 308
malformed escape                   /api/v1/chat/completions%                      → 404 404 404 404 404 429 429
   exempt paths: a variant only loses the exemption (7 requests, no bearer, cap 5)
health, canonical                  /api/health                                    → 200 200 200 200 200 200 200
health, encoded letter             /api/healt%68                                  → 404 404 404 404 404 429 429
health, upper case                 /api/Health                                    → 404 404 404 404 404 429 429
health, doubled slash              /api//health                                   → 308 308 308 308 308 308 308
refresh, canonical                 /api/v2/users/refresh_token                    → 503 503 503 503 503 503 503
refresh, encoded letter            /api/v2/users/refresh_toke%6e                  → 404 404 404 404 404 429 429
refresh, upper case                /api/v2/users/REFRESH_TOKEN                    → 404 404 404 404 404 429 429
```

Reading it: the health check and `refresh_token` are never limited (700 of 700 each); the 601st anonymous and token requests are 429 with `access-control-allow-origin`, and a preflight to the limited path still answers 204; a second bearer from the same address has its own bucket; the keyed route's 601st is the OpenAI 429 at once, with a garbage bearer and no call possible; `mcp-complete` answers its own 429 on the 121st; after 300 middleware-counted requests from one address, `login` is still refused on its 6th and not earlier, so a middleware count does not move a route's bucket. The middleware runs in the Node runtime.

**Section D, path variants (architect main's required item 1).** Each request of a row carries a different made-up bearer, so under the per-bearer rule none would ever be refused; a 429 on the 6th and 7th therefore shows the per-IP keyed bucket counted them.

- **Only the canonical spelling reaches the handler** (503: the handler ran and asked apps/auth). It is counted in the keyed bucket (429 after 5).
- A percent-encoded letter, an encoded slash, an upper-case segment, a dot segment, a dot-dot segment (plain and encoded) and a malformed escape are **404 from the router, and counted keyed** all the same (429 after 5).
- A doubled slash and one or two trailing slashes are **308, a redirect to the canonical path**, issued before the middleware; the redirected request is the canonical one and is counted there.
- An upper-case prefix (`/API/V1/…`) is 404 and is not counted: the matcher is case-sensitive, so the middleware does not run, and the router has no such route.
- So no spelling reaches the handler outside `mw:keyed`. The classification was nevertheless changed to fail toward keyed (everything under `/api/v1/` after decoding, lower-casing and resolving slashes and dot segments; an undecodable path too), so that the bound does not rest on the router's behaviour of the day. `ip-rate-limit.test.ts` drives 18 spellings through the real middleware.
- The exempt paths are matched exactly: a variant of `/api/health` or `refresh_token` is 404 and counted (429 after 5), which only loses the exemption.

### Mutation checks (scratch worktree)

Each mutant was applied alone in a scratch `git worktree`, its tests run, and the file restored. Runner output:

```
M1 health not exempt:  Tests 2 failed | 39 passed (41) | first failing:      × GET /api/health: 100 times the cap all pass, and no bucket moves 8ms
M2 refresh_token not exempt:  Tests no tests | first failing: 
M3 OPTIONS not exempt:  Tests 3 failed | 38 passed (41) | first failing:      × OPTIONS to a keyed path: 100 times the cap all pass, and no bucket moves 9ms
M4 mcp-complete counted:  Tests 2 failed | 39 passed (41) | first failing:      × POST /api/v2/mcp-complete: 100 times the cap all pass, and no bucket moves 8ms
M5 token buckets share the IP store:  Tests 1 failed | 40 passed (41) | first failing:      × 10,001 distinct bearers from one address leave its keyed, anon and legacy:login counts unchanged 508ms
M6 keyed route falls to the token rule:  Tests 4 failed | 37 passed (41) | first failing:      × the cap counts keyless, garbage-key and real-shaped-key requests in one bucket, and answers in the Open
M7 429 without CORS headers:  Tests 4 failed | 37 passed (41) | first failing:      × the cap counts keyless, garbage-key and real-shaped-key requests in one bucket, and answers in the Open
M8 X-Forwarded-For read first:  Tests 1 failed | 40 passed (41) | first failing:      × X-Forwarded-For is never read: rotating it buys nothing, and it cannot frame another address 10ms
M9 no re-read after a lost first-use race:  Tests 14 passed (14) | first failing: 
M10 leaderboard exception dropped:  Tests 2 failed | 41 passed (43) | first failing:      × the one exception: client id leaderboard is the existing leaderboard account 12ms
M11 derivation skips the rule check:  Tests 17 failed | 12 passed (29) | first failing:      × "invalid" throws 7ms
M12 source fixed to a word again:  Tests 5 failed | 77 passed (82) | first failing:      × a valid key → 200 chat.completion, everything attributed to the key's client under that client's own sy
M13 owner taken from the header:  Tests 3 failed | 65 passed (68) | first failing:      × nothing in the request picks the source or the owner: a header, ?src= and body fields naming ai-skill o
M14 create-key no longer refuses a second live key:  Tests 1 failed | 164 passed (165) | first failing:        × create-key refuses a second key for a client id that has a live one: names the key id, writes and rec
M15 a revoked key counts as live:  Tests 1 failed | 164 passed (165) | first failing:        × a revoked key does not count: create-key issues again once the old key is revoked, and rotate then ha
M16 rotate counts any client's live key:  Tests 2 failed | 163 passed (165) | first failing:        × rotate issues beside the live key of that client id only, and prints the revoke command for that key 
M9 no re-read after a lost first-use race:  Tests 1 failed | 14 passed (15) | first failing:      × the first-use insert itself is race-safe: 20 concurrent provisionings of one new client resolve to one 
 2 files changed, 22 insertions(+), 2 deletions(-)
     × POST /api/v2/users/refresh_token: 100 times the cap all pass, and no bucket moves 8ms
     × POST /api/v2/users/refresh_token with a bearer: 100 times the cap all pass, and no bucket moves 2ms
      Tests  2 failed | 39 passed (41)
```

Two entries need a note. **M2** did not apply on the first pass (a quoting slip in the runner, shown as "no tests"); its rerun is the last three lines, 2 failed. **M9 survived on the first pass**: the request-level test of 20 concurrent first requests passed without the race re-read, because each request's verify is serialised at apps/auth and the first insert lands before the next lookup. A direct test was added (20 concurrent `getOrCreateSystemUser` calls for one new client, and 20 through the cached path), and M9's second line shows it failing that test. 16 of 16 mutants are caught.

### Review round on `02ee70ee` (both architects)

Security architect: Codex APPROVE, Claude COMMENT, four small fixes. Architect main: changes requested, design accepted, three required items and four small ones. Gemini lane skipped in both. All addressed in one head:

| Item | From | Done |
|---|---|---|
| Path variants of the keyed route | main 1 | Section D above; classification now fails toward keyed; 18 spellings and 7 exempt-path variants tested through the real middleware. |
| `mw:keyed` in a store of its own | main 2 | Three stores, one per rule. A test sends 10,001 distinct addresses through the anonymous rule and shows the keyed and token counts unchanged. |
| The cap is per minute, a key's window is not | main 3 | `limits.maxPerMinute`; `create-key`, `rotate` and `update-limits` print an `api` key's rate per minute and a `!!` line when it is not below the default cap (they warn and do not refuse: the script cannot read apps/api's variable). Runbook rule rewritten to compare rates; tested with 5 s, 1 s, 7 s, 1 h and 24 h windows. A test in apps/api pins the script's default equal to the config default. |
| One streamed chat turn on staging | main 4 | `RELEASE.md` step 6. Verify phase. |
| Rotation overlap against the cap | main | Runbook, Rotation. |
| `turbo.json` entry placement; `ansari_lb_` in Follow-up Items; the header comment's "GET /api/health" | main | Done. |
| Stale schema comments | security 1 | `users.ts`, `threads.ts`, `messages.ts`. |
| `arch.md`: what the cap does not bound | security 2 | One clause in "Rate limits and client IP". |
| The removal scan's `RELEASE.md` allowance pinned a step number | security 3 | The allowed line is pinned without its list number; a test shows it passes under any number and under no other prefix. |
| A refusal leaves no trace | security 4 | `[ip-rate-limit] refused` with the rule and the path, at most once per rule per minute; tested with a flood, three rules and the next minute; no bearer, hash or IP in the line. |

Six more mutants on the code this round added, same method; all six caught. (M22 mutates the script's use of `maxPerMinute`: the scratch worktree resolves `@ansari/auth` to this worktree's copy, so a mutant inside the package would not have been loaded. The function itself is pinned by seven value cases.)

```
M17 keyed shares the anonymous store:  Tests 1 failed | 70 passed (71) | first failing:      × 10,001 distinct addresses on the anonymous rule clear anonymous counts only: the keyed count and the to
M18 keyed match on the raw path only:  Tests 14 failed | 57 passed (71) | first failing:      × a percent-encoded letter is keyed: counted per IP whatever the bearer, never per bearer 9ms
M19 keyed match without lower-casing:  Tests 1 failed | 70 passed (71) | first failing:      × an upper-case prefix is keyed: counted per IP whatever the bearer, never per bearer 9ms
M20 an undecodable path is not keyed:  Tests 2 failed | 69 passed (71) | first failing:      × a malformed escape is keyed: counted per IP whatever the bearer, never per bearer 8ms
M21 every refusal is logged:  Tests 1 failed | 70 passed (71) | first failing:      × a flood of refusals on one rule is one line; another rule has its own line; the next minute one more 71
M22 the script states --rate-max alone as the rate per minute:  Tests 1 failed | 174 passed (175) | first failing:        × 500 per 5 s reads below 600 as --rate-max, and is 6,000 a minute: create-key and update-limits both w
```

### A6: the leaderboard derived like any other client (owner, 2026-12-02)

After the review round, the owner decided in the builder's session that the leaderboard gets no exception: its key (client id `leaderboard`) writes under a derived `client:leaderboard` system user, like every client. This replaces the "one fixed exception" recorded above and in the "What was built" table, and requirement (1) of the owner's earlier decision on per-client accounts (the leaderboard keeps the existing account).

- Removed: `CLIENT_ACCOUNT_EXCEPTIONS`, the `client` marker on registry accounts (it existed only to guard that table) and the `leaderboard` entry of the system-account registry, which now holds `ai-skill` alone.
- **Existing data is not touched.** The row with `system_key = 'leaderboard'` and its threads stay. The leaderboard's history has two owners (the old account before the release, `client:leaderboard` after) and one `source`, `leaderboard`, before and after. No reader selects threads by a system account's owner (the reader facts in the spec's A2), so nothing breaks; a query by `source` finds all of it.
- The old row keeps its `system_key`, so it is still refused for deletion and still reported as a system email. No code path can write under it.
- Tests: the derivation for `leaderboard`; against the real database, a pre-existing `leaderboard` row left untouched while the key's two requests land under one new `client:leaderboard` row; the registry is `ai-skill` alone; the wording scan now asserts **zero** occurrences of the word in apps/api's `src`, `lib` and `db` (it was 9 in 2 files).
- Mutant M10 above ("leaderboard exception dropped") is now the code's behaviour, not a mutant; its test was replaced by the ones named here.
- Spec A6, plan A-7, the runbook, `RELEASE.md` step 1, `arch.md` and `arch-critical.md` say the same.

### Verify phase: the merge and the staging run (2026-12-02)

**Merged.** The owner approved the `pr` gate on `eacca4a1`. PR #457 was merged into `develop` with a regular merge commit, `5db988f8`, on head `dd81ca15` (`eacca4a1` plus porch's own status commit), with CI green on that head. Both architects had accepted the final code.

**Staging keys came after the merge, knowingly.** `RELEASE.md` orders key issuance before the merge. For staging the owner chose to issue the key after it, because staging has no API clients; until the key existed the endpoint answered 401 to everything. This applies to staging only. For production, the owner states the `api` key (client id `leaderboard`) was issued before production's release (see "Production release" below).

**What the builder checked from outside, before any key existed** (2026-12-02, about 01:50 to 01:56 UTC, against `api-staging.askansari.ai`): `GET /api/health` 200 six times; `GET /api/v1/chat/completions` 200 with the endpoint body; 46 keyless `POST`s, all 401 `invalid_api_key`. **None of this distinguishes the new revision from the old one**: the old code gave the same answers with its variable set and had no limit on keyless requests. It shows only that the service was up and refusing.

**The staging run: the owner's, in the owner's words.** Relayed by the security architect on 2026-12-02: the owner reports **"created and tested service key in staging"**, and asks to verify 441 and clean up. A new `api` key is served only by the merged code, so this confirms that staging runs it. No key appears in this record or anywhere in the repository.

**Itemised by the owner afterwards** (relayed by the security architect, 2026-12-02): the run was **normal requests with the new key only, and they were served**. The burst, the revoked key and the streamed chat turn were **not run** at that point. Two of them were run later the same day (next paragraphs).

**The staging checks, 2026-12-02, on `develop` `22ebe3e3`.** Measured as below; who ran each is named. No key, email address or IP address is in this record.

- **One streamed chat turn through the per-IP middleware** (the main architect): `POST /api/v2/threads/<id>/chat` as a signed-in throwaway account, deleted afterwards. 200, `content-type: text/event-stream`, 26 `data` lines over 25 distinct arrival times between 5.13 s and 11.40 s: incremental, not buffered.
- **The per-IP cap** (the main architect): 640 keyless `POST`s to `/api/v1/chat/completions` from one address in one minute: 600 answered 401, 40 answered 429; one more request after them answered 429 with `Retry-After: 47`.
- **A burst past the key's window** (the owner, with the staging leaderboard key, limits 300 per 60 s and 50,000 per day): 330 requests with an empty JSON body in about 10 s: 300 answered 400 `invalid_body`, 30 answered 429. The next request answered 429, `Retry-After: 59`, message "Rate limit reached for this API key. Retry after the time in the Retry-After header.", code `rate_limit_exceeded`.
  - *Note:* an earlier attempt the same day was answered by the per-IP cap instead (276 × 400, 54 × 429, answered with the per-IP cap's message, "Rate limit reached for requests from this IP address"; no IP address was printed), because other requests from the same address were already counted in that minute. The cause of that overlap is not established.
- **Not run:** a revoked key answering 401. Multiple-choice and long-form questions were not distinguished.

| Item (spec scenario 25, and the review round's addition) | State |
|---|---|
| A key is issued on staging and normal requests with it are served | **Done by the owner; served** |
| One multiple-choice question and one long-form question, as such | Not distinguished (neither in the owner's "normal requests" nor in the 2026-12-02 checks) |
| A burst past the key's window, answered 429 with `Retry-After` | **Done by the owner, 2026-12-02:** 300 × 400 then 30 × 429; next request 429, `Retry-After: 59`, `rate_limit_exceeded` |
| The per-IP cap on `/api/v1/chat/completions` | **Done by the main architect, 2026-12-02:** 600 × 401 then 40 × 429; next request 429, `Retry-After: 47` |
| `remaining` before and after; the alerts | Not reported |
| A revoked key answered 401 | **Not run.** Accepted open by the owner at production's release (below); still open |
| One streamed chat turn through the middleware (`text/event-stream`, arriving incrementally) | **Done by the main architect, 2026-12-02:** 200, `text/event-stream`, 26 `data` lines over 25 arrival times, 5.13 s to 11.40 s |
| Bearer strictness on a real client (extra spaces or a tab after `Bearer` now 401) | Not reported |

The builder ran none of these items: it holds no staging key and was given none.

### Production release (2026-12-02)

**Released, on the owner's word.** The main architect pushed `develop` `22ebe3e3` to `main` as a fast-forward of 176 commits from `3b77c3a8`, at 03:54:32Z. No migration. Railway's statuses on that commit: mcp success 03:55:11Z, whatsapp 03:55:31Z, auth-prod 03:55:43Z, api 03:56:24Z. `backend` deployed automatically; auth was live before api.

**The production key.** The owner states the production `api` key (client id `leaderboard`) was issued before the release. How it was issued is not recorded.

**Accepted open by the owner.** The owner released with the revoked-key check and the edge two-client distinctness check (`RELEASE.md` step 10, #439) open, accepted as such (owner's word "let's release", 2026-12-02).

**Probes after the push:**

- api health 200 on `api.askansari.ai` and on `api-35.ansari.chat`, `maintenance_mode` false.
- auth health 200, JWKS 200, `account/me` 401 without a token.
- auth's verify-key answered 400 to the `api` permission set before the push and 200 after.
- `/api/v1/chat/completions`: `GET` 200; `POST` with no key 401 `invalid_api_key`.
- MCP health 200, `tools/list` 200.

**Production smoke** (the main architect, a throwaway account deleted afterwards): register 200; login; `users/me` 200; a thread created; one streamed chat turn 200 `text/event-stream`, 34 lines over 33 distinct arrival times between 2.32 s and 13.30 s; the thread read back with a user and an assistant message; delete 200; login after delete 401.

The security architect's independent probes at 03:57Z agreed.

**After the release, on the owner's statement** (2026-12-02, not measured by an architect):

- The owner made a real call to production's `/api/v1/chat/completions` with the production `api` key, and it succeeded.
- The owner deleted `LEADERBOARD_API_KEY` from production's `backend`. Consequence: redeploying the previous `backend` would now answer the endpoint with 503 `not_configured`, so a rollback needs the variable set again first (`RELEASE.md`, Rollback).

**The removed variable on staging.** The owner states that `LEADERBOARD_API_KEY` was never set on staging's `backend`, only on production's. So `RELEASE.md` step 7 is a no-op for staging; production's variable was deleted after production's release (owner's statement, below). Two things follow, and one does not agree with an earlier line of this project:

- The spec's Current State says the secret "is set on production and staging (verified 2026-11-26: POST without a key is 401, not 503)". If the variable was never set on staging, that inference was wrong for staging, or the 401 seen then had another cause. It was an inference from a status code, not a reading of Railway's variables; the owner's statement is the better source.
- With the variable unset, the old code answered a keyless `POST` with 503 `not_configured`, not 401. The builder's keyless `POST`s at 01:50 to 01:56 UTC were all 401. On the owner's statement, that is some evidence that staging was already running the merged code then. It is recorded as that and no more; the owner's served requests with a new key are the confirmation.

**Still open after production's release (2026-12-02):**

- The revoked-key check (accepted open at the release).
- The edge two-client distinctness check, `docs/cutover/edge-check.md` (#439; accepted open at the release).
- Owner steps: register the `ansari_api_` secret-scanning pattern; tell the client's operator to switch to the new key (not confirmed).

Done after the release, on the owner's statement: one real call with the production `api` key (succeeded); `LEADERBOARD_API_KEY` deleted from production's `backend` (staging had none to delete).

### Not done here

- **`docs/cutover/edge-check.md`, the two-client distinctness row**: owed by the owner (it needs a second network, #439). The owner released production with it accepted open (`RELEASE.md` step 10).
- **The staging run** (scenario 25): see "Verify phase" above. The streamed chat turn, the per-IP cap and the burst past the key's window were run on staging on 2026-12-02; the revoked key was not, and is still open.
- **`refresh_token` with an unparseable body answers 500** (the route's catch-all). Pre-existing, seen in a first production-shaped run that sent no body, unrelated to the middleware, not changed.
- The Gemini review lane has not run in any round of this project.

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
- [ ] The staging run with an issued key: **partly done** (verify phase, 2026-12-02): served requests, the burst past the key's window to 429, the per-IP cap and the streamed chat turn; the revoked key not run, and multiple-choice and long-form not distinguished. Production was released the same day with the revoked-key check accepted open.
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

- **Verify phase, what remains of scenario 25** (recorded above, 2026-12-02): a revoked key answered 401; one multiple-choice and one long-form question as such; `remaining` before and after; the alerts; whether Railway's edge throttles apps/api's calls to apps/auth, which the repository cannot show.
- **Owner steps** (`RELEASE.md`), after production's release of 2026-12-02 (the variable's deletion from production's `backend` is done, owner's statement): register the `ansari_api_` secret-scanning pattern (it was `ansari_lb_` before Amendment A); tell the client's operator to switch; close the edge-check two-client row (#439), which the owner accepted open for the release (`RELEASE.md` step 10).
- A dedicated uncached scan task, so the API test task's inputs can shrink again (Claude, phase 5 round 3).
- `legacy/*/*` and `legacy/*/.*` are broad input globs; safe today because `legacy/` apps are outside the workspace and are not built here (Claude, phase 5 round 3).
- `mcp-complete`'s client-mismatch warning fires once per request; the leaderboard's is deduplicated per key (Claude, PR review).
- The `'ansari-mcp'` overload of `verifyServiceKey` has no limited verdict; if `ansari-mcp` ever sets `discloseLimits`, the overload and its contract literal change with it (the registry comparison test fails first).
- Install the `agy` CLI so the Gemini lane runs, and decide whether this change needs a third review after the fact.
- Whether `mcp-complete` should also answer 429 at a key limit: one registry property (spec, nice-to-know).
- #104 (model provenance on leaderboard rows) stays its own issue.
- The main checkout has no `.codev/config.json` carrying the serial test check the owner approved on 2026-11-17; the architect is raising it with the owner.
