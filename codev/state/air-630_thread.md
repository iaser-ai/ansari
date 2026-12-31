# air-630 — thread

Issue #630: optional paging on `GET /api/v2/threads` (API part of #607). AIR.

## Decisions
- No `limit`: the bare array, unchanged and pinned byte for byte. `cursor` without `limit` changes nothing.
- `limit` 1 to 100: `{ threads, next_cursor }`; `next_cursor` is `null` on the last page. A bad `limit` or cursor is a 422 `{ detail }`, like POST on the same route.
- The cursor carries `updated_at` as text with microseconds. `now()` stores microseconds and a JS `Date` keeps milliseconds, so a cursor made from a `Date` would skip or repeat rows.
- `updated_at` is nullable, and descending order puts NULL first; the cursor covers it.
- Search is NOT built. The route has no search today (the app filters titles itself), and a title match has no index to use.
- `findThreadById` requires its owner.

## Index
`idx_threads_user (user_id, updated_at)` is enough: checked with EXPLAIN on PostgreSQL 18, 205,000 rows, 5,000 of them one user's. No migration.

## Order with PR #524
It edits `getOrCreateThreadInTransaction` and its caller in `lib/db/threads.ts`; this change touches neither, so either can merge first.

## Checked by breaking it
Millisecond cursors, a lost tie-break, a missing `id` order and a missing owner condition each fail a named test.

## Review (PR #632)
Gemini, Codex and Claude all approve, no blocking points. Taken from them: the shared migration helper in the new test, the new query in two mocks, tests for both values bad at once and for a dated cursor beside undated rows, and a README line that `cursor` without `limit` is ignored.

## After the architect's review
Two literal cursors, one dated and one without `updated_at`, now pin the format: changing encoder and decoder together fails them (tried). The paging advice for clients is in `apps/api/README.md` and `arch.md`, not only in the PR.

## Merge of develop after PR #631
Conflicts only in `apps/api/README.md` and `arch.md`, on neighbouring lines; both sides kept. `shares.ts` merged by itself: #631's `findShareMessage` and this branch's comment are both there.

## Approved
The owner approved PR #632. Develop, with #631 and #633, was merged in first; CI was green on that head. The merge follows from porch's task.
