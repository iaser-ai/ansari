# air-629: the remaining multi-step writes, each in one transaction

## What was found (2026-12-31)
- `preferences.ts`: `setPreference` was a read, then an update or an insert. `PUT /v2/preferences` called it once per
  key, each committing on its own, so a failure part-way kept the earlier keys. That loop is the only multi-write path.
- `users.ts`: `getOrCreateSystemUser` is a read, one insert, and a re-read when the insert lost. One write, so no
  transaction. `insertAppUserRow` is one statement. The first-use insert and `DELETE me` were not touched.
- `stats.ts`: reads only. Nothing to wrap.

## Decisions
- `setPreferences` opens the transaction and locks the user's row `FOR NO KEY UPDATE`. A transaction that writes
  several rows can deadlock where separate commits could not: against another PUT with its keys in another order, and
  against the deletion of the account. An advisory lock covers only the first. Sorting the keys also covers only the
  first, and could change the order of keys in the answer.
- `setPreference` is now one upsert. Two first writes of a key used to collide, and the loser got a 500.
- `getOrCreateSystemUser` inserts with `ON CONFLICT DO NOTHING`. Catching the unique violation would leave a caller's
  transaction aborted, so it could not honestly take an `exec`.
- The `stats.ts` helpers take no `exec`: no transaction calls them and their reads run in parallel on the pool.

## Checks
- Broken on purpose: without the lock the Postgres tests fail; with the loop or the system-account insert on the global
  `db` the pglite tests fail.
- `apps/api`: 2726 passed, 3 skipped, 0 failed, Postgres tests on (PostgreSQL 18). Typecheck passes; lint has no errors.

## PR 633 and its reviews (2026-12-31)
- Codex, Gemini and Claude all approved the first commit with no blocking issue. No code changed after them.
- Two said a `REPEATABLE READ` caller of `getOrCreateSystemUser` would be told the address is taken when it had only
  lost a race. Tried on PostgreSQL 18: the insert itself fails there with "could not serialize access due to
  concurrent update", so that error is never reached. No such caller exists.

## Changes after the architect's review (2026-12-31)
These replace what the sections above say about `setPreference`, which is gone.
- **An account deleted between the sign-in check and the save** gets the 401 of one already gone. It was a 500 and a
  reported server error, which a person could cause at will. The locking select already shows the missing row.
- **One statement for every key**, so the lock is held for one write. It takes two arrays through `unnest`, not a
  `VALUES` list: that binds parameters per key and fails past 65,535, a limit today's code does not have.
- The Postgres tests' slow trigger is now `BEFORE INSERT`: in one statement, an `AFTER` row trigger fires only once
  every row is written, so it no longer put the other connection between two rows.
- **The `READ COMMITTED` note** on `getOrCreateSystemUser` says what PostgreSQL 18 did: a stricter executor fails with
  40001 at the insert. It does not reach the "address is taken" error.
- `apps/api`: 2732 passed, 3 skipped, 0 failed, Postgres tests on. Without the lock the race tests fail with
  "deadlock detected"; without the deleted-account check three tests fail.
- The three model reviews were of the first commit and have not been run again on this one.
- The statement no longer orders its rows, and the test no longer checks the order: `getPreferences` promises none, the
  route answers with an object, and no reader depends on it. Rerun: 2732 passed, 3 skipped, 0 failed.

## Approved (2026-12-31T23:29Z)
- The human approved PR 633; the architect relayed it and lifted the hold. Merging next, once the required checks pass
  on the head with porch's final record.
