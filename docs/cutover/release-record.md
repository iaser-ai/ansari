# Production cutover: release record

The production window's release record ([`better-auth-cutover.md`](better-auth-cutover.md),
"Release record"). Entries are added as the work is done, newest last. Counts and checksums only:
no email, password hash, user id or database URL is ever written here. Deployment IDs, snapshot
ids and service key ids **are** recorded: they are not secrets, and runbook step 1 and
[`service-keys-runbook.md`](service-keys-runbook.md) ask for them (security architect,
2026-11-21). A service key itself is never written here.

## 2026-11-21: auth journal applied ahead of the window (schema only)

Done by the owner, before the cutover window, against the **production auth database**, which was
empty (no schema, no tables) at the time.

- **What:** the whole auth journal, `packages/auth/drizzle/meta/_journal.json` in order, one file
  per `psql -X -v ON_ERROR_STOP=1 --single-transaction -f <file>`:
  `0000_auth_schema.sql`, then `0001_api_key.sql`.
- **From:** a `develop` checkout at `3951c806` or its first parent `2f11877e` (the architect's
  assumption; the owner has not confirmed which). `packages/auth/drizzle` is byte-identical in
  both and unchanged since `47b4dfc0` (`git diff --quiet 47b4dfc0 <commit> -- packages/auth/drizzle`
  exits `0` for each).
- **Check:** `node apps/auth/scripts/cutover/auth-journal.mjs check | psql "$AUTH_DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1`
  printed exactly:

  ```
  0000_auth_schema|t
  0001_api_key|t
  ```

- **Emptiness, after the apply (2026-11-21):** the owner ran
  `select (select count(*) from auth.users) + (select count(*) from auth.account)`
  against the production auth database; it printed `0`.

The apply record (`packages/auth/tests/migration/auth-journal-parity.test.ts` reads these two lines
and requires `AUTH_DEPLOYED_THROUGH` to name one of them):

auth-journal-applied: 0000_auth_schema
auth-journal-applied: 0001_api_key

**Reversing it.** Only if the auth schema is dropped **and not re-applied** (a drop not followed by
the runbook's "Empty the production auth database: drop and re-apply", i.e. by an explicit owner
decision): add a dated "reverted" entry here, put the two lines above in backticks so they no
longer match, and set `AUTH_DEPLOYED_THROUGH` back to `null` in that test. A production abort or
rollback drops and re-applies in one transaction: the record then stays true and gets a dated
entry. (Scoped 2026-11-21; this paragraph first said any drop, a step 5 or 9 abort included.)

**Only the schema was applied.** No users were copied: `auth.users` and `auth.account` hold no
rows. Everything else stays for the window, as the runbook orders it:

- step 5: run the journal **check** only, and apply any journal file it reports missing (one that
  landed after `0001_api_key`); the emptiness check is now
  `select (select count(*) from auth.users) + (select count(*) from auth.account)` = `0`;
- step 6: the user copy and its audits (`copy.sh`);
- step 7: the app window migrations `0009` to `0011` on the app database;
- step 8: the admin grants (`apps/auth/scripts/grant-admin.ts`);
- and every later step (the auth domain, the promotion, the deploys).

The snapshot of the auth database (step 4) is now of a database that holds the schema and no rows.

## 2026-11-21: deviation: the production auth domain is attached and serving

Measured by the architect from the owner's machine, after the journal apply:

| Probe | Before the apply | After the apply |
|---|---|---|
| `https://auth.askansari.ai/health` | 500 | 200 |
| `https://auth.askansari.ai/api/auth/jwks` | 500 | 200 |
| `https://auth.askansari.ai/api/account/me` | 500 | 401 |

So in production the auth domain is **attached** and the `auth` service has a **live
deployment**. ~~The runbook does not expect this: step 1's Railway bullet expects "no domain yet"
and "no active deployment", and step 9's check expects `404` or `502` (deploy guide step 7: never
`200`).~~ [Superseded 2026-11-21: the runbook now has a production branch for each (step 1: a live
deployment and the domain attached; step 9: skip the attach, expect `200`).]

Consequences:

- `auth.jwks` now holds a key pair encrypted under the `BETTER_AUTH_SECRET` set at that moment.
  Changing that secret later requires emptying `auth.jwks`.
