# Self-Hosting Ansari Backend

This guide covers running the Ansari backend (`apps/api/`) yourself: prerequisites,
the complete environment-variable contract, and deployment notes.

## Prerequisites

- **Node.js ≥ 22** (the root `.nvmrc` pins the version)
- **pnpm ≥ 10** — `corepack enable` provides the exact pinned version (the
  `packageManager` field in the root `package.json`); the repo is a pnpm workspace
- **PostgreSQL** (any recent version) with **two databases**: the app database (`apps/api`) and
  the auth database (`apps/auth`). Each has its own Drizzle migration journal, and neither
  service ever connects to the other's database.
- A **Gemini** credential — either a [Google AI Studio API key](https://aistudio.google.com/)
  or a Google Cloud project with Vertex AI enabled
- (For full search functionality) **Kalemat** and **Usul** API keys — see the caveat below

## The Kalemat / Usul caveat (read this first)

Ansari's Islamic search tools are backed by two third-party services whose keys are
**not self-serve**:

- **Kalemat** (`KALEMAT_API_KEY`) — Quran and Hadith search
- **Usul** (`USUL_API_TOKEN`) — Mawsuah (Kuwaiti fiqh encyclopedia) and Tafsir vector search

You must request keys from the respective providers. **Environment validation requires
these variables to be non-empty**, so a self-hoster without real keys must supply
placeholder values (any non-empty string). The engine then boots and works: when a
search tool is called with an invalid key, the failure is caught by the resilience
layer and the assistant answers from its other sources, noting which source could not
be consulted. You get a functioning assistant with degraded search rather than a crash.

## Environment contract

The source of truth is the strict Zod schema in `apps/api/lib/config.ts` plus a few
direct `process.env` reads. `apps/api/.env.example` mirrors this contract. Validation
runs at first config access, and a production server also runs it at boot
(`apps/api/lib/boot-check.ts`), so missing required values fail loudly at startup.

Accounts, passwords, sessions, roles and password-reset email belong to the auth
service, `apps/auth` (spec 300). `apps/api` holds no credential and no
signing secret, and shares no secret with `apps/auth`: it reaches `apps/auth` at its
public origin like any other client, verifying its JWTs against the public JWKS and
calling its account endpoints with the user's own JWT.

### Required (validation throws when absent)

| Variable | Notes |
|----------|-------|
| `DATABASE_URL` | Postgres connection string |
| `KALEMAT_API_KEY` | Non-empty required — see caveat above |
| `USUL_API_TOKEN` | Non-empty required — see caveat above |
| `ENVIRONMENT` | The deployment label (#314 Amendment 3): `development`, `staging` or `production`, the same vocabulary as `apps/auth` and as `apps/frontend`'s `EXPO_PUBLIC_ENVIRONMENT` (below). It is the Sentry environment. **No default** (owner, 2026-11-12): local and CI processes set `development` (the `.env.example` and `.env.ci` files do). When `NODE_ENV=production` it must be `staging` or `production`: a production boot without it, or labelled `development`, fails the boot check. `NODE_ENV` keeps its own jobs (test detection, production hardening) |

### Auth service (`apps/auth`; required when `NODE_ENV=production`)

Optional in development and test (suites that never reach `apps/auth` run without
them); a production server refuses to boot when any is unset, naming the missing ones.

| Variable | Notes |
|----------|-------|
| `AUTH_URL` | `apps/auth`'s public origin (its domain). The JWKS, the account endpoints and the `/v2/users/*` layer's calls go here, with no shared secret |
| `AUTH_JWT_ISSUER` | Must equal `apps/auth`'s `AUTH_JWT_ISSUER`. Set on its own, never derived from `AUTH_URL` |
| `AUTH_JWT_AUDIENCE` | Must equal `apps/auth`'s `AUTH_JWT_AUDIENCE` |
| `AUTH_LAYER_ORIGIN` | `apps/api`'s own public origin, sent as `Origin` on the `/v2/users/*` layer's calls. `apps/auth` trusts it for CSRF only, never for CORS; the same value as `apps/auth`'s |

### Web app (required when `NODE_ENV=production`)

| Variable | Notes |
|----------|-------|
| `FRONTEND_URL` | The web app's public origin, `http` or `https`, with no path. The links people share (`<FRONTEND_URL>/share/<id>`) are built from it (#319). The same value as `apps/auth`'s `FRONTEND_URL`. A production server refuses to boot without it; elsewhere, only creating a share link fails |

### Gemini facilitator (one of two paths, checked at first use)

If `GOOGLE_CLOUD_PROJECT` is set, **Vertex AI** is used; otherwise the **public Gemini
API** via `GEMINI_API_KEY`. One of the two must be configured or chat requests fail.

| Variable | Default | Notes |
|----------|---------|-------|
| `GEMINI_API_KEY` | — | Public Gemini API path |
| `GOOGLE_CLOUD_PROJECT` | — | Setting this selects Vertex AI |
| `GOOGLE_CLOUD_LOCATION` | `global` | Vertex region |
| `GOOGLE_APPLICATION_CREDENTIALS` | — | Path to a service-account JSON file (local dev) |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | — | Inline JSON contents of the service account — for hosts without a writable filesystem (e.g. Railway) |
| `GEMINI_MODEL` | `gemini-3.6-flash` | Primary model |
| `GEMINI_FALLBACK_MODEL` | `gemini-3.1-pro-preview` | Used only when the primary exhausts retries on transient (e.g. 429 shared-capacity) errors; draws on a separate capacity pool |

### Primary backend switch (⚠️ experimental — NOT a supported production configuration)

`PRIMARY_BACKEND=inkling` routes **every** facilitator primary call through the
OpenAI-compatible Inkling client instead of Gemini — the whole request (tool loop,
continuations, synthesis) runs against `INKLING_BASE_URL`, and Gemini is never
called. This is an experimentation escape hatch for benchmark/eval runs and
externally hosted checkpoints (e.g. exported LoRAs); do **not** run production
traffic on it. The default (`gemini`, or the variable unset) is byte-identical to
the pre-switch behavior.

Under `PRIMARY_BACKEND=inkling`, the terminal-error rescue rung (which rescues a
failed *Gemini* call on Inkling) is inherently disabled — an Inkling-primary
failure surfaces loudly instead of being "rescued" by the same backend. The
empty-final retry ladder still applies as same-model retries.

| Variable | Default | Notes |
|----------|---------|-------|
| `PRIMARY_BACKEND` | `gemini` | `gemini` \| `inkling`. Validation fails fast (at first config access) when set to `inkling` without an API key (below) |
| `INKLING_BASE_URL` | the Tinker prod `/chat/completions` URL | Full URL of any OpenAI-compatible `/chat/completions` endpoint (https required; plain http only for localhost). Also used by the fallback rungs |
| `INKLING_API_KEY` | unset | Bearer token for `INKLING_BASE_URL`; falls back to `TINKER_API_KEY` when unset |

### Mistral 5 Flash (evaluation only)

Mistral answers requests to `/api/v1/chat/completions` that name the model
`ansari-facilitator-mistral`, and no others (#605): it is not a value of
`PRIMARY_BACKEND`, and it is never a fallback or a rescue. All six variables are
optional. Out-of-range values fail validation; nothing is clamped.

| Variable | Default | Notes |
|----------|---------|-------|
| `MISTRAL_API_KEY` | unset | Bearer token for `MISTRAL_BASE_URL`. When unset, a request for the Mistral model id gets 503 |
| `MISTRAL_MODEL` | `mistral-5-flash` | The model id sent to Mistral |
| `MISTRAL_BASE_URL` | `https://api.mistral.ai/v1/chat/completions` | Full `/chat/completions` URL (https required; plain http only for `localhost` and `127.x.x.x`) |
| `MISTRAL_MAX_TOKENS` | `32768` | Completion cap, 8192–256000. Mistral's reasoning counts against it |
| `MISTRAL_TIMEOUT_MS` | `180000` | Cap on one call, 30000–600000. It never extends a call past what is left of the request's time budget |
| `MISTRAL_REASONING_EFFORT` | `high` | `low`, `high` or `max`: used when a request sends no `reasoning_effort` |

### Optional / defaulted

| Variable | Default | Notes |
|----------|---------|-------|
| `TINKER_API_KEY` | unset | Enables the Inkling off-Vertex backup (empty-final retry ladder rung + terminal-error rescue, issues #74/#79). When unset (and `INKLING_API_KEY` too), both are skipped cleanly |
| `INKLING_MODEL` | `thinkingmachines/Inkling` | Which Inkling model the backup requests — e.g. a fine-tuned LoRA via a `tinker://...` sampler-weights id |
| `INKLING_MAX_TOKENS` | `8192` | Inkling completion cap (budgets thinking+answer). Must be within 8192–32768: below 8K the hidden reasoning pass starves the visible answer. Out-of-window values fail validation (no clamping) |
| `INKLING_TIMEOUT_MS` | `180000` | Per-call timeout for Inkling requests: the default when a caller passes no timeout, and a cap on the facilitator's budget-derived Inkling call timeouts (`min(remaining request budget, this value)`) — it can shorten Inkling calls, never lengthen them past the request budget. Must be within 30000–600000; out-of-window values fail validation (no clamping) |
| `USUL_BASE_URL` | `https://api.usul.ai/v1/vector-search` | |
| `MCP_COMPLETE_KEY_MODE` | `enforce` | How `/api/v2/mcp-complete` treats its `Authorization: Bearer` service key (#314): `enforce` refuses a missing or invalid key with 401; an unreachable apps/auth is 503. `log-only` (rollout only) verifies and records the verdict (`unverified` when apps/auth is unreachable, with a Sentry warning) and always serves. Any other value fails validation |
| `THREAD_HISTORY_WARN_TOKENS` | `150000` | From this many estimated tokens of thread history (the UTF-8 bytes of the text a turn would send, divided by 4), an answer on the thread routes opens with a notice asking the user to start a new conversation soon (#400). Must be a positive integer below `THREAD_HISTORY_BLOCK_TOKENS`; anything else fails validation |
| `THREAD_HISTORY_BLOCK_TOKENS` | `200000` | From this many estimated tokens, no model is called: the thread routes answer with a notice to start a new conversation, and `/api/v2/mcp-complete` and `/api/v1/chat/completions` answer 400 (#400). One incoming message of this size on its own is told the message is too long and is not stored. Must be a positive integer |
| `MAINTENANCE_MODE` | `false` | Served by `/api/v2/app-check` |
| `IOS_MINIMUM_BUILD_VERSION` | `1` | App-version gate (`/api/v2/app-check`) |
| `IOS_LATEST_BUILD_VERSION` | `1` | |
| `ANDROID_MINIMUM_BUILD_VERSION` | `1` | |
| `ANDROID_LATEST_BUILD_VERSION` | `1` | |
| `NODE_ENV` | `development` | `development` / `production` / `test` |

### Outside the config schema (direct `process.env` reads)

| Variable | Where used | Notes |
|----------|-----------|-------|
| `SENTRY_DSN` | `sentry.server.config.ts`, and the image build | Optional. Sentry is disabled when unset (and always disabled under test). No user content is ever sent to Sentry |
| `SENTRY_AUTH_TOKEN` | image build only (`apps/api/Dockerfile`) | Required with a DSN, and a secret: uploads the source maps, without which the stack traces are unreadable. An organization token made for this service and used nowhere else; the host's build cache can keep a build argument |
| `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_URL` | image build only | **Set these when you self-host.** Your organization's and project's slugs, and your Sentry's address if it is not sentry.io. Unset, they are this project's own (`ansari-api`, in `apps/api/scripts/source-maps.mjs`), and your upload is refused |

With a DSN, the image build fails when the token is missing and when Sentry refuses the upload.
The source maps are deleted from the image, with or without a DSN. A build outside the image
(`next build` on its own) uploads nothing. None of these four build variables is in `turbo.json`,
because no turbo task reads them.

### Confirming email addresses (`apps/auth`, #483)

| Variable | Notes |
|----------|-------|
| `EMAIL_VERIFICATION_REQUIRED` | `true` or `false`, exactly. **Required when `NODE_ENV=production`**, where `apps/auth` refuses to start without it; unset elsewhere means `false`. With `true`, an email-and-password account signs in only once its owner has typed the six-digit code mailed to its address. Google, Apple, WhatsApp and guest accounts are not asked |

- The codes are mailed through Resend (`RESEND_API_KEY`), from the same address as password resets
  (`EMAIL_FROM` in `packages/auth/src/email.ts`). Before you set `true`, make it an
  address of your own domain: no code arrives otherwise, and nobody can sign up.
- Clients older than this app have no code screen. Through `/api/v2/users/*`, an account whose
  address is not confirmed gets a 403 that tells the person to open the new app.
- With `false`, being signed in says nothing about the address. A completed password reset confirms
  one under either value.
- On a database that already has accounts, apply `packages/auth/drizzle/0003_email_verification.sql`
  first: `apps/auth` refuses to start with `true` without it. The steps, and how to go back, are in
  `RELEASE.md`, "The email verification release".

### Google and Apple sign-in (`apps/auth`, optional, #466)

Set on `apps/auth` only. All five are optional public client identifiers, never secrets:
`apps/auth` verifies the providers' ID tokens against their published keys and needs no
client secret or `.p8` key for sign-in. With none set, no provider is offered and
sign-in is email only, as before. Each list is a comma list; entries are trimmed, and
blanks and duplicates are dropped. A blank value counts as unset.

| Variable | Notes |
|----------|-------|
| `GOOGLE_CLIENT_ID` | The Google **Web** client id. Turns Google on. Web tokens carry it as `aud`; Android tokens are expected to as well (an assumption until the first staging sign-in records it, RELEASE.md's `azp` record) |
| `GOOGLE_IOS_CLIENT_ID` | Google iOS client ids (comma list) |
| `GOOGLE_ANDROID_CLIENT_ID` | Google Android client ids, one per signing key (comma list). An Android token is expected to name its client only in `azp`, which must be one of the configured ids. Google does not document this; the first staging sign-in on each platform records what Google sends, and a token with no `azp` stops the release (RELEASE.md, the `azp` record) |
| `APPLE_CLIENT_ID` | The Apple **Services ID**, the audience of web tokens |
| `APPLE_APP_BUNDLE_IDENTIFIER` | iOS bundle ids (comma list), the audience of tokens from the iPhone sheet. Apple is on when this or `APPLE_CLIENT_ID` is set. Disconnecting Apple at deletion from an iPhone uses only the **first** id, so with more than one, deleting from any other listed app does not disconnect Apple; apps/auth warns once at boot |

A Google iOS or Android id without `GOOGLE_CLIENT_ID` leaves Google off, and `apps/auth`
logs one warning at boot that names the missing variable. Boot never fails on these.

Disconnecting Apple when an account is deleted (Apple's account-deletion guidance) uses
three more optional variables on `apps/auth`, all three or none. They need Apple sign-in
configured. A partial or invalid set leaves revocation off, with one boot warning that names
the variables at fault and never their values.

| Variable | Notes |
|----------|-------|
| `APPLE_TEAM_ID` | The Apple developer team id: 10 upper-case letters or digits |
| `APPLE_KEY_ID` | The id of a key with Sign in with Apple enabled: 10 upper-case letters or digits |
| `APPLE_PRIVATE_KEY` | That key's `.p8` content (PKCS#8, EC P-256), with real or `\n` line breaks. A secret: never logged |

### The app's sign-in ids (`apps/frontend`, optional, #466)

The app offers a provider button only when its id is set for the platform. These are public
identifiers, inlined into the bundle at build time, so a change needs a new build (a web
image, or an EAS build for the stores). No client secret ever enters `apps/frontend`.
Trimmed; a blank value counts as unset. There is no default for any of them.

| Variable | Where | Notes |
|----------|-------|-------|
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | web image and EAS | The same Web client id as `GOOGLE_CLIENT_ID`. The web's Google button; on iOS and Android, the server client the token is minted for |
| `EXPO_PUBLIC_APPLE_SERVICES_ID` | web image only | The same Services ID as `APPLE_CLIENT_ID`. Apple on the web, which also needs an https origin registered with Apple. A phone build does not need it |
| `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | EAS only | One iOS client id. Its reversed form becomes the iOS URL scheme the Google SDK needs in the binary |
| `EXPO_PUBLIC_APPLE_SIGN_IN` | EAS only | `true` turns on Sign in with Apple on iOS: the capability in the build, and the button |

- **Guideline 4.8:** `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` without `EXPO_PUBLIC_APPLE_SIGN_IN=true`
  fails `app.config.ts`, and so every build and export, web and Android included. Set both or neither.
- **The web image** (`Dockerfile.web`) declares only the two web ids as build arguments, so the
  iOS-only two never reach a web build even if the service holds them.
- **Android** offers Google only, never Apple. A person whose account was made with Apple
  reaches it on Android by setting a password through the reset email.

Setting up the Google and Apple accounts these come from, and the release order, are in
[`docs/social-sign-in-runbook.md`](social-sign-in-runbook.md).

### The app's error reporting (`apps/frontend`, optional, #468)

On the web, the app can report its own failures to Sentry: unhandled errors, unhandled
rejections, and errors caught by its `ErrorBoundary`. **Without a DSN it reports nothing, and
the web image uploads nothing and needs none of the variables below.** A report holds an
error's type, code and call sites, the page as a pattern (`/chat/[id]`) and the release; never
a message, an address, a person or a token. The iOS and Android apps do not report yet (#534).

These are build arguments of the web image (`Dockerfile.web`), so a change needs a new build.

| Variable | Notes |
|----------|-------|
| `EXPO_PUBLIC_SENTRY_DSN` | Turns reporting on. The project's DSN; public, it ships in the bundle |
| `EXPO_PUBLIC_ENVIRONMENT` | Required with a DSN: `development`, `staging` or `production`. `production` goes with a production API host, and only with one |
| `SENTRY_AUTH_TOKEN` | Required with a DSN, and a secret: uploads the source maps, without which the reports are unreadable. An organization token made for this service and used nowhere else; the host's build cache can keep a build argument |
| `EXPO_PUBLIC_RELEASE` | Optional: the commit, for the release name `ansari-web@<version>+<commit>`. On Railway leave it unset: `Dockerfile.web` takes the commit Railway gives the build. Elsewhere, pass the commit as this build argument. Set, it wins |
| `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_URL` | **Set these when you self-host.** Read only by the image build, so they are not in `turbo.json`. Your organization's and project's slugs, and your Sentry's address if it is not sentry.io. Unset, they are this project's own (`ansari-app`, in `scripts/web-source-maps.mjs`), and your upload is refused |

With a DSN, the image build fails when a required value is missing or malformed, when the
environment and the API host disagree, and when Sentry refuses the upload. The source maps are
deleted from the image after the upload, with or without a DSN. In Sentry, turn on *Prevent
Storing of IP Addresses* for the project: the app asks Sentry not to infer one, but any server
sees the address that connects to it.

### Provisioning admins

Admins are an `apps/auth` concern: admin access is the auth user's `role`, the only
admin truth, set out of band with `apps/auth/scripts/grant-admin.ts`, run from
`apps/auth/`. It works in two steps: `grant-admin.ts <email>` shows the account (id,
email, `created_at`, `email_verified`, role) and grants nothing, and
`grant-admin.ts <email> --confirm <id>` grants exactly that account. It warns on a recent
or unverified account; confirm the person out of band before `--confirm`. `apps/api` asks
`apps/auth` for the role on every admin request. There is no `ADMIN_EMAILS` on
`apps/auth`. `apps/api`'s **legacy** `ADMIN_EMAILS` (old code only) stays set on the
`backend` service until the contract PR, because a rollback redeploys the previous
`apps/api`, which needs it. RELEASE.md carries the onboarding order.

## Running it

```bash
corepack enable             # provides pnpm
pnpm install                # at the REPO ROOT (single workspace lockfile)

cd apps/api
cp .env.example .env        # fill in per the tables above
pnpm db:migrate             # applies drizzle/ migrations to DATABASE_URL (the app database)
cd ../..

# The auth service, on its own database (apps/api signs no one in; it verifies
# apps/auth's JWTs, so both run). apps/api's AUTH_URL is apps/auth's origin.
createdb ansari_auth
cd apps/auth
cp .env.example .env        # DATABASE_URL = the auth database
pnpm db:migrate             # applies packages/auth/drizzle/ to DATABASE_URL (the auth database)
cd ../..

pnpm auth dev               # apps/auth on :3100
pnpm api dev                # apps/api on :3000, in a second terminal
```

Verify your setup (from `apps/api/`):

```bash
pnpm lint
pnpm typecheck
pnpm test                   # full Vitest suite; no external services needed
pnpm build
# The healthcheck now verifies the database: 200 only if a live DATABASE_URL
# answers SELECT 1, otherwise 503. With a running DB and DATABASE_URL set:
curl localhost:3000/api/health   # {"status":"ok",...,"service":"ansari-backend"}
```

CI runs lint + typecheck + test (with coverage) + build with the committed dummy
env in `apps/api/.env.ci` — proof that none of them require real secrets.

## Deployment

Any host that runs a Next.js server works (`pnpm build` && `pnpm start` from
`apps/api/`), as does any Docker host via `apps/api/Dockerfile` (build from the
repo root: `docker build -f apps/api/Dockerfile .` — the image builds with the
committed dummy `apps/api/.env.ci`; real environment variables are injected at
runtime). If you set `SENTRY_DSN` at runtime, also pass `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`,
`SENTRY_ORG` and `SENTRY_PROJECT` (and `SENTRY_URL` if it is not sentry.io) as build arguments:
without them the build uploads no source maps, and the stack traces name bundled files.
Build arguments stay in the build host's cache, so keep that host private.

The production instance runs on **Railway**: a dockerfile build from
`apps/api/Dockerfile`, healthcheck on `/api/health`, restart on failure.

For a Railway deploy from this monorepo, configure the service in the dashboard:

- **Root directory: the repo root** — not `apps/api`. The Docker build context
  needs the root `pnpm-lock.yaml`, and the image also copies `packages/`.
- **Dockerfile path:** `apps/api/Dockerfile`
- **Watch paths:** `apps/api/**`, `packages/**`, `package.json`, `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`. `packages/**` is required — the shared config packages are
  copied into the image, so omitting it means a packages-only change ships nothing:
  no rebuild, no deploy, and no error.

`apps/api/railway.toml` records these same values in version control but is **not read
by Railway in this deployment** — the dashboard settings above are the live
configuration. (Railway does support a config-as-code path setting; this project does
not use it.) RELEASE.md carries the full per-service table.

Because `/api/health` now returns 503 when the database is unreachable, it is a real
deploy gate: a deploy with a broken or unset `DATABASE_URL` will fail its healthcheck
and be rolled back rather than going live in a broken state. Make sure `DATABASE_URL`
is set and reachable before deploying.

Production migrations are **not** applied with `pnpm db:migrate`. Each reviewed SQL file
is applied by hand with `psql -X -v ON_ERROR_STOP=1 --single-transaction -f <file>`,
naming the database it belongs to (the app database for `apps/api/drizzle/`, the auth
database for `packages/auth/drizzle/`), as `RELEASE.md` describes. Never `db:push`.
`apps/auth`'s `/health` is the same kind of gate: it answers 200 only while the auth
database does.

### Boot checks

`apps/auth` runs no admin check at boot (spec 300 amendment H-7): a stale admin list can never
stop sign-in. Its boot requirements are the environment validation and the schema check (spec
329): it refuses to start when the auth database lacks `auth.apikey`, the `auth.account`
`unique (provider_id, account_id)` constraint or the `auth.account.metadata` column, so code that
runs ahead of migration `0001` or `0002` stops at start instead of serving. With
`EMAIL_VERIFICATION_REQUIRED=true` it also refuses when `auth.email_verification_cleared` is missing
(migration `0003`). An unreachable database does not stop boot; `/health`
answers 200 only while the auth database does, so such a deploy fails its healthcheck instead, if your host has one set to `/health`.
Verify admins with `grant-admin.ts --list` from `apps/auth/`.

`apps/api`'s own boot check is the environment validation above; it queries nothing.

Both services require `ENVIRONMENT` (`staging` or `production`) when `NODE_ENV=production`
(#314 Amendment 3): it labels their Sentry events and is the environment segment of every service
key's prefix (`ansari_<service>_<ENVIRONMENT>_`). Set it on each deployed `apps/api` and `apps/auth`
**before** deploying a version that requires it, or the new deployment fails its boot (on
Railway, a failed healthcheck keeps the previous deployment serving). Nothing reads it at build
time.

### Service keys and the WhatsApp exchange (spec 329)

`apps/auth` issues API keys to services (the WhatsApp service, `ansari-mcp` for
`/api/v2/mcp-complete`, #314, and `api` for `/api/v1/chat/completions`, #441) through
`@better-auth/api-key`. A service is one auth user under
`@noreply.askansari.ai` with no credential. Keys are stored hashed in `auth.apikey`; the
plugin's HTTP surface is blocked, so keys are created, listed, rotated, changed and revoked only
with `apps/auth/scripts/service-keys.ts`, run from `apps/auth/` in the auth service's shell
(`create-service`, `create-key`, `list`, `rotate`, `update-limits`, `update-permissions`,
`revoke`; every write is shown first and confirmed by id). The create and rotate commands print the raw key once. The
script reads `ENVIRONMENT` from its process env (it refuses to run without it) and puts it in the
key's prefix: `ansari_<service>_<ENVIRONMENT>_`, e.g. `ansari_wa_production_`. Each route serves
only a key whose stored prefix names its own service and its own `ENVIRONMENT`, so a key leaked
from one environment is refused in another; a WhatsApp key issued before #314 (bare `ansari_wa_`, or the
pre-rename `wa_`) is still accepted during the compatibility window the runbook describes. MCP
and `api` keys have no window: only labelled ones are served.
`docs/cutover/service-keys-runbook.md` is the operator's procedure: issuance, handoff, rotation,
revocation, the alerts and the eligibility repair.

The WhatsApp service trades a Meta business-scoped user id (BSUID) for that user's JWT at
`POST /api/whatsapp/session` on `apps/auth`'s public origin, with `Authorization: Bearer <key>`
and `{"bsuid": "..."}` (a `phone_number` field, if sent, is accepted and ignored; no phone number is stored). It answers `200 {token}` (the same 15-minute
EdDSA `{sub, sid}` JWT every client gets), `400` for a malformed body, one identical `401` for
every key refusal, `403` for a banned user, `429` with `X-Retry-After` for one user's budget,
and `500` otherwise. The first exchange for a BSUID creates the user
(`whatsapp-<id>@noreply.askansari.ai`, `registered_via = 'whatsapp'`) and one session, reused
until it nears expiry. The route sits outside Better Auth's router, so no per-IP rule applies;
it sends no CORS headers. `apps/api` needs nothing for it: the JWT passes `requireUser` like any
other, and the app row is created on first use.

The bounds live in `packages/auth/src/limits.ts`: the key's initial values
(`WHATSAPP_KEY_INITIAL`: 60 per minute, 3,000 a day), the range the script accepts
(`WHATSAPP_KEY_BOUNDS`, inclusive: `--rate-max` 1 to 100,000, `--rate-window` 1 second to
24 hours, `--daily` 1 to 10,000,000), the per-user exchange budget (`WHATSAPP_EXCHANGE_PER_USER`: 6 per
15 minutes), the exchange's lock and statement timeouts and body limit, and the alert
thresholds. There is no new environment variable.

**Migration before code.** `packages/auth/drizzle/0001_api_key.sql` must be applied to the
auth database (after the duplicate check in the runbook, in a quiet window: it locks
`auth.account`) before the `apps/auth` that uses it deploys; that `apps/auth` refuses to boot
without it. On a deployment that tracks Ansari's own order: staging gets `0001` before the merge,
and production gets the whole auth journal, in order, at its cutover
(`docs/cutover/better-auth-cutover.md`; Ansari's own production had it applied ahead of the window
on 2026-11-21, `docs/cutover/release-record.md`).

`packages/auth/drizzle/0002_account_metadata.sql` (#637) must be applied to the auth database before
the `apps/auth` that carries it deploys too: that `apps/auth` refuses to boot without its column
(`RELEASE.md`, "The account metadata release"). `0003_email_verification.sql` (#483) comes before the
`apps/auth` that carries it as well, and that one also needs `EMAIL_VERIFICATION_REQUIRED` set
(`RELEASE.md`, "The email verification release").

### MCP completions need a service key (#314)

`POST /api/v2/mcp-complete` on `apps/api` requires `Authorization: Bearer <key>` (the scheme word
in any case), where the key is an `ansari-mcp` service key made with `service-keys.ts`
(`create-key ansari-mcp … --client-id <ansari-mcp id>`; the client id is required and must be
`ansari-mcp` or `ansari-mcp-<suffix>`). For every request, `apps/api` asks `apps/auth` at its
public origin, `POST /api/service/verify-key` with `{"key": "...", "permissions": {"mcp":
["complete"]}}`; the route serves only the exact permission set of a service it is open to
(`ansari-mcp`'s, and `api`'s, next section), so a WhatsApp key is refused, and so is a
key of one of those services presented for the other's set. For an `ansari-mcp` request it
answers `200 {valid: true, client_id, key_id}` or one `200 {valid: false}` for every refusal,
`400` for a malformed body or any other permission set, and `500` otherwise; it sits outside Better Auth's router (no per-IP
rule, no CORS) and carries no credential but the key itself, which also spends one unit of the
key's own budget and window.

In `enforce` mode (`MCP_COMPLETE_KEY_MODE`, above) a missing or refused key is `401
{"error":"Unauthorized"}`, and `apps/auth` unreachable, or slower than apps/api's client timeout
(`AUTH_SERVICE_TIMEOUT_MS` in `apps/api/lib/auth-service/client.ts`, 3 s), is `503 {"error":"Authentication service unavailable"}`, with nothing persisted and no
model call. The thread's `client` is the key's client id; a different `X-Ansari-Client` is
ignored. The route's per-IP cap (120 a minute) stays. An MCP server built from `apps/mcp` sends
its `ANSARI_API_AUTHORIZATION` verbatim, so that variable holds `Bearer ` and the key (`Bearer ansari_mcp_<environment>_<64 letters>`). Issuance,
handoff, rollout, limits, alerts and rotation: `docs/cutover/service-keys-runbook.md`.

### The OpenAI-compatible endpoint needs a service key (#441)

`POST /api/v1/chat/completions` on `apps/api` (for API clients: an evaluation harness, a partner
integration) no longer turns on with
one variable on `apps/api`. The static secret it used to compare against is gone, with its
variable: a value still set for it is ignored and does not stop boot. The endpoint now needs
three things:

1. **A running `apps/auth`**, and the four `AUTH_*` settings above on `apps/api`. You already
   have both if any user can sign in. Without the `AUTH_*` settings every request that carries
   a bearer is `503` `auth_unavailable` (a production server refuses to boot without them, so
   this is seen on a development server only).
2. **The `api` service user** in the auth database, made once with `service-keys.ts`.
3. **An issued `api` key** per client, made with the same script: one live key per client id.
   The client id is required and names the client (lowercase letters, digits, dots,
   underscores and hyphens; a few names are reserved). It becomes both the `source` and the
   `client` of the threads the key makes, and those threads belong to a system user of that
   client's own, created on its first request. The key is `ansari_api_<ENVIRONMENT>_` and 64
   letters.

The client sends the key as `Authorization: Bearer <key>` (what an OpenAI client does with its
API key). For every request `apps/api` asks `apps/auth`, `POST /api/service/verify-key` with
`{"key": "...", "permissions": {"api": ["complete"]}}`. A key that is not served gets one of these
answers, in the OpenAI error shape, with nothing persisted and no model call on any of them:

| Status | `code` | When |
|---|---|---|
| `401` | `invalid_api_key` | No bearer, a malformed one, or a key `apps/auth` refuses (unknown, revoked, another service's or another environment's) |
| `429` | `rate_limit_exceeded`, with `Retry-After` | The key's rate-limit window is full, or the per-IP cap (600 a minute) is reached |
| `429` | `insufficient_quota` | The key's daily budget is spent |
| `503` | `auth_unavailable` | `apps/auth` is unreachable, slower than the client timeout (3 s), answers outside the contract, or is not configured |

Unlike `mcp-complete`, a key at its own limit is told so (`429`, not `401`): for this service the
verify route answers `{valid: false, limited: "rate", retry_after_ms}` or `{valid: false,
limited: "budget"}`, so a client waits instead of failing. `apps/api` remembers a rate-limit
answer in process until the stated time and refuses that key itself meanwhile; no other verdict
is cached, so a revoked key stops at its next request (a key revoked while it is remembered as
rate-limited gets `429` instead of `401` until that time passes, at most one window). The initial limits
(`API_KEY_INITIAL` in `packages/auth/src/limits.ts`: 300 per minute, 50,000 a day) are
flags of the script and can be changed per key without a deploy. `GET` on the route stays an
unauthenticated health check, which also lists the model ids.

`model` in the request names the model that answers, through the same pipeline each time (system
prompt, search tools, citations), with one addition for Mistral. Any other value is `400` `model_not_found`:

| `model` | Answered by |
|---|---|
| omitted, or `ansari-facilitator` | The server's primary backend (`PRIMARY_BACKEND`, Gemini by default), with its fallbacks |
| `ansari-facilitator-inkling` | Inkling only. If it fails, the request fails |
| `ansari-facilitator-mistral` | Mistral 5 Flash only (#605), for evaluation. If it fails, the request fails. Its system prompt also says when to search and gives two examples of grading a hadith (#611) |

For `ansari-facilitator-mistral` the request may also carry `reasoning_effort`: `low`, `high` or
`max`. Absent or `null`, `MISTRAL_REASONING_EFFORT` applies; any other value is `400`
`invalid_body`. For the other two ids the field is ignored. `temperature`, `top_p` and `seed` have
no effect for any id, and Mistral samples at its own fixed temperature, so an evaluation should ask
each question more than once. Compare token counts by `total_tokens`: `completion_tokens` includes
reasoning for Inkling and Mistral and leaves it out for Gemini.

A model that is not configured on the server is `503`, with nothing persisted and no model call:
`inkling_not_configured` (no `INKLING_API_KEY` or `TINKER_API_KEY`) or `mistral_not_configured` (no
`MISTRAL_API_KEY`).

Issuing the service user and a key, the handoff to a client's operator, limits, alerts and
rotation: `docs/cutover/service-keys-runbook.md`, section "The `api` key".

### The per-IP cap on `apps/api` (#441)

One Next.js middleware (`apps/api/src/middleware.ts`) counts every `/api/*` request before its
route runs. It only counts: it verifies no token and calls nothing. One optional variable on
`apps/api` sets the number:

| Variable | Default | Meaning |
|---|---|---|
| `API_IP_RATE_LIMIT_PER_MINUTE` | `600` | Requests per minute, an integer from 1 to 100000. Anything else stops boot. |

- `/api/v1/chat/completions` is counted per client IP, whatever the bearer, before the key is
  verified.
- Any other request with `Authorization: Bearer …` is counted per IP **and** bearer, so users
  who arrive through one address (the WhatsApp service, a carrier NAT) each have their own
  count.
- Any other request without a bearer is counted per IP.
- Never counted: `GET /api/health`, CORS preflights, `/api/v2/users/refresh_token`, and
  `/api/v2/mcp-complete`, which keeps its own 120 a minute in its route.

Over the number the answer is `429` with `Retry-After`: the OpenAI error shape under `/api/v1/`,
`{"detail": "Too many requests. Please try again later."}` elsewhere. The sign-in limits of the
`/v2/users` routes are separate, tighter and unchanged. The client IP is the `X-Real-IP` header
your edge sets; `X-Forwarded-For` is never read, and a request with no `X-Real-IP` is counted as
`127.0.0.1` together with every other such request. **Put `apps/api` behind a proxy that sets
`X-Real-IP` to the real client address and strips any value the client sent**, or every caller
shares one count. Keep the number above the largest per-minute window of any `api` key. The
counts are in memory, per instance.
