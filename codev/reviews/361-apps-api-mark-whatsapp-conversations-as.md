# PIR Review: backfill WhatsApp conversations as WhatsApp and show them in the admin chart

Fixes #361

## Summary

Every message written by the chat endpoints was stamped `source: 'web'`, because both
routes hardcode it. The Python WhatsApp service called those same routes, so WhatsApp
traffic was stored as web traffic and every per-channel number was wrong. The cutover to
`apps/whatsapp` → `POST /api/v2/chat/complete` (spec 360) fixed new traffic, but left
three gaps: the history, a NULL `threads.client` on WhatsApp threads, and an admin chart
that queried WhatsApp threads and then discarded them.

This PR corrects the history with an idempotent data migration, stores the client on the
thread at creation (self-healing a NULL one, never overwriting), and turns the
threads-per-day pivot into an open map so every channel appears — including ones that do
not exist yet.

## Files Changed

- `apps/api/drizzle/0014_whatsapp_source_backfill.sql` (+88 / -0) — new; three idempotent
  UPDATEs with the operator pre-checks and the accepted-loss note in the header.
- `apps/api/drizzle/meta/_journal.json` (+7 / -0) — journal entry, idx 11.
- `apps/api/lib/db/threads.ts` (+30 / -8) — `client` on insert, self-heal when NULL.
- `apps/api/lib/db/stats.ts` (+45 / -22) — `fillDateRangeByKey`, open source pivot.
- `apps/api/src/app/admin/analytics/charts.tsx` (+30 / -8) — one series per source key.
- `apps/api/src/app/admin/analytics/page.tsx` (+1 / -1) — `StatsData` type.
- `apps/api/tests/migration/whatsapp-backfill.test.ts` (+196 / -0) — new; four cases.
- `apps/api/tests/migration/migration-schema-parity.test.ts` (+1 / -1) — `DEPLOYED_THROUGH`.
- `apps/api/tests/thread-lifecycle.integration.test.ts` (+76 / -0) — four client cases.
- `apps/api/tests/admin-stats-queries.test.ts` (+74 / -8) — new shapes, two new cases.
- `apps/api/tests/admin-stats-endpoint.test.ts` (+1 / -1) — mock shape.
- `codev/resources/arch.md` (+2 / -0) — the channel-attribution note.
- `codev/plans/361-apps-api-mark-whatsapp-conversations-as.md` (+214 / -0) — the plan.

## Review round (Amr, PR #524, 2026-12-31)

Amr requested changes; all seven items plus the two minor notes are applied:

