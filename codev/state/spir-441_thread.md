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
