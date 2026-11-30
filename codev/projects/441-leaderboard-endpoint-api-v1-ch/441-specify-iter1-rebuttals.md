# Spec 441, review iteration 1: rebuttal

All findings are accepted and are in the spec (commit "[Spec 441] Specification with multi-agent review"). Nothing is disputed.

## Gemini (COMMENT)

The lane was skipped: the `agy` CLI is not installed on this machine. No findings to answer.

## Codex (REQUEST_CHANGES)

1. **Route-scoped per-IP bucket.** Accepted. §4 now says the counter is this route's own, keyed by route and IP, and shares nothing with `mcp-complete`'s. A success criterion and scenario 18 test both directions.
2. **Alert semantics.** Accepted. §3 now lists what each answer raises for the leaderboard: a plain refusal counts toward `unauthorized-volume` (20 in 5 minutes); a disclosed limit answer raises `key-refused` once per window per code and is not counted toward `unauthorized-volume`; a served key feeds the two volume alerts. MCP is unchanged. The §2 table names the threshold's kind, and scenario 4 tests it.

## Claude (COMMENT)

1. **`retry_after_ms` can be 0.** Accepted. The contract is "integer, zero or more", and `Retry-After` is never below 1 second (§2, §3, scenarios 4 and 16).
2. **Budget drain at the window.** Accepted, with the structural fix. apps/api remembers a rate-limit answer per key hash for its stated time and refuses without calling apps/auth (§2). It is the one exception to "no verdict cache" (§4), it can only refuse, and its cost (a revoked key reads 429 for at most one window) is stated. The arithmetic is now in Critical question 2, and the risk row is re-rated.
3. **Route-scoped key, per instance.** Accepted, as Codex 1; §4 also states the bound is per apps/api instance.
4. **Mismatch warning volume.** Accepted. At most once per key per 5 minutes (§5, scenario 20).
5. **`refillAmount` must not be null.** Accepted. §3 states it and scenario 11 pins that a leaderboard key cannot be created without `--daily`.
6. **Relation check on limit refusals.** Accepted. Skipped for the two limit codes, for any service; no answer changes (§3, scenario 4).
7. **Bearer envelope is a tightening.** Accepted. Added to the risk table.
8. **Enforce mode.** Accepted. The criterion names it.
