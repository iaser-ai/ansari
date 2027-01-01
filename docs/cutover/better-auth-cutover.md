# Better Auth cutover: the window runbook (spec 300)

The production cutover from `apps/api`'s legacy JWT auth to `apps/auth` (Better Auth). Read
it whole before the window. Every step names the file it runs, the commit it is applied from,
a **check** that is mechanical (a command and the output it must show) and the **abort**
action if the check fails. Rollback, within 24 hours, is [`rollback.md`](rollback.md). The
operator SQL is described in
[`apps/auth/scripts/cutover/README.md`](../../apps/auth/scripts/cutover/README.md).
The commands alone, in order, are in [`deploy-guide.md`](deploy-guide.md).

**A backend-only release (owner, 2026-11-21; #416).** The production window releases `apps/api`
and `apps/auth`. Production web **stays on `legacy/frontend-web`**, served by the legacy web
service, which is the only web service in production. `apps/frontend` is **not** released to
production in this window, and nothing in this runbook swaps the web app. The production `auth`
service and its `auth.askansari.ai` domain stay serving through the window and any rollback, and the auth schema
(`0000_auth_schema`, `0001_api_key`) was applied ahead of it. The user copy, the app migrations
`0009` to `0011` and the admin grants stay in the window. The record is
[`release-record.md`](release-record.md).

**What the promotion carries (measured 2026-11-21).** `main` is **not** "current except for spec
300". It is the 2026-09-24 release (`debee8e8`, PR #180) plus the #383 hotfix (PR #384, merged
2026-11-13): `origin/main` is `27531c8f`. `git rev-list --count origin/main..origin/develop`
printed `1469` against `develop` at `3a30749c`, and `git rev-list --count origin/develop..origin/main`
printed `0`, so step 10's push is a fast-forward that promotes **all** of those commits, spec 300
among them. Re-measure both counts on the day, against the commit being promoted, and record them.
The app journal of `origin/main` ends at `0008_model_provenance` and `develop`'s at
`0011_better_auth_window`, so step 7's three files are the whole app-schema difference.
`legacy/frontend-web` is identical on both (`git diff --stat origin/main origin/develop -- legacy/frontend-web`
prints nothing). What the push deploys is **not established**: on 2026-11-21 Railway posted
nothing for any service for about five minutes after it, and production `backend` was then
deployed by hand (step 10, "What happened after the push"). Step 11 waits for, and if needed
deploys, `backend` and `auth` at the promoted commit. Not established either: whether the legacy
web service rebuilds (watch paths are dashboard configuration); if it does, it builds the same
sources.