- A sign-up on that domain before the window would make `copy.sh` refuse
  (`auth.users is not empty`). So the users-and-accounts count
  (`select (select count(*) from auth.users) + (select count(*) from auth.account)` = `0`) is
  re-run **immediately before step 6**.
- **No `create-service` or `create-key` in production before step 6's `copy.sh: audit OK`.**
  `apps/auth/scripts/service-keys.ts create-service` (through `createServiceUser` in
  `packages/auth/src/service-users.ts`) inserts one row into `auth.users` and one into
  `auth.account`, and `create-key` needs that service user. The first guards of
  `apps/auth/scripts/cutover/02-import-auth.sql` refuse a non-empty `auth.users`
  (`auth.users is not empty`) or `auth.account`. Before today the script could not run in
  production (no schema); now it can. ~~The WhatsApp and `ansari-mcp` keys are issued after the copy
  and before step 10's promotion ([`service-keys-runbook.md`](service-keys-runbook.md)).~~
  [Superseded 2026-11-21, see the owner decisions below: no keys in the window.]

Not established: whether the domain is reachable from outside the owner's network~~, and which
branch the `auth` service deploys from~~. [Superseded 2026-11-21: ~~it deploys from `develop`, with
auto-deploy on (owner's statement); see the owner decisions below.~~] [Superseded after the window,
2026-11-21: its source is now **`main`** (owner's statement); when it changed is not established;
see "the production window, as run" below.]

## 2026-11-21: owner decisions

**The production `auth` service stays serving until the window** (owner, 2026-11-21, relayed by
the architect). It keeps its live deployment and its attached `auth.askansari.ai` domain.

- **So:** step 1's "no domain yet" and "no active deployment" do not hold in production. At
  step 9 (deploy guide step 7) the attach is skipped, and the probe before the promotion expects
  `/health` `200` from the deployment already there. The stop-on-`200` still applies to staging
  and to any environment without this decision.
- **Accepted risk:** a sign-up on that domain before the copy makes `copy.sh` refuse
  (`auth.users is not empty`).
- **Mitigation:** the users-and-accounts count
  (`select (select count(*) from auth.users) + (select count(*) from auth.account)`) is run
  immediately before step 6 and must print `0`.
- **Remedy if it does not:** ~~the runbook's own. Empty the auth database
  (`DROP SCHEMA auth CASCADE`) and re-run from step 5, where after a drop the `for` loop is run as
  printed (step 5's note). Then reverse the apply record above.~~ [Superseded 2026-11-21.] The
  runbook's "Empty the production auth database: drop and re-apply", then step 5 as check only.
  The apply record stays true.

## 2026-11-21: owner decisions (backend-only release; relayed by the security architect)

- **No service keys in the window.** No `create-service` and no `create-key` runs in the window.
  The `ansari-mcp` and WhatsApp keys are issued **after the window closes**, by
  [`service-keys-runbook.md`](service-keys-runbook.md), and never before step 6's
  `copy.sh: audit OK`. This supersedes the earlier line, in the deviation entry above, on issuing
  the keys between the copy and the promotion. That earlier line is struck through there, as
  history.
- **WhatsApp is out of this window** (#336 open).
- **The rehearsal precondition is waived for this window** (owner, 2026-11-21). The owner states
  the staging rehearsal was run end to end, and waives the written evidence, the security
  architect's verdicts and the same-commit requirement. Consequence: `rehearsal.md`'s result rows
  are blank and the staging edge verdict was never recorded, so the edge properties are first
  measured live at runbook steps 11 and 12, where the security architect decides whether the
  window goes on. Legacy web against the new `apps/api` has not been run; runbook step 12a is
  not available in production (owner, 2026-11-21, below), so steps 13 and 14 are the first time,
  alongside real users.
- **`MCP_COMPLETE_KEY_MODE=log-only` on `backend`** is already set (owner's statement, not
  verified from the repo). With no key issued, it is the only thing keeping `mcp.ansari.chat` and
  the agent skill served after step 10, so the runbook's step 1 refuses to start without it.
- ~~**Production `auth` deploys from `develop`, with auto-deploy on** (owner's statement). The
  promotion to `main` starts no `auth` deployment.~~ [Superseded 2026-11-21, after the window:
  this was the owner's statement before it. After the window production `auth`'s source is
  **`main`** (owner's statement) and it runs a deployment of `c314fa59` (Railway's
  "ansari-backend - auth-prod" status: pending 11:22:47Z, success 11:23:18Z). **Not
  established:** when the source became `main`, and whether that deployment was started by the
  push or by a dashboard action ("the production window, as run", step 11).] The window checks,
  before the promotion, that `auth`'s code equals the promoted commit's on its build paths
  (runbook step 9), so any later deployment of the promoted commit serves the code step 9
  checked. ~~Step 16 switches `auth`'s source branch to `main`.~~ [Superseded: step 16 confirms
  the source is `main` and records the deployment.]
- **On a production rollback, `auth` stays where it is** (~~untouched. It stays on the deployment
  it had all along~~ [superseded 2026-11-21: from step 11 on that is its deployment of the
  promoted commit, rollback state (b)]), with `auth.askansari.ai` attached and auto-deploy off for the
  rollback's duration ([`rollback.md`](rollback.md), step 3 item 4 and step 5).
- **The production auth database is never left without its schema.** Every drop runs in one
  transaction with the re-apply of the whole journal (the runbook's "Empty the production auth database:
  drop and re-apply"), so the apply record above stays true. Staging drops only.

## 2026-11-21: owner decision: legacy web goes offline by its maintenance flag (relayed by the security architect)

- **In production, legacy web is taken offline with the build-time `MAINTENANCE_MODE` variable on
  the legacy web service** (PR #418), **instead of detaching the web domain.** This reverses the
  owner's earlier decision of the same day: "web domain detached at step 3, re-attached at 13".
  Runbook step 3 sets it `true`, step 13 sets it `false`; [`rollback.md`](rollback.md) steps 1 and
  4 do the same. The web domain stays attached. It is a service variable of the legacy web
  service, never a shared variable: `backend`'s flag goes off at step 15, web's at step 13.
- **Staging is unchanged:** its web service is `apps/frontend`, which has no switch (#419), so it
  still detaches and re-attaches its domain.
- **Since #419 (2026-12-25):** `apps/frontend` follows `backend`'s `MAINTENANCE_MODE` through
  `/api/v2/app-check`. Staging still detaches and re-attaches its domain; the runbook's staging
  order is now 13, 15, 14.
- **Accepted residual:** a tab loaded before step 3's maintenance build went live, and not
  reloaded, keeps running the build it loaded against whichever `apps/api` is serving (runbook
  step 3, residual). The detach had the same residual: it stops new loads and reloads, not an
  open tab's calls to the api's own origin.
- **During the window, reset links and shared links on web land on the maintenance screen** (every
  route shows it and makes no api request).
- **Step 12a is skipped in production:** with the flag on, the legacy web service's Railway domain
  serves the maintenance build too. Legacy web against the new `apps/api` is first exercised at
  steps 13 and 14, alongside real users, a combination never run before (owner-accepted).
- **To record before the window (runbook step 1):** the legacy web service's current deployment ID
  and commit; that the commit carries PR #418's switch; that `MAINTENANCE_MODE` is absent or
  `false` there, as a service variable; that its `EXPO_PUBLIC_API_V2_URL` is an absolute api
  origin; and step 3's OFF check output (`web-flag-OFF`) with `web_flag`'s raw line.

## 2026-11-21: the production window, as run

The production cutover window ran on 2026-11-21. Production is live on the promoted commit.
Sources for each line are named. "Owner's statement" is what the owner reported. "Measured by
the security architect" is what the security architect measured from the owner's machine or
network. "Git" and "GitHub" are read from the repository and its API by the close-out builder.
**owner to fill** marks a value only the owner can see or hold; none of these is guessed.

> **Rollback-critical, needed before anything else:** `cutover_at` and the deadline
> (`cutover_at` + 24 hours); `backend`'s and legacy web's step 1 deployment IDs and commits;
> `auth`'s current deployment ID. **Until these are filled, [`rollback.md`](rollback.md) cannot be
> run as written** (it takes `cutover_at` as a `psql` variable, redeploys "the deployment whose ID
> the release record holds", and checks `auth`'s deployment ID). All are **owner to fill** in the
> rows below (steps 1, 3, 16).

### Commits

| What | Value | Source |
|---|---|---|
| Promoted commit | `c314fa5919e797d307a8daf132217c0b10765863` (merge of PR #421) | git |
| `main` before the push | `b1b6ddf0fa185c3da83db5c5e7f28478e1190431` (PR #418, the legacy web maintenance switch, merged to `main` 10:28:23Z); before that `27531c8f` (PR #384) | git, GitHub |
| Commits promoted | 1,484 (`git rev-list --count b1b6ddf0..c314fa59`); 0 `main`-only (`c314fa59..b1b6ddf0`) | measured before the push by the security architect; re-counted by the builder from git |
| `develop` during the day | `455415a0` (PR #417) → `ac4dca53` (PR #420, the merge-back of #418, merged 10:35:36Z) → `c314fa59` (PR #421, merged 11:07:24Z, mid-window, while the window was at step 6, on the owner's word) | git, GitHub |
| What those moves changed | `455415a0..ac4dca53`: `legacy/frontend-web` only (#418's switch). `ac4dca53..c314fa59`: `docs/`, `RELEASE.md`, `apps/api/tests/cutover-docs.test.ts`, `codev/state/`. Neither range changes a script, a migration, or `apps/auth`, `packages` or `apps/api` source | verified by the security architect and the main architect; re-read by the builder (`git diff --name-only`) |
| Operator checkout | Confirmed at `c314fa59`, clean, equal to `origin/develop`, before step 9 | security architect |
| Commit steps 5 to 8 ran from | **owner to fill** (one of `455415a0`, `ac4dca53`, `c314fa59`; identical on every script path) | owner |

### Deviations from the runbook

- The rehearsal precondition was waived (recorded above, "owner decisions (backend-only release)").
- Step 12a was skipped (recorded above: not available with legacy web's flag on).
- Web was taken offline by legacy web's `MAINTENANCE_MODE` flag, not by a domain detach (recorded
  above).
- PR #421 (docs only) merged to `develop` mid-window, at step 6, on the owner's word. The freeze
  allowed only the rehearsal's evidence PR. Nothing it changed is on a script path (Commits, above).
- The operator worked in the existing `develop` checkout, not a fresh clone detached at the
  recorded commit, as the runbook's operator environment says (owner's statement).
- Production `auth` got a deployment of the promoted commit at 11:22:47Z (step 11). The runbook
  expected none, on the owner's statement before the window that it deploys from `develop`. After
  the window its source is `main` (owner's statement). **Not established:** what started that
  deployment (the push, or a dashboard action such as a source-branch change) and when the source
  became `main`. The runbook (steps 1, 10, 11, 16), the deploy guide and the rollback now state
  the measured timeline and leave the cause open.
- Production `backend` did not auto-deploy after the push. The owner deployed it by hand (step 11).

### Step by step

| Step | Recorded | Source |
|---|---|---|
| 1 | Rollback targets (deployment IDs and commits of `backend`, legacy web and `auth`), deploy sources, the web flag's OFF check and raw line, `MCP_COMPLETE_KEY_MODE=log-only`: **owner to fill** | owner |
| 2 | Maintenance notice and alert silences: **owner to fill** | owner |
| 3 | Both flags on, measured before step 5: `app-check` `maintenance_mode` `true` on `api.askansari.ai` and `api-35.ansari.chat`; `web-flag-ON` on `ansari.chat` and `askansari.ai` (bundle line `MAINTENANCE_MODE:()=>t("true")`) | security architect |
| 3 | `cutover_at`: **owner to fill**. Session start: **owner to fill** | owner |
| 4 | Snapshot ids or PITR marks, app and auth databases: **owner to fill** | owner |
| 5 | `clean-tree`; `0000_auth_schema\|t`; `0001_api_key\|t`; users-and-accounts count `0`. **No journal file applied in the window**, so no `auth-journal-applied` line is added | owner's output, relayed to the security architect |
| 6 | Preflight problem counts `0` (owner's statement); users-and-accounts count `0` immediately before the copy | owner |
| 6, dry run | `copy.sh --dry-run`: rows `87825`, id_checksum `92b9083d907c7c15b577362599b46a32`, email_checksum `b8ac2bcbb446af459b0db18a255d045e`, hash_checksum `6ca8205aa6ce93bb075436158bd5347f`, credentials `87825`, system_domain_rows `0`; identical on both sides; `dry run audit OK (nothing committed)` | owner's output |
| 6, copy | Auth side: rows `87829`, id_checksum `ecad98407c9d0a5ba21ee309487a3849`, email_checksum `5ab544d25330b65fcc709e835f0c1801`, hash_checksum `02867f66829e19f24f2993d279ae1784`, credentials `87829`, system_domain_rows `0`; `copy.sh: audit OK`. The app block was relayed only from its credentials line down; `copy.sh` prints `audit OK` only when both blocks are equal (`apps/auth/scripts/cutover/copy.sh`). **87,829 users migrated** | owner's output |
| 6, note | The count rose by 4 between the dry run and the copy, minutes apart, with both flags on: legacy clients kept signing up under maintenance (runbook step 3, "Measured on 2026-11-21") | owner's output |
| 7 | `0009`: four `does not exist, skipping` notices and `DO` (no scaffold table existed); `0010`: `CREATE TABLE`; `0011`: `DO`. Checks: `t`, `YES`, `0` | owner's output |
| 8 | Admins granted (owner's statement). Number granted and the audit's line count: **owner to fill**. No address is written here | owner |
| 9 | `/health` `200`. The `auth` deployment unchanged and `auth-tree-matches`: owner's statement ("it's fine"). `<auth running commit>`: **owner to fill**. From outside: `/api/service/verify-key` `400` on an empty body, `/api/account/me` `401`, JWKS `200` | owner; security architect |
| 10 | Pushed at about 11:17Z (the CI run on `main` was created 11:17:58Z). `origin/main` == `c314fa59` | GitHub; security architect |
| 10 | The push printed `remote: Bypassed rule violations … - Changes must be made through a pull request.`: GitHub's notice of the admin bypass, read at the time as a rejection. It was not one (`origin/main` moved) | security architect |
| 10 | Session duration, steps 3 to 10: **owner to fill** | owner |
| 11 | Railway commit statuses on `c314fa59` (`gh api repos/iaser-ai/ansari/commits/c314fa59…/statuses`): CI on `main` ran 11:17:58Z to 11:22:54Z (its last job, `auth`, completed 11:22:53Z). From the push to 11:22:47Z Railway posted **nothing** for any service, not even a "No deployment needed" line (control: on `b1b6ddf0`, pushed 10:28Z, `api` got one at 10:28:25Z). At 11:22:47Z `auth-prod`, `mcp` and `whatsapp` went pending in the same second, about 6 s before CI finished; **what started them is not established** (the push, or a dashboard action); `mcp` success 11:22:59Z, `whatsapp` 11:23:10Z, **`auth-prod` success 11:23:18Z ("auth.askansari.ai")**. **`api` (production `backend`) got no status** until the owner ran **Deploy latest commit** on it: pending 11:25:39Z, success 11:27:11Z ("api-35.ansari.chat"). Why `backend` did not auto-deploy is **not established** (the main architect is investigating). Before the window, on the `develop` push of the same commit (11:07:26Z), `auth-prod` posted "No deployment needed - watched paths not modified" and production `mcp` deployed (`mcp.askansari.ai`, 11:07:43Z) | GitHub |
| 11 | After the `auth` deploy (11:23Z): `/health` `200`, JWKS `1` key, `/internal/…` `404`, `/api/account/me` `401` | security architect |
| 11 | The new `apps/api` serving: `/api/v2/_diag/client-ip` `200` on both api domains from 11:27Z | security architect |
| 11 | New `backend` deployment ID: **owner to fill** | owner |
| 12 | Edge probes at about 11:28Z, IPv4, from the owner's network: overwrite **PASS** on `api.askansari.ai` (via Cloudflare and direct), `api-35.ansari.chat` (direct) and `auth.askansari.ai` (via Cloudflare). A client-supplied `CF-Connecting-IP` through Cloudflare is refused by Cloudflare (`403`, `error code: 1000`). Not measured: IPv6 (no IPv6 on that network), `auth.askansari.ai` direct, distinctness (needs a second network; owed by the owner). **The security architect decided the window goes on.** Details: [`edge-check.md`](edge-check.md), Observations | security architect |
| 12a | Skipped (production; above) | |
| — | Probes on the new api's compatibility layer, about 11:29Z: wrong password `401` "Invalid email or password"; a legacy-style refresh token in the JSON body `401` "Invalid or expired refresh token"; `users/me` with no token `401` | security architect |
| 13 | Web flag off: the legacy web rebuild ran 11:30:21Z to 11:30:47Z (GitHub status `frontend-legacy`, "askansari.ai"); measured 11:32:41Z: `web-flag-OFF` on `ansari.chat` and `askansari.ai`, bundle line `t("")` | GitHub; security architect |
| 13 | New web deployment ID and `web-sources-match`: **owner to fill** | owner |
| 14 | Smoke test passed (owner's statement) | owner |
| 15 | Maintenance off: the `backend` redeploy ran 11:33:17Z to 11:33:51Z (GitHub status `api`); measured 11:36:26Z: `app-check` `maintenance_mode` `false` on both api domains | GitHub; security architect |
| 15 | Released mobile build relaunched and signed in: **owner to fill** | owner |
| 16 | Production `auth`'s source branch is `main` (owner's statement). `auth` is in rollback state (b): on its deployment of the promoted commit (pending 11:22:47Z, success 11:23:18Z; what started it is not established). Its deployment ID: **owner to fill** | owner; GitHub |
| 16 | Alerts un-silenced; the hotspot distinctness probe; the Tailscale forwarder removed and its key revoked: **owner to fill** | owner |
| 16 | **Rollback deadline** (`cutover_at` + 24 hours): **owner to fill** | owner |

### After the window, the same day

- **Service keys** (by [`service-keys-runbook.md`](service-keys-runbook.md), from the production
  auth shell, after the copy): `whatsapp`, created, `AUTH_WHATSAPP_API_KEY` set, tested working;
  `ansari-mcp`, created and tested working (owner's statement). The GitHub statuses show `mcp`
  redeploying 11:42:59Z to 11:43:13Z and `whatsapp` 11:44:56Z to 11:45:25Z. Key ids and names:
  **owner to fill** (an id is not a secret; a key is never written here).
- **The keys under a rollback** ([`rollback.md`](rollback.md), "Service keys"): WhatsApp is refused
  by the restored legacy `apps/api` (HS256 only), so it answers no one; MCP is served
  unauthenticated, as before the window; emptying the auth database deletes both keys, which are
  then created again and both variables replaced (warn the owner before the drop).
- **`MCP_COMPLETE_KEY_MODE` stays `log-only`** on `backend`. Enforcement comes after a week of
  verdicts, with #409.

### Open after the window

- Distinctness on every edge path, IPv6, and `auth.askansari.ai` direct to the Railway edge
  ([`edge-check.md`](edge-check.md)).
- What the push to `main` started, if anything: why production `backend` did not auto-deploy,
  what started the 11:22:47Z deployments of `auth`, `mcp` and `whatsapp`, and when `auth`'s
  source became `main` (main architect; the owner).
- Every other **owner to fill** row above (the rollback-critical ones are in the block at the
  top of this section).
- **No revert of the promotion is merged to `main` while production `auth`'s auto-deploy is on;
  turn it off first.** `27531c8f` has no `apps/auth/Dockerfile`, and `auth`'s source is `main`
  ([`rollback.md`](rollback.md), step 7).
- Capture the request headers on each edge path in production and replace the provisional shapes
  in [`edge-header-shapes.json`](edge-header-shapes.json); its via-Cloudflare shape's name
  describes a request Cloudflare refuses (`403`, `error code: 1000`; [`edge-check.md`](edge-check.md)).
- Step 9's `auth-tree-matches` was stated by the owner ("it's fine"), not shown. The rollback
  states that rest on it ((a) and (c)) are moot for this window, which is in state (b).
- `RELEASE.md`'s sentences on `auth`'s source branch and on the auto-deploy after a promotion (the
  main architect's to reconcile).

## 2026-12-30: app migration `0013` applied to production (#484)

**The owner's statement**, relayed by the architect; entered here on 2027-01-02. The steps are in
`RELEASE.md`, "The terms agreement release (#484)".

- **What:** on 2026-12-30 the owner applied `apps/api/drizzle/0013_terms_acceptances.sql` to the
  **production** app database, ahead of the promotion that carries the code (2027-01-02, below).
- **Time:** not recorded.
- **From:** the commit the SQL was taken from is not recorded.
- **Check:** the owner showed the table, `terms_acceptances`, on production the same day.

`DEPLOYED_THROUGH` (`apps/api/tests/migration/migration-schema-parity.test.ts`) already names
`0013_terms_acceptances`.

## 2026-12-31: auth migration `0002` applied to staging and production (#637)

**The owner's statement**, relayed by the architect; nobody else read the auth databases. The steps
are in `RELEASE.md`, "The account metadata release (#637)".

- **What:** on 2026-12-31 the owner applied `packages/auth/drizzle/0002_account_metadata.sql` to the
  **staging** and to the **production** auth database.
- **From:** the latest commit of `builder/air-637` (PR #638), which is
  `e61948b01cf1a9ba2c86b8827379213d3e3546ca` that day. The file is unchanged since `b9ee0736`, the
  commit that added it.
- **Check:** the column check printed `jsonb|YES` in both.

The apply record (`packages/auth/tests/migration/auth-journal-parity.test.ts` reads this line):

auth-journal-applied: 0002_account_metadata

**The sign-in service's healthcheck (step 0): met in both environments**, as main read it on the host
at 09:01 UTC the same day. Each deployment was made after the setting, carries it and went active, and
`/health` answers 200 on both:

| Service | Environment | `SUCCESS` deployment created | Commit | `healthcheckPath` | `healthcheckTimeout` | `restartPolicyMaxRetries` (reported, not required) |
|---|---|---|---|---|---|---|
| `auth` | staging | 08:59:59 | `a8f86c62` | `/health` | 300 | 10 |
| `auth-prod` | production | 09:00:47 | `0ae5db39` (a redeploy of the running code) | `/health` | 300 | 10 |

An earlier read, at 08:57 UTC, found the path set and no timeout on either; the owner then set it.

## 2027-01-02: production promotion, `0ae5db39` to `ec135099`

Run by the main architect on the owner's word, `release` (03:33 UTC). All times are UTC. The facts are
the main architect's.

**Before the promotion**

- CI was green on `ec135099`.
- The legacy check (the legacy web's 20 requests, in its order) ran on staging at that commit on
  2027-01-01, 10:44: 20 of 20.
- The local smoke test (`RELEASE.md`) passed on that commit **except its step 6**, the real question.
  That failed on the operator's machine only: its developer-key route to the model was slow. The same
  step passed on `45f5de77` on 2026-12-31.

**The promotion**

- `main` was fast-forwarded from `0ae5db39` to `ec135099` and pushed at 03:34:32. `develop` was at
  `ec135099` and had not moved since the checks above.
- Railway created deployments for `backend`, `auth-prod`, `whatsapp` and `mcp` by itself at 03:35:14;
  all four were `SUCCESS` at `ec135099` by 03:38. Unlike on 2026-11-21, `backend` needed no manual
  deploy.

**After it**

- **CI** on the promoted commit: 18 of 18.
- **Health:** 200 at 03:38 on `https://api.askansari.ai/api/health`,
  `https://api-35.ansari.chat/api/health`,
  `https://ansari-multisage-backend.up.railway.app/api/health` and `https://auth.askansari.ai/health`.
  Read again at 03:54 on two of them only, `https://api.askansari.ai/api/health` and
  `https://auth.askansari.ai/health`: both 200.
- **The legacy web's 20 requests,** in its order, with a throwaway account deleted at the end, against
  the address the live legacy web calls (`https://ansari-multisage-backend.up.railway.app/api/v2`):
  20 of 20, as on staging. A real question was answered in 7 seconds by production's own model.
- **Sentry,** watched to 03:54: nothing new but one regrouped issue, a chat message whose body is not
  valid JSON (#648). It was present before; source maps now name the real line, so it groups anew.

**The deploy settings on the host,** read the same night by the main architect with the Railway CLI;
for production, from the deployments at `ec135099`:

| Service | Environment | `healthcheckPath` | `healthcheckTimeout` | `restartPolicyType` | `restartPolicyMaxRetries` |
|---|---|---|---|---|---|
| `backend` | production | not set | not set | `ON_FAILURE` | 10 |
| `backend` | staging | not set | not set | `ON_FAILURE` | 10 |
| `auth-prod` | production | `/health` | 300 | `ON_FAILURE` | 10 |
| `whatsapp` | production | `/` | 300 | `ON_FAILURE` | 10 |
| `mcp` | production | not set | not set | `ON_FAILURE` | 10 |

Not read: the frontend service, and `auth` on staging (its latest deployment is `SKIPPED` and shows no
settings).

**Not done at the time of writing:** the owner's own sign-in with an existing account.

**Seen and left:** `api.askansari.ai` answers a Cloudflare 1010 to a scripted client (Python's), while
curl gets 200.
