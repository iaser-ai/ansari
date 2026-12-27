# Release Process

How Ansari's backend goes from `develop` to production. This codifies the
process that was previously in architect notes; the smoke sequence and the
migration runbook were both proven in real releases on 2026-08-02.

## Deployment model

- **`develop`** is the integration branch. It is protected: PRs only, with seven
  required CI checks, which are every job of `.github/workflows/ci.yml`:
  `gitleaks (secret scan)`, `api (lint, typecheck, test, build)`,
  `auth (lint, typecheck, test, build)`, `frontend (lint, typecheck)`,
  `eval (lint, typecheck, test)`, `repo scans (lint, typecheck, test)` and
  `whatsapp service (lint, typecheck, test, build)`. Three more checks are
  not required: `MCP application` (`.github/workflows/mcp.yml`),
  `API image (upload stage reaches Sentry)` (`.github/workflows/api-image.yml`) and
  `frontend end-to-end (Playwright)` (`.github/workflows/frontend-e2e.yml`), which run
  only on pull requests that touch their paths. No CI job builds, lints or tests
  the old projects under `legacy/`.

  > **Renaming a job, or changing which checks are required.** Required status
  > checks are matched by the **name** a job emits, not by its id. A required
  > job renamed on its own never reports under the old name again, which leaves
  > every PR unmergeable until a repo admin edits the protection rule. So change
  > the rule on `develop` **and** the `name:` line in `.github/workflows/ci.yml`
  > together, as one coordinated change; it needs repo-admin access. In the same
  > pull request, update the recorded list at the top of
  > `apps/api/tests/contributor-docs.test.ts`: that test cannot read branch
  > protection, so the list is the record, and it fails until this paragraph
  > and [CONTRIBUTING.md](CONTRIBUTING.md) agree with it. Read the rule with
  > `gh api repos/iaser-ai/ansari/branches/develop/protection/required_status_checks`.
