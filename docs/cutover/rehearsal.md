# Cutover rehearsal on staging (spec 300, plan phase 13)

**Owner amendment R-2 (2026-10-17), with auto-deploy on (owner, 2026-10-19).** The branch is
never deployed to staging ahead of its merge. The whole window runbook
([`better-auth-cutover.md`](better-auth-cutover.md), its "Staging rehearsal" section gives the
differences) runs on staging, with the cutover PR's merge to `develop` as its step 10, and then
the rollback ([`rollback.md`](rollback.md)). `develop` is frozen from that merge on. This file holds the procedure and, filled in by the docs-only evidence PR, the results.
`develop` is not promoted until that PR merges (waived for the 2026-11-21 window by the owner;
see the owner's statement under Part F).

Who does what:
- the owner operates Railway and runs every database step from the operator environment, the
  owner's machine through staging's Tailscale forwarder (`copy.sh`, `0009`–`0011`, `grant-admin.ts`, the
  rollback script)
- the main architect prepares the filled-in staging command sheet and checks outputs
- the builder runs the client-side checks (Parts C and D, and the edge probes)

**What is recorded here.** Counts, checksums, timings, exit codes and pass/fail only. Never a row,
an email address, a password, a hash, or a URL with credentials. The preflight also prints the
legacy admins' ids and addresses: that inventory stays with the owner and is not copied here.

## The data: staging users, not a production clone (owner amendment, 2026-10-17)

The plan called for a clone of the production app database (C-3). **The owner amended this:** the
rehearsal runs on the users already in the staging app database, with no production restore. The
security architect accepted the amendment with the mitigations below.

A clone would have shown two things that staging cannot:

- **Production's data shape**: case collisions, NULL timestamps, hash formats, legacy admins and
  system rows. Covered instead by:
  1. The owner runs the read-only `apps/auth/scripts/cutover/00-preflight-app.sql` against
     production. They run it for B-1 and B-4 anyway, and it flags every blocking class ahead of
     the window.
  2. Part A below seeds staging with one row per class, so each of the copy's guards is shown to
     fire in the real environment.
- **Real-size timings**: covered by the scaling rule in Part B.

## Environment

- Staging, isolated from production, with auto-deploy **on** for `backend`, the staging web
  service and `auth`. The cutover PR's merge (step 10) deploys all three; before it, every
  database step runs from the PR head, and `auth-staging.askansari.ai` is attached at step 9
  (spec H-5, main M3), after the admin roles and before the merge, to an `auth` service with no
  active deployment (its PIR #59 deployment removed first).
- Postgres 18 on both the staging app and auth servers. `psql --version` on the owner's machine
  reports 18 (the window's step 1 precondition, rehearsed).
- **The operator environment is the window's (spec H-8), and the rehearsal proves it, not only
  the SQL:** the owner's machine, staging's Tailscale forwarder (the runbook's two mappings), a checkout
  of the cutover PR's head (current with `develop`; step 10 checks the merge commit's tree equals
  it), staging's two URLs entered with
  `read -rs`, the step 1 hygiene checklist, and the TLS probe recorded. Record the timings of the
  copy and the audits from this machine: the production window's estimate scales from them.

## Un-rehearsed residuals

- **Legacy web against the new `apps/api` (window steps 13 and 14; #416).** The backend-only
  release (owner, 2026-11-21) keeps production web on legacy web, with no web swap. Staging web
  serves `apps/frontend`, so steps 13 and 14 on staging re-attach and smoke-test `apps/frontend`,
  not legacy web. Legacy web against the staging api (sign up, sign in, ask, reset password,
  delete account) has never been run, and #416 lists it as evidence still blank. In production,
  step 12a is not available with legacy web's maintenance flag on (owner, 2026-11-21), so that
  combination is first exercised at production steps 13 and 14, alongside real users.
- **Legacy web's maintenance flag (production only; owner, 2026-11-21).** Production takes legacy
  web offline with the legacy web service's own `MAINTENANCE_MODE` (PR #418) instead of detaching
  its domain. Staging still detaches and re-attaches its domain: the flag's steps 3 and 13 are not
  rehearsed. Staging web is `apps/frontend`, which follows `backend`'s `MAINTENANCE_MODE` through
  `/api/v2/app-check` (#419): from step 3 until `backend`'s flag goes off at step 15, it shows the
  maintenance screen even with its domain attached.

## Owner-accepted residuals (not a rehearsal gap)

- **A delete made directly at `apps/auth` (spec H-6, R3).** `DELETE /api/account` called with the
  user's own token, bypassing `apps/api`, leaves the app row and no tombstone; a later sign-up with
  the same email is refused as an email conflict until an operator clears it. The response: the
  `email-conflict` Sentry alert names the holder id; the audit and the one-transaction cleanup in
  the runbook's "Orphan app rows" section clear it. `apps/api/tests/auth/resolve-user.test.ts`
  runs that cleanup against the refusal. On staging, rehearse it once: sign up a throwaway user,
  delete it at `apps/auth` directly, sign up again with the same address, confirm the alert, run
  the audit and the cleanup, and confirm the second account's first request succeeds.

| Check | Result |
|---|---|
| direct delete → re-sign-up refused, alert names the holder | |
| audit lists the holder id | |
| cleanup prints `INSERT 0 1`; the new account's first request succeeds | |

## Part A: the guards fire (runbook steps 4 to 6)

From the operator environment, after runbook step 4 and before step 5, seed the staging app
database. The existing staging users and system rows stay. Every `rehearsal-anomalies.ts`
command is piped straight into psql. The script refuses without `CUTOVER_ENV=staging` (the runbook's
step 1 variable), an app host that is not staging's forwarder, a dirty or unpromoted checkout, or a terminal on stdout:

```bash
export CUTOVER_ENV=staging                                 # set at step 1 already; the host must be staging's forwarder
SEED="./apps/auth/node_modules/.bin/tsx apps/auth/scripts/cutover/rehearsal-anomalies.ts"
read -rs REHEARSAL_PASSWORD && export REHEARSAL_PASSWORD   # typed, ≥ 12 characters; kept for Part B's sign-ins
$SEED seed | psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 --single-transaction
```

Expected: no output and exit 0. Run it a second time and it must fail with
`rehearsal rows already exist; run remove first`.

The seed is eight rows:
- a collision pair: two emails that normalize to one
- a non-bcrypt (scrypt-shaped) hash, which no legacy row should hold
- a NULL `updated_at`
- a mixed-case email with a `$2a$` hash
- a `$2b$` hash
- a legacy `is_admin` row
- a guest-shaped row (`guest_` + 10 characters, Welcome Guest)

1. Run the preflight:
   `psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f apps/auth/scripts/cutover/00-preflight-app.sql`.
   On top of the staging users' own numbers, it must show the seed:
   - one more collision group (of 2 rows)
   - `not_normalized` up by 2
   - `null_updated_at` = 1
   - `$2a$`/60 ≥ 1
   - `not_bcrypt` = 1, and one `abab`/161 row in the hash formats
   - guests up by 1
   - one more legacy admin

   Record counts only; the admin inventory stays with the owner.
2. Apply the auth baseline, the whole auth journal (runbook step 5), then run step 6's `apps/auth/scripts/cutover/copy.sh`.
   **It must exit non-zero** with
   `cutover copy: 1 normalized email(s) are held by more than one row`. Then:
   - `psql "$AUTH_DATABASE_URL" -X -At -c "select (select count(*) from auth.users) + (select count(*) from auth.account)"` prints `0`
   - `psql "$AUTH_DATABASE_URL" -X -At -c "select count(*) from pg_class where relname = 'import_users'"` prints `0`
3. `$SEED resolve-collision | psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 --single-transaction`,
   then `copy.sh` again. **It must exit non-zero** with
   `cutover copy: 1 row(s) have a hash that is not bcrypt $2a$/$2b$ of length 60`, and both checks
   above print `0`.
4. `$SEED resolve-hash | psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 --single-transaction`,
   then `copy.sh` again. **It must exit non-zero** with
   `cutover copy: 1 row(s) have a NULL created_at or updated_at`, and both checks above print `0`.
5. `$SEED resolve-null | psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 --single-transaction`,
   then `copy.sh` a fourth time. It must print `copy.sh: audit OK`. The runbook continues at
   step 7 (Part B).

| Step | Expected | Exit code | Auth rows after | TEMP table left | Result |
|---|---|---|---|---|---|
| A1 preflight | every class counted | | n/a | n/a | |
| A2 copy with the collision | aborts naming a count | | | | |
| A3 copy with the non-bcrypt hash | aborts naming a count | | | | |
| A4 copy with the NULL timestamp | aborts naming a count | | | | |

## Part B: the pass run, timed

Follow the window runbook step by step, as written. For each step, record the start, the end, and
the **Check:** output (counts and checksums only).

After the copy, sign each seeded user in against the staging auth service with
`REHEARSAL_PASSWORD`, once its deployment is healthy (step 11). Each must return the seeded id (the `e0300000-…` ids in the script):
- The mixed-case row signs in with its address in **upper case**.
- The `$2a$` and `$2b$` rows both sign in.
- The legacy admin holds `role = 'admin'` after `grant-admin.ts`, and `05` lists it.
- The guest signs in with its stored session (Part D).
- System rows are absent from `auth.users` (`system_domain_rows|0`).

| Step | Measured on staging | Scaled? | Production estimate | Check output |
|---|---|---|---|---|
| 1 Preconditions | | no | | |
| 2 Comms and alert silencing | | no | | |
| 3 Maintenance mode on, web off, and `cutover_at` | | no | | |
| 4 Snapshots | | no | | |
| 5 The auth baseline | | no | | |
| 6 The copy and the audits | | **yes** | | |
| 7 The app window migration | | no | | |
| 8 Admin roles | | no | | |
| 9 Attach `auth.askansari.ai` | | no | | |
| 10 Promote `develop` to `main` (staging: merge the cutover PR) | | no | | |
| 11 The deploys: `auth` and `backend` | | no | | |
| 12 Edge probe on the `apps/api` production domains | | no | | |
| 13 Web back | | no | | |
| 14 Public smoke tests | | no | | |
| 15 Maintenance mode off | | no | | |
| 16 Re-enable alerting | | no | | |

**Scaling rule.**
- Only step 6 (the copy and the audits) is scaled, by `production to_copy ÷ staging to_copy`. Both
  counts come from the preflight's "Rows to copy".
- Deploys, snapshots, DNS and the smoke tests are recorded as measured.
- The window's **comms allowance is three times the scaled total.**

| Value | |
|---|---|
| staging `to_copy` | |
| production `to_copy` (the owner's preflight) | |
| scale factor | |
| step 6 measured → scaled | |
| session, steps 3 to 10 (security W1) | |
| scaled total (all steps) | |
| comms allowance (3 × the scaled total) | |

The audits, both sides (`copy.sh` output):

| Line | App | Auth |
|---|---|---|
| `rows` | | |
| `id_checksum` | | |
| `email_checksum` | | |
| `hash_checksum` | | |
| `credentials` | | |
| `system_domain_rows` | | |

## Part C: unmodified clients against staging

| Client | Login | Bearer call | 401 after 15 min | Refresh | Retry |
|---|---|---|---|---|---|
| Released mobile build (or the same build pointed at staging) | | | | | |
| Admin analytics login | | n/a | n/a | n/a | n/a |

`legacy/frontend-web` is not retired in this release: it stays production's web app (backend-only,
owner 2026-11-21). Its run against the staging api is the residual above.

## Part D: stored-guest sign-in (G-5)

A guest created on the legacy stack **before** the copy signs in from the phase 10 client after
it. It must get the same id and the same threads, with **no** new sign-up.

| Check | Result |
|---|---|
| same id (yes/no) | |
| thread count before → after | |
| new sign-ups during the sign-in | |

## Part E: rollback rehearsal (scenario 9k)

Follow [`rollback.md`](rollback.md) as written:
1. Remove the post-cutover users: the dry-run count, then `confirm=yes`.
2. Redeploy the previous image.
3. A migrated user signs in with the legacy password through the legacy code.
4. A client signed in during the window (the released mobile build, signed in after step 15) is
   signed out once on its next call, and signs in again with the legacy password.
5. Check that no post-cutover user remains.

| Check | Result |
|---|---|
| dry-run count | |
| deleted | |
| post-cutover users left | |
| legacy sign-in of a migrated user | |
| window-signed-in client: signed out once, then signs in with the legacy password | |
| time, rollback step 1 to step 6 | |

## Part F: the second forward run, and clean-up

After the rollback, follow rollback.md's restart procedure (empty the auth database, restart from
window step 5, after steps 1 to 4), so staging ends on `develop`. Its step 10 redeploys the merge
commit on `auth`, `backend` and the staging web service and turns auto-deploy back on (the merge
is still on `develop`; the rehearsal does not revert it). Then:
1. Run `$SEED remove | psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 --single-transaction`.
2. Confirm auto-deploy is on for all three.

`develop` is frozen, so there is no re-run after a later merge: the merge commit below is what
production receives.

**2026-11-21, owner's statement (to the security architect):** the staging rehearsal has been
run end to end. The result rows in this file are still blank; they await the owner's numbers. No
result is recorded here until then. **The owner waives, for this production window, the written
evidence, the security architect's verdicts and the same-commit requirement** (2026-11-21;
runbook step 1, "Production only"). The rows stay blank.

| Run | `develop` merge commit | Result |
|---|---|---|
| forward run (Parts A–D) | | |
| rollback (Part E) | | |
| second forward run | | |

## Verdicts

**Staging edge verdict:** _pending_

The verdict is recorded only after both paths are measured, with the measured shapes copied into
`edge-header-shapes.json`. It selects no mode (spec H-4): it is the evidence `apps/api`'s per-IP
limits on the layer, and the router's per-IP default on `apps/auth`, rest on.
