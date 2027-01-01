# @ansari/auth

Better Auth configuration (`createAuth()`), its Drizzle schema, and its database client.
`apps/auth` is the service that mounts it. Spec: `codev/specs/300-better-auth-migration.md`.

## The auth database

Better Auth's tables live in their **own database** (the auth database, which only `apps/auth`
reaches), in a dedicated `auth` Postgres schema. Nothing here touches `public`, and `apps/api`'s
tables (`public.users`, `threads`, …) live in the app database under their own journal
(`apps/api/drizzle/`).

| Table | Notes |
|---|---|
| `auth.users` | better-auth's `user` model, mapped by `user.modelName: 'users'`. Adds `first_name`, `last_name` and `registered_via`, and the admin plugin's `role`, `banned`, `ban_reason` and `ban_expires`. There is no `system_key` and no `source`. |
| `auth.session` | `user_id` → `auth.users.id` `ON DELETE CASCADE`. Adds the admin plugin's `impersonated_by`. |
| `auth.account` | `user_id` → `auth.users.id` `ON DELETE CASCADE`. `unique (user_id, provider_id)`: at most one credential row per user. `unique (provider_id, account_id)` (`0001`): one user per provider id, so a BSUID (`provider_id = 'whatsapp'`) or a service name (`'service'`) maps to exactly one user under concurrency. `metadata` (`0002`, #637): records about the identity, never the identity; read and written only through `src/account-metadata.ts`, which states its rules. |
| `auth.verification` | Keyed by `identifier`, with no user reference. Reset tokens, and the one live email code of an address (#483), stored as an HMAC. |
| `auth.email_verification_cleared` | `user_id` → `auth.users.id` `ON DELETE CASCADE`, and a time (`0003`, #483): the accounts whose verified mark that migration took away. The service never reads its rows; with `EMAIL_VERIFICATION_REQUIRED=true` it refuses to start when the table is missing. |
| `auth.rate_limit` | Database rate-limit storage. |
| `auth.jwks` | The jwt plugin's signing keys. |
| `auth.apikey` | The api-key plugin's keys (`0001`, spec 329). `reference_id` → `auth.users.id` `ON DELETE CASCADE` (the service user). `key` is the SHA-256 hash, never the raw key; `start` stays null. Each row carries its own limits (`rate_limit_*`, `remaining`, `refill_*`), set only by `apps/auth/scripts/service-keys.ts`. |

- **UUIDs.** Every id is `uuid` with a `gen_random_uuid()` default. `createAuth()` sets
  `advanced.database.generateId: 'uuid'`, and the pg Drizzle adapter leaves id generation to
  the database. A migrated user keeps the UUID their app data already references: the cutover
  copy inserts it explicitly, and better-auth signs that user in under the same id.
- **`timestamptz`.** Every timestamp is `timestamp with time zone`, like the legacy
  `public.users` values copied in, so microseconds and DST-boundary instants survive the copy
  exactly. better-auth reads them as JS `Date`s, which carry milliseconds.
- **Cascades.** Deleting an `auth.users` row by plain SQL (as the tombstone completion does)
  removes that user's sessions and accounts.

`tests/schema/auth-schema.test.ts` pins all of the above against a database built from the journal.

## Rate limits share one table, and better-auth prunes it

Every number lives in `src/limits.ts`. Two writers share `auth.rate_limit`:

- better-auth's router, with keys shaped `<ip>|<path>`
- apps/auth's own limiters, through `src/rate-limit-store.ts`, with prefixed keys
  (`email:`, `ip:`, `ip-burst:`, `global|`, `walk:`, `alert|`) and fixed windows

**better-auth deletes every row older than the longest window it knows about**
(`deleteExpiredRows` in `dist/api/rate-limiter/index.mjs`). The apps/auth limiters are not
router rules, so better-auth does not know their windows. Without a fix, the router's longest
window, 15 min, would wipe the 1 h per-email reset cap partway through.

The `ansari-rate-limit-retention` plugin in `createAuth()` fixes this. It holds a rule that
matches no path, with `window: LONGEST_WINDOW`, so the pruner keeps rows for the longest
window in `limits.ts`.

**When you add or lengthen a window of up to an hour, add it to the list behind `LONGEST_WINDOW`.**
If you forget, the cap silently resets early. `tests/config/rate-limit-store.test.ts` pins this:
when the plugin is removed, a 30-minute-old per-email row is pruned and the test fails.

**A window longer than an hour stays out of that list** (`CODE_PER_EMAIL_DAY`,
`CODE_TRIES_PER_EMAIL`, #483). better-auth's own rows are keyed by client IP, and the list decides how
long those are kept too. Instead, `consumeWindow` writes such a row's `last_request` ahead of the
clock, one hour before its window ends, so the same pruner deletes it when the window is over. Read
`last_request` of those rows as that, not as the time of a request.

## Migrations

`drizzle/` holds the auth database's **only** journal, generated from `src/schema.ts`: `0000`
(the schema at the cutover), `0001_api_key` (spec 329: `auth.apikey` and the
`auth.account` `unique (provider_id, account_id)`), `0002_account_metadata` (#637:
`auth.account.metadata`) and `0003_email_verification` (#483: clears the verified mark of accounts
that never proved their address, records their ids in `auth.email_verification_cleared`, and marks
guests; count first with `apps/auth/scripts/email-verification/counts.sql`).
`0001` is applied after a duplicate check and in a quiet window, since the constraint locks
`auth.account` (`docs/cutover/service-keys-runbook.md`); `apps/auth` refuses to boot without it, or without `0002`;
without `0003` it refuses only with `EMAIL_VERIFICATION_REQUIRED=true`.

- Change the schema, then run `pnpm --filter @ansari/auth db:generate`, and review the SQL. Never
  run `db:push`. Production SQL is human-applied at deploy (see `RELEASE.md`).
- `tests/migration/auth-journal-parity.test.ts` builds a database from the journal alone and fails
  if the schema declares a column that the journal does not create, or the reverse.
- `AUTH_DEPLOYED_THROUGH` in that test (owner: the main architect) names the last migration applied
  to the production auth database. It is `'0002_account_metadata'` since 2026-12-31, when the owner
  applied that migration (`docs/cutover/release-record.md`), so the
  deployed-state test runs; while it is `null` that test is skipped, with a warning. An apply is
  recorded as a line `auth-journal-applied: <tag>` in the release notes (`RELEASE.md` or a
  `docs/` page); while any such line exists, a `null` marker fails the suite.

## Local reset (if you ran the old `0000_better_auth_init`)

The #59 scaffold created `user`, `session`, `account` and `verification` in `public` of the
**shared** development database. That migration no longer exists. To move to the new layout:

1. Create a separate local database for auth, for example `createdb ansari_auth`, and point this
   package's `DATABASE_URL` (in `apps/auth/.env`) at it. Do not share the app database: both
   journals use drizzle's default `drizzle.__drizzle_migrations` bookkeeping table.
2. Run `pnpm auth db:migrate` against it (the config reads `apps/auth/.env`; a
   `DATABASE_URL` set in the shell wins).
3. In the app database, drop the scaffold tables if you want them gone:
   `DROP TABLE IF EXISTS public.session, public.account, public.verification, public."user";`.
   The leftover `0000_better_auth_init` row in that database's `drizzle.__drizzle_migrations` is
   harmless.
