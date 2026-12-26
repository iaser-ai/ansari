# air-30: thread snapshots in one transaction; what copied documents cost share GET

**Scope (architect, 2026-12-25T06:01Z).** Part of #30: `lib/db/shares.ts` only. Part of #185: measure
share GET's read cost, nothing more. Left for later: `users.ts`, `preferences.ts`, `stats.ts`, the arch.md
convention note, `/documents` filters, any column or migration. `threads.ts` is imported, not edited
(PRs 523 and 524 change it).

## Decisions
- `createThreadSnapshot` opens its own transaction and passes `tx` to every read and the insert, as
  `getOrCreateThreadWithUserMessage` does. `createShare` and `findShareById` take a trailing `exec`.
- The transaction is REPEATABLE READ. There is one write, so atomicity alone gains little; what was wrong is
  that three reads could each see a different moment. READ COMMITTED does not fix that even inside a
  transaction: with it, the new Postgres test puts a late message in a share that has the old thread name.
- The insert does not conflict with a concurrent `createMessage`, which updates the thread row: the
  Postgres test updates it mid-snapshot and the share still commits.
- `findThreadById` is reused. `findMessagesByThread` is not: it also selects `raw_payload`, which a snapshot
  must never select (spec 73).

## Share GET's read cost (#185, part 1)
The PR 180 fixture (25 answers, 389 documents), real handler, 500 timed requests per variant, order
alternated, 3 runs per engine. The two bodies' messages are equal, so the difference is read cost only.

| | with documents | without |
|---|---|---|
| snapshot, stored / as text | 100 KB / 448 KB | 11 KB / 50 KB |
| handler median, PostgreSQL 18 on loopback | 1.58–1.70 ms | 0.53–0.59 ms |
| handler p95, PostgreSQL 18 | 1.99–2.86 ms | 0.86–1.33 ms |
| handler median, pglite | 1.87–1.90 ms | 0.62–0.65 ms |

- About +1.1 ms per view on PostgreSQL, +1.2 ms on pglite: roughly 3x, and just over the issue's
  "sub-millisecond" line.
- Nearly all of it is `findShareById` itself (1.4–1.5 ms against 0.4 ms).
- Not covered: a real network between the API and the database, which would also carry about 400 KB more per
  view, and concurrent load. The machine was busy (load average 15–19); runs agreed within about 0.1 ms.
- Reproduce: `apps/api/scripts/bench-share-get.bench.ts`. The generator moved to `bench-fixture.ts`, shared
  with `bench-documents`, which still returns 389 documents and 394,223 bytes.

## Notes
- Both guards were broken on purpose. Default isolation fails the Postgres test and the pglite test; an insert
  that ignores `tx` fails the pglite test.
- Vitest 5 may hide `console.log` from a passing test, so the benchmarks printed nothing until run with
  `--reporter=default`. Their headers now say so.

## Architect's review of PR 561 (2026-12-25T06:13Z), two changes
- **Ownership fails closed.** `findThreadById` drops its owner condition when `userId` is falsy, so the first
  version would have shared anyone's thread for an empty user id. No route passes one, but develop refused it.
  The explicit `thread.userId !== userId` check is back; the empty and undefined cases failed before the fix.
- **Thread deleted from another connection mid-snapshot.** Measured on PostgreSQL 18, same scenario on both
  versions: the insert's foreign key check fails with 40001 (serialization failure) here and 23503 (foreign key
  violation) on develop. Either way no share is left and both share routes answer the same fixed 500; the next
  request gets 404. Only the SQLSTATE in the error report differs.

## Last review items (2026-12-25T06:18Z)
- `createThreadSnapshot`'s doc now says it must not be called inside another transaction.
- The share GET benchmark makes and drops a database of its own, so it can be re-run, and it takes
  `POSTGRES_TEST_URL` like the integration tests.
- Re-runs after that change, on a quieter machine: handler median 1.39 and 1.48 ms with documents, 0.40 and
  0.45 ms without, on PostgreSQL 18; 1.42 against 0.39 ms on pglite. The difference is about +1.0 ms, so the
  honest summary of all runs is +1.0 to +1.1 ms on PostgreSQL: at the "sub-millisecond" line, not clearly past it.

## Merged develop (2026-12-27)
- 253 commits behind; merged with no conflicts. Nothing there changes the share API, `shares.ts` or a migration.
- Rechecked on the merge: `apps/api` build, typecheck and lint pass; tests 2319 passed, 3 skipped, 0 failed, Postgres tests on.
- `develop` moved during that check (PR 562, distinct pglite timestamps in tests). Merged again and rechecked:
  2324 passed, 3 skipped, 0 failed.

## After PR 560 (2026-12-26T20:16Z)
- Merged `develop` with PR 560 in it, no conflicts. The claim that back-to-back pglite inserts can tie is out of
  date since #558; it had three copies in `apps/api` (`shares.ts`, `thread-get-contract.test.ts`,
  `thread-share.test.ts`), all corrected. Comments only.
- Rechecked: build, typecheck and lint pass; 2340 passed, 3 skipped, 0 failed, Postgres tests on.

## Approved (2026-12-26T21:04Z)
- The human approved PR 561; the architect relayed it. Merging next.
- Still open after the merge: #30 (`users.ts`, `preferences.ts`, `stats.ts`, the arch.md convention note) and #185
  (whether +1.0 to +1.1 ms per share view justifies a column, and the `/documents` filters).
