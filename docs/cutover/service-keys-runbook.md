# Service keys runbook (specs 329, 314, 441)

How the operator issues, hands off, rotates, changes and revokes a service's API key, applies
the migration they depend on, and answers the alerts the key routes raise. The
design and its reasons are in `codev/specs/329-apps-auth-service-api-keys-bet.md`. The
sections up to [Secret scanning](#secret-scanning) are written for the WhatsApp key. Each other
service has its own section: [The `ansari-mcp` key](#the-ansari-mcp-key-314) (#314) and
[The `api` key](#the-api-key-441) (#441). Their issuance, handoff, limits and
alerts differ; the script, revocation, the key log and secret scanning are shared.

A **service** (`whatsapp`, `ansari-mcp` or `api`: every entry of `SERVICES` in
`packages/auth/src/service-users.ts`) is one auth user with no
credential, under `@noreply.askansari.ai`, found by its `{provider_id: 'service', account_id:
<name>}` account row. Its **keys** are rows in `auth.apikey`, created through the
`@better-auth/api-key` plugin in process. The plugin's HTTP surface is blocked, so
`apps/auth/scripts/service-keys.ts` is the only way to create, list, rotate, change or revoke a
key. A key is never a session.

## The script

Run it in the **auth service's Railway shell** (it needs apps/auth's full env and refuses to
start without it), from `apps/auth/`:

```bash
./node_modules/.bin/tsx scripts/service-keys.ts <command> <service> [flags]
```

| Command | Does |
|---|---|
| `create-service <service>` | Creates the service user and its `service` account row, in one transaction. Refuses a second one. |
| `create-key <service> --rate-max <n> --rate-window <seconds> --daily <n> [--name <text>] [--client-id <text>]` | Issues a key whose prefix names the environment (`ansari_<service>_<ENVIRONMENT>_`). Prints the raw key **once**. |
| `list <service>` | Lists the service's keys: id, name, enabled, limits, budget left, last request. Never a key or a hash. |
| `rotate <service>` (the `create-key` flags) | Issues a second live key beside the current one(s). Prints the new raw key once. |
| `update-limits <service> --key <key id> --rate-max <n> --rate-window <seconds> --daily <n>` | Changes one key's limits in place. |
| `update-permissions <service> --key <key id>` | Sets one live key's permissions to its service's current `SERVICES` entry, in place. See [Adding a permission to a live key](#adding-a-permission-to-a-live-key). |
| `revoke <service> --key <key id>` | Sets `enabled = false`. Keeps the row. |

Every write is two steps, as in `grant-admin.ts`: run it without `--confirm` to see the service
user and what would happen (nothing is written, exit 2), then again with `--confirm <the id it
showed>`: the service user's id for `create-key` and `rotate`, the **key's** id for
`update-limits`, `update-permissions` and `revoke` (so a confirm copied from another key's show step writes nothing),
and the service name for `create-service`, which has no user yet. `--name` and `--client-id` take
1 to 64 letters, digits, spaces, dots, underscores and hyphens; a value that looks like a key is
refused, since both are printed by `list` and sent to Sentry. Without `SENTRY_DSN` every write
prints the key-log banner and exits 3 (no record is attempted). The script
prints the database as `hostname:port` only, and under it `ENVIRONMENT`, which the script reads
from its process env (the auth service's own variable, so the Railway shell has it) and refuses
to run without (#314 Amendment 3). `ENVIRONMENT` has **no default in any process** (owner,
2026-11-12): each deployed service, every operator shell that runs this script (an off-Railway
shell, e.g. a checkout over the Tailscale route, must export it as the service has it), and local
dev (`development` in `apps/*/.env`). A new key's prefix carries it: `ansari_wa_production_`,
`ansari_mcp_staging_`, …, and each environment's routes refuse a key labelled for another, so
check the two lines agree before `--confirm`. Limits have no defaults and are checked against the
bounds in `packages/auth/src/limits.ts`; there is no expiry option and no budget without a
daily refill (a budget that does not refill deletes the key the first time it runs out).

Every write also sends one Sentry event (action, service, user id, key id, name, and for
`update-permissions` the permissions before and after; never key material). If that event cannot be sent, the write stands, the script prints a banner of `!!`
lines and exits 3: record the action in the [key log](#key-log) at once.
`update-limits`, `update-permissions` and `revoke` refuse (exit 1, no Sentry event) when the
update's answer does not show the change: check the key with `list`, and if it did change, record
it in the key log by hand from the line the refusal prints.

## Issuance

**Production, 2026-11-21:** not before the cutover copy's `copy.sh: audit OK`
([`better-auth-cutover.md`](better-auth-cutover.md) step 6): `create-service` writes a row to
`auth.users` and `auth.account`, and the copy then refuses (`auth.users is not empty`). Issue
production's WhatsApp key **after the cutover window closes**, never inside it (owner's decision, 2026-11-21; WhatsApp's production status is open in #336); see
[`release-record.md`](release-record.md).

1. The migration is applied (see [Applying `0001`](#applying-0001-staging-before-the-merge)) and the
   auth service is deployed with it.
2. `create-service whatsapp`, then `create-service whatsapp --confirm whatsapp`.
3. `create-key whatsapp --rate-max 60 --rate-window 60 --daily 3000 --name <purpose and date>
   --client-id <the consumer's identifier>`, read the shown user, then repeat with
   `--confirm <user id>`. These are the initial values (`WHATSAPP_KEY_INITIAL`); see
   [Limits](#limits).
4. Hand the key off (next section) before you do anything else in the shell.

## The handoff

The raw key exists in exactly one place after creation: the terminal you created it in. Paste it
**straight into the consumer's Railway variable** (the WhatsApp service's key variable), and
nowhere else: not a chat, a ticket, a document, a password manager note, a commit or a shell
history file. Then clear the terminal. If the key was ever pasted anywhere else, treat it as
leaked: rotate and revoke (below).

## Rotation

Rotation is overlap, not replacement:

1. `rotate <service>` with the same limit flags as the current key (see `list`), confirmed by id.
2. Hand the new key off into the consumer's variable, and let the consumer redeploy.
3. Watch the consumer's exchanges succeed (`list` shows the new key's last request; the
   old key's stops moving).
4. `revoke <service> --key <old key id>`, confirmed by id.

**While two keys are live, the service's ceiling doubles**: budgets and rate limits are per key,
not per service. Keep the overlap short (minutes, not days), and never leave a rotation half
done.

Revoking a key does not end tokens it already obtained: a minted JWT stays valid until it
expires (≤ 15 minutes). To cut a user off at once, ban them (their sessions are deleted).

### Scheduled rotation

Production keys have no expiry, so nothing else forces a rotation. **Every key is rotated every
6 months**, owned by the operator: rotate, switch the consumer, revoke the old key, as above, and
note it in the key log. Rotate at once, off schedule, whenever a key may have been seen by anyone
or anything other than the consumer's variable.

## Adding a permission to a live key

A key stores the permissions its service's `SERVICES` entry had when the key was created, and the
routes read that stored list. When the entry gains a permission, `update-permissions` gives it to
a live key in place (#635). The secret, limits, remaining budget, name and metadata do not change,
so there is no handoff, no consumer variable to change, no redeploy for the key and no revoke.

**Before the deploy, check what the existing routes require.** Two kinds of route fail when an
entry grows, and `update-permissions` repairs only the first:

- **The WhatsApp exchange** (`apps/auth/src/routes/whatsapp.ts`) must name `mint` alone in its
  `REQUIRED_PERMISSIONS` before the `whatsapp` entry grows (#525 does this). While it copies the
  entry, the deploy in step 1 refuses every live WhatsApp key (401) until step 2 updates it.
- **The verify route** (`apps/auth/src/routes/service-verify.ts`), for `ansari-mcp` and `api`:
  **do not grow either entry.** `apps/api` sends a fixed permission set, and the route serves only
  a request whose set equals the whole entry. Once the entry grows, that request is a 400 for
  every key, and `update-permissions` does not fix it: only a change to that route and to
  `apps/api` (`apps/api/lib/auth-service/client.ts`) does.

In this order, staging first, then production:

1. Deploy `apps/auth` with the new registry entry.
2. In that environment's auth shell, for each live key `list <service>` shows, run
   `update-permissions <service> --key <key id>`. Read the current and the new permissions, then
   repeat with `--confirm <key id>`. Check with `list <service>`.
3. Deploy the consumer that calls the new route.

The command takes no permission list: the entry in the code it runs from is the only source. If it
says the key already has the entry's permissions but the new one is missing from what it shows,
the shell is on a deployment from before step 1. It refuses a revoked key and another service's
key. A key that may have leaked is [rotated](#rotation), never updated.

## Revocation and pruning

`revoke` sets `enabled = false` and keeps the row, so the key's history stays. A revoked key is
refused at the exchange with the same 401 as an unknown one. There is no un-revoke: issue a new
key.

Pruning: none expected. Production keys have no expiry, so no expired rows accumulate, and
revoked rows are kept as the record. If an expired row ever appears (a key created outside the
script), revoke it, and record why in the key log.

## Limits

| Value | Initial | Meaning |
|---|---|---|
| `--rate-max` / `--rate-window` | 60 per 60 s | Bounds a leaked key or a looping consumer within a minute. |
| `--daily` | 3,000 | The daily budget, refilled every 24 h. Hundreds of conversations at one exchange per 15-minute token, with headroom. |
| `WHATSAPP_EXCHANGE_PER_USER` | 6 per 15 min, per user | In `limits.ts`; a looping client for one user gets 429 at once. Not per key. |

These values are **judgement, not measurement** (owner decision 3): the legacy service's
traffic was not available to size them. The alerts sit at one third of the key's caps, so a
real surge is seen well before anything is refused. To change a key's values, use
`update-limits` (no code change, no deploy), or rotate with new values and revoke the old key.
The script's accepted bounds (`WHATSAPP_KEY_BOUNDS`, inclusive) are wide on purpose, so a
raise never needs a code change; a per-user limit change does (`limits.ts`):

| Flag | Accepted |
|---|---|
| `--rate-max` | 1 to 100,000 |
| `--rate-window` | 1 second to 24 hours (1 to 86,400 seconds) |
| `--daily` | 1 to 10,000,000 |

A value outside them is refused with nothing written.

## Applying `0001`: staging, before the merge

`packages/auth/drizzle/0001_api_key.sql` creates `auth.apikey` and adds
`unique (provider_id, account_id)` to `auth.account`. No phone number is stored anywhere.

The migration ships **before** the code that uses it: apps/auth refuses to start when
`auth.apikey` or the constraint is missing, so a deploy that runs ahead of the migration does
not serve. Where the host has no healthcheck set for auth, that is an outage there (`RELEASE.md`,
"The account metadata release (#637)", step 0; what is set: [`release-record.md`](release-record.md),
2026-12-31). `develop` deploys to staging, where `0000` is already
applied, so **on staging the apply precedes the merge**: until `0001` is applied there, the
merged apps/auth refuses to start on staging.

The apply discipline and the scope of the duplicate check, as the main architect set them
(2026-10-28):

> Apply the whole auth journal in `_journal.json` order, one `psql -X -v ON_ERROR_STOP=1
> --single-transaction` per file. The duplicate pre-check is needed only where data already
> exists (staging now).

On staging, in order:

1. **The duplicate check.** The constraint fails to apply if `auth.account` already holds a
   duplicate pair. Run this against the staging auth database and expect zero rows:

   ```sql
   select provider_id, account_id, count(*) as n
   from auth.account
   group by provider_id, account_id
   having count(*) > 1;
   ```

   Any row: **stop**. Do not apply the migration; report the count (never the ids or account
   ids in a chat) to the security architect.
2. **The apply.** Adding the constraint takes an **ACCESS EXCLUSIVE lock on `auth.account`**,
   a table every sign-in reads, while it builds the unique index. Apply `0001` in a quiet window
   (the lowest-traffic hour), with `psql -X -v ON_ERROR_STOP=1 --single-transaction` naming the
   auth database, as `RELEASE.md` describes.
3. **The verification** below, then the merge.

**Production** is not this runbook's: at the production cutover, the full auth journal as it
stands then (`0000`, `0001` and any later migration) is applied in order before the promoted code
deploys, owned by [`better-auth-cutover.md`](better-auth-cutover.md). The auth database is empty
when the journal is applied there, so the constraint cannot fail at apply; the copy then runs
against the final schema in its single transaction, where a duplicate aborts cleanly.

> **Production, 2026-11-21:** the journal (`0000`, `0001`) was applied to the empty production
> auth database ahead of the window ([`release-record.md`](release-record.md)); the window runs
> only the journal check and applies any newer file it reports missing.

Verify (both must be `t`):

```sql
select to_regclass('auth.apikey') is not null as apikey,
       exists (select 1 from pg_catalog.pg_constraint c
                 join pg_catalog.pg_class r on r.oid = c.conrelid
                 join pg_catalog.pg_namespace n on n.oid = r.relnamespace
                where n.nspname = 'auth' and r.relname = 'account'
                  and c.conname = 'account_provider_id_account_id_unique' and c.contype = 'u'
                  and array(select a.attname::text
                              from unnest(c.conkey) with ordinality k(attnum, ord)
                              join pg_catalog.pg_attribute a
                                on a.attrelid = c.conrelid and a.attnum = k.attnum
                             order by k.ord) = array['provider_id', 'account_id']
             ) as constraint_present;
```

Both must be `t`. The constraint check is the boot check's own query (`hasAuthUniqueConstraint`):
it binds the name to `auth.account`, a unique constraint, and the columns in order, so a
same-named constraint elsewhere cannot answer `t`.

## Alerts

Every exchange alert is one Sentry event with key ids, counts, thresholds and windows only
(never a key, a BSUID, a phone number or a user id); each fires at most once per window
(`EXCHANGE_ALERT_WINDOW`, 5 minutes) and refuses nothing. A per-key alert carries `keyId`, the
id `list` prints, so match it there. The other kinds mark the **first** occurrence (or the
threshold crossing) in their window and carry no count: see Sentry's event volume, or the server
log, for how many followed.

| `kind` | Means | Do |
|---|---|---|
| `key-window-volume` | One key made `WHATSAPP_EXCHANGE_KEY_ALERT` (20) exchanges inside its 60 s window: a third of its cap. | Check the consumer for a loop or a cache that is not caching. Expected only on a real surge. |
| `key-daily-volume` | One key made `WHATSAPP_EXCHANGE_DAILY_ALERT` (1,000) exchanges since its daily refill. | Compare with conversation volume. A surge you trust: raise with `update-limits`. Otherwise treat the key as leaked. |
| `key-refused` (`USAGE_EXCEEDED` / `RATE_LIMITED`) | The key hit its budget or window; the consumer is getting 401. | Users are affected now. Confirm the traffic is real, then `update-limits`; if not, rotate and revoke. |
| `unauthorized-volume` | 401s reached `EXCHANGE_UNAUTHORIZED_ALERT` (20) in a window. | Outside a rotation a healthy consumer sees none: a revoked or wrong key in the consumer's variable, or someone guessing. Check the consumer's variable against `list`. |
| `ineligible-user` | A user behind a `whatsapp` account row may not get a token (500 to the consumer). | The [eligibility repair](#eligibility-repair). A `reason` of `accounts` can also be a benign mid-exchange remap (spec 359): see [the remap caveat](#the-bsuid-remap-rotating-the-whatsapp-key-for-remap-spec-359) before deleting anything. |
| `service-user-unresolvable` | The WhatsApp service user is missing or not unique: every exchange is a 500. | `list whatsapp`; if it reports no or several service users, report to the security architect before changing anything. |

Every key refusal at the exchange (missing, unknown, revoked, expired, budget, window, wrong
permission) gives the consumer the same 401; the alerts above are how the operator tells them
apart.

## Eligibility repair

A WhatsApp user gets a token only if: its **only** account row is its `whatsapp` row; its
address is its own `whatsapp-<id>@noreply.askansari.ai`; `registered_via = 'whatsapp'`; and its
role is exactly `user` (anything else, `admin`, `user,admin` or an unknown role, is refused). A violation is a 500 for every message from that user, never a token, and
it stays so until repaired.

1. Find the user id: the auth service's log line
   `whatsapp exchange: ineligible user refused (repair per the service-keys runbook)` carries
   `{userId, reason}` (the Sentry event carries counts only). `reason` is one of `accounts`,
   `address`, `registered_via` or `role`.
2. Inspect, in the auth database:

   ```sql
   select id, email, registered_via, role, banned from auth.users where id = '<user id>';
   select provider_id, created_at from auth.account where user_id = '<user id>';
   ```

3. Repair the one thing `reason` names: `accounts`, delete the stray (non-`whatsapp`) account
   row; `role`, set the role back to `user` with `grant-admin.ts --revoke <email>`; `address` or `registered_via`, correct it. If you cannot tell how the
   row came to be, delete the user (`delete from auth.users where id = '<user id>'`; its sessions
   and accounts cascade): the next message recreates them as a new user. Their app data in
   apps/api stays under the old id, so prefer a targeted repair.
4. Record the repair in the key log (user id, reason, action).

## Key log

Where the operator records a key action the script could not record in Sentry (the `!!`
banner, exit 3), and every scheduled rotation and eligibility repair. Add one row by PR to this
file. Ids are not secrets; never write a key, a hash, a BSUID or a phone number here.

| Date (UTC) | Action | Service | User id | Key id | Name / note |
|---|---|---|---|---|---|

## Secret scanning

Each key prefix has a GitHub custom secret-scanning pattern, so a key committed to any
repository in the organisation is flagged. Registering them is an **owner action**: GitHub
organisation **Settings → Code security → Secret scanning → Custom patterns → New pattern**, one
per prefix, with exactly these patterns (the `.source` of `SECRET_SCANNING_PATTERNS` in
`packages/auth/src/service-users.ts`, which tests pin against real keys and near misses):

| Service | Pattern |
|---|---|
| `whatsapp` | `ansari_wa_(?:(?:development\|staging\|production)_)?[A-Za-z]{64}` |
| `ansari-mcp` | `ansari_mcp_(?:development\|staging\|production)_[A-Za-z]{64}` |
| `api` | `ansari_api_(?:development\|staging\|production)_[A-Za-z]{64}` |

The first two replace the patterns registered before #314 (`ansari_wa_[A-Za-z]{64}` and
`ansari_mcp_[A-Za-z]{64}`), which miss an environment-labelled key: edit each pattern in place.
The `api` pattern is new with #441: register it when the first `api` key is issued.
*Still open on 2026-12-02, after production's `api` key was issued and #441 was released.*
The WhatsApp pattern's environment segment is optional while unlabelled WhatsApp keys are live
(next paragraphs); the `ansari-mcp` and `api` patterns' is not, since no unlabelled key
of either service can exist (their key paths ship with #314 and #441).

When one fires: **revoke the key at once** (`list`, then `revoke`), rotate so the consumer keeps
working, check the alerts and the key's last request for use you cannot explain, and record it in
the key log. Then remove the key from the repository's history; revoking first matters more.

**The prefix change of 2026-10-30.** Keys were first issued as `wa_` followed by 64 letters, and
are now `ansari_wa_` (and `ansari_mcp_`). A `wa_` key still verifies during the compatibility window below, because a key is checked by
the hash of the whole key, so nothing breaks; but replace it: `rotate whatsapp` (prints an
`ansari_wa_` key once), switch the consumer's variable to it, then `revoke` the old key. Keep the
old organisation pattern (`wa_[A-Za-z]{64}`, the `.source` of `LEGACY_SCANNING_PATTERNS.whatsapp`
in `service-users.ts`) registered beside the new ones until the last `wa_` key is revoked, then
remove it.

**Environment labels (#314 Amendments 2 and 3, owner 2026-11-12).** Keys are now issued as
`ansari_<service>_<ENVIRONMENT>_` followed by 64 letters, where `ENVIRONMENT` is the issuing auth
service's (`development`, `staging` or `production`). Both routes (the WhatsApp exchange, and the
verify route for each service it serves) serve only a key whose stored prefix names the service
asked for and their own
`ENVIRONMENT`; any other prefix (another environment's, another service's, a hand-made one) is
their ordinary refusal (401 / `{"valid":false}`). The only exception is the compatibility window
below.

**Existing keys are unchanged.** A key's string is fixed when it is created, the plugin matches
its hash, and `apikey.prefix` is written then and never rewritten. Adding the environment segment
re-issues nothing: the staging `ansari_wa_` keys keep their format and keep verifying under the
compatibility window.

**Rotate legacy keys (the compatibility window, WhatsApp only).** An unlabelled WhatsApp key
(`ansari_wa_`, or the pre-rename `wa_`, followed directly by 64 letters; `list` shows its
`prefix`) is still accepted while `LEGACY_UNLABELLED_KEYS` is `true` (`LEGACY_PREFIXES` in
`service-users.ts`). `ansari-mcp` and `api` have no window: the verify route accepts only labelled keys of either.
Before this deploys, `list ansari-mcp` on each auth database should show no key with the bare
`ansari_mcp_` prefix; one made by hand on staging would be refused, so rotate it. Replace it, never reissue it in place: `rotate <service> …` in
that environment's auth shell (a labelled key), hand it off to the consumer's variable, then
`revoke` the old one. Staging has at least one (the
WhatsApp smoke key). When `list whatsapp` and `list ansari-mcp` show no live unlabelled key on any
database, retire the legacy form in one change: set `LEGACY_UNLABELLED_KEYS` to `false` in
`packages/auth/src/service-users.ts` (the routes then refuse the legacy prefixes, and the script
and the patterns stop accepting them), deploy, remove the `wa_` pattern, and re-register the
patterns with their closed-window `.source` (`scanningPatternFor(service, false)`; tests pin
these strings to the code):

| Service | Pattern after the window closes |
|---|---|
| `whatsapp` | `ansari_wa_(?:development\|staging\|production)_[A-Za-z]{64}` |
| `ansari-mcp` | `ansari_mcp_(?:development\|staging\|production)_[A-Za-z]{64}` |
| `api` | `ansari_api_(?:development\|staging\|production)_[A-Za-z]{64}` |

The follow-up issue that closes the window is opened with this change's enforcement step.

## The `ansari-mcp` key (#314)

`POST /api/v2/mcp-complete` on apps/api takes an `ansari-mcp` key as `Authorization: Bearer
<key>` and asks apps/auth whether it is good at `POST /api/service/verify-key` on every request.
A missing or refused key is 401 `{"error":"Unauthorized"}`; apps/auth unreachable or slower than
apps/api's client timeout (3 s) is 503 `{"error":"Authentication service unavailable"}`, with
nothing persisted and no Gemini call. The design is in
`codev/specs/314-protect-v2-mcp-complete-with-b.md`. The [script](#the-script),
[revocation](#revocation-and-pruning), the [key log](#key-log) and
[secret scanning](#secret-scanning) are the same as for WhatsApp; what differs is below.

### Issuance

**One key per MCP deployment** that calls a deployed apps/api, so each can be rotated or
revoked alone and its traffic is attributed to it:

| Deployment | Who sets its variable | `--client-id` | Created in |
|---|---|---|---|
| `mcp.ansari.chat` | the owner (owner-operated, outside this repository) | the owner's choice of `ansari-mcp*` id | the production auth shell (`ansari_mcp_production_`) |
| `mcp-staging.askansari.ai` (apps/mcp on Railway, see `RELEASE.md`) | the operator, as a Railway service variable | `ansari-mcp-staging` (its `ANSARI_CLIENT`) | the staging auth shell (`ansari_mcp_staging_`) |
| each apps/mcp Worker environment in use (apps/mcp's `wrangler.jsonc`) | the operator, as a Worker secret | its `ANSARI_CLIENT`: `ansari-mcp-dev`, `ansari-mcp-beta` or `ansari-mcp-production` | the auth shell of the environment whose apps/api that Worker calls |

**Accepted residual: the label binds a key to its auth, not apps/api to its auth.** A production
apps/api whose `AUTH_URL` points at staging auth (a dashboard mistake) verifies staging-labelled keys
with every check passing, and nothing refuses or alerts. Check `AUTH_URL` against `ENVIRONMENT`
on each apps/api deploy; a boot assertion pairing the two is a possible follow-up.

**Production, 2026-11-21:** not before the cutover copy's `copy.sh: audit OK`
([`better-auth-cutover.md`](better-auth-cutover.md) step 6): `create-service` writes a row to
`auth.users` and `auth.account`, and the copy then refuses (`auth.users is not empty`). Issue
production's `ansari-mcp` service and key (`mcp.ansari.chat`, `ansari-mcp-production`) **after the cutover window closes**, never inside it (owner's decision, 2026-11-21); see
[`release-record.md`](release-record.md).

1. apps/auth is deployed with the verify route (it ships with this change; there is no new
   migration: `auth.apikey` is spec 329's `0001`).
2. Once: `create-service ansari-mcp`, then `create-service ansari-mcp --confirm ansari-mcp`.
3. Per deployment, in the auth shell of the environment it calls: `create-key ansari-mcp
   --rate-max 120 --rate-window 60 --daily 5000 --name <deployment and date> --client-id <its id>`, read the shown user, then repeat with
   `--confirm <user id>`. These are the initial values (`MCP_KEY_INITIAL`); see
   [Limits](#limits-1).
4. Hand the key off (next section) before you do anything else in the shell.

`--client-id` is **required** for `ansari-mcp` and must be `ansari-mcp`, or `ansari-mcp-` and a
suffix of lowercase letters, digits, dots, underscores and hyphens, 64 characters at most;
anything else is refused with nothing written. The client id is thread attribution; the
prefix's environment is key identification: they answer different questions and are set apart.
It is what apps/api stores as the thread's `client`: a conflicting `X-Ansari-Client` header is ignored (Sentry warning
`mcp-complete client mismatch`, at most once per key every 5 minutes on each apps/api instance:
the record is in process memory, so a restart clears it).

**Staging order.** `mcp-staging.askansari.ai` sends no key today. Its key is created and set
**before** apps/api on staging deploys #314: apps/api defaults to `enforce`, so a staging deploy
without the key, or without `MCP_COMPLETE_KEY_MODE=log-only`, refuses every staging MCP call.

### The handoff

apps/mcp sends `ANSARI_API_AUTHORIZATION` **verbatim** as the `Authorization` header, so the
value is the whole header: `Bearer ansari_mcp_<environment>_<64 letters>`, the word `Bearer`,
one space, then the key. A key from another environment's auth shell is refused (401). A bare key is no bearer: apps/api answers 401 (verdict `missing` in log-only).

- **Worker:** from `apps/mcp/`, `wrangler secret put ANSARI_API_AUTHORIZATION --env <env>`, and
  paste the value at its prompt, straight from the shell you created the key in. Never put it on
  the command line, in `wrangler.jsonc` or in a `.dev.vars.<env>` file.
- **Railway (`mcp-staging`):** paste the value **straight into the mcp service's
  `ANSARI_API_AUTHORIZATION` variable**, then let it redeploy.
- **`mcp.ansari.chat`:** the owner sets their own upstream Authorization variable to the same
  form.

The rule of [The handoff](#the-handoff) holds: no chat, ticket, document or history file. Then
clear the terminal.

### Rollout: log-only, then enforce

`MCP_COMPLETE_KEY_MODE` on apps/api: `enforce` (the default, and what an absent variable means)
or `log-only`. Any other value stops apps/api at boot.

1. Issue and hand off every deployment's key (above). Today's route ignores the header, so this
   is safe at any time.
2. Deploy apps/api with `MCP_COMPLETE_KEY_MODE=log-only`. It verifies every request, records the
   verdict, and always serves, even with apps/auth down.
3. Watch the verdicts for one week: the log line `[ai-skill] mcp-complete key verdict`
   (`{verdict, keyId}`) and the Sentry tag `mcp_key_verdict`, one of `valid`, `missing` (no
   bearer), `refused` (`valid: false`) or `unverified` (apps/auth gave no usable answer; also the
   Sentry warning `mcp-complete key unverified (log-only)`). Expect no `missing` or `refused`
   from the MCP servers.
4. **Before enforcing, check the known callers that hold no key.** Enforcement closes the
   no-key path (spec 314, option (a)); any caller that still relies on it fails with 401 from
   that moment. Known today:
   - the public **Ansari agent skill** (`ansari-project/ansari-skill`, `ansari/SKILL.md`): a
     `curl` to this route with `X-Ansari-Client: ansari-skill` and no key. It cannot hold a
     secret. Its fate is decided in #409 (route it through the MCP server, or a capped no-key
     tier, spec 314 option (b)); the skill repo must change **in step** with apps/api;
   - the **browsing-AI `?src=` prompt** (#87): header-less GETs, the same class.

   Read the log-only week's `missing` verdicts by `X-Ansari-Client` (and the 30-day
   `threads.client` query in spec 314) for any other caller, and do not enforce while one of
   them carries traffic you intend to keep.
5. Remove the variable, which enforces.
6. Open the follow-up issue due one week after the enforce date: remove log-only mode,
   `MCP_COMPLETE_KEY_MODE` and its `turbo.json` entry, so a transition switch does not outlive
   the transition as a way to turn auth off.

In `enforce`, an apps/auth outage is a 503 for every MCP call (log line
`[ai-skill] mcp-complete key verify unavailable`), never a 200 without a key.

### Limits

| Value | Initial | Meaning |
|---|---|---|
| `--rate-max` / `--rate-window` | 120 per 60 s | Per key, across all of that deployment's users together: the burst ceiling for its MCP traffic. |
| `--daily` | 5,000 | The daily Gemini ceiling for the deployment, refilled every 24 h. |
| apps/api per-IP cap | 120 per minute, per client IP | `RATE_LIMIT_PER_MINUTE` in `apps/api/src/app/api/v2/mcp-complete/route.ts`; a second layer, unchanged. |

Every `mcp-complete` call is one verify, and each verify spends one unit of the key's budget and
one slot of its window. A key at its cap answers `valid: false`, so its callers get 401. Like
WhatsApp's, these values are **judgement, not measurement**, pending the owner's
`threads.client` numbers; change them with `update-limits`. The accepted ranges
(`MCP_KEY_BOUNDS` in `packages/auth/src/limits.ts`) equal WhatsApp's. The total ceiling is the
sum over live keys.

### Alerts

Every verify alert is one Sentry event `auth: MCP key verify alert: <kind>`, tagged
`alert: mcp-verify-<kind>`, with key ids, counts, thresholds and windows only, on the terms of
the WhatsApp [Alerts](#alerts): at most once per 5-minute window, refusing nothing.

| `kind` | Means | Do |
|---|---|---|
| `key-window-volume` | One key made `MCP_VERIFY_KEY_ALERT` (40) verifies inside its 60 s window: a third of its cap. At most once per key every 5 minutes. | Check that deployment for a loop. Expected only on a real surge. |
| `key-daily-volume` | One key made `MCP_VERIFY_DAILY_ALERT` (1,666) verifies since its daily refill. | Compare with the deployment's traffic. A surge you trust: `update-limits`. Otherwise treat the key as leaked. |
| `key-refused` (`USAGE_EXCEEDED` / `RATE_LIMITED`) | The key hit its budget or window; its callers are getting 401. | Users are affected now. Confirm the traffic is real, then `update-limits`; if not, rotate and revoke. |
| `unauthorized-volume` | `valid: false` answers reached 20 in a window. | Outside a rotation a healthy MCP server sees none: a revoked key, a WhatsApp key, or someone guessing. Check each deployment's variable against `list ansari-mcp`. (A variable without `Bearer ` never reaches this route: apps/api records it as verdict `missing`.) |
| `service-user-unresolvable` | The `ansari-mcp` service user is missing or not unique: every verify is a 500, so every MCP call is 503 (enforce). | `list ansari-mcp`; if it reports no or several service users, report to the security architect before changing anything. |
| `client-id-invalid` | The plugin accepted a key whose `client_id` is missing or not `ansari-mcp*` (a key made outside the script); its caller got `valid: false`. The event names its `keyId`. | Revoke that key and issue a proper one with the script. Record how it came to exist in the key log. |

### Rotation

As [Rotation](#rotation), per deployment:

1. `rotate ansari-mcp` with the same limit flags and **the same `--client-id`** as the current
   key (see `list`), confirmed by id.
2. Hand the new key off into that deployment's variable (`wrangler secret put … --env <env>`, the
   Railway variable, or the owner's), and redeploy it.
3. `list ansari-mcp`: the new key's last request moves, the old key's stops.
4. `revoke ansari-mcp --key <old key id>`, confirmed by id.

**While two keys are live, the deployment's ceiling doubles.** Keep the overlap to minutes.

### Plugin upgrade check

The verify route calls `verifyApiKey` in process; the plugin's own `POST /api-key/verify` must
never be routed (its docs advertise one; 1.7.7, 1.7.20, 1.7.29 and 1.8.0-beta.7 do not route it).
Before any `@better-auth/api-key` bump, run apps/auth's tests: `apps/auth/tests/blocked-paths.test.ts`
fails if `verifyApiKey` gains an HTTP path or the plugin's routed endpoints change, and asserts
that `/api/auth/api-key/verify` (any case, trailing slash) is refused. A failure there blocks the
bump until the blocked paths are re-checked by the security architect. Also re-read the plugin's
changelog for verify's refusal codes and its expiry behaviour (it deletes an expired key on
presentation, so expiry is never used on a key whose history matters).

## The `api` key (#441)

`POST /api/v1/chat/completions` on apps/api (the OpenAI-compatible endpoint) takes an `api` key
as `Authorization: Bearer <key>` and asks apps/auth whether it is good at
`POST /api/service/verify-key` on every request, as `mcp-complete` does. An `api` key belongs to
one **client**: an evaluation harness such as the leaderboard's, a partner integration. The
leaderboard is one client among any number, and nothing in apps/api is specific to it. The
static secret the endpoint compared against before #441, a variable on apps/api, is gone: no
code reads that variable, and the old secret presented as a bearer is an unknown key (401). There is no log-only mode and no period that accepts both. The
design is in `codev/specs/441-leaderboard-endpoint-api-v1-ch.md`. The [script](#the-script),
[revocation](#revocation-and-pruning), the [key log](#key-log) and
[secret scanning](#secret-scanning) are the same as for WhatsApp; what differs is below.

### Issuance

**One live key per client**, so each client can be rotated, revoked, limited and counted alone:

1. Once per auth database: `create-service api`, then `create-service api --confirm api`.
2. Per client: `create-key api --rate-max 300 --rate-window 60 --daily 50000 --name
   <client and date> --client-id <its id>`, read the shown user, then repeat with
   `--confirm <user id>`. These are the initial values (`API_KEY_INITIAL`); see
   [Limits](#limits-2).
3. Hand the key off (next section) before you do anything else in the shell.

`--client-id` is **required** and names the client: 1 to 64 lowercase letters, digits, dots,
underscores and hyphens, starting with a letter or digit. The leaderboard's key is issued with
`--client-id leaderboard`; a second harness or a partner gets its own (`leaderboard-<name>`,
`<partner>`). Reserved, and refused with nothing written on `create-key` and on `rotate`:
`invalid`, `web`, `legacy`, `ai-skill`, `whatsapp`, `api`, and anything starting with
`askansari-` or `ansari-mcp`. `--daily` is required as for every key: an `api` key always has a
daily refill.

**What the client id decides.** It is the only thing that does, and it comes from apps/auth's
answer for the verified key, never from the request:

- the `source` **and** the `client` of every thread and message the key writes are the client
  id. A different or malformed `X-Ansari-Client` header is ignored (Sentry warning
  `chat-completions client mismatch`, at most once per key every 5 minutes on each apps/api
  instance: the record is in process memory, so a restart clears it), and `?src=` is not read;
- the threads' owner is **that client's own system user** in the app database, created on its
  first request: `system_key` `client:<client id>`, address
  `client-<client id>@system.ansari.chat`. There is no exception for any client: the
  leaderboard's key, with client id `leaderboard`, writes under `client:leaderboard`. The
  threads the endpoint wrote before #441 stay where they are, under the old `leaderboard` system
  user (`system_key` `leaderboard`); both sets carry `source = 'leaderboard'`, so a query by
  source finds all of them, and a query by owner finds one set. A system
  user in the app database and the `api` service user in the auth database are different rows
  in different databases; nothing joins them.

So choose the id with care: it is how that client's traffic is found later, and changing it
later starts a new source and a new owner.

**One live key per client id.** Limits are per key, so a second live key would double a
client's limits. `create-key` refuses a client id that already has a live (`enabled`) key in
that database, names that key's id and writes nothing; a revoked key does not count. The one
way to issue a second key for a client is `rotate` ([Rotation](#rotation-2)). The check is made
by the script when it runs: two operators issuing for the same client at the same moment could
both pass it, so issuance stays a one-operator procedure, and `list api` shows every key.

**The first issuance, in each environment, happens before the merge that carries #441.** That
merge deploys apps/auth and apps/api together (both watch `packages/**`), and from the moment
the new apps/api is live the old secret is dead. So the keys must exist first:

- Run the script **from a checkout of the release commit, in an off-Railway shell** that reaches
  that environment's auth database (the checkout over the Tailscale route that
  [The script](#the-script) describes), from `apps/auth/`, with apps/auth's env for that
  environment and `ENVIRONMENT` exported as the service has it. In a checkout the command is
  `pnpm exec tsx scripts/service-keys.ts …`.
- **The auth service's Railway shell cannot do it yet.** It runs the deployed code, whose script
  does not know the `api` service and refuses it as unknown.
- The rows this makes are inert until the merge: the deployed verify route answers 400 to the
  `api` permission set before any key is touched, and the WhatsApp exchange asks for a
  permission these keys lack. A client that tries its new key early gets 401 from the old
  apps/api.
- Staging first. Production's keys are issued only after the staging run (`RELEASE.md`).

> **Production, 2026-12-02.** The owner states that production's `api` key (client id
> `leaderboard`) was issued before #441's production release; how it was issued is not recorded.
> The owner states a real call with it to production's `/api/v1/chat/completions` succeeded after
> the release (2026-12-02; not measured by an architect). The staging run and the release are recorded in
> `codev/reviews/441-leaderboard-endpoint-api-v1-ch.md` and `RELEASE.md` ("The API key release
> (#441)"); the revoked-key check was not run and was accepted open by the owner at the release.

After the merge, issuance is the ordinary procedure in the auth service's Railway shell.

**If the keys were not made before the merge,** every request gets 401
`invalid_api_key` from the moment the new apps/api is live. Nothing is served and nothing is
corrupted. The repair is the ordinary issuance and a handoff; the endpoint is closed to
its clients until then. The old secret cannot be brought back without reverting the release.

### The handoff

The consumer is a client this repository does not contain (a harness, a partner's service), run
by someone the owner knows. The
rule of [The handoff](#the-handoff) holds in spirit: the key goes **straight from the terminal
into the client operator's secret store** (the variable or secret their client reads its API
key from), over a channel the owner trusts for secrets, and nowhere else: not a ticket, a
document, a commit or a shell history file. Then clear the terminal. A key that was pasted
anywhere else is leaked: rotate and revoke.

Tell the client's operator:

- The header is exactly `Authorization: Bearer <key>`: the word `Bearer`, one space, the key,
  nothing after it. This is what an OpenAI client sends when the key is set as its API key. A
  bare key, a second token or a key with whitespace is 401 without a call to apps/auth.
- The key is `ansari_api_<environment>_` and 64 letters, and works only against the environment
  it was issued in. A staging key at production is 401.
- What their client sees at a limit or during an outage ([Limits](#limits-2)), and that 429
  and 503 are to be retried while 401 is not.
- Not to switch to the new key until told that both services are live (`RELEASE.md`).

### Limits

| Value | Initial | Meaning |
|---|---|---|
| `--rate-max` / `--rate-window` | 300 per 60 s | Per key. A harness with many workers stays under it; a leaked key is bounded to 300 facilitator runs a minute. |
| `--daily` | 50,000 | The daily budget, refilled every 24 h: two full runs of a 10,000-question benchmark on each of the two served model ids, with 10,000 left for retries and refused attempts (below). |
| apps/api per-IP cap | 600 per minute, per client IP | `API_IP_RATE_LIMIT_PER_MINUTE` on apps/api, default 600: the service-wide middleware (`apps/api/src/middleware.ts`) counts every request to this endpoint against it before the key is verified, so garbage keys cannot drive load onto apps/auth. Twice a key's initial window, so a client under its key's limit never meets it. **It is per client IP and per apps/api instance, never per key, and every client behind one IP shares it:** two keys at 300 a minute each, sent from one address, meet it exactly. |

These values are **judgement, not measurement** (owner, spec 441): the real run size and a
client's parallelism are not known here. Change a key's values with `update-limits`, no deploy.
The accepted ranges (`API_KEY_BOUNDS` in `packages/auth/src/limits.ts`) equal the other
services'. **Keep `API_IP_RATE_LIMIT_PER_MINUTE` above every `api` key's rate per minute.** The
cap is per minute and a key's window is not (1 second to 24 hours), so compare rates, never
`--rate-max` alone: a key's rate per minute is `--rate-max` when `--rate-window` is 60 or more,
and `--rate-max` times the number of windows in a minute (rounded up) when it is less. 500 per
5 s reads as "below 600" and is 6,000 a minute. `create-key`, `rotate` and `update-limits`
print the key's rate per minute for you, and a `!!` line when it is not below the default 600.
When it is not, raise the variable on apps/api **first** (a Railway variable, no code change),
or the per-IP cap answers a client on one IP before its key's own limit does. The script cannot
see apps/api's variable: it compares against the default only. At 300 a minute a 10,000-question run takes at least 34 minutes; a
faster client is held at the window by 429s.

**The per-IP cap is service-wide** (#441, Amendment A3). The same variable is the number for
every `/api/*` request on apps/api, counted by the middleware before any route runs:

| Request | Counted |
|---|---|
| `/api/v1/chat/completions` | per IP, whatever the bearer |
| any other request with `Authorization: Bearer …` | per IP **and** bearer (so every WhatsApp user, arriving from the WhatsApp service's one address with their own token, has their own count) |
| any other request without a bearer | per IP |
| `GET /api/health`, CORS preflights (`OPTIONS`), `/api/v2/users/refresh_token` | never |
| `/api/v2/mcp-complete` | not by the middleware: its own 120 a minute per IP, in the route, is unchanged |

The sign-in limits of the `/v2/users` routes are unchanged and still answer first. The IP is the
edge's `X-Real-IP` only. **A request that arrives without that header** (a caller on Railway's
private network, local development) is counted as `127.0.0.1`: all such requests share one count
on the keyed and the no-bearer rules, so do not point a client of this endpoint, or an anonymous
caller, at apps/api's private address. The counts are in memory, per apps/api instance.

**What a client sees.** Every answer is in the OpenAI error shape,
`{"error": {"message", "type", "code"}}`. On each of these nothing is persisted and no model is
called:

| Cause | Status | `type` | `code` | `Retry-After` |
|---|---|---|---|---|
| No bearer, a malformed one, or a key apps/auth refuses (unknown, revoked, another service's, another environment's, the old static secret) | 401 | `invalid_request_error` | `invalid_api_key` | none |
| The key's rate-limit window is full | 429 | `rate_limit_error` | `rate_limit_exceeded` | seconds until the window frees, rounded up, never below 1 |
| The key's daily budget is spent | 429 | `insufficient_quota` | `insufficient_quota` | none: the refill is daily |
| The per-IP cap | 429 | `rate_limit_error` | `rate_limit_exceeded` | seconds until its window resets |
| apps/auth unreachable, slower than apps/api's client timeout (3 s), or answering outside the contract; apps/auth not configured on that apps/api | 503 | `server_error` | `auth_unavailable` | none |

The 429 at a limit (where `mcp-complete` answers 401) is deliberate: an OpenAI client waits and
retries on 429 and stops on 401, so a client at its window slows down instead of recording
failures as answers. Only a live `api` key can reach a limit answer, so it tells nothing
to anyone who does not already hold one. `insufficient_quota` is read by clients as final:
`update-limits` (it sets the key's remaining budget to the new `--daily` at once) or wait for
the refill.

**What a refusal costs the key.** Each request that reaches apps/auth is one verify, and each
verify spends one unit of the key's budget and one slot of its window. Three facts follow:

- **A verify refused for the window has already spent its unit of budget** (the plugin's
  behaviour, pinned by a test). So that a client waiting at its window does not drain its day,
  apps/api remembers a rate-limit answer for the time apps/auth stated (at least 1 s, at most
  the key's window) and answers that key 429 itself, with no call to apps/auth and nothing
  spent. A budget answer is not remembered: an exhausted key spends nothing more.
- **The memory is per apps/api instance.** With several instances each learns separately, so a
  few refused attempts per window still reach apps/auth and spend a unit each. Size `--daily`
  with that in mind; the initial 50,000 leaves 10,000 over two full runs on both model ids.
- **The window edge.** The window frees strictly after its last millisecond, and `Retry-After`
  is whole seconds. A caller that retries at exactly the stated millisecond gets one more 429
  with `Retry-After: 1`, which costs one unit. A real caller arrives later than that by its own
  latency.

The memory's cost: a key **revoked while it is remembered** gets 429 instead of 401 until the
remembered time passes, at most one window. Nothing else is cached: a valid or refused verdict
is asked again on every request, so a revocation applies to the next request.

**Accepted residual on limit answers.** A limit refusal comes from the plugin without the key's
row, so the owner and the prefix are not checked on it. A key made outside the script, carrying
the `api` permission but owned by another user, is answered "limited" where it would
otherwise be refused. It is never served, and only someone with write access to `auth.apikey`
can make one.

**An apps/auth outage mid-run** fails each affected request with the 503 above inside the 3 s
timeout. It is never a 200 with an empty or partial answer, so a submission is delayed, not
corrupted. Log lines on apps/api: `[api-key] chat-completions key verdict` (`{verdict,
keyId}`, with the Sentry tag `api_key_verdict`: `valid`, `missing`, `refused`,
`limited` or `unverified`) and `[api-key] chat-completions key verify unavailable`.

### Alerts

Every verify alert is one Sentry event `auth: api key verify alert: <kind>`, tagged
`alert: api-verify-<kind>`, with key ids, counts, thresholds and windows only, on the
terms of the WhatsApp [Alerts](#alerts): at most once per 5-minute window, refusing nothing.
The MCP alerts keep their own message and `mcp-verify-<kind>` tags; a refusal is counted for
the service the request asked for.

The thresholds are not the one-third rule of the other two services. A benchmark run is a
planned burst, and an alert that fired on every run would be ignored.

| `kind` | Means | Do |
|---|---|---|
| `key-window-volume` | One key made `API_VERIFY_KEY_ALERT` (200) verifies inside its 60 s window: two thirds of its cap. At most once per key every 5 minutes. | Expected from a client running close to its window. Unexpected outside a run you know of: treat the key as leaked. |
| `key-daily-volume` | One key made `API_VERIFY_DAILY_ALERT` (30,000) verifies since its daily refill: more than two runs. | Ask the client's operator what ran. Traffic you trust: `update-limits` before the budget ends a run. Otherwise treat the key as leaked. |
| `key-refused` (`USAGE_EXCEEDED` / `RATE_LIMITED`) | The key hit its budget or window; its client is getting 429. Once per window per code. | `RATE_LIMITED` during a run is the limit doing its work. `USAGE_EXCEEDED` ends a run: confirm the traffic is real, then `update-limits`; if not, rotate and revoke. |
| `unauthorized-volume` | Plain `valid: false` answers to `api` key requests reached 20 in a window. A limit answer is **not** counted here (a burst at the window is not guessing); for `ansari-mcp` it still is. | A revoked key, the old static secret or a key of another service or environment in a client, or someone guessing. Check with the clients' operators against `list api`. (A request without a well-formed bearer never reaches this route: apps/api records it as verdict `missing`.) |
| `service-user-unresolvable` | The `api` service user is missing or not unique: a valid key's verify is a 500, so its request is 503. | `list api`; if it reports no or several service users, report to the security architect before changing anything. |
| `client-id-invalid` | The plugin accepted a key whose `client_id` is missing or breaks the client-id rule (a key made outside the script); its caller got `valid: false`. The event names its `keyId`. | Revoke that key and issue a proper one with the script. Record how it came to exist in the key log. |

On apps/api, the Sentry warning `chat-completions client mismatch` (tags `client`,
`header_client`) means a client sends an `X-Ansari-Client` that is not its key's client id.
Nothing is refused; ask the client's operator to drop or correct the header.

### Rotation

As [Rotation](#rotation), per client. `rotate` is the only way a client gets a second live key:

1. `rotate api` with the same limit flags and **the same `--client-id`** as the current key
   (see `list`, which prints each key's client id), confirmed by id. It refuses a client id with
   no live key (use `create-key`), and prints the `revoke` command for that client's old key.
2. Hand the new key off to the client's operator (above), between runs.
3. `list api`: the new key's last request moves, the old key's stops.
4. `revoke api --key <old key id>`, confirmed by id. The next request with the old key is 401
   (or 429 for at most one window, if it was at its window when revoked).
5. `list api` shows one live key for the client id.

**While two keys are live, the client has two sets of limits:** each key has its own window and
its own daily budget, so the client's ceiling is doubled until the old key is revoked. A client's
operator may take days to switch; agree the date, and revoke on it. **If both keys will be used
from one address during the overlap**, their rates add up against the per-IP cap (two keys at
300 a minute meet 600 exactly): raise `API_IP_RATE_LIMIT_PER_MINUTE` on apps/api first, and put
it back after the revoke.

### Key log

The shared [key log](#key-log), with `api` in the Service column. Record there each
client's key id and client id at issuance if the script's Sentry record could not be sent (the
`!!` banner), and every scheduled rotation. Never the key.

## The BSUID remap: rotating the WhatsApp key for `remap` (spec 359)

`apps/auth` has a second WhatsApp-service route, `POST /api/whatsapp/remap`, which moves a
person's account to a new BSUID when Meta says theirs changed. It requires the action
`whatsapp: remap`, so the `whatsapp` service's permission set is now `['mint', 'remap']`.

**A key's permissions are fixed when its row is created** (`SERVICES` in
`packages/auth/src/service-users.ts` is read by `service-keys.ts` and written into
`auth.apikey.permissions` at that moment; a route reads the stored list, never the code). Every
WhatsApp key issued before spec 359 holds only `['mint']`, so it is refused at the remap route
with the same 401 as any other key refusal. The exchange (`mint`) is unaffected: it names
`['mint']` literally and a mint-only key still works there.

**The release step, after `apps/auth` deploys:**

1. `rotate whatsapp` with the current key's limit flags (see `list whatsapp`), confirmed by the
   service user's id, as in [Rotation](#rotation). **Run it from a checkout that includes spec
   359**: the script reads the permission set from the local `SERVICES`, so an older checkout
   would issue another `['mint']`-only key and every remap would keep answering 401.
2. Put the new key into the WhatsApp service's `AUTH_WHATSAPP_API_KEY` and redeploy it.
3. `revoke whatsapp --key <old key id>`, confirmed by id.

**If the step is missed:** remaps answer 401 from `apps/auth`. `apps/whatsapp` logs
`apps/auth refused the remap (HTTP 401): the key was refused …` and counts them as `failed` (not
as an orphan); the person's next message creates a fresh account under the new BSUID instead of
moving the old one. Nothing else breaks — the exchange still works, and Meta is answered 200
either way, so there is no redelivery. A 401 at the remap route is the expected pre-rotation
state: `apps/whatsapp` logs it and does not report it; a non-401 failure there is reported as
`whatsapp_remap_failure`. (The remap route's own Sentry alerts, labelled `whatsapp-remap-*`, do
still fire if those 401s reach their threshold within a window.)

The remap route has its own alerts instance, labelled `whatsapp-remap-*` (not the exchange's
`whatsapp-exchange-*`), so a pre-rotation 401 never counts toward the exchange's
`unauthorized-volume` alert. Remap calls spend the same key budget as the exchange (whatever
limits the key was issued with, within `WHATSAPP_KEY_BOUNDS`), so at high rotation volume the
remap can in principle be refused by the key's own limit; that is not expected at normal
volumes.

**A benign `ineligible-user` alert with reason `accounts`:** a remap can commit between
`resolveOrCreateWhatsappUser` and the lock in a concurrent exchange, so `decideUnderLock` sees the
account row's id no longer match the BSUID the exchange asked for. That is a 500 plus an
`ineligible-user` alert for a state that is not corruption — the window is milliseconds and the
person's next message exchanges normally. Do not go looking for a bad row, and do not delete the
user: check whether a remap for that user just landed — `apps/auth`'s `whatsapp remap: remapped`
line carries the user id — and the alert's user id is in the log line as well. The
[eligibility repair](#eligibility-repair) steps' "delete the user" fallback does not apply to
this case.

**Counting the outcome:** `apps/whatsapp` logs every rotation notice with the running totals
`remapped=… orphaned=… failed=… unmappable=…`. `orphaned` is logged at WARN (the old account is
unreachable and its old user id is in `apps/auth`'s warning line); `failed` (a 401/500/network
fault) and `unmappable` (Meta omitted one of the two ids) are counted beside the two outcomes so
the success rate cannot overstate itself. The owner accepted the orphan rate on the evidence of
these counters; revisit it only on that evidence.
