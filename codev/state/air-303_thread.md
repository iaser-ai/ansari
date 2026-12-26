# air-303: the two keyed routes (#303, #104, #459)

One PR for three issues on `/v1/chat/completions` and `/v2/mcp-complete`, at the architect's direction.

## Decisions

- **Order of stored messages (#303).** `lib/db/message-clock.ts`: one clock per request, each `created_at` strictly later than the last. The assistant row takes its time from the same clock. Left to the column default it would come from the database's clock, and an answer written within a few milliseconds, or a skew between the two clocks, could sort it before the inbound rows. No schema change, no backfill; both inserts stay in their transaction.
- **Model on the completions assistant row (#104).** Taken from the terminal event, NULL when absent, as mcp-complete does. The response's `model` is still the id the caller asked for; its comment no longer calls that the serving model.
- **Shared helpers (#459).** `lib/auth-service/keyed-route.ts` holds `bearerOf`, the key attribution and the mismatch throttle. The attribution is the gate's former `apiKeyClient`, renamed `keyAttribution` because it now serves the MCP key too.
- **One throttle map for both routes**, keyed by key id. A key belongs to one service, so one route's warning cannot silence the other's.
- `lib/auth-service/mismatch-warnings.ts` is deleted, on the security review's word. It was first kept as a re-export for two test suites; their import lines now name `keyed-route`.

## Checked

- Before the change, the order, provenance and throttle tests failed: scrambled messages, no model, one warning per request.
- The middleware's import closure does not reach the new module, so the pin in `tests/auth/layer.test.ts` is unchanged.
- apps/eval counts phrases from the facilitator and the Gemini client; none was touched.

## Review

- Three-model review of the PR: Gemini approved, Codex and Claude commented with nothing blocking. Codex and Gemini both saw that the frozen-clock order test could miss the assistant row falling back to the database's clock; it now pins the exact stored times, and fails on either route without that row's explicit time.
- From the architect and the security review: the re-export file deleted, the runbook and arch.md say the throttle is per instance, and the rule for passing `createdAt` is written where callers will look.
- Noted, not done here: the completions route stores no tool records, on its answers or on failed turns, so its traffic is missing from the tool analytics. It was so before this PR.
- Decided by the owner: no backfill; the missing tool records stay out of this work; the outdated #303 comment in `lib/db/shares.ts` is fixed here, in the same words as the open PR #561 so the two merge cleanly.

## Approved

The owner approved PR #560 at the `pr` gate. Last entry: what follows is porch's final record and the merge.
