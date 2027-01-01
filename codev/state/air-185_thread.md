# air-185: one answer's sources from the /documents endpoints

**Scope (architect, 2026-12-31).** Part 2 of #185 only. Part 1 (share GET's read cost) was measured in
PR 561 and the owner ruled "leave" on 2026-12-25: no column, no migration. apps/api only.

## Decisions
- `?message_id=` on the thread route, `?message_index=` on the share route; same response shape, zero or one
  entry in `messages`. Without a parameter both bodies are pinned as literals; the pin also passes on
  develop's handlers.
- Filtered in the query. Thread: the position comes from `row_number()` over the thread's ids, and only the
  one message's `tool_calls` is selected. Share: `content -> 'messages' -> n`, so Postgres still
  detoasts the snapshot but sends one message of it.
- Malformed value: 400, worded as `admin/stats` words its query parameters. A message that is not in that
  thread or share: 404 `Message not found`, as feedback answers, the same for a foreign message as for none.
  Not an empty 200, which would read as "this answer has no sources".
- The share route has no message ids in its snapshot. It ignores `message_id`, so it cannot confirm one.
- `z.guid()`, not `z.uuid()`: Postgres takes any hex UUID, zod 4's `uuid()` only RFC versions.

## Surprise
jsonb reorders object keys, so a share's documents have another key order than the thread's. Both pins are
written out for that reason.

## Checked on PostgreSQL 18 (throwaway server, `pg` driver, PR 180's fixture: 25 answers)
Each answer fetched alone equals its entry of the whole response. All answers: about 347,000 characters;
one: 4,221 to 27,389. Handler median, 300 requests each: thread 1.79 → 0.38 ms, share 1.42 → 0.52 ms.
The script was not kept.

## Review (PR 631)
Gemini APPROVE, Claude APPROVE, Codex COMMENT. Codex found that this test file mocked `createErrorResponse`
as `{ error }` while the API answers `{ detail }`: the mock is gone, so the 400s and 404s are asserted as
clients get them. From Claude's notes: the UUID validator is a constant, `entries` is typed, and a test shows
the thread route ignores `message_index`.

The architect's review corrected one comment (which UUID forms `z.guid()` takes). The owner approved the PR on
2026-12-31, after a hold for the backend promotion. The app does not use the parameters yet: that is a change
in apps/frontend, passed on through the architect.