> **2026-11-21, after the window:** the counts above are the pre-window measurement. The window
> promoted `c314fa59` over `b1b6ddf0` (1,484 commits, 0 `main`-only, measured before the push), so
> `origin/main` is no longer `27531c8f` ([`release-record.md`](release-record.md), "the production
> window, as run").

**The operator environment (spec H-8).** Every database step runs on **the owner's machine**, in
one terminal session, through **Railway's Tailscale forwarder** (docs.railway.com, "Set up a
Tailscale forwarder"), from a checkout of the commit being deployed (step 10 checks it).

**The forwarder.** A Railway service in the environment being cut over (staging for the
rehearsal, production for the window) that joins the owner's tailnet and relays ports to the
databases' private hosts. One forwarder, two mappings:

```
CONNECTION_MAPPING_1=5432:<app-postgres>.railway.internal:5432    # the app database
CONNECTION_MAPPING_2=5433:<auth-postgres>.railway.internal:5432   # the auth database
```

MagicDNS is on, this machine uses Tailscale DNS, and the tailnet ACL lets only this machine
reach the forwarder, on those two ports. The forwarder service has **no public networking and no
domain** in Railway, and its Tailscale auth key is a **tagged** key, scoped by that ACL, that
exists only as the forwarder service's `TS_AUTHKEY` variable. Both URLs name the **same**
forwarder, its machine name (which Railway derives from the project, environment and service),
and differ by the mapping's port:
`postgresql://postgres:<password>@<project>-<environment>-tailscale-forwarder:5432/railway` for
the app database, `:5433` for the auth database. The scripts refuse two different hosts, and any
host that is not the forwarder of `CUTOVER_ENV`'s environment, so a URL pasted from the other
environment is refused before anything runs. After the window, remove the forwarder service and
revoke its key (step 16): it keeps its machine identity across restarts (`TS_EPHEMERAL=false`).

The auth image carries no Postgres client: the cutover tooling runs from this checkout, once,
and nowhere else.

```bash
tailscale status                                   # up, and the environment's forwarder is listed
cd <repo>                                          # at the commit being deployed (staging: the cutover PR's head)
set +o history                                     # shell history off for this session
export CUTOVER_ENV=production                      # staging in the rehearsal; read it back aloud
echo "$CUTOVER_ENV"                                # say the word aloud before going on
read -rs APP_DATABASE_URL && export APP_DATABASE_URL     # pasted at the prompt, never typed as a command
read -rs AUTH_DATABASE_URL && export AUTH_DATABASE_URL
```

- **The hosts.** Each URL's host is the forwarder's MagicDNS name,
  `<project>-<environment>-tailscale-forwarder` (Tailscale may add `-<n>`; the full
  `.<tailnet>.ts.net` form is accepted too): `copy.sh`, `complete-tombstones.sh` and the
  rehearsal seed refuse Railway's public TCP proxy (`*.proxy.rlwy.net`), `<name>.railway.internal`
  (it resolves only inside Railway), IPs and every other host. The seed also requires staging's
  forwarder (`<project>-staging-tailscale-forwarder`). They also refuse a `psql` that is not
  major 18, and stdout that is not a terminal (`apps/auth/scripts/cutover/operator-env.sh`).
- **TLS on the path.** Append `sslmode=require` to both URLs, then
  `psql "$APP_DATABASE_URL" -X -At -c "select ssl from pg_stat_ssl where pid = pg_backend_pid()"`
  (and the same for `$AUTH_DATABASE_URL`) must print `t`. The forwarder relays plain TCP, so TLS,
  when Postgres offers it, runs end to end through it (`verify-full` would fail on the forwarder's
  name; `require` does not check the name). **If Postgres refuses TLS on this path,** drop
  `sslmode=require`, record that in the release record, and rely on the tunnel: the hop from this
  machine to the forwarder is inside Tailscale's WireGuard encryption, and from the forwarder on
  the connection stays on Railway's private network. The scripts then print a TLS warning,
  which is expected.
- **What passes through this machine.** The copy (step 6) streams every email and bcrypt hash
  from the app database into the auth database through a pipe in this session's memory. Nothing
  is written to a file (`02`'s import table is `TEMP`), and the scripts print counts and
  checksums only.
- **The operator scripts** run from the same checkout:
  `(cd apps/auth && DATABASE_URL="$AUTH_DATABASE_URL" pnpm exec tsx scripts/grant-admin.ts …)`
  (and `ban-user.ts`). They need no `psql`, and they also run in the auth image.
- **The checkout is a fresh clone in a new empty directory, at the commit being promoted**
  (#416), the one step 1 records: never an existing checkout or a builder worktree. Before
  anything else, verify the checkout.
  `<recorded commit>` is the full hash in the release record:

  ```bash
  git clone <repo URL> <new empty directory> && cd <new empty directory>
  git checkout --detach <recorded commit>
  [ "$(git rev-parse HEAD)" = "<recorded commit>" ] && echo checkout-at-recorded-commit
  [ -z "$(git status --porcelain)" ] && echo clean-tree
  ls apps/auth/scripts/cutover/auth-journal.mjs packages/auth/drizzle/0001_api_key.sql
  pnpm install --frozen-lockfile
  ```

  The clone goes into a **new, empty** directory, never an existing checkout. The checks print
  `checkout-at-recorded-commit` and `clean-tree`, and `ls` lists both files with no error.
  `pnpm install` is there because the operator scripts run through `pnpm exec tsx`, which a
  fresh clone does not have yet. The `clean-tree` line is run again at step 5, just before the
  first repo script runs (`auth-journal.mjs`). The owner confirmed this line on 2026-11-21, as a
  narrowing of the 2026-10-19 "no clean-checkout gate" decision: the operator runs the line, and
  the scripts still check nothing.
- **No edits in the checkout during the window.** Nothing checks the checkout after this, so an
  edit made mid-window would run unnoticed.
- **The session ends with the window:** `exit` the shell, which takes the URLs with it. They are
  never set on a service and never written to a file.

**A dry run before the window (optional).** From this same operator environment,
`apps/auth/scripts/cutover/copy.sh --dry-run` runs step 6's copy, guards and audits against the
real databases and commits nothing. An auth database with no schema gets the `0000` baseline inside
the rolled-back transaction, so step 1's empty-database check still holds, and the script checks
that it does. It streams every production email and hash through this machine like the real copy, so it
is never run casually: only under the full operator checks and step 1's hygiene checklist, in the
same session discipline as the real copy. Its timing previews step 6's. It is not a step of the window: in the window,
step 6 runs `copy.sh` without the flag. Step 6 recommends running it once more just before that
copy, in the window's session (the owner did on 2026-11-21).

> **Production, 2026-11-21:** production's auth journal is already applied
> ([`release-record.md`](release-record.md)), so there the dry run finds the schema and adds no
> baseline; it still leaves zero users and accounts behind, which `copy.sh` checks.

**`psql`.** Every `psql` that applies a migration is `psql -X -v ON_ERROR_STOP=1 --single-transaction -f <file>`:
with both flags, a failed statement stops the run **and** rolls back everything before it. The
cutover scripts are the exception named in their README: they open their own transaction and
run without `--single-transaction`.

**Release record.** Keep one record for the window, in the release notes. It gets the promoted
commit, every SQL file with the commit it was applied from, `cutover_at`, every check's output
(counts and checksums only) and every decision taken.

> **Production, 2026-11-21:** the production record is [`release-record.md`](release-record.md);
> it already holds the early apply of the auth journal.

**Freeze.** From the merge of the cutover PR to the end of the production window, **nothing**
merges to `develop` except the staging rehearsal's docs-only evidence PR (owner amendment R-2).
So the staging rehearsal runs on exactly what production receives. Before its merge, the cutover
PR is brought current with `develop` and nothing else merges ahead of it: on staging the
scripts run from the PR head, and step 10 checks that the merge commit's tree equals it.

**Auto-deploy stays on (owner decision, 2026-10-19).** Railway deploys each service from its
branch on every push, and nothing turns that off: `backend` from `main` in production;
production `auth` from the branch step 1 records (`main` after the 2026-11-21 window, owner's
statement; when and how it became `main` is not established, step 1). What step 10's push itself
started on 2026-11-21 is not established (step 10, "What happened after the push"); the web
service too where its watch paths
match the push (dashboard configuration, not established from the repo; in production the web
service is legacy web, whose sources the promotion does not change). So the new code's
deploy **is** step 10: the promotion of `develop` to `main` (production), or the cutover PR's
merge to `develop` (staging). Everything the new code needs comes before it: the database steps
(3 to 8), the auth domain (9) and every variable it reads (step 1). The legacy `apps/api` keeps
serving until then, behind maintenance mode. Steps 3 to 10 are **one continuous session**: the
copy is the last thing before the promotion, so a legacy write between them stays a matter of
minutes. The release record holds the target duration, and step 10 records the actual time.

## Staging rehearsal (owner amendment R-2): this runbook, on staging, first

The branch is never deployed to staging ahead of its merge. **This whole runbook runs on staging,
from step 1, before production**, and its step 10 is the cutover PR's merge to `develop`, whose
auto-deploy brings up the staging `auth`, `backend` and web services. That run is the rehearsal,
recorded in [`rehearsal.md`](rehearsal.md).

Roles:
- the owner operates the Railway side
- the main architect prepares the filled-in staging command sheet from this runbook and checks
  every output
- the builder runs the client-side checks: the edge probes, the released mobile build, the admin
  analytics login, the stored-guest sign-in

The evidence lands as a docs-only PR to `develop`, and only then does the production window
promote `develop` (**waived for this window by the owner, 2026-11-21**: step 1, "Production
only"). Each step is run as written, except for these differences:

| Production | Staging rehearsal |
|---|---|
| Step 10 promotes `develop` to `main`; `backend` and `auth` must end on deployments of the promoted commit: step 11 waits for them and deploys by hand what does not appear (2026-11-21: `backend` by hand; what started `auth`'s deployment is not established; step 9 checks beforehand that `auth`'s serving code is the promoted commit's); production web is legacy web, which this release does not change | Step 10 **merges the cutover PR** to `develop`; Railway auto-deploys the staging services from `develop` |
| The scripts run from the `develop` tip about to be promoted | The scripts run from the **cutover PR's head**, current with `develop` (the freeze); step 10 checks that the merge commit's tree equals it |
| The operator environment, with production's URLs | The **same machine, forwarder setup and checkout path**, with staging's forwarder and URLs (the rehearsal proves this environment, not only the SQL); `CUTOVER_ENV=staging`, which the seed also requires |
| `api.askansari.ai`, `api-35.ansari.chat`; `auth.askansari.ai`; the production web domain | `api-staging.askansari.ai`; `auth-staging.askansari.ai`; the staging web domain. Service names are on main's sheet |
| The `auth` service has a live deployment and its domain attached, and keeps both (owner, 2026-11-21; [`release-record.md`](release-record.md)) | Staging `auth` already exists and runs the PIR #59 code: **remove its active deployment before step 9** (record its ID), so the domain attached in step 9 serves nothing until the merge deploys the new code |
| The auth database is created for the window, or found (C-4). **2026-11-21:** it exists and the auth journal is already applied ([`release-record.md`](release-record.md)); step 1 checks it holds no users and no accounts | It already exists, empty, on Postgres 18. Step 1's empty and version checks apply as written |
| The app database is production's | The staging app database (Postgres 18) with its **existing staging users**, no production restore (R-1), plus the anomaly seed below |
| Step 1 records the rollback targets: `backend`, the legacy web service and `auth` (deployment ID and commit, or none) | `backend`, the **staging web service** (it already serves `apps/frontend`) and `auth` (the PIR #59 deployment removed before step 9) |
| Step 2: the public maintenance notice | The team only; no public notice |
| Step 3 sets `MAINTENANCE_MODE=true` on the legacy web service, which then serves its maintenance build; step 13 sets it back to `false` on the same service. The web domain stays attached throughout, and there is no web swap (backend-only; owner 2026-11-21, #416, superseding the same day's detach). [`rollback.md`](rollback.md) steps 1 and 4 set and clear the flag the same way | Staging web **already serves `apps/frontend`**. Step 3 detaches its domain and step 13 re-attaches it, after the merge rebuilt it with `EXPO_PUBLIC_AUTH_URL`. Legacy web against the new `apps/api` is **not** part of this rehearsal ([`rehearsal.md`](rehearsal.md), residuals) |
| Step 9 **skips the attach** (the domain is already attached and serving) and expects `/health` `200`; steps 11 and 12 probe the production domains | `auth-staging.askansari.ai` attaches at step 9, after the admin roles and before the merge; its DNS record exists, unattached, before the run, and staging `backend`'s `AUTH_URL` is that domain before the merge. The staging domains are probed on **both paths**: via Cloudflare once the owner orange-clouds `api-staging` and `auth-staging`, and direct with `--resolve` ([`edge-check.md`](edge-check.md)). The staging verdict is recorded only after both paths are measured |
| Step 16 closes the window | Then the **rollback** is rehearsed ([`rollback.md`](rollback.md), all of it). Then the second forward run (rollback's restart procedure), so staging ends on `develop` with auto-deploy on |

**`cutover_at` on staging** is the staging app database's clock at step 3, as in production. In
the rollback rehearsal it marks the users to remove. The step 14 smoke test signs up a new user
after it, so the rollback has at least one user to remove, and must leave none behind.

**The seeded anomaly users** (`apps/auth/scripts/cutover/rehearsal-anomalies.ts`; staging only).
They are seeded from the operator environment after step 4 and before step 5. Every seeded
`created_at` is in the past, so the rollback never removes them. Step 6 then runs four times:

| Run | State | `copy.sh` must | Then |
|---|---|---|---|
| 1 | as seeded | **abort** on the collision (`1 normalized email(s) are held by more than one row`); `auth.users` and `auth.account` hold 0 rows; no `import_users` table | `rehearsal-anomalies.ts resolve-collision \| psql …` |
| 2 | collision removed | **abort** on the non-bcrypt hash (`1 row(s) have a hash that is not bcrypt $2a$/$2b$ of length 60`); auth still empty; no `import_users` table | `rehearsal-anomalies.ts resolve-hash \| psql …` |
| 3 | that row removed | **abort** on the NULL timestamp (`1 row(s) have a NULL created_at or updated_at`); auth still empty; no `import_users` table | `rehearsal-anomalies.ts resolve-null \| psql …` |
| 4 | all resolved | **pass**: `copy.sh: audit OK`, the six lines identical | continue at step 7 |

After the pass:
- the mixed-case row signs in with its address in upper case
- the `$2a$` and `$2b$` rows both sign in
- the legacy admin gets `role = 'admin'` in step 8, and `05` lists it
- the guest signs in
- `system_domain_rows|0`

The exact commands and the result tables are in [`rehearsal.md`](rehearsal.md). After the second
forward run, `rehearsal-anomalies.ts remove | psql …` deletes the seeded rows.

## Empty the production auth database: drop and re-apply

**Production only (owner, 2026-11-21).** Production `auth` stays live through the window and
through a rollback, so **the production auth database is never left without its schema**. Every
drop runs **in one transaction** with the whole auth journal: every file of
`packages/auth/drizzle/meta/_journal.json`, in order, fed with the drop to a single
`psql --single-transaction`. Every production abort or rollback that empties the auth
database runs this procedure by name. Staging empties with the drop alone
(`psql "$AUTH_DATABASE_URL" -X -c 'DROP SCHEMA auth CASCADE'`).

> **Since 2026-11-21, after the window: the drop deletes the production service keys.** The
> production auth database holds the `whatsapp` and `ansari-mcp` service users and their keys.
> Warn the owner before running this: afterwards both keys are created again by
> [`service-keys-runbook.md`](service-keys-runbook.md) (never before a `copy.sh: audit OK`), and
> `AUTH_WHATSAPP_API_KEY` and `ANSARI_API_AUTHORIZATION` are replaced
> ([`rollback.md`](rollback.md), "Service keys", (c)).

Why, read from the code:
- `/health` answers `200` on `select 1` alone (`apps/auth/src/routes/health.ts`), so it stays `200`
  with **no** auth schema. It proves nothing here.
- The boot check refuses to start when `auth.apikey` is missing (`apps/auth/src/boot.ts`,
  Postgres `42P01`; `apps/auth/src/index.ts` exits). So any restart of `auth` after a drop
  crash-loops until the journal is applied again.

From the operator environment, in the window checkout (the promoted commit). **Unless step 9's
`auth-tree-matches` has printed** (an abort at step 5, 6, 7 or 9), `auth` may run other code, so
first prove that the journal it expects is this checkout's (`<auth running commit>` is step 1's
record):

```bash
git cat-file -e <auth running commit>^{commit} && echo commit-present
git diff --quiet <auth running commit> HEAD -- packages/auth/drizzle && echo journal-matches
```

Both lines must print. Then, in **one transaction**, the drop and every journal file in order:

```bash
F="$(node apps/auth/scripts/cutover/auth-journal.mjs files)" && C="$(node apps/auth/scripts/cutover/auth-journal.mjs check)" && [ -n "$F" ] && [ -n "$C" ] && { echo "set lock_timeout = '5s';"; echo 'DROP SCHEMA auth CASCADE;'; cat $(printf '%s\n' "$F"); printf '%s\n' "$C"; } | psql "$AUTH_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction
set -o pipefail
node apps/auth/scripts/cutover/auth-journal.mjs check | psql "$AUTH_DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1
psql "$AUTH_DATABASE_URL" -X -At -c "select (select count(*) from auth.users) + (select count(*) from auth.account)"
curl -s -o /dev/null -w '%{http_code}' https://auth.askansari.ai/api/auth/jwks
```

**One transaction.** psql wraps everything it reads in one `BEGIN`/`COMMIT`
(`--single-transaction`), and `ON_ERROR_STOP` stops at the first error. Three guards keep the
drop from committing without the journal:
- The file list and the check SQL are captured first, and both must be non-empty. With an empty
  list, `cat` would read the terminal.
- `cat $(printf '%s\n' "$F")` splits the list into one argument per file in zsh as well as in bash
  (zsh does not split a bare `$F`).
- **The journal check runs inside the same transaction**, last. If any journal object is missing
  (a `cat` that failed part-way, a file that did not apply), it raises and everything rolls back.
  This was measured on PGlite 0.5.4 (Postgres in WASM, not psql against a server), from the
  applied 2026-11-21 state with one user: the journal without `0001` raised `auth journal check:
  not applied: 0001_api_key` and rolled back, leaving the user in place; no journal at all rolled
  back the same way; the full journal committed with zero users.

Neither journal file holds anything that cannot run inside a transaction (no `BEGIN`, `COMMIT` or
`CONCURRENTLY`; each already runs alone under `--single-transaction` at step 5). `lock_timeout`
makes the drop fail fast instead of queueing behind the live service's queries.

- **On success:** `SET`, a `NOTICE` that the drop cascades, `DROP SCHEMA`, one line per statement
  of the journal (`CREATE SCHEMA`, `CREATE TABLE`, …), the check's table (every tag `t`), `DO`, and exit
  `0`.
- **On failure:** an `ERROR` line and a non-zero exit. The transaction rolled back, so **nothing
  changed**: the old schema and its rows are still there, and `auth` serves as before. Fix the
  cause and run it again.

**Restart after the re-apply: not needed, from the code.** The running process keeps its
connection pool. Our code makes no named prepared statements (no `.prepare(` under
`packages/auth/src` or `apps/auth/src`). better-auth (1.7.7, and still at 1.7.29) reads the signing key from
`auth.jwks` on every sign (`plugins/jwt/sign.mjs`, through its adapter), and its JWKS endpoint
creates a new key pair when the table is empty (`plugins/jwt/index.mjs`). The drop empties
`auth.jwks` and every session. [`release-record.md`](release-record.md)'s JWKS 500 before the
first apply and 200 after it does not decide this: then there was no schema at boot, so the
process could not start, and whether a restart came between the two was not recorded.
**Fallback:** if the JWKS probe does not print `200`, redeploy `auth`'s current deployment once
from the dashboard (the same commit), record the new deployment ID in the release record, then
repeat the last four lines.

**Check:** the journal check prints `<tag>|t` for every file `files` lists, in order (no output at
all is a failure); the users-and-accounts count prints `0`; the JWKS probe prints `200`. Not
`/health`.

**Consequences.**
- The apply record in [`release-record.md`](release-record.md) **stays true**, because the schema
  is applied again. Add a dated entry: the drop, the re-apply, the commit and the check's output.
  "Reverse the apply record" applies **only** to a drop that is not followed by this re-apply:
  staging, or an explicit owner decision.
- A second attempt in production then runs step 5 as **check only** (its production note).

## 1. Preconditions (all must hold; any missing → do not start)

- **What the promotion carries is measured and recorded** (#416; the top of this runbook). The
  earlier precondition here, that `main` is current except for spec 300, is **false**. `main` is
  the 2026-09-24 release plus the #383 hotfix, and the promotion carries every commit of
  `origin/main..<commit being promoted>`. Record that count, the `origin/main` commit, and the
  commit of the `backend` deployment that is serving (the rollback target below). That deployment
  is the `apps/api` serving during steps 3 to 9. Step 7's table is derived from `origin/main`'s
  code. If the recorded `backend` commit is not `origin/main`'s tip, re-derive the table against it
  before starting.
- **The rollback targets are recorded, before anything changes.** In the release record, write
  the **current Railway deployment ID and its commit** for the `backend` service, the legacy web
  service and the `auth` service (`none` if it has no deployment; production, 2026-11-21: it has
  one, see [`release-record.md`](release-record.md)). On staging there is no legacy web, so record
  the staging web service instead. In production, rollback step 3 returns only `backend` to its
  recorded deployment. Legacy web stays on the maintenance build until rollback step 4 builds it
  again with the flag off. The recorded web deployment ID is kept as the record of the pre-window
  build, and as rollback step 4's last option (c). Production `auth`'s ID is recorded for the record. It serves
  on this same deployment (or on the one step 9 had the owner redeploy, whose ID is then recorded)
  until a deployment of the promoted commit replaces it (step 11; on 2026-11-21 one went live at
  11:23:18Z, what started it is not established); from then on it is on that deployment.
  Rollback leaves it where it is (owner, 2026-11-21; [`rollback.md`](rollback.md) step 3). On staging, rollback step 3 returns
  all three to exactly these. Rollback always uses these recorded IDs, never one picked by eye from
  a list that by then has new entries.
- **Production: legacy web's maintenance switch is ready** (owner, 2026-11-21; #416, PR #418). The
  legacy web service takes itself offline at step 3 with its own build-time `MAINTENANCE_MODE`
  (`legacy/frontend-web/Dockerfile:18,30`, read by `src/utils/getEnv.ts`). No test checks that the
  legacy web sources still honour the flag (#462: no check reads the contents of a file under
  `legacy/`), so before relying on it, read those two Dockerfile lines and
  `legacy/frontend-web/src/app/_layout.tsx` at the web commit recorded above and confirm the flag
  still reaches the build and still returns the maintenance screen. Then:
  - **Its live deployment carries the switch:** for the web commit recorded above,
    `git cat-file -e <web commit>:legacy/frontend-web/src/components/MaintenanceScreen.tsx && echo web-has-switch`
    prints `web-has-switch`. The switch reaches the service when #418's merge to `main` deploys
    it. If it does not print, do not start.
  - **The sources a web rebuild would build are the recorded ones:**
    `git fetch origin && git diff --quiet <recorded web commit> origin/<web deploy branch> -- legacy/frontend-web && echo web-sources-match`
    prints `web-sources-match` (`<web deploy branch>` is the branch recorded for the web service
    below). Steps 3 and 13 rebuild from a commit this runbook cannot name; this makes that not
    matter for legacy web.
  - **`MAINTENANCE_MODE` is absent or `false` on it now**, and it is a **service variable of the
    legacy web service**, never a shared variable. A shared `MAINTENANCE_MODE` would couple web to
    `backend`, whose flag goes off at a different step (web at 13, `backend` at 15). Only the
    owner can see this in the dashboard: record it. **No `EXPO_PUBLIC_MAINTENANCE_MODE` variable is
    left on the service** (it has no effect, step 3; an operator set one with a quoted value on
    2026-11-21 and nothing happened): remove it if present. Step 3's **OFF check**, run now on the
    public web domain, prints `web-flag-OFF`: only `("")` or `("false")` pass (production showed
    `t("")` on 2026-11-21). `(void 0)` there means the deployed image was not built through the
    Dockerfile's `ARG`-to-`ENV` mapping (`legacy/frontend-web/Dockerfile:30` always sets it), so
    the flag would do nothing: **do not start**. Record its output, and `web_flag`'s raw line.
  - **Its `EXPO_PUBLIC_API_V2_URL` is an absolute api origin** (`https://…/api/v2`), as
    `legacy/frontend-web/dotenv.example` shows. The value is in the dashboard only: the owner
    confirms it and records it. Step 3's residual rests on it.
- **Each service's deploy source is recorded from the dashboard** (#416), for `backend`, `auth`
  and the web service: the branch it deploys from, its auto-deploy setting, its Dockerfile path,
  and the commit it runs now (`<auth running commit>` below, in full). **Production `auth`'s
  source branch is `main` after the 2026-11-21 window** (owner's statement). Before the window the
  owner's statement was that it deploys from `develop`, and this line said so, with "step 10's
  push to `main` starts no `auth` deployment". What is measured (Railway's commit statuses on the
  promoted commit `c314fa59`, [`release-record.md`](release-record.md)): after the push Railway
  posted nothing for any service for about five minutes; at 11:22:47Z "ansari-backend - auth-prod"
  went pending, in the same second as `mcp` and `whatsapp`, and at 11:23:18Z success
  ("auth.askansari.ai"). **Not established:** whether that deployment was started by the push or
  by a dashboard action (for example a source-branch change), and when the source became `main`.
  On the `develop` push of the same commit (11:07:26Z), `auth-prod` posted "No deployment needed
  - watched paths not modified", and production `mcp` deployed (`mcp.askansari.ai`, 11:07:43Z):
  both services were then evaluating `develop` pushes. So the runbook does not
  assume the push deploys `auth`: step 11 waits for a deployment of the promoted commit and
  deploys it by hand if none appears, and step 16 confirms the source branch and records the
  deployment. Not established either: how `auth`'s pre-window deployment came to run code
  `origin/main` then lacked (`git cat-file -e 27531c8f:apps/auth/Dockerfile` fails); only the
  dashboard history shows it.
  This line describes the **first attempt**. A second attempt after a rollback starts from the
  state the rollback left (auto-deploy off): see [`rollback.md`](rollback.md), "A second
  attempt", production overrides.
- **`develop` is frozen for the window** (the freeze above), so that step 10 promotes exactly what
  steps 3 to 9 ran from. If step 1 records `auth`'s source as `develop`, a push to `develop`
  during the window would also redeploy production `auth`.
- **The commit being deployed is recorded:** in production, the `develop` tip about to be
  promoted (the cutover PR's merge, or a later `develop` commit carrying no migration); on the
  staging run, the cutover PR's head, current with `develop`. Steps 3 to 9 run from a checkout of
  it, and step 10 checks that what deploys has the same tree.
- **Production only: the rehearsal precondition is waived for this window** (owner, 2026-11-21).
  The owner states the staging rehearsal was run end to end, and waives for this window the
  written evidence, the security architect's verdicts and the same-commit requirement (it was to
  be this runbook, the rollback and the second forward run, on staging, from the same commit,
  passed, with the verdicts given and the docs-only evidence PR merged). **The consequence:**
  [`rehearsal.md`](rehearsal.md)'s result rows are blank and the staging edge verdict was never
  recorded. So the edge properties are first measured live at steps 11 and 12, where the security
  architect decides whether the window goes on. Legacy web against the new `apps/api` has not been
  run either, and step 12a is not available in production: steps 13 and 14 are the first time,
  alongside real users (owner, 2026-11-21). On the staging run itself, this item reads:
  the cutover PR is approved, current with `develop`, and not yet merged.
- **The operator machine (spec H-8), checked before anything changes:**
  - full-disk encryption is on;
  - `CUTOVER_ENV` is set to this window's environment (`production`; `staging` in the
    rehearsal) and **read back aloud**; the scripts refuse any other value, and any host that is
    not `<project>-$CUTOVER_ENV-tailscale-forwarder`;
  - the Tailscale forwarder is up: `tailscale status` lists this environment's forwarder, and
    both URLs' hosts are that one name, `<project>-<environment>-tailscale-forwarder` (never
    `*.proxy.rlwy.net`, never another environment's forwarder);
  - the forwarder service has no public networking and no domain in Railway's dashboard, and its
    Tailscale auth key exists only as that service's `TS_AUTHKEY` variable, as a tagged key
    scoped by the ACL to this machine and ports 5432 and 5433;
  - each URL reaches its own database, and the two are different clusters (a swapped mapping, or
    one database mapped twice). In both environments:
    - `psql "$APP_DATABASE_URL" -X -At -c "select to_regclass('public.users')"` prints `users`;
    - `psql "$AUTH_DATABASE_URL" -X -At -c "select to_regclass('public.users')"` prints an empty
      line (NULL);
    - `psql "$APP_DATABASE_URL" -X -At -c "select system_identifier from pg_control_system()"` and
      the same for `$AUTH_DATABASE_URL` print two **different** numbers.

    Then, by environment:
    - **Production** (the auth journal was applied ahead of the window;
      [`release-record.md`](release-record.md)):
      `psql "$AUTH_DATABASE_URL" -X -At -c "select count(*) from information_schema.schemata where schema_name = 'auth'"`
      prints `1`; the journal check
      (`set -o pipefail; node apps/auth/scripts/cutover/auth-journal.mjs check | psql "$AUTH_DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1`)
      prints `0000_auth_schema|t` and `0001_api_key|t`; and
      `psql "$AUTH_DATABASE_URL" -X -At -c "select (select count(*) from auth.users) + (select count(*) from auth.account)"`
      prints `0`.
    - **Staging, and any environment without an early apply:** the auth database is empty (the
      baseline lands at step 5): the same `auth` schema count prints `0`.
  - TLS on that path is probed and recorded (the operator environment section): `sslmode=require`
    with `pg_stat_ssl` printing `t`, or the recorded reason for going without it;
  - the URLs are entered with `read -rs` only: never typed as a command, never in a file, a note
    or a clipboard manager's history (turn it off before copying from the Railway dashboard);
  - shell history is off for the session (`set +o history`; the scripts also turn it off);
  - no terminal session recording: no `script`, no asciinema, no iTerm2 (or other terminal)
    session logging;
  - screen sharing is off for the whole window;
  - the session is closed (`exit`) at the end of the window.
- The phase 13 image check passed: `docker build -f apps/auth/Dockerfile .`, run as the image's
  `node` user, `./node_modules/.bin/tsx scripts/grant-admin.ts --list` inside it.
- Baselines B-1 to B-4 are recorded in [`baselines.md`](baselines.md). The staging edge check's
  verdict is recorded ([`edge-check.md`](edge-check.md)); it selects no mode any more (spec H-4:
  per-email is the only mode), but `apps/api`'s per-IP limits on the layer rest on it.
- The owner has approved the **admin list** (by address), from `00-preflight-app.sql`'s
  inventory.
- **Postgres 18 on both servers, so the cutover runs 18 to 18.** The production app database
  has been upgraded from 17 to 18 (Railway's native upgrade, **before** this window, never inside
  it), and the auth database runs on 18. From the operator
  environment, `psql "$APP_DATABASE_URL" -X -At -c "select version()"` and
  `psql "$AUTH_DATABASE_URL" -X -At -c "select version()"` both report `PostgreSQL 18`, and
  `psql --version` on this machine reports 18 (the scripts refuse any other major).
- **The auth database holds no users**, checked mechanically against `AUTH_DATABASE_URL`:
  - **Production:** `psql "$AUTH_DATABASE_URL" -X -At -c "select (select count(*) from auth.users) + (select count(*) from auth.account)"`
    prints `0` (the schema is applied, see above), and step 5 runs only the journal check.
  - **Staging, and any environment without an early apply:**
    `psql "$AUTH_DATABASE_URL" -X -At -c "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')"`
    prints `0`. Step 5 then applies the whole auth journal as written.
- Every **collision** the preflight lists is decided and resolved (the copy and `0011` abort on
  any), the preflight shows no NULL `created_at`/`updated_at` (the copy aborts on any: it
  copies timestamps exactly), and `not_bcrypt = 0` (the copy aborts on any hash that is not
  bcrypt `$2a$`/`$2b$` of length 60: apps/auth would send it to scrypt and the user could not
  sign in).
- **No web precondition.** `apps/frontend`'s pages (phases 10b #304 and 10c #306, and #307) and
  its web image's build guard (#317, parent #305) were preconditions only while `apps/frontend`
  replaced legacy web in this window. In the backend-only release (owner, 2026-11-21) they are
  not. Production web stays legacy web, which has its own reset-password page
  (`legacy/frontend-web/src/app/(public)/reset-password.tsx`) and delete-account page
  (`legacy/frontend-web/src/app/(app)/delete-account.tsx`).
- **Auto-deploy is ON for `backend`, the web service and `auth`, and stays on** (owner decision,
  2026-10-19). The next deploy of `backend` and `auth` is at step 10 or 11 (step 11 deploys by hand
  what the push does not start; on 2026-11-21 that was `backend`); the web service's is too
  only if its watch paths match the push (not established; legacy web's sources do not change).
  So **every variable the new code reads is set before step 3** (below), and nothing is pushed to the deploying branch between step 3 and step
  10 except step 10 itself. Applying a variable change in Railway redeploys the service's current
  deployment, so the `backend` edits restart the legacy api: make them at a quiet hour the day
  before, and check its health afterwards. In production the legacy web service also rebuilds at
  steps 3 and 13, when its `MAINTENANCE_MODE` changes: the value is baked in at build time, so a
  change rebuilds and redeploys the service and takes effect only when the new deployment is live
  (`legacy/frontend-web/README.md`, "Maintenance mode"). Which commit that rebuild uses is not
  established (dashboard behaviour). `legacy/frontend-web` is identical on `main` and `develop`, so
  either way it builds the same sources.
- Railway (main architect's runbook section): the `auth` service exists with its variables set
  (see `docs/self-hosting.md`; `auth` has no `ADMIN_EMAILS`: spec H-7); one port, `PORT=3100`;
  its own Postgres with snapshots or PITR **on**. Then, by environment:
  - **Production (owner's decision, 2026-11-21; [`release-record.md`](release-record.md)):**
    `auth` **has** a live deployment and `auth.askansari.ai` **is attached**, and both stay so
    through the window. Check: `curl -s -o /dev/null -w '%{http_code}' https://auth.askansari.ai/health`
    prints `200`, and the deployment's ID and commit are in the release record (above). The auth
    database holds the applied auth journal and no rows.
  - **Staging, and any environment without that decision:** **no domain yet** and **no active deployment**
    (staging: the PIR #59 deployment is removed, its ID recorded above). The auth database is
    **empty** (no schema yet).
- **In both environments, the variables:** neither `auth` nor `backend` carries
  `AUTH_INTERNAL_SECRET`, `AUTH_INTERNAL_URL` or `INTERNAL_PORT` (spec H-1: there is no internal
  hop). `backend` has the four variables the new code requires in production (it does not boot
  without them), read from its first deploy in step 10: `AUTH_URL=https://auth.askansari.ai` (the
  public domain), `AUTH_JWT_ISSUER=https://auth.askansari.ai` (set separately),
  `AUTH_JWT_AUDIENCE` and `AUTH_LAYER_ORIGIN=https://api.askansari.ai`, the last two equal to
  `auth`'s; and `MAINTENANCE_MODE=false` (step 3 sets it). `auth` has every variable
  `packages/auth/src/env.ts` requires, including `RESEND_API_KEY` and `FRONTEND_URL` (it now
  sends the reset emails). **`FRONTEND_URL` on `auth` is the web origin, which legacy web
  serves.** Legacy web and the new web share one origin (owner's statement, 2026-11-21), so the
  value needs no change. `auth`'s reset link is `${FRONTEND_URL}/reset-password?token=<token>`
  (`packages/auth/src/reset-email.ts`), and it lands on legacy web's `(public)/reset-password`
  page. That page reads `?token=` (`legacy/frontend-web/src/hooks/useTokenFromUrl.ts:5`,
  `src/app/(public)/reset-password.tsx:29`) and posts it as `reset_token` to
  `/api/v2/reset_password` (`src/services/UserService.ts:50,59`).
- **`MCP_COMPLETE_KEY_MODE=log-only` on `backend` is confirmed before the window** (#416). It is
  already set on the production `backend` service (owner's statement, 2026-11-21, not verified
  from the repo). Confirm it in the dashboard on the day and record it. This is a precondition
  to confirm, not a window step: setting it inside the window would redeploy `backend`. **No
  service key is issued in this window** (end of step 8), so after step 10 `log-only` is the only
  thing that keeps `mcp.ansari.chat` and the agent skill served: both send no key (#409), and an
  absent value means `enforce` (`apps/api/lib/config.ts`, `mcpCompleteKeyMode`), which answers
  every such call with 401. **If the variable is absent, or `enforce`, do not start.**
- **WhatsApp is out of this window** (owner's decision, 2026-11-21; #336 open). Not established:
  what serves production WhatsApp today. `origin/main` has no `legacy/whatsapp` and no WhatsApp
  reference under `apps/api/src` or `apps/api/lib` (`git grep -i whatsapp origin/main -- apps/api/src apps/api/lib`
  prints nothing; the same pattern on `origin/main` matches the `ansari-3-announce.md` files under
  `legacy/`, so it can match). **Since 2026-12-19 this is settled:** production WhatsApp is
  `apps/whatsapp` (the TypeScript service, #358), and `legacy/whatsapp` is deleted.
- **`backend` keeps its legacy variables** `JWT_SECRET`, `ACCESS_TOKEN_EXPIRY_HOURS`,
  `REFRESH_TOKEN_EXPIRY_HOURS`, `ADMIN_EMAILS` and `RESEND_API_KEY` until the
  contract PR, and `FRONTEND_URL` for good (since #319 the new code requires it too, for share links): the legacy code serves until step 10, and the rollback redeploys it. It does not
  boot without `JWT_SECRET`, and its admin access and reset emails need the others.
- `CORS_ORIGIN` on `auth` lists the **real web origins** (`packages/auth/src/env.ts` requires
  it). No CI check can see this. In this release no production web client calls `auth`
  directly: legacy web sends its requests to one base URL, `EXPO_PUBLIC_API_V2_URL`, which is
  `apps/api`. Its readers include `legacy/frontend-web/src/services/ApiService.ts:35`,
  `ChatService.ts:19`, `UserService.ts:11`, `store/slices/authSlice.ts:134` and
  `utils/getEnv.ts:11` (`git grep -n EXPO_PUBLIC_API origin/develop -- legacy/frontend-web/src`
  lists every reader; `src/env/index.ts:2` reads `EXPO_PUBLIC_API_URL` instead, and no import of
  that module was found). A wrong value would fail a browser client that signs
  in at `auth` itself (`apps/frontend`, on staging).
- **The web service needs no change** before the window (backend-only, owner 2026-11-21). The production web
  service is legacy web. Its API base URL is baked in at build time
  (`legacy/frontend-web/Dockerfile:7,21`), and its value lives in the Railway dashboard, not in the
  repo. The `EXPO_PUBLIC_*` variables of `apps/frontend`'s web image are not set for this window.
  Its only change in the window is its own `MAINTENANCE_MODE`: `true` at step 3, `false` at step 13
  (production; see the switch's precondition above).
- **The auth domain's DNS record exists before the window.** Production (owner's decision,
  2026-11-21): `auth.askansari.ai` is attached and serving, and stays so; step 9 skips the attach.
  Staging and any environment without that decision: the **DNS record for `auth.askansari.ai` exists before the window and is not attached** (spec
  H-5): `dig +short auth.askansari.ai` answers (the Railway target, or Cloudflare's proxy if it is
  orange-clouded), and the `auth` service lists no custom domain. Step 9 attaches it.
- **The window's migrations are safe for the `apps/api` that is serving** while they apply
  (`origin/main`'s code in production, `27531c8f` when measured; the `develop` tip before the
  merge on staging): the table in step 7.

**Check:** each item ticked in the release record by name. **Abort:** postpone the window.

## 2. Comms and alert silencing

Post the maintenance notice: the time window; "you will be asked to sign in again"; and
"**accounts created and passwords changed during the maintenance window do not carry over**:
after it, sign up again, or reset your password again". Silence the uptime and Sentry alerts the
window would page on.

**Check:** the notice is visible; the alert silences are listed in the record.
**Abort:** none needed; un-silence if the window is postponed.

## 3. Maintenance mode on, web off, and `cutover_at`

The session of steps 3 to 10 starts here; record the time. Set `MAINTENANCE_MODE=true` on
`backend` (Railway redeploys its current deployment with it: the same commit, still the legacy
code). Then take web offline, by environment:
- **Production: `MAINTENANCE_MODE=true` on the legacy web service** (owner, 2026-11-21; #416, PR
  #418), set as a **service variable of that service**, never as a shared variable (step 1). The
  web domain stays attached. This supersedes the same day's earlier decision to detach the web
  domain here and re-attach it at step 13. The value is baked in at build time, so setting it
  rebuilds and redeploys the service, and web is offline only when that new deployment is live.
  Step 13 sets it back to `false` on the same service. The Railway variable is **`MAINTENANCE_MODE`**, with the value `true` typed **without quotes**.
  An `EXPO_PUBLIC_MAINTENANCE_MODE` set on the service has **no effect**: only the build argument
  `MAINTENANCE_MODE` reaches the build, and the Dockerfile's `ENV` line sets the `EXPO_PUBLIC_`
  name from it, overwriting anything else (`legacy/frontend-web/Dockerfile:18,30`). A quoted value
  (`"true"`) is not an on-value: the build shows the app.
- **Staging: detach the web domain from the staging web service.** It serves `apps/frontend`, which
  follows `backend`'s `MAINTENANCE_MODE` through `/api/v2/app-check` (#419): from this step until
  `backend`'s flag goes off at step 15, the staging web app shows the maintenance screen even with
  its domain attached. Step 13 re-attaches the domain to the same service.

Each web flag change is a **full image rebuild**: the `ARG` and `ENV` lines sit above `npm ci`
and the build in `legacy/frontend-web/Dockerfile`, so nothing is cached past them. Steps 3 and 13
each add a build to the window, and a rollback's steps 1 and 4 two more.

`backend`'s `MAINTENANCE_MODE` takes effect only once its redeploy is healthy: until then the
probe below prints `false`, which is not a failure; wait and re-run it. The web service's flag takes
effect only once its rebuild is live: until then the ON check below prints nothing; wait and
re-run it.

**The web flag checks (production web).** They read the flag from the bundle the web domain
serves. Define them once in the session (bash or zsh; the rollback defines the same three):

```bash
web_flag() {
  js="$(curl -fsSL "$1/" | grep -oE '/_expo/static/js/web/entry-[0-9a-f]+\.js' | head -1)" || return 1
  [ -n "$js" ] || return 1
  curl -fsSL "$1$js" | grep -oE 'MAINTENANCE_MODE:\(\)=>[A-Za-z_$][A-Za-z0-9_$]*\(("([^"\\]|\\.)*"|void 0)\)'
}
web_flag_on() {
  f="$(web_flag "$1")" && [ "$(printf '%s\n' "$f" | grep -c .)" = 1 ] &&
    printf '%s\n' "$f" | grep -qE '\(("true"|"True"|"1")\)$' && echo web-flag-ON
}
web_flag_off() {
  f="$(web_flag "$1")" && [ "$(printf '%s\n' "$f" | grep -c .)" = 1 ] &&
    printf '%s\n' "$f" | grep -qE '\((""|"false")\)$' && echo web-flag-OFF
}
```

- **The ON check:** `web_flag_on https://<web domain>` prints `web-flag-ON` and exits `0` only when
  the bundle's flag argument is exactly `("true")`, `("True")` or `("1")`.
- **The OFF check:** `web_flag_off https://<web domain>` prints `web-flag-OFF` and exits `0` only
  when it is exactly `("")` (the Dockerfile's argument with no variable) or `("false")`.
- Each exits nonzero and prints nothing otherwise: a quoted value (`"true"` typed with its quotes
  builds to `("\"true\"")`, which is OFF in the app but passes **neither** check), a bundle with no
  flag line or more than one, or a page that is not legacy web's export. **Empty output is
  inconclusive, never OFF.**
- **`(void 0)` passes neither, on purpose.** It means `EXPO_PUBLIC_MAINTENANCE_MODE` was absent
  at build: the image was not built through the Dockerfile, whose `ENV` line
  (`legacy/frontend-web/Dockerfile:30`) always sets it, to the empty string when the argument is
  unset. Such a deployment has a flag that does nothing. It is only the form of a local
  `expo export` with no variable. On the production domain, **do not start** (step 1) or go on.
- **Neither printing means stop**, and do not proceed on it. `web_flag https://<web domain>` prints
  the raw line, to see why.

Each step names the check it expects. The function name in the line is the minifier's, not part of
the check: `E` in this tree's builds, `t` in production's. Measured:
- on this tree, a local `expo export` showed `E("true")` with the flag on, `E(void 0)` without it,
  and `E("\"true\"")` with the value `"true"` quoted;
- the Docker image built with no `MAINTENANCE_MODE` showed `E("")`, and so did the image built with
  `--build-arg EXPO_PUBLIC_MAINTENANCE_MODE=true` (the wrong name has no effect);
- production, flag off, measured by main on 2026-11-21, showed `t("")`.

Against served copies of local builds, in bash and in zsh: flag on gave `web-flag-ON` only,
`false` (`E("false")`) gave `web-flag-OFF` only, and unset (`E(void 0)`), the quoted value and an
unreachable address gave neither (#416's PR).

Wait until **both** are live, with these, **before** taking `cutover_at`:

```bash
curl -s https://api.askansari.ai/api/v2/app-check -H 'Content-Type: application/json' -d '{"platform":"ios","native_application_version":"1.0.0","native_build_version":"1"}' | jq .maintenance_mode   # true
curl -s https://api-35.ansari.chat/api/v2/app-check -H 'Content-Type: application/json' -d '{"platform":"ios","native_application_version":"1.0.0","native_build_version":"1"}' | jq .maintenance_mode   # true
web_flag_on https://<web domain>                   # production: web-flag-ON
```

Then a fresh private window on the web domain (production) shows "Ansari is currently under
maintenance." on `/` and on `/login`. The Caddyfile's `no-cache` is the origin's header; this
fresh-window load is what proves a new load gets the maintenance build through whatever edge sits
in front.

**Fallback only, if the maintenance build cannot be produced (production):** the rebuild fails or
hangs, or `web-flag-ON` never prints. Then **detach the web domain from the legacy web service**,
the earlier mechanism, and tell the security architect. The detach stops new loads and reloads at
once, with the same open-tab residual (below). Step 13 then re-attaches it, and a rollback's step
4. This is not the procedure: use it only when the flag cannot take web offline.

Then take **`cutover_at`** from the app database's own clock:

```bash
export CUTOVER_AT="$(psql "$APP_DATABASE_URL" -X -At -c "select now()")"
echo "$CUTOVER_AT"                                 # into the release record
```

It is taken **here**, after maintenance is on and before the copy, so the rollback's "users
created at or after `cutover_at`" catches every user the window or the new code creates. A user
created while web was still rebuilding, before `cutover_at`, is a legacy user on the legacy api:
step 6 copies them, and a rollback keeps them.

**What maintenance mode covers (owner-accepted residual, 2026-10-19).** The legacy app asks
`/v2/app-check` at launch and shows its maintenance screen; the legacy `apps/api` itself keeps
serving every route until step 10. The owner's position: clients don't ignore maintenance mode,
so no legacy write is expected between the copy and the new code. If one happens anyway:
- a sign-up during the window has an app row and no auth account: the user signs up again at
  `apps/auth`, and the orphan-row procedure (below) clears the email conflict;
- a password change or reset during the window is not in the auth database: the user resets again.

**Measured on 2026-11-21: legacy clients keep registering under maintenance.** Between step 6's
dry run and the real copy, minutes apart and with both flags on (`backend`'s and legacy web's), the
copied user count rose from 87,825 to 87,829 ([`release-record.md`](release-record.md)). So the
expectation above did not hold: some client still signs up against the legacy `apps/api` during
the window. A sign-up before the copy is copied; **any sign-up between the copy and the new
`apps/api` going live (step 11) is an orphan app row**, handled as the first item above.

**What takes web offline, and what does not (owner, 2026-11-21).** Read from the tree:
- `backend`'s `MAINTENANCE_MODE` changes only the `/api/v2/app-check` answer. Its only readers are
  `apps/api/lib/config.ts`, which exposes it as `appVersion.maintenanceMode`, and
  `apps/api/src/app/api/v2/app-check/route.ts:21` (answered at `:26` and `:66`). The
  `apps/frontend` web app reads that answer too, and shows the maintenance screen on it
  (`apps/frontend/lib/app-check/`, #419). The list of readers in `apps/api` holds on
  `develop` and on `origin/main` (`git grep -n MAINTENANCE_MODE <ref> -- apps/api/lib apps/api/src`
  and `git grep -n maintenanceMode <ref> -- apps/api/lib apps/api/src`). No route refuses because
  of it: the api keeps serving every route.
- `legacy/frontend-web` never asks `app-check`:
  `git grep -n -i -E "app-check|app_check" <ref> -- legacy/frontend-web` prints nothing for
  `origin/develop` or `origin/main`. The same pattern on `legacy/frontend-app` finds its call
  (`src/services/ApiService.ts:181`), so the scan can match. `backend`'s flag therefore does
  nothing for legacy web, which is production's web app. `apps/frontend`, staging's web app, follows
  it (#419).
- **Legacy web's own flag (production).** The legacy web service's `MAINTENANCE_MODE` reaches the
  build as `EXPO_PUBLIC_MAINTENANCE_MODE` (`legacy/frontend-web/Dockerfile:18,30`) and is on for
  `true`, `True` or `1` only (`src/utils/getEnv.ts`, `parseMaintenanceMode`). When it is on, the
  root layout, which wraps every route, renders the maintenance screen in place of the whole app
  and never builds the store, whose start fetches `/users/me` (`src/app/_layout.tsx:78-91`). So
  **every route shows the screen and makes no api request**, `/reset-password` and
  `/share/<id>` included. Measured on a local build of this tree, flag on: `/`, `/login`,
  `/reset-password?token=…`, `/share/<id>` and `/chat/<id>` each showed "Ansari is currently under
  maintenance." with zero requests to the api (#416's PR). So **during the window, reset links and
  shared links opened on web land on the maintenance screen.**
- **It acts on page loads.** A load or reload after the maintenance build is live gets it:
  `index.html` is served `Cache-Control: no-cache` (`legacy/frontend-web/Caddyfile`).

**Residual: a tab loaded before the maintenance build went live (owner-accepted, 2026-11-21).**
Such a tab, not reloaded, keeps running the build it loaded, with the flag off, and calls the api
directly. Its base URL is the absolute `EXPO_PUBLIC_API_V2_URL`
(`legacy/frontend-web/src/services/ApiService.ts:35`; step 1 confirms the production value), a
different origin from the web domain, and the api answers every origin
(`apps/api/next.config.ts:24`). Legacy web has no handler for an api that is down or answers 5xx.
Its fetch wrapper acts on 401 only (`src/services/ApiService.ts:157`), and a failed message send
is only logged to the console (`src/components/chat/ChatContainer.tsx:33-34`). What the tab can do:
- **Steps 3 to 9 (the legacy `apps/api` serving):** everything, as before the window: sign up,
  sign in, reset a password, chat. A sign-up or a password change or reset is the residual above
  (sign up again and the orphan-row procedure; reset again), and the rollback removes every user
  created at or after `cutover_at`. Chat writes are the serving api's writes, which step 7's table
  covers.
- **From step 10 (the new `apps/api`):** its stored access token is a legacy HS256 token, which the
  new api refuses (`apps/api/lib/auth/verify-jwt.ts:33` pins EdDSA), so its next call gets a 401.
  Legacy web then posts its legacy refresh token to `/users/refresh_token`
  (`src/services/ApiService.ts:94`), which the new api cannot exchange
  (`apps/api/src/app/api/v2/users/refresh_token/route.ts:32` answers 401). Legacy web removes its
  tokens (`src/services/ApiService.ts:103`) and resets its signed-in state (`:143`): the user is
  signed out, as every user signed in before the cutover is ("What users and operators will
  notice"). From then on the tab is the same legacy web code the public gets at step 13, on the
  new stack, only before steps 11 to 14 have checked it: its sign-ins, sign-ups and resets go
  through the compatibility layer to `apps/auth`. A rollback handles those users as it handles
  step 13's: it removes the app rows of users created at or after `cutover_at`, and in production
  their auth rows stay ([`rollback.md`](rollback.md), step 2).

**The detach had the same residual.** Detaching the web domain stops new loads and reloads, not an
already-loaded tab's calls to the api's own origin. Neither mechanism stops such a tab, so this
decision leaves that residual unchanged.

**Check:**
`curl -s https://api.askansari.ai/api/v2/app-check -H 'Content-Type: application/json' -d '{"platform":"ios","native_application_version":"1.0.0","native_build_version":"1"}' | jq .maintenance_mode`
prints `true`, and the same for `https://api-35.ansari.chat`. **Production:** the ON check
(`web_flag_on https://<web domain>`) prints `web-flag-ON`, and a fresh private window on the web domain shows "Ansari is currently under
maintenance." on `/` and on `/login`. **Staging:** the web domain no longer serves the web app.
`cutover_at` and the session start are in the record.
**Abort:** `MAINTENANCE_MODE=false` on `backend`; **production:** `MAINTENANCE_MODE=false` on the
legacy web service too (it rebuilds; wait until the OFF check prints `web-flag-OFF`);
**staging:** re-attach the web domain. Nothing else has changed.

## 4. Snapshots

Take a Railway snapshot (or note the PITR mark) of the **app database**, and of the (empty)
**auth database** (production, 2026-11-21: schema applied, no rows; see
[`release-record.md`](release-record.md)).

**Check:** both snapshot ids or PITR timestamps are in the record.
**Abort:** step 3's abort.

## 5. The auth baseline

The **whole auth journal**, every migration in `packages/auth/drizzle/meta/_journal.json`, in
its order (`0000_auth_schema`, `0001_api_key` and any later one), one
`psql -X -v ON_ERROR_STOP=1 --single-transaction` per file, from the operator environment. It
runs **before** the copy (step 6): the auth database is empty here, so no constraint can fail at
apply, and the copy then runs against the final schema in its one transaction, where a duplicate
aborts cleanly. (The duplicate pre-check in the service-keys runbook is for a database that
already holds data, staging; not this one.)

> **Production, 2026-11-21:** production's auth journal (`0000_auth_schema`, `0001_api_key`) is
> already applied, ahead of the window ([`release-record.md`](release-record.md)). In production
> this step runs **only the journal check** below (the `set -o pipefail` and `check` lines), and
> applies only a file the check reports missing (a journal file newer than the record), one at a
> time, with `psql "$AUTH_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f packages/auth/drizzle/<tag>.sql`.
> The `for` loop is **not** run in production: it would re-apply `0000_auth_schema` and stop on
> its error. In production a drop always runs in one transaction with the re-apply ([Empty the production auth database: drop and re-apply](#empty-the-production-auth-database-drop-and-re-apply)),
> so the schema is there again and this step stays check only. Record an `auth-journal-applied` line only for a file applied in the
> window. The empty check is
> `psql "$AUTH_DATABASE_URL" -X -At -c "select (select count(*) from auth.users) + (select count(*) from auth.account)"`,
> which prints `0`.

```bash
[ -z "$(git status --porcelain)" ] && echo clean-tree
for f in $(node apps/auth/scripts/cutover/auth-journal.mjs files); do psql "$AUTH_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f "$f" || break; done
set -o pipefail
node apps/auth/scripts/cutover/auth-journal.mjs check | psql "$AUTH_DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1
```

The first line prints `clean-tree` (the checkout is still unedited) before any repo script runs.

`auth-journal.mjs` reads the journal: `files` lists the files in order, and `check` prints SQL
that checks each migration's objects (every schema, table, column, constraint and index it
creates), so a later migration needs no edit here. A failed apply stops the loop, and the check
then names what is missing.

`set -o pipefail` (bash and zsh) makes the check line fail when `auth-journal.mjs` fails, instead
of psql reading empty input and exiting 0.

**Check:** the check prints one `<tag>|t` line per file `files` listed, in the same order, and
nothing else (it fails, naming the migrations, when one is not applied). **No output at all is a
failure**: stop. And
`psql "$AUTH_DATABASE_URL" -X -At -c "select count(*) from auth.users"` prints `0`.
Record one `auth-journal-applied: <tag>` line per tag it printed, and the commit. Now the auth URL also answers
for the auth schema: `psql "$AUTH_DATABASE_URL" -X -At -c "select to_regclass('auth.users')"`
prints `auth.users`.
**Abort (production):** [Empty the production auth database: drop and re-apply](#empty-the-production-auth-database-drop-and-re-apply), then step 3's abort.
**Abort (staging):** `psql "$AUTH_DATABASE_URL" -X -c 'DROP SCHEMA auth CASCADE'`, then step 3's abort.

## 6. The copy and the audits

> **Production, 2026-11-21:** no `create-service` or `create-key` in production before this
> step's `copy.sh: audit OK`: a service user is a row in `auth.users` and `auth.account`, and the
> copy then refuses (`auth.users is not empty`). No service keys are issued in this window at all
> (owner's decision, 2026-11-21; the end of step 8). The `auth` domain
> serves throughout, so a sign-up there would also make the copy refuse. In production,
> therefore, the second line below (the users-and-accounts count) runs **immediately before** the
> copy and must print `0`. If it does not: [Empty the production auth database: drop and re-apply](#empty-the-production-auth-database-drop-and-re-apply), then re-run from step 5
> (check only). The apply record stays true.

**Recommended: the dry run first, in the same session.** On 2026-11-21 the owner ran
`apps/auth/scripts/cutover/copy.sh --dry-run` just before the real copy, and it was worth it: it
proved the guards and audits against the real databases, committed nothing, and previewed the
timing ("A dry run before the window", above, for its hygiene). Its counts will not match the real
copy's exactly: legacy clients keep signing up under maintenance (87,825 in the dry run, 87,829 in
the copy, minutes later; step 3's residual). The procedure is otherwise unchanged.

Re-run the preflight first; it must show no collision, `no_password_hash = 0`, `not_bcrypt = 0` and no NULL timestamp. Then copy:

```bash
psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f apps/auth/scripts/cutover/00-preflight-app.sql
psql "$AUTH_DATABASE_URL" -X -At -c "select (select count(*) from auth.users) + (select count(*) from auth.account)"
apps/auth/scripts/cutover/copy.sh
```

**Check:** the users-and-accounts count prints `0`; `copy.sh` exits 0 and prints `copy.sh: audit OK`, with the same six lines for the app
and the auth side (`rows` equal to the preflight's `to_copy`). Record both blocks.
**Abort:** do **not** run step 7. Empty the auth database, and either re-run from step 5 or take
step 3's abort (the legacy code is still serving). **Production:** [Empty the production auth database: drop and re-apply](#empty-the-production-auth-database-drop-and-re-apply).
**Staging:** `psql "$AUTH_DATABASE_URL" -X -c 'DROP SCHEMA auth CASCADE'`.

## 7. The app window migration

From the operator environment, in journal order, each applied only if not already applied
(`0009` and `0010` may have shipped earlier; the release record says). The legacy `apps/api` is
still serving while they apply:

```bash
psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f apps/api/drizzle/0009_better_auth_scaffold_cleanup.sql
psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f apps/api/drizzle/0010_deleted_users.sql
psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f apps/api/drizzle/0011_better_auth_window.sql
```

**Why the serving `apps/api` is unaffected** (main, M1; re-derived for #416). The evidence is
the code `origin/main` serves, `27531c8f`, read with `git show origin/main:<path>` and
`git grep <pattern> origin/main -- apps/api` on 2026-11-21. It is not `develop` minus spec 300.
(Since the window's promotion `origin/main` is `c314fa59`: read every `origin/main:` path in this
step at `27531c8f` now.)
Its schema (`apps/api/db/schema/index.ts` on `origin/main`) exports exactly `users`, `tokens`,
`threads`, `messages`, `feedback`, `shares`, `preferences` and `tool-call-orphans`. Its journal
ends at `0008_model_provenance`. If the recorded `backend` commit (step 1) is not `origin/main`'s
tip, re-run these reads against that commit.

| File | What it does | The serving `apps/api` (`origin/main`) |
|---|---|---|
| `0009_better_auth_scaffold_cleanup.sql` | Drops the #59 scaffold tables `public.user`, `session`, `account` and `verification`, and refuses if any holds rows | Has no schema for them (no `pgTable` of those names under `origin/main:apps/api/db/schema/`), and none of its migrations `0000` to `0008` creates them |
| `0010_deleted_users.sql` | Creates `public.deleted_users` | Additive. `git grep -E "deleted_users\|deletedUsers" origin/main -- apps/api` finds nothing: it never reads or writes it |
| `0011_better_auth_window.sql` | Sets `users.email` to `lower(trim(email))`; drops `NOT NULL` from `users.password_hash` | No column is dropped or renamed. Every insert it makes writes a hash: register's hash (`origin/main:apps/api/src/app/api/v2/users/register/route.ts`), and `'nologin'` for system rows (`origin/main:apps/api/lib/db/users.ts:64`). So dropping a `NOT NULL` cannot fail a write. Its one email lookup, `findUserByEmail` (`origin/main:apps/api/lib/db/users.ts:16`), is `eq(users.email, email.toLowerCase())`. Login, the reset request and the `ADMIN_EMAILS` boot check (`origin/main:apps/api/lib/auth/startup-checks.ts:33`) use it, and `createUser` stores `email.toLowerCase()` (`origin/main:apps/api/lib/db/users.ts:106`). So a mixed-case legacy row, which it could never match before, matches during the window. Its login schema does not trim (`z.string().email(...)`), so a typed address with surrounding spaces still fails, as before |

**Check:** `psql "$APP_DATABASE_URL" -X -At -c "select to_regclass('public.deleted_users') is not null"`
prints `t` (`0010` landed: the tombstone table `DELETE me` and first use read), `psql "$APP_DATABASE_URL" -X -At -c "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'password_hash'"`
prints `YES` (`0011` landed: rows created on first use carry no hash), and `psql "$APP_DATABASE_URL" -X -At -c "select count(*) from users where email <> lower(trim(email))"`
prints `0`. A skipped migration must not pass into step 10: the new `apps/api` would refuse every
first use and every delete, a total auth outage. Each guard is one `DO` block: a guard failure aborts its file with nothing applied.
**Abort:** a guard failure changed nothing; the legacy code still serves on this database. Empty
the auth database (production: [Empty the production auth database: drop and re-apply](#empty-the-production-auth-database-drop-and-re-apply); staging: `DROP SCHEMA auth CASCADE`) and take
step 3's abort, then investigate. A migration that applied is
harmless to the legacy code (the table above) and stays.

## 8. Admin roles

From the operator environment (`grant-admin.ts` reads the auth database from `DATABASE_URL`), for each
address on the approved list: show the account, check it, then grant it by its id. Then run
the audit.

```bash
(cd apps/auth && DATABASE_URL="$AUTH_DATABASE_URL" pnpm exec tsx scripts/grant-admin.ts <email>)                  # shows id, email, created_at, email_verified, role; grants nothing
(cd apps/auth && DATABASE_URL="$AUTH_DATABASE_URL" pnpm exec tsx scripts/grant-admin.ts <email> --confirm <id>)   # grants exactly that account
psql "$AUTH_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -f apps/auth/scripts/cutover/05-audit-admins-auth.sql
```

A copied legacy admin shows an old `created_at` and, since #483, `email_verified false` with its
warning: the copy no longer marks an address nobody proved. A **warning** (a recent or unverified
account: the signs of a squatted address) means you stop and confirm the person out of band before
`--confirm`. There is no `ADMIN_EMAILS` to set and no `auth` redeploy
in this step (spec H-7).

**Check:** `05-audit-admins-auth.sql` prints exactly the approved list, one address per line. A
legacy admin left off the list holds no admin role. The role in `auth.users` is the only admin
truth; nothing at boot checks a list.
**Abort:** `(cd apps/auth && DATABASE_URL="$AUTH_DATABASE_URL" pnpm exec tsx scripts/grant-admin.ts --revoke <email>)`
for any extra; fix and re-check.

**No service keys in this window** (owner's decision, 2026-11-21). There is no `create-service`
and no `create-key` anywhere in the window. The `ansari-mcp` and WhatsApp keys are issued
**after the window closes**, by [`service-keys-runbook.md`](service-keys-runbook.md), and never
before step 6's `copy.sh: audit OK` (a service user is a row in `auth.users` and `auth.account`,
and the copy refuses a non-empty `auth.users`). Until then `mcp.ansari.chat` and the agent skill
are served only because `MCP_COMPLETE_KEY_MODE=log-only` (step 1).

## 9. Attach `auth.askansari.ai` (spec H-5)

After the copy (step 6) and the admin roles (step 8), and before step 10 deploys anything
(main, M3). The same probe in both branches; what it must print differs:

```bash
curl -s -o /dev/null -w '%{http_code}' https://auth.askansari.ai/health
```

### Production: skip the attach (owner's decision, 2026-11-21)

The domain is already attached to `auth` and served by its existing deployment, which stays
([`release-record.md`](release-record.md), deviation and owner decisions). **Do not attach,
detach or remove anything.** Run the probe.

**Check (production):** the domain is listed on the `auth` service; the probe prints `200` over
https with a valid certificate (plain `curl`, never `-k`; `000` is a certificate or network
failure, not a pass); the `auth` deployment live in the dashboard is the one step 1 recorded
(no new deployment has appeared); and **the code `auth` runs is the promoted commit's, for
everything in its image**. `auth` may be deployed again at the promoted commit at step 10 or
11 (step 1), so this check makes the code `auth` serves the same before and after. It is checked
here, before anything deploys:

```bash
git cat-file -e <auth running commit>^{commit} && echo commit-present
git diff --quiet <auth running commit> HEAD -- apps/auth packages package.json pnpm-lock.yaml pnpm-workspace.yaml && echo auth-tree-matches
```

It prints `commit-present` (the commit is in this clone, so a missing object is not mistaken for a
tree difference; if it does not print, `git fetch origin` and repeat), then `auth-tree-matches`. The paths are `auth`'s build inputs: the watch patterns of
`apps/auth/railway.toml` (`apps/auth/**`, `packages/**`, `package.json`, `pnpm-lock.yaml`,
`pnpm-workspace.yaml`), which are what `apps/auth/Dockerfile` copies. The check compares trees,
not commits: a commit outside the watch paths does not redeploy `auth`, so its running commit can be
older than the promoted one with identical code. **If it does not print `auth-tree-matches`, stop
here, before step 10.** The owner redeploys `auth` at the promoted commit from the dashboard and
records the new deployment ID and its commit; that commit is now `<auth running commit>`. Then
re-run this check.
**Abort (production):** do **not** detach the domain or remove the deployment. [Empty the production auth database: drop and re-apply](#empty-the-production-auth-database-drop-and-re-apply),
then step 3's abort. The apply record stays true. Nothing new has deployed.

### Staging, and any environment without that decision: attach

Attach the domain to the `auth` service, targeting **`PORT` (3100)**. Never before the
copy: a reachable `apps/auth` would accept sign-ups into `auth.users`, and the copy's empty-target
guard would abort. `auth` has **no active deployment** yet (step 1), so the domain serves nothing
until step 10, while Railway issues its certificate.

**Check:** the domain is listed on the `auth` service, and the probe prints `404` or `502` over
https with a **valid certificate** (plain `curl`, never `-k`: a certificate error prints `000`,
which is not a pass; wait for the certificate). A `200` means a deployment is live on the domain
before the new code: stop, detach the domain, and remove that deployment.
**Abort:** detach the domain, empty the auth database (`DROP SCHEMA auth CASCADE`), then step 3's
abort. Nothing has deployed.

## 10. Promote `develop` to `main` (staging: merge the cutover PR)

The last step of the session, right after step 9. In production, the fast-forward of
`RELEASE.md`'s standard checklist, pushed straight to `main`: `main`'s protection requires a PR
but does not bind admins, so only an **admin** can run that push; on staging, the cutover PR's merge, after which
auto-deploy builds and deploys `auth`, `backend` and the staging web service from this commit. In
production, `backend` and `auth` must end on deployments of this commit; step 11 waits for them
and deploys by hand what does not appear. The
production web service is legacy web, which this release does not change (`legacy/frontend-web`
is identical on both sides of the push; see the top of this runbook).

**What happened after the push on 2026-11-21 (measured; the causes are open).** From Railway's
commit statuses on `c314fa59` ([`release-record.md`](release-record.md)):
- the push at about 11:17Z; CI on `main` created 11:17:58Z, its last job completed 11:22:53Z;
- from the push to 11:22:47Z Railway posted **nothing** for any service, not even the
  "No deployment needed" line it posts within seconds when it evaluates a push (on `b1b6ddf0`,
  pushed 10:28Z, `api` got one at 10:28:25Z);
- at 11:22:47Z `auth-prod`, `mcp` and `whatsapp` went pending in the same second, about 6 s
  before CI finished;
- production `backend` (`api`) got nothing until the owner deployed it by hand (11:25:39Z).

**Not established:** whether Railway waits for CI on `main`, and whether the push started any
deployment at all (the 11:22:47Z deployments may have been a dashboard action). So after the push,
do not treat a quiet dashboard as a failure or as a deploy: step 11 waits for deployments of this
commit and deploys by hand what does not appear.

**The push's output.** An admin push prints
`remote: Bypassed rule violations … - Changes must be made through a pull request.` That is
GitHub's notice that the admin bypassed `main`'s rule, **not a rejection** (on 2026-11-21 it was
read as one). The proof the push landed is the check below: `git rev-parse origin/main` equals the
checkout's `HEAD`.

```bash
git fetch origin && [ "$(git rev-parse origin/develop)" = "$(git rev-parse HEAD)" ] && echo develop-unchanged   # production, before the push
git fetch origin && git push origin origin/develop:main          # production
git fetch origin && git diff-tree --quiet HEAD origin/main && echo same-tree   # origin/develop on staging
```

**Check:** in production, the first line prints `develop-unchanged` **before** the push (a
`develop` tip that moved during the session is caught before anything deploys: do not push), and
afterwards `git rev-parse origin/main` equals the checkout's `HEAD`; on both, the
`diff-tree` line prints `same-tree` (the deployed tree is the one every script ran from). On
staging, deployments of that commit have started on `backend`, `auth` and the web service; in
production, step 11 waits for them. Record the commit and the session's elapsed time from step 3.
**Abort:** a rejected push deployed nothing: take step 9's abort. A tree that differs means the
deploys run code the scripts did not run from: follow [`rollback.md`](rollback.md).

## 11. The deploys: `auth` and `backend`

Wait for the deployments of step 10's commit on `backend` and on `auth`, and on the web
service only if it rebuilt (staging's always does; production's legacy web only if its watch paths
matched). A production legacy web rebuild here still has `MAINTENANCE_MODE=true` set (step 3), so it
is again a maintenance build: run step 3's ON check after it, which must print `web-flag-ON`.

- **Production: `auth`.** Wait for a deployment of step 10's commit on `auth`. If none appears
  (check CI on `main` has finished first), deploy the latest commit of `main` on `auth` by hand,
  and confirm the deployment's commit is step 10's. Record its ID and what started it (the push,
  or the dashboard): from here on `auth` is in [`rollback.md`](rollback.md)'s state (b). Until it
  is live, the deployment step 9 checked serves the same code. On 2026-11-21 a deployment of the
  promoted commit went live at 11:23:18Z; what started it is not established (step 10). This
  bullet describes the **first attempt**. In a second attempt after a rollback, `auth`'s
  auto-deploy is off and nothing is deployed on it here: see [`rollback.md`](rollback.md), "A
  second attempt", production overrides.
- **Production: both an automatic and a manual deployment** (on `auth` or `backend`): let the
  later one finish, then confirm the **Active** deployment's commit is step 10's.
- **Production: if no `backend` deployment appears.** On 2026-11-21 production `backend` got no
  deployment until the owner ran **Deploy latest commit** on it by hand (pending 11:25:39Z,
  success 11:27:11Z), while `auth`, `mcp` and `whatsapp` had deployments from 11:22:47Z. The
  cause is **not established** (the main architect is investigating, from the dashboard). So:
  once CI on `main` has finished, if no `backend` deployment has appeared, deploy the latest
  commit of `main` on `backend` by hand, and confirm the deployment's commit is step 10's before
  going on.
- **Staging, and any environment without that decision:** this is the `auth` service's **first build and
  deploy**.

The staging rehearsal is what proves the image builds. **Staging:** until `auth` is healthy, the new
`apps/api`'s sign-ins and first uses fail closed with `503` (never a grant), and maintenance mode
covers it. If the `auth` build or deploy fails, the new `apps/api` stays up answering `503` under
maintenance: that is [`rollback.md`](rollback.md) from step 1. **Production:** a failed `auth`
build leaves the deployment step 9 checked serving (rollback's state (c)), the same code; tell the
security architect.

```bash
curl -fsS https://auth.askansari.ai/health
curl -fsS https://auth.askansari.ai/api/auth/jwks | jq '.keys | length'
curl -s -o /dev/null -w '%{http_code}' https://auth.askansari.ai/internal/users/00000000-0000-0000-0000-000000000000/profile
curl -s -o /dev/null -w '%{http_code}' https://auth.askansari.ai/api/account/me
```

Then the edge properties on the auth domain's probe, as in step 12, on every path it has (via
Cloudflare if proxied, and direct with `--resolve`), over IPv4 and IPv6. `auth.askansari.ai` is
Cloudflare-proxied (measured 2026-11-21: `server: cloudflare`, `cf-ray`, `x-railway-edge: sin1`).
**Via Cloudflare, forge only `X-Real-IP` and `X-Forwarded-For`:** Cloudflare itself refuses a
request that carries a client-supplied `CF-Connecting-IP` (HTTP `403`, body `error code: 1000`;
measured on `api.askansari.ai` and `auth.askansari.ai`, [`edge-check.md`](edge-check.md)):

```bash
curl -4 -s -H 'X-Real-IP: 192.0.2.66' -H 'X-Forwarded-For: 192.0.2.66' https://auth.askansari.ai/__diag/client-ip                                        # via Cloudflare
curl -4 -s -H 'X-Real-IP: 192.0.2.66' -H 'X-Forwarded-For: 192.0.2.66' -H 'CF-Connecting-IP: 192.0.2.66' --resolve "auth.askansari.ai:443:<edge v4>" https://auth.askansari.ai/__diag/client-ip   # direct
```

**Check:** `backend` is healthy and its deployed commit is step 10's; `auth` is healthy and its
deployed commit is step 10's too (production: the deployment of step 10's commit, recorded
above; or, if that build failed, still the deployment step 9 checked, whose
`git diff --quiet <auth running commit> HEAD -- apps/auth packages package.json pnpm-lock.yaml pnpm-workspace.yaml && echo auth-tree-matches`
still prints `auth-tree-matches`). Both environments: `/health`
returns 200 over https with a **valid certificate**; the JWKS prints `1` or more; `/internal/…`
prints `404` (there is no internal route); `/api/account/me` with no token prints `401`; the probe
shows your real address on every path, and a second network a different one. On each
`*.up.railway.app` domain of `backend`, the P-4 probe
`curl -s https://<backend>.up.railway.app/api/v2/_diag/client-ip` shows your own IP as
`x_real_ip`. Record them in [`edge-check.md`](edge-check.md).
**Abort:** follow [`rollback.md`](rollback.md). An edge failure alone is step 12's abort.

## 12. Edge probe on the `apps/api` production domains (P-4)

On `api.askansari.ai` and `api-35.ansari.chat`, over IPv4 and IPv6 where reachable, both
properties of [`edge-check.md`](edge-check.md). Probe **both paths**: through Cloudflare where
the domain is proxied (`api.askansari.ai`), and direct to Railway's edge with `--resolve`. Run
the method's whole command block, with `curl -4` and `curl -6` on each path, recording an
unreachable family as such. Via Cloudflare, forge only `X-Real-IP` and `X-Forwarded-For`: a
client-supplied `CF-Connecting-IP` is refused by Cloudflare itself (`403`, `error code: 1000`;
step 11). Direct, forge all three. The IPv4 probes, for example:

```bash
curl -4 -s -H 'X-Real-IP: 192.0.2.66' -H 'X-Forwarded-For: 192.0.2.66' https://api.askansari.ai/api/v2/_diag/client-ip                                        # via Cloudflare
curl -4 -s -H 'X-Real-IP: 192.0.2.66' -H 'X-Forwarded-For: 192.0.2.66' -H 'CF-Connecting-IP: 192.0.2.66' --resolve "api.askansari.ai:443:<edge v4>" https://api.askansari.ai/api/v2/_diag/client-ip   # direct
```

**Check:** **overwrite:** on every path, `x_real_ip` is your real address, never `192.0.2.66`;
**distinctness:** the same probe from a second network (a phone hotspot) shows a different
`x_real_ip`. Record both, per domain and path, in `edge-check.md`.
**Abort (no rollback):** if either property fails, tell the security architect at once. There is
no mode to switch (spec H-4): `apps/auth` keys nothing the layer calls by IP, and its per-email,
per-session and global limits hold whatever the edge does. What fails is `apps/api`'s per-IP
limit on the layer's routes, which would then be keyed by a value a client can choose; the
security architect decides whether the window goes on.

## 12a. Legacy web on its Railway domain, before the public sees it (production: not available; owner, 2026-11-21)

A sub-step of 12, so no step number moves.

### Production: skipped (owner's decision, 2026-11-21)

**Not available with the flag.** From step 3 the legacy web service has `MAINTENANCE_MODE=true`,
and its Railway-provided domain serves the same build as the public one: the maintenance screen.
The owner has decided not to replace this step for this window. So **legacy web against the new
`apps/api` is first exercised at steps 13 and 14, alongside real users**, a combination never run
before, on staging or anywhere ([`rehearsal.md`](rehearsal.md), residuals). The owner accepts
this (2026-11-21). Step 13's abort is the response if it fails.

### An environment that serves legacy web and takes it offline by a detach: unchanged

**Staging skips 12a:** it has no legacy web service (the differences table: legacy web against
the new `apps/api` is not part of the rehearsal).

Run step 14's legacy web flows on the
legacy web service's Railway-provided domain (`*.up.railway.app`) **before** step 13 re-attaches
the public domain. Then legacy web against the new `apps/api` is exercised before the public sees
it; [`rehearsal.md`](rehearsal.md) records that combination as never run. Read from the code:
- **It can reach the api.** Legacy web's api base URL is baked in at build time
  (`legacy/frontend-web/Dockerfile:7,21`), so the Railway domain calls the same `apps/api`. The api
  answers every `/api/*` route with `Access-Control-Allow-Origin: *` and no credentials
  (`apps/api/next.config.ts:24`), and it never reads the browser's `Origin`. So a request from
  the Railway origin is allowed exactly as one from the public domain. No variable changes.
- **Not established:** whether the legacy web service has a Railway-provided domain (dashboard
  configuration). If it has none, skip this.
- **The reset link is only half testable here.** `auth`'s link is
  `${FRONTEND_URL}/reset-password?token=…` (`packages/auth/src/reset-email.ts`), and
  `FRONTEND_URL` is the public web origin, which is detached until step 13. Check the link's
  shape here, and leave its landing and the reset itself to step 14.

**Check:** each flow succeeds on the Railway domain, and the reset email's link has the shape
`https://<web domain>/reset-password?token=…`. Step 14 runs in full regardless; this step does
not replace it.
**Abort:** do not run step 13 (the public domain stays detached); follow [`rollback.md`](rollback.md).

## 13. Web back

**Production: `MAINTENANCE_MODE=false` on the legacy web service** (the service variable step 3
set; owner, 2026-11-21). If step 3 took the detach fallback, also re-attach the web domain to the
same legacy web service once the OFF check passes on its Railway domain. It rebuilds and redeploys the service. The public sees legacy web again
only when that new deployment is live: until then the maintenance build keeps serving. There is no
web swap and no domain change (backend-only release, owner 2026-11-21; this replaces the earlier
swap to `apps/frontend`, and the owner's 2026-10-16 "legacy web retires at go-live" does not apply
to this window). **Staging:** re-attach the web domain, detached in step 3, to the same staging web
service.

**From this moment legacy web is fully live to the public again, on the new stack**, while
`backend`'s `MAINTENANCE_MODE` is still `true` (until step 15; it changes only the `app-check`
answer, step 3) and the alerts are still silenced (until step 16). Step 14's smoke test runs
alongside real users.

> **Staging: run step 15 before step 14 (#419).** The staging web app (`apps/frontend`) follows
> `backend`'s `MAINTENANCE_MODE`, which is still `true` here, so step 14's flows would meet the
> maintenance screen. On staging only: set `backend`'s flag off (step 15), see its `app-check` probe
> print `false`, then run step 14. Production keeps the order 13, 14, 15: legacy web never asks
> `app-check`, and `backend`'s flag keeps the released phone apps out until the smoke tests have
> passed. A window that puts `apps/frontend` on the production web domain needs an order of its own
> (#305): this one does not carry over to it.

**Check:** production: step 3's OFF check prints `web-flag-OFF`, and a fresh private window on
the web domain shows legacy web's app, not the maintenance screen; staging: the web domain serves
the staging web service. Before web is declared back, production:
`git diff --quiet <recorded web commit> <deployed web commit> -- legacy/frontend-web && echo web-sources-match`
prints `web-sources-match` (`<deployed web commit>` is the one the dashboard shows for the new
deployment); record the new deployment's ID and commit.

**If the rebuild fails or hangs (production):** a failed build leaves the previous deployment
serving (dashboard behaviour, not established from the repo), here the maintenance build, so web stays offline. That is safe: the screen
makes no api request, and the ON check still prints `web-flag-ON`. A build that hangs leaves the
same deployment serving until it ends; cancel it in the dashboard (dashboard behaviour, not
established from the repo). Read the build log, then bring web back by the first of these that
works, in order. The proof for each is the OFF check printing `web-flag-OFF`:
- **(a)** retry the deploy once;
- **(b)** the dashboard's deploy of the service's latest commit;
- **(c)** the recorded pre-window web deployment (step 1's ID) → **Redeploy**. It was built with
  the flag off, and `legacy/frontend-web` is unchanged by this release. The variable stays
  `false`. Tell the security architect when (c) is needed.

If none of them passes, set `MAINTENANCE_MODE=true` on the legacy web service again, so the
variable matches what is serving and any later build is a maintenance build. Then tell the
security architect, who decides between a fix forward and [`rollback.md`](rollback.md). Do not run
step 14 until web is back.
**Abort** (this step's check, or legacy web failing against the new `apps/api` here or in step
14): production: `MAINTENANCE_MODE=true` on the legacy web service. It takes effect only when that
rebuild is live, and until then legacy web stays live to the public: wait until the ON check
prints `web-flag-ON`. **Fallback only**, if that rebuild fails or hangs or `web-flag-ON` never
prints: detach the web domain from the legacy web service (step 3's fallback) and tell the security
architect; rollback step 4 re-attaches it. Staging: detach the domain. Then follow
[`rollback.md`](rollback.md).

## 14. Public smoke tests (scenario 31)

On **legacy web** (production's web app; #416), in a private window. Each flow and the
`/api/v2` route it calls, read from `legacy/frontend-web/src` (base URL
`EXPO_PUBLIC_API_V2_URL`, which includes `/api/v2`):

| Flow | Route | Where |
|---|---|---|
| Continue as a guest | `POST /users/register`, then `POST /users/login` with `guest: true` | `store/actions/authActions.ts` (`guestLogin`) |
| Sign up a throwaway account | `POST /users/register` | `services/ApiService.ts:47-48` |
| Sign out | `POST /users/logout` | `services/ApiService.ts:183-184` |
| Sign in (and the session restore at launch) | `POST /users/login`; `GET /users/me` | `services/ApiService.ts:64-65`; `store/slices/authSlice.ts` |
| Ask one question | `POST /threads`, then `POST /threads/<id>` (streamed), then `GET /threads/<id>` | `services/ChatService.ts:46-48`, `:83-84`, `:100-102` |
| Request a password reset | `POST /request_password_reset` | `services/UserService.ts:21-23` |
| Complete it from the email | the link opens `/reset-password?token=…`, which posts `POST /reset_password` | `app/(public)/reset-password.tsx:29,57`; `services/UserService.ts:48-50` |
| Delete the account at `/delete-account` | `DELETE /users/me` | `services/ApiService.ts:201-202` |

Then sign in with the new password before the delete, and try to sign in again after it.

**Check:** each succeeds; the reset email's link has the shape
`https://<web domain>/reset-password?token=…` and opens legacy web's reset page; after the
delete, a sign-in with that account **fails**. The page alone does not show the delete
succeeded: legacy web's delete page goes to `/welcome` even when the `DELETE` failed (the thunk is
dispatched without `.unwrap()`, `src/hooks/useDeleteAccount.ts:12`;
`src/app/(app)/delete-account.tsx:34-35`). On staging, step 14 runs on the staging web service
(`apps/frontend`), after step 15 (see step 13). Legacy web against the new `apps/api` has not been run on staging (#416,
evidence still blank).
**Abort:** follow [`rollback.md`](rollback.md).

## 15. Maintenance mode off

Set `MAINTENANCE_MODE=false` on `backend` (Railway redeploys the current deployment with it).
Apps that showed the maintenance screen show it until they are relaunched. Production
web is not affected: legacy web never asks `app-check` (step 3), and
its own flag went off at step 13. Staging web (`apps/frontend`) does follow this flag (#419), which
is why staging runs this step before step 14.

**Check:** step 3's `app-check` probe prints `false` on both domains, and a released mobile
build, relaunched, signs in through `/v2/users/login` (the compatibility layer) and loads its
threads.
**Abort:** follow [`rollback.md`](rollback.md).

## 16. Re-enable alerting and close the record

**First, production: confirm `auth`'s source branch is `main`, and record its deployment**
(owner, 2026-11-21). Until the window this step switched the source from `develop` to `main`, on
the owner's statement that production `auth` deployed from `develop`. After the 2026-11-21 window
the source is `main` (owner's statement) and `auth` runs a deployment of the promoted commit
(step 11); when the source changed, and what started that deployment, are not established (step
1). So this step confirms and records; it switches nothing. This is done before the freeze
lifts:
1. Confirm `main` has not moved since step 10:

   ```bash
   git fetch origin && [ "$(git rev-parse origin/main)" = "<recorded commit>" ] && echo main-is-promoted-commit
   ```

   If it does not print `main-is-promoted-commit`, **stop** and tell the security architect.
2. In the dashboard, confirm the `auth` service's source branch is `main`. If it is anything else,
   **stop** and tell the security architect: change nothing.
3. Record in the release record the ID of the `auth` deployment that is **Active**: the
   deployment of the promoted commit (step 11). No new deployment is triggered here.

**Three states can hold; the release record names which one.** They are anchored to `auth`'s
deployment of the promoted commit (step 11), whatever started it:
- **(a) Before the promoted commit's deployment:** `auth` is on the deployment step 9 checked (a
  rollback before `auth`'s deployment of the promoted commit is Active).
- **(b) Promoted commit's deployment Active:** `auth` is on the deployment of the promoted commit,
  recorded at step 11 and here, with source `main`. This is the state from step 11 on, and the
  state of the 2026-11-21 window.
- **(c) Promoted commit's build failed:** a failed build leaves the previous deployment serving
  (`RELEASE.md`). `auth` is still on the step 9 deployment, with source `main`. Retry, or tell the
  security architect.

A deployment of the promoted commit that is still building is none of these yet: turning
auto-deploy off (a rollback) does not cancel it. Wait for it to end, or cancel it in the
dashboard, then classify the state.

[`rollback.md`](rollback.md) step 3 handles each.

**Check (state b, the goal):** `auth`'s deployed commit equals `<recorded commit>`, the recorded
promoted commit, not a mutable "latest";
`curl -s -o /dev/null -w '%{http_code}' https://auth.askansari.ai/api/auth/jwks` and
`curl -s -o /dev/null -w '%{http_code}' https://auth.askansari.ai/health` both print `200`; and a
sign-in on legacy web works.

Then un-silence the alerts from step 2. Complete the release record: the promoted commit, each applied
file with its commit, `cutover_at`, the session's duration (steps 3 to 10), the rollback deadline
(`cutover_at` + 24 hours), and every check's output. Auto-deploy was never turned off.

Remove the environment's Tailscale forwarder service, and revoke its auth key in the Tailscale
admin console.

**Check:** the record is complete and posted; `tailscale status` no
longer lists the forwarder; the forwarder's key shows as revoked in the Tailscale admin console.
**Abort:** n/a.

## Orphan app rows (owner-accepted residual, spec H-6)

A user can call `apps/auth`'s `DELETE /api/account` with their own token directly, bypassing
`apps/api`. That deletes their auth account but leaves their `public.users` row (and its threads)
with **no tombstone**. If they later sign up with the same email, `apps/auth` gives them a new id,
and `apps/api`'s first use refuses it as an email conflict, every time. Without an internal hop,
`apps/api` cannot tell that the holder row has no auth user.

**The signal:** the Sentry alert `auth user has no app row: email-conflict`, whose `extra` names
`sub` (the new id) and `holderId` (the old app row). Ids only, never the email.

**The audit** (operator environment, read-only): app user ids that have no auth user. System
rows are excluded; they never have one.

```bash
psql "$APP_DATABASE_URL" -X -At -c "select id from users where system_key is null" | LC_ALL=C sort > /tmp/app_ids
psql "$AUTH_DATABASE_URL" -X -At -c "select id from auth.users" | LC_ALL=C sort > /tmp/auth_ids
LC_ALL=C comm -23 /tmp/app_ids /tmp/auth_ids
```

**The cleanup**, for one `holderId` the alert named, only if the audit lists it: delete the orphan
row (its threads, preferences and feedback cascade, as the user's own delete would have done) and
write its tombstone, in one transaction. It writes the tombstone only if it deleted a non-system
row, and prints `INSERT 0 1` when it did.

```bash
psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -v id='<holderId>' <<'SQL'
WITH gone AS (DELETE FROM users WHERE id = :'id' AND system_key IS NULL RETURNING id)
INSERT INTO deleted_users (id, auth_deleted_at) SELECT id, now() FROM gone;
SQL
```

The user's next request then creates their new app row on first use. Remove `/tmp/app_ids` and
`/tmp/auth_ids` afterwards. `apps/api/tests/auth/resolve-user.test.ts` ("owner-accepted residual
R3") runs this cleanup against the refusal it clears.

## What users and operators will notice

- **Everyone signs in once more.** Old JWTs and refresh tokens are dead.
- **A sign-up, password change or reset during the maintenance window does not carry over**
  (owner-accepted residual, step 3): a sign-up has an app row and no auth account, so the user
  signs up again and the orphan-row procedure (above) clears the email conflict; a password change
  or reset is not in the auth database, so the user resets again. The maintenance notice says so.
- **Users signed in to a real account before the cutover** open legacy web signed out: their
  stored legacy tokens are refused by the new `apps/api`, and a failed session restore at launch
  leaves them signed out (`legacy/frontend-web/src/store/slices/authSlice.ts:160`). Their account
  is unchanged; they sign in with the same email and password. Say this in the release note and
  the maintenance notice.
- **Key rotation is not revocation.** A rotated signing key does not invalidate existing JWTs
  until `apps/api`'s cached key set expires (10 minutes, plus a 15-minute grace while `apps/auth`
  is unreachable) or `apps/api` restarts. To cut a user off, ban them (`ban-user.ts`, which
  deletes their sessions); their JWT still verifies until it expires (15 minutes).
- **Reset links and shared links on web land on the maintenance screen during the window**
  (production, from step 3's maintenance build to step 13's rebuild; step 3). The screen makes no
  request, so a reset token is not used: open the link again after the window, or request a new one
  if it has expired (an hour). A tab opened before step 3 and not reloaded keeps working against
  the api (step 3's residual).
- **Reset links in access logs.** `GET /reset-password?token=…` is logged by the web host on every
  click. The token is single-use and expires after an hour. Changing the link shape is with the
  owner.
- **If the offline mechanism detaches domains,** `backend`'s `*.up.railway.app` domain stays
  reachable during the window. Accepted; the rehearsal records it.
