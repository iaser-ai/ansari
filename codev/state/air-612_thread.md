# air-612: the search history of /v1/chat/completions answers

- The route now stores what the facilitator already returned: `messages.tool_calls` on an answer, and a
  `tool_call_orphans` row (reason `error`) on a turn that searched and then failed. Same helpers as the other
  routes (`toolCallsOrNull`, `persistOrphanToolCalls`). No migration. `raw_payload` is still not stored here:
  the endpoint is stateless and the records do not need it.
- The new tests run the real route, facilitator and search tool over pglite, once with Gemini's stream scripted
  and once through the Mistral client. They compare the response as text, so a new or moved field fails.
  Against the old route the response checks pass and only the storage checks fail: the response is the same.
- One existing assertion had to change. `mistral-endpoint.test.ts` pinned `tool_calls: null` on an answer that
  made two searches, which is the behaviour the issue asks to change. Its response assertions are untouched.
- The records and the answer are one row. If the database refuses that row, the caller still gets the answer and
  the failure is reported, but the stored answer is lost with the records, as on the other routes.
- Build and the full test suite passed on the change itself; `develop` (dependency updates only) was merged in after
  that, and the pull request's CI runs on the result.
- Reviews of PR #613: Claude approved; Codex commented that a stalled orphan write delays the 500 (left, as
  `/v2/mcp-complete` does the same); the Gemini reviewer did not run, its tool is not signed in here.
- 2026-12-29: CI green, level with `develop`. The owner approved the merge (item main-15, 15:56 UTC), relayed by the
  architect at 16:13 UTC. Not run: the endpoint against a real model. Last entry before the merge.
