# PIR Plan: mark WhatsApp conversations as WhatsApp instead of web

## Understanding

Every message written by the chat endpoints was stamped `source: 'web'`, because both
routes hardcode it (`apps/api/src/app/api/v2/threads/[id]/chat/route.ts:77,182,304` and
`apps/api/src/app/api/v2/threads/[id]/route.ts:188,304`). The Python WhatsApp service
called those same routes, so WhatsApp traffic is stored as web traffic and every
per-channel number is wrong.

The cutover to `apps/whatsapp` → `POST /api/v2/chat/complete` (spec 360) already writes
`source: 'whatsapp'` on the thread and its messages, plus `client: 'askansari-whatsapp'`
(`apps/api/src/app/api/v2/chat/complete/route.ts:82,105,147`). So **new** traffic is
correct. Three things are still wrong:

1. **History.** Rows written by the Python service are `source='web'`.
2. **`threads.client` is NULL for WhatsApp threads.** `getOrCreateThreadInTransaction`
   inserts `{ userId, source }` only (`apps/api/lib/db/threads.ts:189`), unlike
   `createThread`, which takes a `client` (`apps/api/lib/db/threads.ts:99`). The messages
   in that thread carry `askansari-whatsapp`; their thread does not.
3. **`getThreadsPerDay` discards WhatsApp.** It pivots only `web`/`legacy`
   (`apps/api/lib/db/stats.ts:144-146`), so `whatsapp` threads are queried and then
   dropped. The "usage per channel" motivation still fails after the cutover.

### What the history actually looks like

Traced through git, the two gaps are **disjoint**, which makes the backfill simpler than
the issue assumed:

| Era | `threads` row | `messages` row |
|---|---|---|
| Python service after spec 321 (`5f1ebf35`, 2026-10-25) | `source='whatsapp'`, `client='askansari-whatsapp'` — it POSTed `{"source":"whatsapp"}` and sent the header on every call | `source='web'`, `client='askansari-whatsapp'` (the chat route hardcodes source, reads client from the header) |
| TypeScript service (now) | `source='whatsapp'`, `client=NULL` | `source='whatsapp'`, `client='askansari-whatsapp'` |

So messages need `source` fixed and threads need `client` filled — and
`client='askansari-whatsapp'` is a reliable marker for both, exactly as the issue comment
guessed. Rows written before the Python service was switched onto `/api/v2/*` called the
old Python backend (`/whatsapp/v2/*`), which is not in this repository's history at all;
those rows are unattributable and stay as they are. That loss is accepted and recorded
here rather than discovered later.

## Proposed Change

### 1. Backfill: a journal migration, not a one-off script

`apps/api/drizzle/0012_whatsapp_source_backfill.sql`, hand-written and human-applied,
following the `0006_feedback_dedupe_upsert.sql` precedent (a data migration that lives in
the journal with its operator notes in the file header).

A one-off script was rejected: it leaves nothing recording that it ran, which is exactly
the #165 class the repo guards against, and it would not be replayed on a rebuilt
database.

The statements, all idempotent:

```sql
-- messages: the Python era wrote source='web' with the WhatsApp client id.
UPDATE "messages" SET "source" = 'whatsapp'
 WHERE "client" = 'askansari-whatsapp' AND "source" <> 'whatsapp';

-- tool_call_orphans carries its own source/client (spec 73); same correction, so
-- reliability metrics stay per-channel.
UPDATE "tool_call_orphans" SET "source" = 'whatsapp'
 WHERE "client" = 'askansari-whatsapp' AND "source" <> 'whatsapp';

-- threads: the TypeScript era leaves client NULL.
UPDATE "threads" SET "client" = 'askansari-whatsapp'
 WHERE "source" = 'whatsapp' AND "client" IS NULL;

-- CONDITIONAL (owner decision, 2026-12-20): include this statement ONLY if the
-- pre-check below finds rows. If it finds none, the statement is dead weight and
-- is dropped from the file.
--   SELECT count(*) FROM "threads" t
--    WHERE t."source" = 'legacy'
--      AND EXISTS (SELECT 1 FROM "messages" m
--                   WHERE m."thread_id" = t."id" AND m."client" = 'askansari-whatsapp');
UPDATE "threads" t SET "source" = 'whatsapp', "client" = 'askansari-whatsapp'
 WHERE t."source" = 'legacy'
   AND EXISTS (SELECT 1 FROM "messages" m
                WHERE m."thread_id" = t."id" AND m."client" = 'askansari-whatsapp');
```

