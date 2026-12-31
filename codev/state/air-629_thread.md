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