1. **Backfill is now a one-off script** — `apps/api/scripts/backfill/361-whatsapp-source.sql`,
   removed from `drizzle/`, journal restored to upstream, `DEPLOYED_THROUGH` back to
   `0013_terms_acceptances`; test reads the script from its new path; header carries the
   `psql -X -v ON_ERROR_STOP=1 --single-transaction -f <file>` command. The
   `release-record.md` entry is written when the script is RUN (Amr's wording), not in
   this PR: `cutover-docs.test.ts` on this branch still requires the 2026-11-21 window to be
   the last entry; upstream relaxed that later (`f00a49bb`), but this branch merged upstream
   before it, so a pending entry here would fail that test. The run adds it.
2. **Snapshot step removed** — header now points at the existing Railway backup (PITR +
   daily 10:03 UTC, 6-day retention); no copied tables of user content.
3. **Legacy statement included unconditionally** and tested (it found 0 rows on dev, but
   the applied file matches the repository).
4. **Pre-check 2 fixed** — counts WhatsApp-thread messages that are not marked WhatsApp
   and carry no client (the join Amr gave).
5. **"Never overwritten" test can now fail** — seeds a client DIFFERENT from what the
   UPDATE writes.
6. **Chart open-map hardening** — `Map` instead of plain-object counts (`constructor` /
   `toString` stay numbers), function `dataKey` so a dotted source renders, series cap
   (`MAX_SOURCE_SERIES = 8`) folding the smallest into `other`; tests added for all three.
7. **Self-heal skips the `invalid` sentinel**, so a malformed header cannot permanently
   block the real id.
   Minor: keys sorted (so colours are stable), and the `charts.tsx` comment corrected to
   say the palette cycles.

## Merge with develop (renumber, superseded)

Before the review round, upstream `develop` took `0013_terms_acceptances` at journal idx 11;
our migration was renumbered to idx 12 and materialised as `0014_whatsapp_source_backfill`.
The review round replaced that migration with the one-off script, so the renumber no longer
applies to files; the journal and `DEPLOYED_THROUGH` are back at upstream's state.

## Commits

- `49e35f2e` [PIR #361] Plan draft
- `a811e6fb` [PIR #361] Plan revised: drop messages-per-day split, make legacy statement conditional
- `a1c38e72` [PIR #361] Backfill WhatsApp source, store thread client, show every channel in the admin chart

## Test Results

- `npx tsc --noEmit` (apps/api): ✓ pass, exit 0
- `npx eslint .` (apps/api): ✓ pass, 0 errors, 5 pre-existing warnings
- `npx vitest run tests/migration/whatsapp-backfill.test.ts`: ✓ 4 passed
- `npx vitest run tests/thread-lifecycle.integration.test.ts`: ✓ 6 passed
- `npx vitest run tests/admin-stats-queries.test.ts tests/admin-stats-endpoint.test.ts`: ✓ 41 passed
- `npx vitest run tests/source-scan`: ✓ 41 passed
- **Full apps/api suite: 19 files / 215 tests fail — all pre-existing on Windows.** Verified
  by running the same 10 suites on `develop` in the main checkout: **139 failed / 334
  passed**, byte-identical to the worktree's **139 failed / 334 passed**. The failures are
  `DATABASE_URL`-shaped environment errors and POSIX path handling, not this change. The
  one failure this change *did* cause — my own comment in `stats.ts` naming a channel,
  caught by the spec 329 source scan — was fixed before the final run.
- **Backfill script applied to the real local database** (`psql -v ON_ERROR_STOP=1
  --single-transaction`), output `UPDATE 0` x4 (already applied, confirming idempotency).
  Earlier application verified by query: 10 Python-era `web` messages became `whatsapp`;
  9 NULL-client WhatsApp threads were labelled; 8 unattributable messages and 3 genuine
  web threads were untouched.
- **Negative test:** the migration test was proven to fail by reverting one UPDATE to
  `SET "source" = 'web'` — 1 test failed with the expected assertion — then restored and
  confirmed byte-identical by file hash, and re-run green.
- Manual verification of the admin chart: **not run** (needs an admin session against a
  running dev server). The chart's data shape is covered by the endpoint test; the
  rendering is not.

## Architecture Updates

Added a **Channel attribution (issue #361)** paragraph to `codev/resources/arch.md`
(COLD tier). It records the fact that is genuinely hard to rediscover: the two services
filled `source` and `client` in *different halves*, which is why the backfill is two
statements rather than one, and why the marker differs per table. It also records the
accepted loss (pre-`/api/v2` rows are unattributable) and the reason the pivot is an open
map rather than a named column (the spec 329 source scan).

Not routed to `arch-critical.md`: the hot file is at its cap, and this is reference detail
rather than a cross-cutting rule that changes how someone decides.

## Lessons Learned Updates

Added to `codev/resources/lessons-learned.md` (COLD tier): **when two writers fill the
same pair of columns, check which half each one filled before writing the backfill.** The
issue assumed one gap ("all WhatsApp traffic is stored as web"); tracing git history showed
two disjoint gaps, and the backfill that followed was simpler and safer than the one the
issue described. The generalisable move is to enumerate `(column_a, column_b)` pairs in the
data before designing the correction, rather than trusting the issue's summary of the
symptom.

Not routed to `lessons-critical.md`: it is a spec-narrow recipe, not a rule that changes a
decision on every task.

**Process lesson, fixed in the skill rather than the docs.** The first PR for this work was
opened in the fork (`OdyAsh/ansari#1`) instead of against upstream. The cause was an
inference, not a missing instruction: `gh api repos/iaser-ai/ansari --jq .permissions`
returns `push: false`, and that was read as "upstream is closed to me" — but `push` governs
pushing, not PR creation, and a cross-fork PR needs no push permission on the target. The
`ansari-ash-codev` skill already said PRs target `develop` on upstream; it now also states
the `--repo <upstream> --head <fork-owner>:<branch>` form and names this exact wrong
inference, so the next agent does not repeat it. Recorded here rather than in
`lessons-critical.md` because it is specific to this repo's fork/upstream setup, which is
what that skill is for.

## Things to Look At During PR Review

- **PR number note.** `codev/projects/361-*/status.yaml` lists two `pr_history` entries: `#1`
  and `#524`. `#1` was opened in the fork (`OdyAsh/ansari`) by mistake and is **closed,
  never merged**; `#524` is the real PR against `iaser-ai/ansari:develop`. Porch has no
  command to remove a `pr_history` entry, so the stale one stays as a visible record. The
  cause is fixed in `.github/skills/ansari-ash-codev/SKILL.md` (see Lessons Learned).
- **The `legacy` statement is absent, deliberately.** The plan made it conditional on a
  pre-check. On the development database that check returned **0** for both "legacy threads
  with a WhatsApp-client message" and "any `source='legacy'` thread at all", so the
  statement was dropped rather than shipped as dead weight. The query is preserved in the
  migration header so the target database can be checked before applying; if it returns
  non-zero there, the statement is written out in the header, ready to paste in.
- **`fillDateRangeByKey` reuses `fillDateRange`** rather than duplicating the date walk.
  Worth a look: the `{ counts: {} }` default is a slightly odd fit for a generic helper,
  and a reviewer may prefer a standalone loop.
- **The self-heal does not bump `updatedAt`.** That is deliberate (a bookkeeping write must
  not reorder the user's thread list), but it is **not observable in a test**: the message
  write in the same transaction bumps `updated_at` regardless. The test asserts the heal
  happens and the client is set; the omission is verified by reading the UPDATE, not by a
  test. Flagged rather than papered over.
- **`DEPLOYED_THROUGH` is back at upstream's `0013_terms_acceptances`.** The backfill is a
  one-off script, not a journal migration (Amr, PR #524): no bump, and no journal entry;
  the code does not depend on it (it adds no column), so a missed apply is a data gap, not
  the #165 outage class.
- **`threads_per_day`'s shape changed.** One consumer, the admin page in the same app. No
  external client reads it.

## How to Test Locally

- **View diff**: VSCode sidebar → right-click builder pir-361 → **View Diff**
- **Run dev**: `pnpm api dev`, then sign in as an admin at `/admin/analytics`
- **What to verify**:
  - The Threads Per Day chart shows a series per channel present in the data, with a
    legend naming each one.
  - A channel with no data on a given day shows 0 rather than vanishing from the legend.
  - Send a WhatsApp message through `apps/whatsapp` and confirm the new thread carries
    `client = 'askansari-whatsapp'` (`SELECT source, client FROM threads ORDER BY
    created_at DESC LIMIT 1`).
  - Re-send to the same thread and confirm the client is unchanged.

## Flaky Tests

None introduced. The 19 failing files are pre-existing on Windows and were confirmed
identical on `develop` (see Test Results).
