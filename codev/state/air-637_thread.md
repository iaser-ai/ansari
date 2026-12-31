# air-637: a metadata column on the account row (#637)

- The issue names `apps/auth/drizzle/`; the auth journal is in `packages/auth/drizzle/`, so `0002_account_metadata.sql` is there.
- The four security conditions and the "one exported list of reasons" condition (issue comments) came before any code and are built in.
- Better Auth 1.7.29, measured: an account column that is NOT declared in `additionalFields` is dropped by its adapter, so it does not leak. Declared without `returned: false`, it does leak through list-accounts. The test's control uses that second case.
- `withIdentityChange` computes the new value in Postgres from the row being updated (append, cap, other sections kept), so there is no read before the write.
- Open: `auth-journal-parity.test.ts` signs up on the schema recorded as applied in production (`0001`), and the new code names the new column, so it fails until production's apply of `0002` is recorded and `AUTH_DEPLOYED_THROUGH` moves. That record must be true, so it was not written here. Asked the architect.
- Measured on a database with `0001` only: the service booted and every sign-in then failed. On the architect's decision, the boot check now also refuses to start without the column.
- Ruling: the guard stays strict. The owner applies `0002` to production before the merge; only then do the record line and the marker go in, in this PR. Until then it is open with that one test red.
- The auth service has no health check set on its host, so the release section no longer says that a refused start leaves the old deployment serving. Setting and proving the health check is now step 0.
- Review finding, fixed: the boot check's column probe ran before the constraint check, so a missing `auth.account` was logged as "starting anyway". The probe now runs last and also refuses on a missing table.
- Integration review, three changes: a stored history that is not a list now fails the `UPDATE` (jsonpath `strict`; `||` wrapped it silently before); the rule for stored values (reasons only added, cap only raised) is in the module header and arch.md; the two reason names were checked against Meta's system messages reference and match.
- 2026-12-31: the owner stated that `0002` is applied to the staging and production auth databases, so the record entry is written and `AUTH_DEPLOYED_THROUGH` is `0002_account_metadata`. The health check, path and timeout, is set on the sign-in service in both (main's read at 09:01 UTC), so step 0 is met.
- 2026-12-31: the pr gate was approved by the owner. The merge follows; staging deploys on it, with `0002` already applied and the health check set there. Next for this column: PR #525 writes the first history entries through `withIdentityChange`, and logs a failed write only through `redactError`.
