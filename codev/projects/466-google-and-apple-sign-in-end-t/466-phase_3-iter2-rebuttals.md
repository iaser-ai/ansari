# Phase 3, iteration 2: responses

## Codex (REQUEST_CHANGES)

1. **The refusal limit could be raced** (peek first, record after). Fixed.
   - Each refusal is now counted atomically (`consumeWindow`, an upsert) as it is answered, and one past the limit is answered 429 instead. This covers apps/auth's own refusals (spelling, media type, query, body) and Better Auth's (the final answer is checked before it is written). The early peek stays only as a cheap 429.
   - pglite runs one query at a time, so a concurrent HTTP test cannot race. Two tests pin `refuse()` itself instead:
     - with the peek mocked to see nothing, as racing requests would, the 11th refusal is still the 429;
     - 30 concurrent `refuse()` calls pass exactly 10.
   - Ignoring `refuse()`'s verdict fails the first.
2. **The 60-a-minute ceiling missed apps/auth's own refusals.** Fixed. Every request to the path (preflights aside) is now counted at the edge against `SIGN_IN_SOCIAL_PER_IP` before anything else; over it is a 429. The router's rule stays: it is what replaces better-auth's built-in 3 per 10 s.
   - Test: 9 S2 refusals and then 51 successes from one IP are admitted, and the 61st request is a 429. Removing the edge count fails it.

## Claude (COMMENT)

1. **The database-outage redirect became a 503 that was neither logged nor reported.** Fixed. A 3xx from Better Auth is logged by status and reported under `social-sign-in`, like a 5xx, before the 503 rewrite. Pinned in the database-failure test.
2. **No test for the production no-IP guard or the `no-ip` bucket.** Added `social-sign-in-no-ip.test.ts`:
   - production gives 400 `Client IP unavailable` for a missing, malformed or listed `X-Real-IP`, with no budget row;
   - outside production the request is counted in the one `no-ip` bucket.
3. **`LONGEST_WINDOW`.** Both social rules are now defined above it and included in its list.
4. **Placement of the S2 rows; the state file.** The placement was accepted by the architect. `.builder-state.md` is untracked working state, not part of the PR.
