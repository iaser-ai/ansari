# Ansari Backend

The production backend of [Ansari](https://ansari.chat) — an Islamic AI assistant that answers questions with evidence from the Quran, Hadith, and classical scholarship.

## Overview

Ansari Backend is a Next.js API service. At its core is a **facilitator**: a Gemini-powered agent that answers Islamic questions by calling specialized search tools and citing what it finds.

- **Quran search** — ayat with Arabic text and translation (Kalemat API)
- **Hadith search** — narrations with source references (Kalemat API)
- **Mawsuah search** — the Kuwaiti Encyclopedia of Islamic Jurisprudence (Usul keyword search: the query must be in Arabic, #623)
- **Tafsir search** — Quranic exegesis (Usul semantic search)

Responses stream over SSE, threads and messages persist to Postgres, and the search tools degrade gracefully when a provider is unavailable — the assistant says what it couldn't consult rather than failing the request.

## API Surface

| Area | Endpoints |
|------|-----------|
| Health | `GET /api/health` |
| Auth & users | `POST /api/v2/users/register`, `login`, `logout`, `refresh_token`, `GET /api/v2/users/me`, password reset (`request_password_reset`, `reset_password`) |
| Chat | `POST /api/v2/threads` (create), `GET /api/v2/threads` (the whole list, newest first, as a bare array; with `?limit=1..100`, one page as `{ threads, next_cursor }`, and `cursor=<next_cursor>` asks for the next, until it is `null`; `cursor` without `limit` is ignored; `422` for a bad `limit` or `cursor`; a conversation written to while paging moves to the top and later pages do not carry it, so ask for the first page again after a message is sent, and match rows by `thread_id` when joining pages), `POST /api/v2/threads/{id}` (send message, SSE stream), `POST /api/v2/chat/complete` (non-streaming for WhatsApp), thread naming, sharing |
| Sources | `GET /api/v2/threads/{id}/documents` (owner-scoped, derived from stored tool records), `GET /api/v2/share/{id}/documents` (public, from the share snapshot): citable sources per answer, joined to the matching GET's `messages` by `message_index`. One answer's sources: `?message_id=` (thread), `?message_index=` (share) |
| Feedback & prefs | `POST /api/v2/feedback`, `GET/PUT /api/v2/preferences` |
| Terms | `GET /api/v2/terms/acceptance` (has the caller agreed to the current terms), `POST` with `{ "version": "<the version shown>" }` (record it; `409` if the terms have changed since, `422` if the version is missing or malformed). Recorded, not enforced: no other route reads it |
| App support | `GET /api/v2/app-check` (version/maintenance gate) |
| OpenAI-compat | `POST /api/v1/chat/completions` (for API clients such as evaluation harnesses; requires an `api` service key as `Authorization: Bearer <key>`, one per client, verified at apps/auth on every request; `model` is `ansari-facilitator`, `ansari-facilitator-inkling` or `ansari-facilitator-mistral`; see `docs/self-hosting.md`) |
| MCP-style | `POST /api/v2/mcp-complete` (stateless completion for AI-skill integrations; requires an `ansari-mcp` service key as `Authorization: Bearer <key>`, verified at apps/auth, see `docs/self-hosting.md`) |
| Admin | `GET /api/v2/admin/stats`, `/admin/analytics` dashboard |

Auth is owned by `apps/auth` (Better Auth, spec 300): this service verifies its short-lived JWTs against the JWKS, and the `/v2/users/*` and password-reset routes are a compatibility layer over it with the legacy response shapes. No password, session or signing secret lives here.

### `POST /api/v2/chat/complete` (WhatsApp, non-streaming)

Used by `apps/whatsapp` (spec 360). Source: [route.ts](./src/app/api/v2/chat/complete/route.ts). Authenticate with the user's JWT: `Authorization: Bearer <jwt>`.

Request body:

```json
{ "message": "the WhatsApp user's text", "expiryHours": 3 }
```

- `message`: required, non-empty string.
- `expiryHours`: optional whole number from 0 to 24, default 3. The user's `whatsapp` thread is reused while its last update is within this many hours. `0` starts a new thread for every message.

Success (`200`):

```json
{ "messages": ["first part of the answer", "second part"] }
```

- The response contains one or more WhatsApp-formatted strings, all of them in the stored answer. The model is asked for at most 10. The WhatsApp service splits any item over 4,096 characters before sending, joins the last messages when an answer would need more than 10, and leaves out text from the middle, with a notice, only when ten full messages cannot hold it.
- On a thread near the history limit, the first item is the history warning. Over the block threshold, or when the incoming message alone is over it, the response is a single notice item and no model call is made.
- An incoming message over the history block threshold is refused before a thread is created or replaced.

Errors use the `{ "detail": "..." }` shape:

| Status | When |
|--------|------|
| `400` | Body is not valid JSON |
| `401` | Missing or invalid JWT |
| `422` | Body fails validation (for example, empty `message`) |
| `500` | The model returned an empty answer, invalid JSON, a response that does not match `{ messages: string[] }`, or a facilitator error |

Persistence: the user message is stored in the same transaction that selects or creates its thread. The assistant answer is stored as readable text only after its JSON and shape validate, and before the response is returned. If another request replaces that thread while the model is working, the answer is returned but not stored in the replaced thread. The endpoint does not wait for Meta to deliver the message to the WhatsApp user.

## Tech Stack

- **Runtime**: Next.js 15 (App Router, API routes), Node ≥ 22, TypeScript
- **AI**: Google Gemini via Vertex AI (preferred) or the public Gemini API, with model fallback on capacity errors
- **Database**: PostgreSQL with Drizzle ORM (migrations in `drizzle/`)
- **Validation**: Zod (strict env + request validation)
- **Observability**: Sentry (optional — disabled when `SENTRY_DSN` is unset; no user content is logged)
- **Tests**: Vitest (unit/integration)

## Getting Started

```bash
# Install at the REPO ROOT (pnpm workspace; Node >= 22, pnpm via corepack)
cd ../.. && pnpm install && cd apps/api

# Configure — see .env.example for the full contract
cp .env.example .env
# Required: DATABASE_URL, KALEMAT_API_KEY, USUL_API_TOKEN,
#           the AUTH_* settings in production (apps/auth),
#           and one Gemini path (GEMINI_API_KEY or GOOGLE_CLOUD_PROJECT + credentials).
# NOTE: Kalemat and Usul keys are not self-serve — request them from the providers.

# Database
pnpm db:migrate

# Run
pnpm dev
```

Verify: `pnpm typecheck && pnpm test && pnpm build`.

To check that every search tool still gets results from its live provider, run `scripts/check-search-tools.ts` with the two real provider keys (its header has the command). CI does not run it.

## Project Layout

```
lib/            Engine: facilitator agent, Gemini client, tools, auth, db helpers
  ai/prompts/   The facilitator system prompt ("the soul")
  tools/        Quran / Hadith / Mawsuah / Tafsir search + resilience wrapper
src/app/api/    HTTP surface (v1, v2 routes)
db/schema/      Drizzle schema (users, threads, messages, deleted_users, ...)
drizzle/        Generated SQL migrations
tests/          Vitest suites
```

## Deployment

Deployed on Railway (`railway.toml`: dockerfile builder using `apps/api/Dockerfile`, built from the repo root, healthcheck `/api/health`), but any host that runs a Next.js server works. See the self-hosting guide in the monorepo `docs/` for the full environment contract.

## License

MIT