The file header carries the pre-check queries and the reverse statement, as `0006` does.

`DEPLOYED_THROUGH` in `apps/api/tests/migration/migration-schema-parity.test.ts:49` moves
to `0012_whatsapp_source_backfill`. Note in the plan and the review: **the code does not
depend on this migration** (it adds no column), so a missed apply is a data gap, not the
#165 outage. The bump is still taken, because it makes the release checklist's migration
step real and runs the new SQL under the parity test.

### 2. `threads.client` on the write path

`getOrCreateThreadInTransaction` (`apps/api/lib/db/threads.ts:165`) gains a `client`
argument, taken from the message it is about to store — the same request, so the same
attribution:

- **New thread:** insert `{ userId, source, client }`.
- **Reused thread with `client IS NULL`:** set it (self-heal), **without** touching
  `updatedAt` — a bumped `updated_at` would reorder the user's thread list and change the
  thread GET response.
- **Reused thread with a non-null `client`:** leave it alone. Never overwrite.

`getOrCreateThreadWithUserMessage` passes `message.client ?? null` through. No signature
change at the route.

### 3. Stats: a generic source pivot

`getThreadsPerDay` (`apps/api/lib/db/stats.ts`) returns a `Record<string, number>` of
sources per day instead of named `web`/`legacy` columns:

- `threads_per_day`: `{ date: string; sources: Record<string, number> }[]`

Every date carries every source seen anywhere in the window, zero-filled, so the chart's
key set is stable across days.

**`getMessagesPerDay` is NOT changed** (owner decision, 2026-12-20). It keeps its
`{ date, user, assistant }` shape: threads-per-day already answers "usage per channel",
and a second view of the same thing is not worth the extra surface. If message volume per
channel is wanted later, it is a follow-up.

**Why generic rather than an explicit `whatsapp` column** (the option the owner asked to
have justified): `apps/api/tests/source-scan/scan.ts:187` fails the build on any line
matching `/whatsapp/i` under `apps/api/src/` or `apps/api/lib/` outside a two-file
allow-list. `stats.ts`, `charts.tsx` and `page.tsx` are all in scope. An explicit column
would need three new allow-list entries, each of which the scan's own comment says "needs
a spec that justifies it" — and each would have to be re-justified for every future
channel. The generic pivot names no channel, needs no allow-list entry, and answers
"usage per channel" for any source that ever appears. It also keeps spec 329's invariant
intact: apps/api stays source-agnostic.

### 4. Admin dashboard

`apps/api/src/app/admin/analytics/charts.tsx` renders one `<Area>` per source key, derived
from the data (union of keys across entries) rather than hardcoded. The messages-per-day
chart is unchanged. `page.tsx`'s `StatsData` interface follows.

## Files to Change

- `apps/api/drizzle/0012_whatsapp_source_backfill.sql` — new; the four UPDATEs above, with
  pre-check queries and the reverse statement in the header.
- `apps/api/drizzle/meta/_journal.json` — new entry, `idx` 11, tag `0012_whatsapp_source_backfill`.
  **No snapshot file:** `0011_better_auth_window` is the precedent — a hand-written
  migration that changes no schema has no `0011_snapshot.json`, and the parity test only
  requires the journal and the `.sql` files to agree one-to-one.
- `apps/api/lib/db/threads.ts:165-193` — `client` argument, insert, self-heal, no
  `updatedAt` bump.
- `apps/api/lib/db/threads.ts:199-210` — pass `message.client ?? null`.
- `apps/api/lib/db/stats.ts:118-160` — generic source pivot for `getThreadsPerDay`; a
  small zero-fill helper beside `fillDateRange`. `getMessagesPerDay` is untouched.
