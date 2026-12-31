# air-637: a metadata column on the account row (#637)

- The issue names `apps/auth/drizzle/`; the auth journal is in `packages/auth/drizzle/`, so `0002_account_metadata.sql` is there.
- The four security conditions and the "one exported list of reasons" condition (issue comments) came before any code and are built in.
- Better Auth 1.7.29, measured: an account column that is NOT declared in `additionalFields` is dropped by its adapter, so it does not leak. Declared without `returned: false`, it does leak through list-accounts. The test's control uses that second case.
- `withIdentityChange` computes the new value in Postgres from the row being updated (append, cap, other sections kept), so there is no read before the write.
- Open: `auth-journal-parity.test.ts` signs up on the schema recorded as applied in production (`0001`), and the new code names the new column, so it fails until production's apply of `0002` is recorded and `AUTH_DEPLOYED_THROUGH` moves. That record must be true, so it was not written here. Asked the architect.
