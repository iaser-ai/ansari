-- Issue #361: mark WhatsApp conversations as WhatsApp instead of web.
--
-- Two disjoint gaps, both corrected here. They are disjoint because the two
-- services wrote different halves of the same attribution:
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
-- PRE-DEPLOY (operator checklist):
--   1. Snapshot first — the UPDATEs are not reversible without one:
--        CREATE TABLE messages_backfill_361 AS SELECT * FROM messages;
--        CREATE TABLE threads_backfill_361  AS SELECT * FROM threads;
--        CREATE TABLE tool_call_orphans_backfill_361 AS SELECT * FROM tool_call_orphans;
--   2. List every (source, client) pair, so an unexpected combination is visible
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
--   3. Count the rows that CANNOT be attributed, and report them rather than
--      silently accepting the loss:
--        SELECT count(*) FROM messages WHERE source = 'whatsapp' AND client IS NULL;
--   4. CONDITIONAL statement, dropped on 2026-12-20 because the pre-check found
--      zero rows on the development database. Re-run it on the target database
--      before applying; if it returns a non-zero count, add the statement below
--      to this file before applying it:
--        SELECT count(*) FROM threads t
--         WHERE t.source = 'legacy'
--           AND EXISTS (SELECT 1 FROM messages m
--                        WHERE m.thread_id = t.id AND m.client = 'askansari-whatsapp');
--      Statement, if that count is non-zero:
--        UPDATE "threads" t SET "source" = 'whatsapp', "client" = 'askansari-whatsapp'
--         WHERE t."source" = 'legacy'
--           AND EXISTS (SELECT 1 FROM "messages" m
--                        WHERE m."thread_id" = t."id" AND m."client" = 'askansari-whatsapp');
--
-- Every statement is idempotent (`IS DISTINCT FROM` / `IS NULL` guards), so a
-- re-run changes nothing. There is no true reverse: a reverse UPDATE cannot tell
-- a row this migration changed from one that was already correct, which is why
-- step 1 takes a snapshot.
--
-- No schema change: this file adds no column, so the code does not depend on it
-- being applied. A missed apply is a data gap, not the #165 outage class.

-- The Python era wrote source='web' with the WhatsApp client id.
UPDATE "messages" SET "source" = 'whatsapp'
 WHERE "client" = 'askansari-whatsapp' AND "source" IS DISTINCT FROM 'whatsapp';--> statement-breakpoint

-- tool_call_orphans carries its own source/client (spec 73), so reliability
-- metrics stay per-channel too.
UPDATE "tool_call_orphans" SET "source" = 'whatsapp'
 WHERE "client" = 'askansari-whatsapp' AND "source" IS DISTINCT FROM 'whatsapp';--> statement-breakpoint

-- The TypeScript era leaves client NULL on the thread its messages belong to.
UPDATE "threads" SET "client" = 'askansari-whatsapp'
 WHERE "source" = 'whatsapp' AND "client" IS NULL;
