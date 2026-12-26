# bugfix-558: rows tie on created_at in pglite tests

- Two tests failed at random: `history-limit-thread-get` (line 244) and `toolcalls-routes` ("turn 2 history…"). Baseline: 5 of 40 runs of the two files failed.
- Cause, measured: pglite's `now()` is `Date.now()`, whole milliseconds (300 separate inserts: 32 distinct timestamps, none with a sub-millisecond part). `ORDER BY created_at, id` then falls to a random uuid.
- Production ties here are very unlikely: observed, not guaranteed. PostgreSQL 18: 20,000 separate inserts gave 20,000 distinct timestamps, smallest gap 28 µs. Every chat route awaits the question's write before it writes the answer, in a separate statement or transaction; the block path too, with a history read between. Rows of ONE transaction do tie (2 rows, 1 timestamp): that is #303, for the message lists `/v1/chat/completions` and `mcp-complete` import, and is untouched here.
- Fix at the test seam: `apps/api/tests/setup/pglite-clock.ts`, a setup file. A pglite call returns only once its millisecond is over. Rows of one transaction still tie, as in production. `lib/db/threads.ts` and the routes are not touched.
- Scan: the whole api suite run 6 times with pglite's clock coarsened to 5 s, so nearly all rows tie. Only the two known tests failed (4 of 6 runs each), besides the seam's own test, which that run had without its seam. A text scan of 140 files agreed: 14 hits, 5 in pglite files; of the other three, two are in `thread-get-contract` (explicit `created_at`) and one compares two equal roles.
- After: 0 of 100 runs failed.
- Cost of the seam, whole api suite, 4 interleaved pairs at 4 workers: median 39.2 s without, 41.1 s with (about 5%).
- PR review: gemini APPROVE, claude APPROVE, codex COMMENT (no blocking issue; it asked for the "observed, not guaranteed" wording, done). The new test also counts distinct timestamps now.
- Left alone: `packages/auth` has a pglite harness of its own without this seam. It has one read ordered by `(createdAt, id)`, whose order the claude review found no test asserting.
- PR #562: CI green on the reviewed head; the human approved the `pr` gate. Merge follows from porch's merge task.
