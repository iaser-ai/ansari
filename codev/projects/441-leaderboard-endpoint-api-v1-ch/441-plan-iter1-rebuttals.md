# Plan 441, review iteration 1: rebuttal

Codex approved with no issues. Gemini's lane was skipped (the `agy` CLI is not installed). Claude requested changes; every point is accepted except one factual detail, noted under 2.

## Claude (REQUEST_CHANGES)

1. **`config.authService` throws when `AUTH_*` is unset (blocking).** Accepted. Phase 4's gate now fails closed on any throw from the check: 503 `auth_unavailable` in the OpenAI shape, a `{name}` log line and a Sentry exception. The caller's body is the same as an outage, so no configuration state is disclosed to a caller without a key. A test group runs with the `AUTH_*` variables absent and does not use the shared key stub. The spec's §4 states the rule, and `docs/self-hosting.md` will say it (phase 5).
2. **`tryAgainIn` is at `error.details.tryAgainIn`.** Accepted. Phase 2 names the path, reads it through a narrowing check, pins it against the real plugin, and adds a test that a full-window wait is reported as close to the window, so a wrong read cannot pass as 1 s.
   One detail I keep as it is: the review calls zero unreachable. The plugin resets the window only when the elapsed time is strictly greater than the window, so at exactly the window it denies with `Math.ceil(0) = 0`. The first spec review found the same. Zero stays inside the contract.
3. **The alert table as a second registry.** Accepted. The thresholds move into each entry's `verify.alerts`; the message and tag prefix are a `Record<VerifiableServiceName, …>` in `alerts.ts`, exhaustive by type, so a new verifiable entry does not compile without them.
4. **The client-id rule specified twice.** Accepted. One `clientId` field per entry, read by the script and by the verify route. `MCP_CLIENT_ID_RULE` stays exported with its wording unchanged; `LEADERBOARD_CLIENT_ID_RULE` is added.

Smaller notes, all accepted:

- The shared overflow reset of the limiter's map is stated in the plan and the spec; the new suite calls `resetRateLimitStore()`.
- The reason given for moving the self-hosting table row is corrected: no test forces it; the phase 5 scan would catch a leftover.
- Issuance command lines appear only in the runbook and `RELEASE.md`.
- Mutation checks run in a scratch worktree, not by editing and reverting this one.
- Answer `type` and `code` values are copied from the spec's tables; apps/auth answering 429 is in the acceptance list.