> ### Railway service configuration (spec 48 — monorepo layout)
>
> The services build with the **repo root** as their Root Directory: the pnpm
> workspace needs the root `pnpm-lock.yaml`, and the TypeScript Dockerfiles now also
> `COPY packages packages`. Do **not** set Root Directory to the app folder.
>
> | Service | Dockerfile path |
> |---|---|
> | backend | `apps/api/Dockerfile` |
> | frontend (web) | `apps/frontend/Dockerfile.web` |
> | auth | `apps/auth/Dockerfile` |
> | whatsapp | `apps/whatsapp/Dockerfile` |
> | mcp | `apps/mcp/Dockerfile` |
>
> **`whatsapp` runs the TypeScript service in both environments** (verified 2026-12-19): staging was repointed on
> 2026-12-15 with #446's merge, production on 2026-12-19. The Python service in `legacy/whatsapp` is deleted, and the
> `whatsapp-ts` row that recorded the port before cutover is retired.
>
> **Watch paths** — set these per service, or Railway rebuilds *every* service on every push
> (any commit touches the root lockfile):
>
> ```
> backend:   apps/api/**       packages/**  package.json  pnpm-lock.yaml  pnpm-workspace.yaml
> frontend:  apps/frontend/**  packages/**  package.json  pnpm-lock.yaml  pnpm-workspace.yaml
> auth:      apps/auth/**      packages/**  package.json  pnpm-lock.yaml  pnpm-workspace.yaml
> whatsapp:  /apps/whatsapp/**  /packages/**  /package.json  /pnpm-lock.yaml  /pnpm-workspace.yaml  /.dockerignore
> mcp:       apps/mcp/**       packages/**  package.json  pnpm-lock.yaml  pnpm-workspace.yaml  .dockerignore
> ```
>
> For backend, frontend and auth, `packages/**` is **not optional**. The shared config packages are copied into those
> images, so a packages-only change alters the built artifact. Omit the pattern and
> that change ships nothing — no rebuild, no deploy, and no error. The image simply
> drifts from the repo. **mcp watches it defensively:** its build stage copies `packages/` and installs from it, but
> its only workspace dependency is a devDependency (`@ansari/eslint-config`) and its final image is `dist` plus
> `package.json`, so today a packages-only change does not alter the shipped image. The pattern stays so that a future
> runtime dependency cannot ship silently. **whatsapp** (`apps/whatsapp`, the TypeScript service, #358) sits inside the
> pnpm workspace and copies `packages/`, so it watches the same shared paths as backend.
> The Dockerfile exposes port 3200, but Railway
> assigns `PORT` itself and both environments were given 8080, so do not set `PORT` as a service variable.
> whatsapp and mcp add `.dockerignore`: their images build from the repo root, so that file decides what the build can see.
>
> **Deploy settings** — backend healthcheck `/api/health` (timeout 300s), frontend
> healthcheck `/`, whatsapp healthcheck `/` (timeout 300s), auth healthcheck `/health` (200 only when the auth database
> answers; timeout 300s), mcp healthcheck `/health` (timeout 300s); restart ON_FAILURE, max 3 retries.
>
>
> **whatsapp service (spec 321, the TypeScript service in `apps/whatsapp`; #358)** — one listener on `PORT`
> (3200 by default; the public domain's target port must match, and both environments were assigned 8080).
> Build: repo-root context, `apps/whatsapp/Dockerfile`. Health check `/`. The Meta callback URL is
> `https://<domain>/whatsapp/v3`, one Meta app per environment. Environment surface (full list in
> `apps/whatsapp/.env.example`):
> `ENVIRONMENT` (required: `development`, `staging` or `production`; the same name apps/api and apps/auth use), `BACKEND_SERVER_URL` (apps/api),
> `AUTH_SERVER_URL` and `AUTH_WHATSAPP_API_KEY` (apps/auth, issue #329),
> `META_BUSINESS_PHONE_NUMBER_ID`, `META_ACCESS_TOKEN_FROM_SYS_USER`, `META_ANSARI_APP_SECRET` and
> `META_WEBHOOK_VERIFY_TOKEN` (all four of the same Meta app, all required),
> `SENTRY_DSN`, `WA_MAINTENANCE_MODE`, `WHATSAPP_CHAT_RETENTION_HOURS`, `LOGGING_LEVEL` (unset = `INFO`).
> **Prefix routing (issue #363):** one WhatsApp number can feed production, staging and a developer's machine. A message with no prefix is production's, `!s ` is staging's and `!d ` is development's; each environment ignores the others' and drops its own prefix before asking apps/api. On staging, testers must start every message with `!s `.
> **Order of the Meta steps:** subscribe the production WhatsApp account to the staging (or development) app only once the prefix code is running there. In the other order, staging answers every real user's plain message on the production number, and users get two answers.
> **`ENVIRONMENT=production` on the production service:** Sentry events are tagged `production`, and `/sentry-debug` is not mounted. The TypeScript service reports errors only: it does not sample traces or profiles (the Python service did, at 0.2).
>
> The service refuses to start if a secret above is missing, or if any `MOCK_*` switch is set outside
> `ENVIRONMENT=development`.
>
> **mcp service (issue #364; staging only for now)** — one listener on `PORT` (3000): set `PORT=3000` as a
> service variable so Railway does not assign its own, and make the public domain's target port match. Build: repo-root context, `apps/mcp/Dockerfile`, which copies `package.json`, the lockfile,
> the workspace file and `packages/` and runs the root `mcp` script. Health check `/health`. Hosts connect at
> `https://<domain>/mcp`. Its settings are recorded in `apps/mcp/railway.toml`. Environment, for staging
> (`mcp-staging.askansari.ai`; full list in `apps/mcp/README.md`):
>
> | Variable | Value |
> |---|---|
> | `MCP_ALLOWED_HOSTS` | `mcp-staging.askansari.ai` (the server refuses any other Host on `/mcp`) |
> | `ANSARI_API_BASE_URL` | `https://api-staging.askansari.ai` (the default is production) |
> | `ANSARI_CLIENT` | `ansari-mcp-staging` |
> | `ANSARI_API_AUTHORIZATION` | `Bearer ansari_mcp_staging_<64 letters>`: the staging key, made in the staging auth shell with `--client-id ansari-mcp-staging` and set **before** apps/api staging deploys #314 (`docs/cutover/service-keys-runbook.md`) |
> | `ANSARI_RELEASE` | **Not set; remove it if present.** `apps/mcp/Dockerfile` passes on the commit Railway gives the container, so `/health` names it. A dashboard variable that refers to the commit is always empty (#548). Set by hand, it wins; with no commit either, the release is the application version. The service must have **no custom start command**, which would replace the Dockerfile's: see "The release label release (#548)" |
>
> `MCP_ALLOWED_ORIGINS` is left unset at first: it defaults to the allowed hosts, and requests without an Origin
> pass. The Cloudflare Workers path (`apps/mcp/wrangler.jsonc`) is not this deployment.
>
> **auth service (spec 300)** — one listener: the public domain
> (`auth.askansari.ai`, `auth-staging.askansari.ai`) targets `PORT` (3100); set it as
> a service variable. `backend` reaches it at that domain too (`AUTH_URL`), like any
> client: no private-network hop, no shared secret (spec amendment H-1).
> It has its OWN Railway Postgres, the auth database, with snapshots or PITR
> enabled before its first real row, on Postgres 18 (C-4: the owner's service; in staging it
> already exists, empty; in production its schema is already applied, and window step 1 checks it
> holds no users and no accounts).
> Its image is the service only: no Postgres client
> and no migration SQL. The cutover runs from the owner's machine over the Tailscale route
> (spec amendment H-8; the runbook's "operator environment"). The two operator scripts run from
> a checkout with the auth database's `DATABASE_URL` (`pnpm exec tsx scripts/grant-admin.ts …`,
> `… scripts/ban-user.ts …`), or in the image from `/repo/apps/auth` with
> `./node_modules/.bin/tsx scripts/…` (tsx directly: the image has no pnpm for its non-root user).
>
> **`ENVIRONMENT` on `backend` and auth (#314 Amendment 3)** — the deployment label, also each
> service's Sentry environment and the environment in every service key's prefix. It has **no
> default in any process** (owner, 2026-11-12): every deployed service, every operator shell that
> runs an apps/auth script, and local dev (`development`) set it. Under `NODE_ENV=production` both
> services refuse to boot without it, or with `development`:
>
> | Service | staging | production |
> |---|---|---|
> | `backend` (apps/api) | `ENVIRONMENT=staging` | `ENVIRONMENT=production` |
> | auth (apps/auth) | `ENVIRONMENT=staging` | `ENVIRONMENT=production` |
>
> **Deploy order:** set `ENVIRONMENT` on `backend` and auth, in staging and in production,
> **before** the deploy that carries #314. A deploy without it fails its healthcheck and Railway
> keeps the previous deployment.
>
> **frontend (web) build variables** — `Dockerfile.web` bakes `EXPO_PUBLIC_API_URL`
> and `EXPO_PUBLIC_AUTH_URL` into the bundle at build time, so a change needs a
> redeploy. **Both are mandatory on every web service built from
> `apps/frontend/Dockerfile.web`**: today that is staging web only, and a production
> `apps/frontend` service when one is created (#305). The image build fails at its guard
> (`apps/frontend/scripts/check-web-env.mjs`, #317) when either is unset or empty,
> naming the variable. They name the SAME environment: production
> `https://api.askansari.ai` + `https://auth.askansari.ai`, staging
> `https://api-staging.askansari.ai` + `https://auth-staging.askansari.ai`; a pair
> with one production host and not the other fails the build, showing both values.
> **Production web stays on `legacy/frontend-web` for now (#416):** it builds from its
> own `legacy/frontend-web/Dockerfile`, takes `EXPO_PUBLIC_API_V2_URL`, and has no such
> guard; neither variable above is needed on it. It also takes `MAINTENANCE_MODE` (PR #418): on
> for `true`, `True` or `1`, anything else or unset is off. When on, every route shows the
> maintenance screen and makes no api request. It is baked in at build time, so a change rebuilds
> and redeploys the service and takes effect only when that deployment is live; a tab that
> already loaded the app keeps its build until reloaded (`legacy/frontend-web/README.md`). Set it
> as a **service variable** of the legacy web service, never a shared variable: `backend`'s
> `MAINTENANCE_MODE` is a different switch, turned off at a different time. **The Railway
> variable is `MAINTENANCE_MODE`, and the value is `true` with no quotes.** An
> `EXPO_PUBLIC_MAINTENANCE_MODE` set on the service has no effect: only the `MAINTENANCE_MODE`
> build argument reaches the build, and the Dockerfile's `ENV` line sets the `EXPO_PUBLIC_` name
> from it (`legacy/frontend-web/Dockerfile:18,30`). A quoted `"true"` is not an on-value.
> The app's staging defaults (`DEFAULT_API_URL`, `DEFAULT_AUTH_URL`) serve local
> `expo start`/`expo export` only, never an image. The `apps/frontend` web app signs in at
> `EXPO_PUBLIC_AUTH_URL` (spec 300).
>
> **`apps/*/railway.toml` are not read by Railway here.** This project configures
> deployment through the dashboard with a Dockerfile path (confirmed by the operator,
> 2026-08-21). Railway does support a config-as-code path setting; this project does
> not use it. The tomls record the same values in git so the intended configuration
> stays reviewable — update them in the same PR whenever you change a dashboard
> setting, or the record drifts from reality.

- **`main`** is the production branch. The Railway service `backend` (a name in the
  Railway dashboard — unrelated to the `apps/api/` directory, and not stale)
  auto-deploys every push to `main`. Its effective settings are in the block above:
  root directory = repo root, dockerfile build from `apps/api/Dockerfile`,
  healthcheck `/api/health` with a 300s timeout, restart `ON_FAILURE` up to 3 times.
  `apps/api/railway.toml` records those same values in git.
  > **Superseded 2026-11-21 (marker; the full reconciliation is pending):** `backend` did **not**
  > auto-deploy on the 2026-11-21 push to `main`; the owner deployed it by hand. The cause is
  > open. See [`docs/cutover/release-record.md`](docs/cutover/release-record.md), "the production
  > window, as run".
  The production `auth` service deploys from `develop` today (owner's statement, 2026-11-21),
  and from `main` after the cutover window's step 16 switches it.
  > **Superseded 2026-11-21 (marker; the full reconciliation is pending):** as of 2026-11-21,
  > production `auth`, `mcp` and `whatsapp` deploy from `main`: the owner's statement for `auth`;
  > for `mcp` and `whatsapp` inferred from their deployments of the promoted commit at 11:22:47Z,
  > not confirmed. When the sources changed is not established. See
  > [`docs/cutover/release-record.md`](docs/cutover/release-record.md), "the production window,
  > as run".
- **Promotion is a fast-forward, nothing else.** `main` is moved to `develop`'s
  tip with `--ff-only` — no merge commits, no cherry-picks, so `main` is always
  an exact prefix of `develop`'s history.

## Standard release checklist (develop → main)

1. **CI green** on the `develop` tip you intend to ship.
2. **Pre-promotion local smoke test passes** (next section) on that same tip.
3. **Explicit human go**, once what the release's own section below asks for before the
   promotion (a migration, a setting) is done in production. A human says "release" — green CI
   alone is never a reason to promote.
4. **Promote (fast-forward only):**

   ```bash
   git fetch origin
   git checkout main
   git pull --ff-only
   git merge --ff-only origin/develop
   git push origin main
   ```

   If `--ff-only` refuses, stop: `main` has diverged. Investigate — never
   force-push `main`.

5. **Watch the Railway auto-deploy** until the new deployment is live.
   > **Superseded 2026-11-21 (marker; the full reconciliation is pending):** after the
   > fast-forward push to `main` on 2026-11-21, Railway posted no status for any service for
   > about five minutes, and `backend` got no deployment at all until it was deployed by hand from
   > the dashboard; what started the other services' deployments at 11:22:47Z is not established.
   > After a push to `main`, if Railway posts nothing for `backend` within a minute, deploy it
   > manually at the pushed commit and check the deployed commit. See
   > [`docs/cutover/release-record.md`](docs/cutover/release-record.md), "the production window,
   > as run".
   `/api/health` is a real deploy gate: it returns 200 only when the database
   answers `SELECT 1` (within 2s) and 503 otherwise, so a deploy with a broken
   `DATABASE_URL` fails its healthcheck instead of going live broken.
6. **Health-check both production domains** (both serve the Railway `backend`
   service):

   ```bash
   curl -fsS https://api.askansari.ai/api/health
   curl -fsS https://api-35.ansari.chat/api/health
   ```

   Both must return 200 with `{"status":"ok","service":"ansari-backend",...}`.
7. **Sentry watch, 15 minutes.** Watch the backend Sentry project for new or
   spiking issues (wired via `apps/api/sentry.server.config.ts`). Only after a
   quiet 15 minutes is the release considered done.
8. Anything wrong → **Rollback** (last section).

## Pre-promotion local smoke test

Proven 2026-08-02; rewritten for Better Auth (spec 300, closes #33). Run on the exact
`develop` tip you are about to promote, with real env files for both services (see the env
tables in `docs/self-hosting.md` — the chat step needs real AI/search keys, because it
exercises the real model and tools, not mocks). `apps/api` no longer signs anyone in: it
verifies JWTs from `apps/auth`, so both services run, each on its own database.

1. **Build** (from `apps/api/`):

   ```bash
   (cd ../.. && pnpm install) && pnpm build && (cd ../auth && pnpm build)
   ```

2. **Migrate two fresh databases.** Start a disposable Postgres 18 (the production major), create the app and auth
   databases, and apply both full journals to them — this proves a from-scratch install
   works, not just the incremental step:

   ```bash
   docker run --rm -d --name ansari-smoke -e POSTGRES_PASSWORD=postgres -p 5433:5432 postgres:18
   psql postgresql://postgres:postgres@localhost:5433/postgres -X -c 'create database ansari_auth'
   export DATABASE_URL=postgresql://postgres:postgres@localhost:5433/postgres
   pnpm db:migrate
   DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ansari_auth pnpm --filter @ansari/auth db:migrate
   ```

   `pnpm db:migrate` applies `apps/api/drizzle/0000_baseline.sql` → latest to the app
   database; the second command applies `packages/auth/drizzle/` (from
   `0000_auth_schema.sql`) to the auth database.

3. **Boot both production builds.** `apps/auth` first, in its own shell, from `apps/auth/`,
   with its `DATABASE_URL` set to the auth database and its env file loaded (it listens on
   3100):

   ```bash
   DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ansari_auth pnpm start
   ```

   Then `apps/api`, in this shell (the `DATABASE_URL` override wins over `.env`; its
   `AUTH_URL` is `http://localhost:3100`, `apps/auth`'s origin):

   ```bash
   pnpm start
   ```

4. **Health:**

   ```bash
   curl -fsS localhost:3000/api/health   # 200 {"status":"ok",...}
   curl -fsS localhost:3100/health       # 200 {"status":"ok"}
   ```

5. **Auth round-trip, both paths.** Use a strong throwaway passphrase (the strength policy
   rejects weak passwords with a 400; 8 to 128 characters).

   The compatibility layer the released mobile app uses (`apps/api` calls `apps/auth`):

   ```bash
   curl -s localhost:3000/api/v2/users/register -H 'Content-Type: application/json' \
     -d '{"email":"smoke@example.com","password":"<strong throwaway passphrase>"}'
   TOKEN=$(curl -s localhost:3000/api/v2/users/login -H 'Content-Type: application/json' \
     -d '{"email":"smoke@example.com","password":"<same passphrase>"}' | jq -r .access_token)
   curl -s localhost:3000/api/v2/users/me -H "Authorization: Bearer $TOKEN"
   ```

   Directly at `apps/auth`, as `apps/frontend` does (sign in, then exchange the session for a
   JWT; the `Origin` is one of `apps/auth`'s `CORS_ORIGIN` values):

   ```bash
   SESSION=$(curl -s localhost:3100/api/auth/sign-in/email -H 'Content-Type: application/json' \
     -H 'Origin: http://localhost:8081' \
     -d '{"email":"smoke@example.com","password":"<same passphrase>"}' | jq -r .token)
   JWT=$(curl -s localhost:3100/api/auth/token -H "Authorization: Bearer $SESSION" | jq -r .token)
   curl -s localhost:3000/api/v2/users/me -H "Authorization: Bearer $JWT"
   ```

   Both `me` calls return the same id.

6. **Real streamed chat with tool use:**

   ```bash
   THREAD=$(curl -s -X POST localhost:3000/api/v2/threads \
     -H "Authorization: Bearer $TOKEN" | jq -r .thread_id)
   curl -N -s localhost:3000/api/v2/threads/$THREAD/chat \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"message":"What does the Quran say about patience?"}'
   ```

   Expect a live SSE stream showing tool activity followed by a substantive,
   cited answer. A Quran/hadith question reliably triggers tool use.

7. **Admin bootstrap** (#33): from `apps/auth/`, with the auth database's `DATABASE_URL`,
   grant the smoke account and confirm the admin route answers:

   ```bash
   DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ansari_auth \
     pnpm exec tsx scripts/grant-admin.ts smoke@example.com
   curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/api/v2/admin/stats -H "Authorization: Bearer $TOKEN"   # 200
   ```

8. **Teardown:** `docker stop ansari-smoke` (the container was started with
   `--rm`).

## Migration release (variant)

Use this variant whenever the release includes a schema change: a new file in
`apps/api/drizzle/` (the **app database**) or in `packages/auth/drizzle/` (the **auth
database**, spec 300). The two databases are separate Railway Postgres services; every step
below names the one it touches, as `APP_DATABASE_URL` or `AUTH_DATABASE_URL`. Those two names
exist only in the operator's Railway shell, for that session: never on a service, never in
a file. Each service's own variable is `DATABASE_URL`.

> **NEVER run `pnpm db:push` (drizzle-kit push) against production.** It
> diffs the live schema and can drop or recreate tables — and data. The rule
> for schema changes is: `pnpm db:generate` → review the generated SQL →
> apply that SQL explicitly at release time (below). `pnpm db:migrate` is
> for local/fresh databases (as in the smoke test above); production gets the
> reviewed SQL via `psql`.

Order proven for migration `0003` on 2026-08-02:
**inspect → apply via psql → bootstrap → deploy.**

1. **Inspect production data** the migration (especially any backfill) will
   touch, via `psql` — e.g. before `0003`, the rows its system-account
   backfill would match. Know what the migration will do to real rows before
   it does it.
2. **Apply the reviewed SQL explicitly**, from the `develop` commit being promoted, and record
   that commit with the file name in the release notes:

   ```bash
   psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f apps/api/drizzle/000N_<name>.sql
   psql "$AUTH_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f packages/auth/drizzle/000N_<name>.sql
   ```

   **Both flags, on every apply, for both databases.** `ON_ERROR_STOP` alone stops at the
   first error but leaves the statements before it committed; `--single-transaction` rolls
   them back too, so a failed migration applies nothing. A statement that cannot run inside a
   transaction (`CREATE INDEX CONCURRENTLY` and similar) goes in a migration file of its own,
   applied without `--single-transaction`, and its PR says so. A migration's own guard (a
   check that must abort the migration) is written as one `DO` block, so it aborts the file
   whatever flags it is run with. For the auth journal, record `auth-journal-applied: <tag>`
   in the release notes with the commit.

3. **Run bootstrap scripts** (after the migration, before the deploy):
   - **Admins** live in `apps/auth` (spec 300): from `apps/auth/`, with the
     auth database's `DATABASE_URL`, `pnpm exec tsx scripts/grant-admin.ts <email>`
     (in the auth service's Railway shell: `./node_modules/.bin/tsx scripts/grant-admin.ts <email>`).
     It grants the admin role to an account that already exists, in two
     steps: `grant-admin.ts <email>` shows the account (id, email, created_at,
     email_verified, role) and grants nothing; `grant-admin.ts <email> --confirm
     <id>` grants exactly that account. It never creates an account or touches a
     password, and it never grants to a system- or noreply-domain address (`--revoke` demotes any account). A new admin signs up first; a
     warning on a recent or unverified account means: confirm the person out of
     band before `--confirm`. There is no `ADMIN_EMAILS` on `apps/auth` (spec
     H-7): the role in the auth database is the only admin truth.
   - **System accounts** (`ai-skill`, `leaderboard`) self-provision lazily by
     `system_key` — no manual step.
4. **Then run the standard release checklist above.** Nothing at `apps/auth`'s
   boot checks admins (spec H-7); verify them with `grant-admin.ts --list` (or
   the cutover's `05-audit-admins-auth.sql`).

Migrations must be backward-compatible with the currently-deployed code: the
SQL is applied while the previous deployment is still serving traffic.

**The Better Auth cutover is the exception** (spec 300): it runs in a maintenance window, with
maintenance mode on and web access off while auto-deploy stays on, by its own runbook, [`docs/cutover/better-auth-cutover.md`](docs/cutover/better-auth-cutover.md),
with its rollback in [`docs/cutover/rollback.md`](docs/cutover/rollback.md). From the merge of
the cutover PR to the end of the window, **no other migration merges** to `develop`, in either
journal (schema freeze).

**The contract migration is the second exception.** The cutover drops nothing the legacy code
reads, so the 24-hour rollback stays a redeploy. The destructive half (dropping
`public.users.password_hash`, `is_admin` and `session_version`, and the `tokens` table, in the
app database) is its own reviewed PR, merged and applied only **after** the rollback deadline,
because it is not backward-compatible with the previous deployment and rollback cannot survive
it. Its checklist also removes `backend`'s legacy variables (`JWT_SECRET`,
`ACCESS_TOKEN_EXPIRY_HOURS`, `REFRESH_TOKEN_EXPIRY_HOURS`, `ADMIN_EMAILS`), which stay set until
then so the rollback can boot the previous `apps/api`.

**Generating an app migration before the contract PR.** Until the contract PR lands, a plain
`pnpm db:generate` in `apps/api` is wrong: the latest drizzle snapshot (`0011_snapshot.json`,
written with `0013_terms_acceptances`) still records `tokens` and the three legacy `users` columns,
which the schema files no longer have. Drizzle would emit their drops, or stop to ask whether a new
table is `tokens` renamed. An additive migration is made this way instead, as `0013` was (#484), in a
scratch copy of `apps/api/db` and `apps/api/drizzle`:

1. Put the legacy definitions back: `db/schema/users.ts` and `db/schema/tokens.ts` as they were at
   `d051abd1` (`git show d051abd1:apps/api/db/schema/tokens.ts`), with any later change to `users`
   kept, and export `tokens` from `db/schema/index.ts`.
2. Generate. Review the SQL: it holds only the intended change and names nothing legacy.
3. Copy only the new SQL file, the journal and the new snapshot into the repository, never the legacy
   definitions. If the file takes another number, rename its journal tag with it.
   The journal's `idx` still runs on without a gap. File numbers may have gaps: `0005` and `0012` are
   skipped for good.
4. In the scratch copy, restore the real schema files and generate once more. That output is
   exactly the contract migration's drops (`tokens` and the three columns). Discard it.

The contract PR is then the first plain generate; its SQL is checked in review to contain **only**
those drops, and nothing else.

## The API key release (#441)

One release, done once per environment: staging when the PR merges to `develop`, production at
the promotion that carries it. `POST /api/v1/chat/completions` stops comparing against the
static secret on `backend` and takes an `api` service key, one per client (the leaderboard's
harness is the first client), verified at apps/auth on every request. The same release adds
the service-wide per-IP cap on `backend` (`API_IP_RATE_LIMIT_PER_MINUTE`, default 600). It is a hard switch: no period accepts both. No migration (`auth.apikey` exists since
`0001`). The operator's procedure for the keys is
`docs/cutover/service-keys-runbook.md`, section "The `api` key"; the order of this
release is here.

**Why the keys come first.** `backend` and auth both watch `packages/**`, and this change
touches `packages/auth`, so one merge deploys both. From the moment the new `backend` is live
the old secret is dead, and there is no moment in between in which to issue keys.

1. **Precondition, before the merge: issue the keys.** From a checkout of the release commit, in
   an off-Railway shell that reaches that environment's auth database, from `apps/auth/`, with
   apps/auth's env for that environment and `ENVIRONMENT` exported as the service has it:

   ```bash
   pnpm exec tsx scripts/service-keys.ts create-service api      # then again with --confirm api
   pnpm exec tsx scripts/service-keys.ts create-key api --rate-max 300 --rate-window 60 --daily 50000 \
     --name "<client and date>" --client-id <client id>          # then again with --confirm <user id>
   ```

   One `create-key` per client; the script refuses a second live key for one client id. **The
   leaderboard's key takes `--client-id leaderboard`**: its threads then keep `source`
   `leaderboard`, as before the release. Like every client it gets a system user of its own
   (`client:leaderboard`) on its first request; the threads written before the release stay
   under the old `leaderboard` system user, so the leaderboard's history has two owners and one
   source. Any other client id starts its own source and its own system user. Check the script's database and `ENVIRONMENT` lines before each
   `--confirm`. The auth service's Railway shell cannot do this yet: it runs the deployed code,
   whose script does not know the service. The rows are inert until the merge.
2. **Hand each key to its client's operator** (the runbook's handoff), and tell them to keep
   using the old secret until told to switch. The new key does not work yet.
3. **Schedule the merge when no run is in flight**, and tell the clients' operators the time. A
   run in flight at the switch gets 401 until its key is swapped.
4. **Merge** (staging) or **promote** (production, the standard checklist above). Watch **both**
   `backend` and auth reach a live deployment at the release commit. Railway builds them
   independently and nothing fixes their order:
   - new auth first: nothing changes for a caller until the new `backend` is live;
   - new `backend` first: every keyed request to the endpoint is 503 `auth_unavailable` until the
     new auth is live (the old auth answers 400 to the `api` permission set). Nothing is
     persisted, no model is called, and an OpenAI client retries. If the auth deploy fails its
     healthcheck the 503 lasts until that is fixed;
   - `mcp-complete` is unaffected in either order.
5. **Only when both are live, tell the clients' operators to switch** to the new key.
   *Production, 2026-12-02: both were live (auth before api); that the leaderboard's operator
   was told to switch is not confirmed, so this stays open.*
6. **Check:** `curl -fsS https://<api domain>/api/v1/chat/completions` (the GET health check)
   answers 200; a POST with no key answers 401 `invalid_api_key`; a POST with a new key is
   served. On staging, run the staging check of the spec (one multiple-choice and one long-form
   question, a burst past the key's window, a revoked key) and record it in the review, with no
   key in the record. **Also on staging, one streamed chat turn through the middleware:** as a
   signed-in user, `POST /api/v2/threads/<id>/chat` and watch the response arrive as
   `text/event-stream` with its heartbeats and text incrementally, not in one piece at the end
   (the per-IP middleware now sits in front of the product's main route, and no test drives a
   stream through a real server with it). **Production's keys are issued only after staging's
   run.**

   > **Recorded, 2026-12-02** (details in `codev/reviews/441-leaderboard-endpoint-api-v1-ch.md`,
   > "Verify phase" and "Production release"). Staging, on `develop` `22ebe3e3`: the streamed
   > chat turn (200, `text/event-stream`, arriving incrementally), the per-IP cap (429 after 600
   > in a minute) and the burst past the key's window (429 `rate_limit_exceeded` with
   > `Retry-After`) were run; the revoked key was **not** run, and multiple-choice and long-form
   > questions were not distinguished. Production was released the same day; after it, the GET
   > health check answered 200 and a POST with no key 401 `invalid_api_key`. A POST with
   > production's new key: **the owner states a real call with it succeeded** (after the release,
   > 2026-12-02; not measured by an architect). The revoked-key check is still open, accepted open
   > by the owner at the release (step 10).
7. **Owner:** delete `LEADERBOARD_API_KEY` from the Railway variables of `backend`, **in this environment only**,
   and only once its release is settled. After staging's release, production's variable **stays
   set**: production still runs the old code, which needs it, until production's own release.
   The new code does not read it; until it is deleted it is ignored and does not stop boot.
   *Production, 2026-12-02: the owner states the variable was deleted from production's
   `backend` after the release. A rollback now needs it set again first (Rollback, below).*
8. **Owner:** register the `ansari_api_` secret-scanning pattern (the runbook's "Secret
   scanning" table). *Still open after production's release (2026-12-02).*
9. **The per-IP cap needs no action at the default.** `API_IP_RATE_LIMIT_PER_MINUTE` is unset
   on `backend` and reads as 600. Set it only to change the number, and keep it above the
   largest per-minute window of any `api` key. After the release, check that
   `curl -fsS https://<api domain>/api/health` still answers 200 on repeated calls, and that a
   signed-in web session is unaffected.
10. **Owner, before production:** the per-IP cap now rests on the edge giving distinct
    `X-Real-IP` values to distinct clients for **every** unauthenticated request, where before
    only the four sign-in limits did. `docs/cutover/edge-check.md` still marks the two-client
    distinctness check as owed (it needs a second network). Close that row, or record here
    that it is accepted open, before production's release.

    > **Accepted open, 2026-12-02.** The owner released production with the two-client
    > distinctness check (#439) and the revoked-key check (step 6) **accepted open**: the owner's
    > word was "let's release". Both are still open after the release.

**If step 1 was skipped,** every request to the endpoint is 401 `invalid_api_key` from the moment the
new `backend` is live. Nothing is served and nothing is corrupted. Issue the keys the ordinary
way (now possible in the auth service's Railway shell) and hand them over; the endpoint is
closed to its clients until then. The old secret cannot be brought back without rolling the
release back.

**Rollback** is the ordinary redeploy of the previous `backend` (below), while its variable is
still set: the previous code compares against the static secret again, so do step 7 only once
the release is settled. **Production, from 2026-12-02, the variable is deleted** (step 7, owner's
statement): redeploying the previous `backend` as it stands would answer every request to the
endpoint with 503 `not_configured`. Set step 7's variable on `backend` again first, then
redeploy. Its value is a static secret that the client also holds. If the old value was not
kept, generate a new one of at least 32 characters and hand it to the client's operator. A
client already using its `ansari_api_` key gets 401 from the previous `backend` until it has
that static secret again, so a rollback is an outage for that client until its operator acts.
Never set the variable to the client's `ansari_api_` key. The `api` rows in the auth database stay and are inert under the
old code. The middleware goes with the code: the previous `backend` has no service-wide cap.

**Later contract changes to the verify answers ship in two releases.** `backend` accepts only
the exact answer shapes it knows, and the two services deploy independently, so a field added
to any verify answer on auth turns every `mcp-complete` and chat-completions request into 503 until
`backend` knows it: `backend` accepting the new shape first, then auth sending it.

## The better-auth upgrade release (#467)

One release, done once per environment: staging when the PR merges to `develop`, production at
the promotion that carries it. `better-auth`, `@better-auth/expo` and `@better-auth/api-key` move
from 1.7.7 to 1.7.29, and Better Auth's router stops answering the routes no Ansari client calls.
**No migration** (`drizzle-kit generate` finds nothing; `DEPLOYED_THROUGH` and
`AUTH_DEPLOYED_THROUGH` do not move), **no new env var, no key to issue.** auth carries the change;
`backend` redeploys too, because it watches `packages/**`, though its code does not change.

**Routes refused by this release** (each answers an empty 404): `/account-info`, `/callback/*`,
`/delete-user`, `/delete-user/callback`, `/error`, `/expo-authorization-proxy`,
`/get-access-token`, `/link-social`, `/list-accounts`, `/list-sessions`, `/ok`, `/refresh-token`,
`/reset-password/*` (the bare `POST /reset-password` stays), `/revoke-other-sessions`,
`/revoke-session`, `/revoke-sessions`, `/send-verification-email`, `/sign-in/social`,
`/unlink-account`, `/update-session`, `/verify-email`, `/verify-password`, all under Better Auth's
base path. Social sign-in (#466) opens `/sign-in/social` again, and only it: `/callback/*` and
`/error` stay refused.

1. **Merge** (staging) or **promote** (production, the standard checklist above). Watch auth and
   `backend` reach a live deployment at the release commit; their order does not matter.
2. **Check**, on the new version, and record what was run, by whom and the result in
   `codev/reviews/467-upgrade-better-auth-to-the-lat.md`:
   - the released mobile app signs in, refreshes and resets a password (through `backend`'s
     `/v2/users` layer);
   - the web app signs in, signs up, resets a password, signs out and deletes an account;
   - `curl -fsS https://<auth domain>/api/auth/jwks` answers 200 with a key, and a signed-in
     request to `backend` is served;
   - an API-key request to `/v1/chat/completions` and an MCP request to `/v2/mcp-complete` are
     verified;
   - an admin request is authorized;
   - a refused route answers an empty 404: `GET /ok`, under the same base path as the JWKS.
   On production, run the same checks where they are safe there (no account deletion except a
   test account's).

**Rollback:** revert the merge commit (or redeploy auth's and `backend`'s previous deployments,
below). There is no data change to undo: the schema is the same at both versions, and the
refused routes come back with the previous code.

## The Google and Apple sign-in release (#466)

Sign-in with Google and Apple on the web, iOS and Android, and disconnecting Apple when an
account is deleted. **No migration** (the `auth.account` table already had the provider
columns; `DEPLOYED_THROUGH` and `AUTH_DEPLOYED_THROUGH` do not move). The owner's setup (the
Google clients, the Apple Services ID, the private relay and the Sign in with Apple key) and
every variable are in `docs/social-sign-in-runbook.md`. All of it is optional, per provider
and per environment: with no ids set, nothing changes.

The Google sign-in library (`react-native-nitro-google-signin` 2.3.1) asks only for React Native
≥ 0.76, but its compatibility matrix (`compatibility.json`) lists versions up to 0.87, for 2.0.x,
with no row for 2.3.x; this app runs 0.88.1, an untested pairing. **No native build of this
work has been run** (the PR merged without one, by the owner's decision of 2026-12-15). **Before
the first store build, or any binary carrying the new native modules**, three development builds
must pass, on EAS or locally: Android; iPhone with `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` and
`EXPO_PUBLIC_APPLE_SIGN_IN=true`; iPhone with neither set. Record their results in
`codev/reviews/466-google-and-apple-sign-in-end-t.md`. A failed build stops the release. An Expo or
Google-library upgrade must pass the same three builds again.

**The order, once per environment** (staging when the PR merges to `develop`, production at the
promotion that carries it):

1. **apps/auth.** It deploys with the code and is inert until its ids are set. Set the five
   sign-in variables (and the three Apple key variables where Apple is offered), redeploy, and
   read the boot log (the runbook says what each warning means).
2. **The web build.** Set `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` and `EXPO_PUBLIC_APPLE_SERVICES_ID`
   on the web service, and redeploy it (the values are baked in at build time).
3. **The store builds.** Set the three `EXPO_PUBLIC_*` sign-in variables in the EAS environment
   (`docs/social-sign-in-runbook.md`, section 3), then build. The iOS
   build ships Google and Apple together, never Google alone. **The new native modules change the
   `fingerprint` runtime version**: binaries released before this build stop receiving
   over-the-air updates built from it onward, whatever those updates contain. Ship the builds
   first.

**Checks on staging, before the production promotion** (recorded in a follow-up record PR, as
#464 did for #441):

- **First, the `azp` record (O7).** The first real Google sign-in on the web, on an iPhone and
  on Android each writes one role line in apps/auth's log (`X-Ansari-Client`, the role of `aud`
  and the role of `azp`; never a token, an email or a client id). Copy the three lines into the
  review. **If a platform's token has no `azp`**, or its roles differ from the spec's
  Assumptions table, **stop**: the `azp` setting goes back to the owner before production.
- **The web matrix:** Google and Apple on desktop Chrome, Safari and Firefox, and on mobile
  Safari and Chrome. Record the `Content-Type` each platform really sends (apps/auth's log, one
  request per platform). Also record what Apple JS returns when Cancel is pressed inside its
  popup, and whether Apple ever navigates the popup to `/auth/apple`.
- **Google's web button, accepted by the owner (O8):** screenshots of Google's rendered button,
  light and dark, desktop and mobile. The web release waits for the owner's acceptance.
- **Real devices:**
  - iPhone, Apple: a new account, with the name stored; a returning sign-in; "Hide My Email";
    a cancel;
  - iPhone, Google: the system sheet, then signed in;
  - Android, Google: on a build signed with the real key, and once from a **Play internal-track
    install** (a missing Play App Signing client looks exactly like a dismissed sheet);
  - sign out, then Google again: the account chooser appears;
  - with the ids unset: no provider button, and email works as today.
- **Deletion with Apple (O9),** on a real iPhone: make a test account with Apple, delete it in
  the app, and confirm that Ansari is gone from the Apple ID's Sign in with Apple list
  (Settings → the Apple ID → Sign-In & Security → Sign in with Apple). Then the same on the web.
- **Guideline 4.8 (O10):** the owner reads 4.8 on the live App Store Review Guidelines page
  before the iOS submission.

**Rollback:** unset the provider variables on apps/auth (each provider goes back to off at the
next boot; sign-in is email only) and redeploy, or revert the merge commit. There is no data
change to undo: accounts made with Google or Apple keep their rows and can set a password
through the reset email. A store build cannot be rolled back; unset the server's ids to turn
its buttons into the "couldn't sign in" line.

## The interface language release (#499, stage 2 onward)

The app resolves its interface language at start and saves the reader's choice on the device.
**No migration, no server change and no new variable.** Production still offers English only:
a language is offered by a later commit that clears its review (`apps/frontend/locales/offered.json`).

**From this release on, shipping the app needs a store build first.** It adds a native module,
`expo-localization`, and its config plugin. That changes the `fingerprint` runtime version, so
binaries released before it stop receiving over-the-air updates built from it onward (see
*Native builds and updates* below). Ship the builds first. The module is loaded with `import()`,
so JavaScript that reaches a binary without it starts in English instead of crashing.

**Drafts are shown only off production**, with nothing to set: a development bundle, a build on the
`development` or `preview` update channel, the staging web app (built against the staging API) or
a localhost dev server lists every language with a catalogue. A production build or a
production web image never does.

**Rollback:** revert the merge commit and ship a store build. A saved choice stays on the device
(`ansari-language`) and is ignored by an older build.

## The share link release (#319)

`backend` builds the link to a shared conversation itself, `<FRONTEND_URL>/share/<id>`. **No
migration.** One setting is now required on `backend`, in staging and in production:

- **`FRONTEND_URL` on `backend`**: the public address of the web app in that environment, `http(s)`
  with no path. Without it, or with a path in it, the new `backend` **does not start**, and every
  client depends on `backend`: the new app, legacy web and the released mobile app.

**Before the promotion that carries it**, look at the production `backend` service's variables. The
variable may be there already, since the code before the auth cutover used it. Check the value, and
set it if it is missing. Staging needed it before #319 merged.

**`auth` has a `FRONTEND_URL` of its own**, on its own service. It is used only for the link in the
password reset email, `<FRONTEND_URL>/reset-password?token=…`. Setting one does not set the other.
Each must be its own environment's web address: on staging both are staging's, or a reset asked for on
staging sends the person to production.

**Check after the deploy:** `/api/health` answers 200. Share a conversation: the link starts with that
environment's web address and opens. Ask for a password reset: so does the link in the email.

**Rollback:** redeploy the previous commit and leave the variable set. Links already shared keep
working, and the legacy clients build their own links from the `id` in the answer.

## The terms agreement release (#484)

One additive migration of the **app database**, then `backend`, then the frontend. No new env var,
no key to issue, no change to the auth database. The new app asks everyone to agree to the
terms: a signed-in account at once, a visitor or a guest when they send a question. `backend` records it
in `terms_acceptances`. Opening the app no longer makes a guest account; the first question does.

**The migration goes on first, in each environment.** Staging deploys on every merge to
`develop`, so apply it to staging **before the PR merges**, and to production before the promotion
that carries it. It only adds a table, so the code already running is unaffected.

1. **Apply**, from a checkout of the commit being released, in that environment's operator shell.
   Name the app database, never the auth one:

   ```bash
   psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f apps/api/drizzle/0013_terms_acceptances.sql
   ```

   Record the commit and the file name in the release notes. A second run fails with
   `relation "terms_acceptances" already exists` and changes nothing.
2. **Check that it is there**, on the same database:

   ```bash
   psql "$APP_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c '\d public.terms_acceptances'
   ```

   It lists five columns, the unique constraint on `(user_id, terms_version)`, and the foreign key to
   `users` with `ON DELETE CASCADE`. `Did not find any relation` means stop: do not deploy.
3. **Deploy** `backend`, then the frontend (staging: merge the PR). If they arrive in the other order,
   or the table is missing, the app cannot read the status, asks nobody and works as before. **That
   does not make the order optional.** Without the table every status check answers 500: one try and
   two retries, so three failed requests and three error lines per visit, and three more each time
   the app returns to the front. Sentry gets at most one event a minute from each `backend` instance
   for the route, for as long as anyone uses the app. Nobody's agreement is recorded meanwhile.

**Rollback:** redeploy the previous commit. The table stays, with its rows, and the previous code
never reads it; do not drop it. While the previous frontend runs nobody is asked and nothing is
recorded. When the release returns, those who had agreed are not asked again. An account deleted
in the meantime still takes its rows with it, because the database does the cascade.

## The web error reporting release (#468)

The web app reports its own failures to Sentry. **No migration and no server change**, and the
iOS and Android `fingerprint` runtime versions do not change. Without a DSN the site builds and
runs as before, so the merge alone turns nothing on. The variables are in `docs/self-hosting.md`
("The app's error reporting").

**The order, once per environment** (staging first):

1. In the Sentry project **`ansari-app`** (the new app's own; `ansari-frontend` is the legacy app's),
   turn on **Prevent Storing of IP Addresses** (Settings → Security & Privacy), before any build
   carries the DSN.
2. Make an **organization token for this web service only**, used nowhere else.
3. **For production, first pass "The proof before production" below, on a staging report.** Then, on
   the web service, set `EXPO_PUBLIC_SENTRY_DSN` (the DSN of `ansari-app`), `EXPO_PUBLIC_ENVIRONMENT` (`staging` or
   `production`) and `SENTRY_AUTH_TOKEN`. Set them together: the build fails with a DSN and no environment or token.
   Leave `EXPO_PUBLIC_RELEASE` unset, and remove it if present: `Dockerfile.web` passes on the commit Railway
   gives the build. A dashboard variable that refers to the commit is always empty: see "The release label release (#548)".
4. Redeploy. The build log says `web-source-maps: uploaded the source maps, and deleted them`.

**The check on staging.** No trigger ships in the app. In the browser's console, a built-in
function that the app calls is replaced by one that throws, for that tab only, so the error starts
inside the shipped bundle and its stack shows whether the source maps work. Open the site on a
wide window, so the rail with *About* is showing. **Reload before each line**, paste it, then
click *About*:

```js
Event.prototype.stopPropagation = () => { throw new TypeError('468 staging check') }  // unhandled error
history.pushState = () => { throw new RangeError('468 staging check') }               // unhandled rejection
String.prototype.matchAll = () => { throw new SyntaxError('468 staging check') }      // ErrorBoundary: the error screen shows
```

In `ansari-app`, within a minute or so: three events, a `TypeError`, a `RangeError` and a `SyntaxError`,
with environment `staging`, release `ansari-web@<version>+<first 12 characters of the commit>`, the tag `route` as a pattern (`/`), and stack
frames that name source files and lines rather than `index-….js`. The words "468 staging check"
are nowhere in them. `apps/frontend/scripts/check-sentry-web.mjs` runs the same three locally.

**The proof before production.** Sentry adds a coarse location (country, region, city) to each event
when it arrives, derived from the connection; the app sends none. The project `ansari-app` therefore
carries an advanced data scrubbing rule that removes it (`relayPiiConfig`): type `anything`, method
`remove`, on `$user.geo.**`. It is one of the rules in `apps/frontend/scripts/sentry-project/rules.json`, and
`check-sentry-project.mjs` compares them all with the project ("The phones' error reporting release", below).
A project setting is invisible in code review and is lost when a project is made again, so prove it each time:

> Before a project is given production values: provoke one report (the staging check above), open the
> stored event's JSON, and confirm it holds no address (`ip_address` null) and no location (`user.geo`
> empty, no country, region or city tag). If a location is there, add the rule above and repeat.

**Rollback:** unset `EXPO_PUBLIC_SENTRY_DSN` and redeploy; reporting and the upload are off.

## The phones' error reporting release (#534)

The iOS and Android apps report JavaScript errors and native crashes to Sentry. **No migration and no
server change.** Without a DSN a build or an update has reporting off and uploads nothing, so the merge alone
turns nothing on. The variables are in `docs/self-hosting.md` ("The app's error reporting").

**A native crash is Sentry's own report, and no code of ours sees it.** Its message leaves the phone and can
quote a person's text. Rules in the Sentry project delete it on arrival, with the installation id and the rest
of the list in `apps/frontend/scripts/sentry-project/rules.json`. So those settings are part of the release.

**A new build comes before any update.** This release adds native code, so both fingerprints change. A
build of the new app made before it keeps working and gets no update published after it. In each channel,
build first, then publish. The released 3.x app is not affected.

**Before the merge (owner).** The merge puts the privacy page on the web with the next deploy, and the page
says what Sentry deletes. So the rules are set in the real project first:

1. In the Sentry project `ansari-app`, *Settings → Security & Privacy*: turn on **Prevent Storing of IP
   Addresses**, **Data Scrubber** and **Use Default Scrubbers**, and leave *Safe Fields* empty. Set **Store
   Minidumps As Attachments** to *Disabled* in the project itself, not to the organization's setting: no rule
   reaches an attachment. Under *Advanced
   Data Scrubbing*, add one rule for each entry of `remove` in `rules.json`: method **Remove**, data type
   **Anything**, and the entry as the source, letter for letter. `contexts.'user info'` has its quotes and no
   stars: with stars, the names inside would stay.
2. *Settings → Inbound Filters*: the three releases of `rules.json`, one on each line. They are the legacy app's.
3. Make a token that can only read (`project:read`), kept by whoever runs the comparison and not in EAS. From
   `apps/frontend` on the pull request's branch, with the token in the environment of that one run:

   ```bash
   SENTRY_READ_TOKEN=… node scripts/check-sentry-project.mjs
   ```

   It changes nothing, and fails on any difference in either direction, on an answer it does not know, and
   when the project is not the one in `apps/frontend/plugins/crash-reporting/project.json`: the ingest host and
   the project number that every phone build's DSN must have. Those two were read from the DSN in the public
   JavaScript of the staging web app: until this run has passed they are a reading, not a fact. **No build is
   made with `EXPO_PUBLIC_SENTRY_DSN_NATIVE` before it, a tester's included.** Put its one line of output, with the
   date, in the pull request as the record.
   **It must pass before the merge.**

Do this shortly before the merge. From then until the web's next deploy, the web's reports arrive without the
error's code: the web that runs now sends it in the field that is deleted. After the deploy it is in the tag
`error_code`. **The existing web issues in the project are then grouped anew, and an alert or a saved search on
the exception's value no longer matches**: set them on the tag.

**Run the same comparison before every release of the apps, once a week, and after every change in the
project's settings**, and read Sentry's audit log for such changes. Read also who may change them. It needs the
read-only token of step 3 in `SENTRY_READ_TOKEN`, which is the owner's to make. The main architect can run the
comparison once the token is on their machine, put there by the owner's own hand: **never send it in a
message**.

**After the merge (owner), in this order:**

1. **Read what the EAS environments hold**, in `development`, `preview` and `production`: whether
   `EXPO_PUBLIC_SENTRY_DSN`, `EXPO_PUBLIC_ENVIRONMENT` (and its value), `SENTRY_AUTH_TOKEN` and any other
   variable that starts with `SENTRY_` exist, and in Sentry what kind of token that is. The legacy app is
   built from the same environments, so agree on any value before replacing it. **Remove `SENTRY_ORG`,
   `SENTRY_PROJECT` and `SENTRY_URL`**: a build with a DSN fails while one of them is left. Read also who
   is a member of the EAS account, and with which role.
2. In Sentry, make a **second client key**, for the phones: it can be turned off without silencing the web.
   Make an **organization token for EAS only**, which can only upload.
3. In `preview`, set `EXPO_PUBLIC_SENTRY_DSN_NATIVE` (the new key's DSN, plain text),
   `EXPO_PUBLIC_ENVIRONMENT` (`staging`, plain text) and `SENTRY_AUTH_TOKEN` (visibility *secret*). **Set no DSN
   in `development`**: a development build reports nothing in any case.
4. Run the comparison again, before the first build with the DSN. Then make "The proof at Sentry" below. **No tester gets a build before it passes.**
5. Make a `preview` build for both systems and do "The check on a phone" below, with its update.
6. **Then remove `EXPO_PUBLIC_SENTRY_DSN` from EAS**, in all three environments. Do not leave it pointing at
   any project. The legacy app gets no further build or update, and its installed copies keep the DSN they
   were built with, so they go on reporting as before. **Do not remove it from the web service**, which
   reads the same name on its own host.
7. Before the first `production` or `production-internal` build: the same three values in `production`,
   with `production` as the environment, and the token again with visibility *secret*.
8. In the stores' privacy forms, declare crash data, the device's details, and **a device id on both**: the
   installation id leaves the phone and is deleted on arrival, and the forms ask what is collected, not what
   is kept. Confirm that the data processing terms with Sentry cover an error's message that it handles in
   passing.

**The proof at Sentry.** Nothing in the app fails on purpose, so build from a branch that is never merged,
with failures and private text planted (`apps/frontend/scripts/sentry-phone/` has them for both systems).

- **Each kind of native crash, once on each system**, with text planted in the message, in a cause's message,
  and in the names and values of an `NSException`'s extra data. Open each stored event's JSON. It has no
  message, no extra data, no user, no `contexts.device.id`, no start time of the phone (`boot_time`), no IP
  address and no location. **One random id stays, and no rule can delete it alone: the file paths in `code_file`
  and `package` hold the name of the folder in which the phone's system put the app. It names that one
  installation of the app.** The names of threads stay too, since Sentry's rules do not reach them; read them,
  and none may hold planted text. Read the issue's title too, and search the project for the planted text. A JavaScript
  report still has its tag `error_code`.
- **The IP address on Android**, once, in a scratch project with "Prevent Storing of IP Addresses" off: is an
  address stored? The Android SDK does not ask Sentry to leave it out, so that setting is the only lock.
  Write the answer into the specification.
- **The release filter**, three ways: a report with the legacy Android app's release is dropped, one with the
  legacy iPhone app's is dropped, and one with this app's 4.x release is not.

**The check on a phone.** With the planted build on a real iPhone and a real Android phone, cause a
JavaScript error and each kind of native crash, and open the app again after each. In `ansari-app` each
arrives once, with environment `staging` and a stack trace that names our files or functions. On Android the
issue's counter can say 2 for one event: a report sent again has the same event id.

Then publish **one update to `preview`** and read the log of its EAS run. Exactly one of the two publishing
jobs runs: *Publish update* with a DSN, and *Publish update (crash reporting is off)* without one. This is the
first time that choice is seen on EAS; if it cannot be made, a job of its own fails the run and nothing is
published. It is also the only proof that
these jobs can read a *secret* variable. If it fails:

| The log says | It means |
|---|---|
| `check-phone-env: SENTRY_AUTH_TOKEN is not set, or cannot be read by this job.` | Nothing was published. The token is missing, or the checking job cannot read a secret variable: then as in the next row |
| `SENTRY_AUTH_TOKEN environment variable must be set.` | The update is published, and its job cannot read the token. Publish nothing to `production`, and agree on the next step first: the way out is visibility *sensitive*, which lets members of the EAS account who may read variables read the token |
| `sentry-cli exited with status 1` | The update is published. The job read the token, and Sentry refused the upload |

Cause a JavaScript error once more in the updated app: its stack trace must still be readable.

**The new app installs over the legacy one** and finds what it left. Before Sentry starts, JavaScript deletes
the legacy app's Sentry folders, once. Checked with the real 3.5.0 app and a local collector: nothing of it
arrived. The release filter is the second lock. **On a launch where the deletion fails, nothing is reported at
all**, JavaScript errors included, and the next launch tries again. A phone where it fails every time
never reports, and nothing tells us so.

**The upload token** is an organization token that can only upload. One token serves both EAS environments.
A release build with the DSN uploads its source maps, symbols and Android's mapping file, and **fails**
without the token, when Sentry refuses it, or when the app's own iOS symbols are not among the uploaded files.
With a DSN, a build and an update also stop at their start (`apps/frontend/scripts/check-phone-env.mjs`) when
the DSN is malformed or of another Sentry project, when the environment does not fit the channel, or when a variable there turns an upload
off or changes it; an update also when the token is missing, and when one of the tests of what a report may
contain fails on the commit that is published. When Sentry refuses an update's upload, the job
fails and the update is already published: run it again. Whoever can dispatch the two EAS workflows, or start
a build in the EAS account, can use the token; no pull request can. The Sentry project is `ansari-app`, unless
`SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_URL` and `SENTRY_DSN_PROJECT` name another, all four together.

**When `@sentry/react-native` or Expo is upgraded**, or `lib/sentry/` or `plugins/` changes, run on a Mac,
from `apps/frontend`: `node scripts/check-phone-uploads.mjs`, and `node scripts/check-sentry-phone.mjs` for `ios`
and for `android`, each once more with `no-dsn`. The header of the second says how to give it the legacy app
(`old=`) and Sentry's rule library (`python=`); without them it leaves those parts out and says so. The one
result that matters most: **no native copy of a fatal JavaScript error arrives**, since that copy would hold
the whole message, and only the SDK drops it. CI cannot run these checks. It fails when the SDK's version is
not the one that `tests/fixtures/sentry-fields.json` was recorded with, and does **not** notice that they were
not run again after another change. A name that the SDK newly sends fails the second one: it is added to that
file only when it is agreed that it may leave the phone. The Android switches in
`plugins/crash-reporting/config.js` are matched by name, and an unknown name does nothing: look at them again.

**Rollback, from the mildest:**

- **Turn off the phones' client key in Sentry.** Reports are refused at once, and the web goes on reporting.
- **Publish an update with `PHONES_REPORT` set to `false`** in `apps/frontend/lib/sentry/config.ts`. It turns off
  native crashes too, and it keeps the fingerprint, so it reaches the builds that are out. Taking the DSN away
  would change the fingerprint.
- **A new store build**, when Sentry's own start ends the app at every launch. An update may not arrive then:
  in a test it ran at the second launch when its bundle came at once, and never when that took five seconds.
  This is why `preview` runs on real phones before `production` gets its values.

## The release label release (#548)

The web and mcp Dockerfiles name each deployment after its commit, which they take from Railway. No
migration, and no variable to add. **Owner, once per environment** (staging first):

1. **Before the deploy**, in the Railway dashboard:
   - web service: delete `EXPO_PUBLIC_RELEASE` if it is there; mcp service: delete `ANSARI_RELEASE` if it is
     there. A value left there wins over the commit; an empty one does no harm.
   - mcp service: **no custom start command** (Settings → Deploy). One would replace the Dockerfile's, which
     passes the commit on, and `/health` would go back to the application version with no error.
2. **Deploy from GitHub** (staging: merge the PR). Railway gives a commit only to a deploy that a GitHub
   push triggered. "Deploy Latest" or a redeploy, the one that changing a variable starts included, may have
   none: it proves nothing either way.
3. **Check** against the commit that Railway shows on each service's deployment:

   ```bash
   curl -fsS https://mcp-staging.askansari.ai/health   # "release" is the commit

   web=https://<web domain> commit=<the full commit>
   for js in $(curl -fsS "$web/" | grep -oE '/_expo/static/js/web/[^"]+\.js'); do curl -fsS "$web$js"; done | grep -c "$commit"   # 1 or more
   ```

   The bundle holds the full commit. The app shortens it when it reports, so one event in `ansari-app` (make
   it as in the check of #468 above) has the release `ansari-web@<version>+<first 12 characters of the commit>`.

A release that is only the version means the deploy had no commit, or step 1 was missed. Reports stay
readable: source maps are not matched by release.

## The API source maps release (#469)

The `backend` image uploads its source maps to the Sentry project **`ansari-api`**, so a server stack
trace names source files and lines. **No migration.** `SENTRY_DSN` is already set on `backend` in both
environments, and an image with a DSN and no upload token **fails its build**, so the token comes first.

**The order, once per environment** (staging first):

1. Make an **organization token for this API service only**, used nowhere else.
2. **Before the merge (staging) or the release (production)**, set `SENTRY_AUTH_TOKEN` on `backend`.
   It goes into Railway only, never into a file, a log or a comment.
   Railway gives a service's variables to the running container as well as to the build, so the API
   process holds this token too, although the image does not. That is why it must be a token that can
   only upload, for this service only.
3. Deploy. The build log says `source-maps: uploaded the source maps, and deleted them`.
   If it says `no SENTRY_DSN` instead, the build did not get the DSN and nothing was uploaded, although
   the running service still reports.

If the build fails on the token or the upload, Railway keeps the previous deployment running. Fix the
token and redeploy.

**The check on staging.** No trigger ships in the service. A second copy of the shipped server is
started inside the staging container, with a database address where nothing listens, and asked for a
shared conversation. The public service is not touched. In the Railway shell of
staging `backend`, in `/repo/apps/api`:

```sh
DATABASE_URL=postgresql://x:x@127.0.0.1:1/x node_modules/.bin/next start -H 127.0.0.1 -p 3999 & sleep 8
node -e "fetch('http://127.0.0.1:3999/api/v2/share/[id]').then(r => console.log(r.status))"
sleep 5; kill $!
```

It prints `500`. In `ansari-api`, within a minute or so: one event with environment `staging`, tagged
`server-error: GET /api/v2/share/[id]`, whose stack names `lib/db/shares.ts` and
the route's `route.ts` with their lines, rather than only `route.js` and `chunks/….js`.

**Rollback:** redeploy the previous commit. To deploy with no upload, unset `SENTRY_DSN` too; the API
then reports nothing.

## Rollback

- **Code:** Railway dashboard → `backend` service → Deployments → select the
  previous good deployment → **Redeploy**. No git operation required. Re-run
  the health checks on both domains afterwards. **Production, a deployment before #441
  (`3b77c3a8` or earlier):** set the variable that step 7 of "The API key release (#441)" deleted
  on 2026-12-02 on `backend` again first; without it the old endpoint answers 503 `not_configured`.
  Its value is a static secret that the client also holds. If the old value was not kept,
  generate a new one of at least 32 characters and hand it to the client's operator. A client
  already using its `ansari_api_` key gets 401 from the previous `backend` until it has that
  static secret again, so the rollback is an outage for that client until its operator acts.
  Never set the variable to the client's `ansari_api_` key. Follow up by reverting the
  offending change on `develop` through the normal PR flow — never by
  force-pushing `main`.
- **Within 24 hours of the Better Auth cutover:** follow
  [`docs/cutover/rollback.md`](docs/cutover/rollback.md) instead (it also removes the users
  created after the cutover). After that deadline, fix forward.
- **Database:** migrations are not rolled back. They are applied manually and
  must be backward-compatible, so the previous code runs fine on the new
  schema. If a migration itself is bad, ship a corrective forward migration —
  never `db:push`.

## Native builds and updates

Native binaries and over-the-air updates for `apps/frontend` are produced on
EAS, dispatched from GitHub Actions. No laptop is involved, and this is the
only supported path. Each GitHub workflow is a thin dispatcher: it installs the
workspace at the repo root (the EAS CLI evaluates the app config on the
runner) and runs `eas workflow:run` on an EAS Workflow in
`apps/frontend/.eas/workflows/`. Follow the run from the EAS URL printed in
the dispatcher's last step. **EAS Build** goes green once EAS accepts the
run, not once the build finishes. **EAS Update** runs with `--wait`, so
it goes green only when the publish finishes, and fails if the publish fails.

**Build:** Actions tab → **EAS Build** (`.github/workflows/eas-build.yml`) →
*Run workflow* → pick `platform` (all | ios | android) and `profile`:

| Profile | Produces | Update channel | GitHub Environment |
|---|---|---|---|
| `development` | dev-client build, internal distribution | `development` | `development` |
| `preview` | release build, internal distribution | `preview` | `preview` |
| `preview-simulator` | `preview` for the iOS Simulator (an `.app` to install with `xcrun simctl`/`idb`, not a device build); Android as `preview` | `preview` | `preview` |
| `production-internal` | production build, internal distribution | `production` | `production` |
| `production` | store build; build number auto-increments | `production` | `production` |

**Update:** Actions tab → **EAS Update** (`.github/workflows/eas-update.yml`) →
pick `platform` and `channel` (development | preview | production). The
channel also names the EAS environment and the GitHub Environment.

- **Production needs both addresses in the EAS environment `production`** (#529):
  `EXPO_PUBLIC_API_URL=https://api.askansari.ai` and
  `EXPO_PUBLIC_AUTH_URL=https://auth.askansari.ai`, exactly. Without them a `production` or
  `production-internal` build, or an update to the `production` channel, fails on EAS
  (`apps/frontend/scripts/check-phone-env.mjs`). The **EAS Build** dispatcher is green by then, so
  read the EAS run. An `eas update` typed by hand skips the check: publish through the workflow.
  - **Set both as plain text variables in EAS, not secret ones.** Expo does not make secret
    variables available to the update process
    ([Expo's documentation](https://docs.expo.dev/eas/environment-variables/usage/)).
  - **Confirm that the check ran**, on the first `production-internal` build and on the first
    `production` update after #529 merges: find this line in the EAS log (for an update, in the job
    "Check the API and auth addresses"):
    `check-phone-env: ok for the channel "production"`. A log without it means the check did not
    run: do not submit that build, and do not rely on that update.
  - **A build made before #529 merged gets no updates published after it** (the fingerprint, below).
    Make the first builds from a commit that contains it.
- **Before every release of the apps, compare the Sentry project's settings with the list** (#534):
  `node scripts/check-sentry-project.mjs`, as in "The phones' error reporting release" above.
- **Build numbers are managed by EAS.** `eas.json` sets
  `appVersionSource: remote`, so the iOS build number and Android version code
  live on EAS, not in `app.json`. Only `production` auto-increments them.
- **`runtimeVersion: fingerprint` decides which binaries an update reaches.**
  An update is delivered only to builds on its channel whose native fingerprint
  matches the commit it was published from. After any native change (a
  dependency with native code, a config plugin, `app.json` native fields), ship
  a new build first; an update alone reaches no one. The fingerprint contract
  is tracked in #267. The `scripts` in `apps/frontend/package.json` count too
  (#529 added one). An Expo SDK upgrade is always such a change: SDK 57 → 58
  changed both the iOS and the Android fingerprint (#428), so an update built
  on the new SDK never reaches a binary built on the old one.
- **Raising the required build.** `apps/api`'s `IOS_MINIMUM_BUILD_VERSION` and
  `ANDROID_MINIMUM_BUILD_VERSION` are compared with the binary's store build number, in both
  this app and the released 3.5.0. Raise one only once that build is live in that store, and
  never above it: everyone below it is locked out until they update. Lowering it lets them back
  in the next time they open the app.
- **Turn `MAINTENANCE_MODE` on before the database goes down.** It takes a deployment of
  `apps/api`, whose health check answers 503 without the database, so a later one never goes live.
- **The web app (`apps/frontend`) follows the API's `MAINTENANCE_MODE`, as the phones do:** turn it
  on before the API or its database goes down, and turn it off before testing the web app after a
  release. It reaches tabs that are already open, and it cannot be turned on once the API is down.
  When the API is unreachable, a newly opened page shows the app with failing requests, not the
  maintenance screen; a tab already under the screen keeps it.
- **Concurrent dispatches queue, they never cancel** (`queue: max`, so every
  pending run is kept). **Build** serializes the *dispatch* per
  profile/platform pair, not the EAS build. The dispatcher does not wait, so
  two builds of one pair can still run on EAS at the same time. **Update**
  serializes per channel (all platforms) and waits for each EAS run, so
  updates to a channel publish in dispatch order.

**Token and Environments.** The Expo token is stored once, as the
repository-level Actions secret `EXPO_TOKEN`. Each job names a GitHub
Environment (the table above for a build, the channel for an update), but the
Environments hold no token of their own: `secrets.EXPO_TOKEN` resolves to the
repository secret in all of them. The two dispatchers are the only place the
token is used.

**Nothing gates a dispatch.** As of 2026-12-18, only `preview` exists of the
three Environments (the repo's others are Railway's). The first EAS Build
dispatch created it, with no protection rules and no branch policy.
`development` and `production` do not exist yet; the first dispatch that names
one creates it, equally unprotected. No run waits for an approval,
`production` included. A `workflow_dispatch` runs the *selected
branch's own copy* of the workflow, so anyone who can push a branch and
dispatch a workflow can use the token with any profile or channel,
`production` included.