- `apps/api/src/app/admin/analytics/charts.tsx` — data-derived source series.
- `apps/api/src/app/admin/analytics/page.tsx:20-22` — `StatsData` types.
- `apps/api/tests/migration/migration-schema-parity.test.ts:49` — `DEPLOYED_THROUGH`.
- `apps/api/tests/migration/whatsapp-backfill.test.ts` — new; see Test Plan.
- `apps/api/tests/thread-lifecycle.integration.test.ts` — client on create, self-heal,
  no overwrite.
- `apps/api/tests/admin-stats-queries.test.ts:372-408` — new `getThreadsPerDay` shape.
- `apps/api/tests/admin-stats-endpoint.test.ts:74` — mock shape.
- `codev/resources/arch.md` — the stats/attribution note (see Architecture Updates).
- `codev/resources/lessons-learned.md` — see Lessons Learned Updates.

## Risks & Alternatives Considered

- **Risk: a spoofed `?src=askansari-whatsapp` on a web request.** The `api` and
  `ansari-mcp` service keys cannot claim an `askansari-` id (`isApiClientId` refuses the
  prefix, `packages/types/src/attribution.ts`), so only a bearer-authenticated web client
  could do it, and the frontend never sends it. Mitigation: the migration's pre-check
  lists every `(source, client)` pair, so an unexpected combination is visible before the
  UPDATE runs.
- **Risk: genuinely-WhatsApp rows with `client IS NULL`.** Undetectable — if the header
  was ever dropped, those rows stay `'web'` forever. The pre-check counts
  `threads.source='whatsapp'` whose messages have `client IS NULL`; a non-zero count is
  reported, not silently accepted.
- **Risk: the self-heal write races a concurrent turn.** It runs inside the existing
  per-user advisory lock and the `FOR UPDATE` row lock, so it cannot interleave.
- **Risk: `threads_per_day`'s shape is a breaking change.** It has exactly one consumer,
  the admin page in the same app; no external client reads it.
- **Alternative: a one-off script.** Rejected above (no record, not replayed).
- **Alternative: an explicit `whatsapp` column in stats.** Rejected above (source scan).
- **Alternative: backfill `threads.source` from its messages for every thread.** Rejected:
  a web thread can legitimately contain a message with a WhatsApp client id only if the
  header was spoofed, and rewriting `source` on that basis would corrupt real web data.
  The `legacy` case is the one exception, and it is guarded by `EXISTS` — and included
  only if the pre-check finds rows.
- **Alternative: split `messages_per_day` by channel too.** Rejected (owner decision,
  2026-12-20): threads-per-day already answers "usage per channel"; a second view of the
  same thing is not worth the extra surface.

## Test Plan

- **Migration test** (`apps/api/tests/migration/whatsapp-backfill.test.ts`, pglite, built
  from the real journal): seed one row of each shape — Python-era message
  (`web` + WhatsApp client), TS-era thread (`whatsapp` + NULL client), a `legacy` thread
  with a WhatsApp-client message, a genuine web message (`web` + `askansari-web`), a
  genuine web thread (`web` + NULL client) — apply `0012`, assert each outcome, then apply
  it a second time and assert nothing changed (idempotency). Prove the test can fail by
  removing one UPDATE and watching it go red.
- **Thread lifecycle** (`thread-lifecycle.integration.test.ts`): a new thread stores the
  message's client; a reused thread with a NULL client is healed; a reused thread with a
  non-null client is not overwritten; `updatedAt` is unchanged by the heal.
- **Stats** (`admin-stats-queries.test.ts`): the pivot keeps every source and zero-fills
  each date with the full key set.
- **Endpoint** (`admin-stats-endpoint.test.ts`): the response shape.
- **Source scan** (`source-scan.test.ts`): must stay green — no `whatsapp` in
  `stats.ts`, `charts.tsx` or `page.tsx`.
- **Manual:** `pnpm api dev`, sign in as an admin at `/admin/analytics`, confirm the
  channel chart shows a WhatsApp series.
- **Commands:** `pnpm --filter ansari-api test`, `pnpm --filter ansari-api typecheck`,
  `pnpm --filter ansari-api lint`.

## Out of Scope

- Rows written before the Python service moved onto `/api/v2/*` (unattributable).
- `getRecentMessages`'s `source` column — already correct, no change.
- Any change to `apps/whatsapp`; it already sends the right header and source.
