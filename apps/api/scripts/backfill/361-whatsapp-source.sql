-- Issue #361: mark WhatsApp conversations as WhatsApp instead of web.
--
-- This is a ONE-OFF DATA SCRIPT, not a schema migration. It adds no column and
-- nothing in the code depends on it, so it lives outside the drizzle journal.
-- It is applied once per environment, by hand:
--
--     psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction \
--       -f apps/api/scripts/backfill/361-whatsapp-source.sql
--
-- and the release record gets an entry when it is run (docs/cutover/release-record.md).
--
-- WHY two disjoint gaps, because the two services wrote different halves of the
-- same attribution:
--
--   Python service (spec 321, from 2026-10-25 until the cutover)
--     threads : source='whatsapp', client='askansari-whatsapp'  (it POSTed
--               {"source":"whatsapp"} and sent X-Ansari-Client on every call)
--     messages: source='web',      client='askansari-whatsapp'  (the chat route
--               hardcoded source and read client from the header)
--
--   TypeScript service (apps/whatsapp -> POST /api/v2/chat/complete, spec 360)
--     threads : source='whatsapp', client=NULL                  (the insert took
--               { userId, source } only)
--     messages: source='whatsapp', client='askansari-whatsapp'
--
-- So messages need `source` corrected and threads need `client` filled, and
-- `client = 'askansari-whatsapp'` is the reliable marker for both.
--
-- NOT RECOVERABLE, and deliberately left alone: rows written before the Python
-- service moved onto /api/v2/* called the old Python backend (/whatsapp/v2/*),
-- which is not in this repository's history. Those rows carry no client id and
-- cannot be attributed. They stay as they are.
--
-- BACKUP before running: use the existing Railway backup for the database
-- (production has PITR enabled and a daily backup at 10:03 UTC with 6-day
-- retention). No custom snapshot step is needed; the script runs in a single
-- transaction, so a failed run rolls back completely.
--
-- PRE-CHECKS for the release-record entry; run each before the script and write
-- its output down:
--
--   1. Every (source, client) pair, so an unexpected combination is visible
--      BEFORE anything is rewritten:
--        SELECT 'threads', coalesce(source,'<null>'), coalesce(client,'<null>'), count(*)
--          FROM threads GROUP BY 2,3
--        UNION ALL
--        SELECT 'messages', coalesce(source,'<null>'), coalesce(client,'<null>'), count(*)
--          FROM messages GROUP BY 2,3
--        UNION ALL
--        SELECT 'orphans', coalesce(source,'<null>'), coalesce(client,'<null>'), count(*)
--          FROM tool_call_orphans GROUP BY 2,3;
--      A `web` row carrying `askansari-whatsapp` is the Python era and is meant
--      to be corrected. A `web` row carrying `askansari-web`/`askansari-ios`/
--      `askansari-android` is genuine web traffic and is not touched.
--
--   2. The rows that CANNOT be attributed ? on a WhatsApp thread, not marked
--      WhatsApp, and carrying no client (they stay as they are, reported here):
--        SELECT count(*) FROM messages m JOIN threads t ON t.id = m.thread_id
--         WHERE t.source = 'whatsapp' AND m.source IS DISTINCT FROM 'whatsapp' AND m.client IS NULL;
--
--   3. The rows the legacy statement below will move:
--        SELECT count(*) FROM threads t
--         WHERE t.source = 'legacy'
--           AND EXISTS (SELECT 1 FROM messages m
--                        WHERE m.thread_id = t.id AND m.client = 'askansari-whatsapp');
--
-- Row counts of each UPDATE are in the release-record entry. Every statement is
-- idempotent (`IS DISTINCT FROM` / `IS NULL` guards), so a re-run changes
-- nothing. There is no true reverse: a reverse UPDATE cannot tell a row this
-- script changed from one that was already correct, which is what the backup
-- is for.

-- The Python era wrote source='web' with the WhatsApp client id.
UPDATE "messages" SET "source" = 'whatsapp'
 WHERE "client" = 'askansari-whatsapp' AND "source" IS DISTINCT FROM 'whatsapp';

-- tool_call_orphans carries its own source/client (spec 73), so reliability
-- metrics stay per-channel too.
UPDATE "tool_call_orphans" SET "source" = 'whatsapp'
 WHERE "client" = 'askansari-whatsapp' AND "source" IS DISTINCT FROM 'whatsapp';

-- The TypeScript era leaves client NULL on the thread its messages belong to.
UPDATE "threads" SET "client" = 'askansari-whatsapp'
 WHERE "source" = 'whatsapp' AND "client" IS NULL;

-- A legacy-sourced thread that the new route chatted into: its messages carry
-- the WhatsApp client id, so the thread is WhatsApp. Guarded by EXISTS, so a
-- genuine legacy thread is never rewritten. (It found zero rows on the
-- development database, but is kept unconditionally: it is idempotent and the
-- applied file must match the repository.)
UPDATE "threads" t SET "source" = 'whatsapp', "client" = 'askansari-whatsapp'
 WHERE t."source" = 'legacy'
   AND EXISTS (SELECT 1 FROM "messages" m
                WHERE m."thread_id" = t."id" AND m."client" = 'askansari-whatsapp');
