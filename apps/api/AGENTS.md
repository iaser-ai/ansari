# ansari-api — AI Agent Instructions

> This file follows the [AGENTS.md standard](https://agents.md/). A Claude
> Code-specific version is in `CLAUDE.md` (same content).

## What this is

The Ansari backend: a Next.js API serving an Islamic AI assistant. A
Gemini-powered facilitator (`lib/facilitator/`) answers questions by calling
Islamic search tools (`lib/tools/`: Quran, Hadith, Mawsuah, Tafsir) and citing
results. Postgres via Drizzle (`db/schema/`, migrations in `drizzle/`), auth by
verifying apps/auth's JWTs (`lib/auth/`), SSE streaming responses.

## Commands

This repo is a **pnpm workspace** driven by **Turborepo**: install once at the
repo root. Root tasks (`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`,
`pnpm dev`) run through the task graph and cover every package that defines them.
To target this app specifically, use `pnpm api <script>` from the root, or run
the script from inside `apps/api/`.

`pnpm test` for this app needs no env loaded, from the root or from `apps/api/`:
`vitest.config.ts` supplies the dummy values in `.env.ci` for the variables the
shell has not set (#514). It does not read `.env`. A variable you export wins, so
exporting `.env.ci` first, as CI does, still works. `pnpm build` needs no
env: nothing reads the config at import time (the db handle is lazy, #260).

```bash
pnpm install          # at the REPO ROOT (Node >= 22; pnpm via corepack)

# inside apps/api/
pnpm typecheck        # tsc --noEmit
pnpm test             # vitest — the full suite runs without external services
pnpm build            # next build
pnpm dev              # dev server
# after editing db/schema/. Until the PR that drops the legacy auth table and columns lands,
# generate only as RELEASE.md describes ("Generating an app migration before the contract PR"):
# a plain run would add those drops to your migration.
pnpm db:generate      # drizzle-kit generate
pnpm db:migrate       # apply migrations
```

Never use npm or yarn here — the single lockfile is the root `pnpm-lock.yaml`
(there are no per-package lockfiles). Never use `db:push` against a real
database; generate + migrate.

## Layout

- `lib/` — engine (facilitator agent, gemini client, tools, auth, db helpers)
- `lib/ai/prompts/facilitator.ts` — the system prompt; changes need cited justification
- `src/app/api/` — HTTP surface (`v2/*` product API, `v1/chat/completions` OpenAI-compat, `health`)
- `tests/` — Vitest suites (`*.test.ts`); the full suite runs without external services
- Not here: the model evaluation harness is its own package, `apps/eval/` (`apps/eval/README.md`). It loads `lib/` and `db/` through `@/` and is typechecked against them in the `eval` CI job; nothing in this app may import it

## Conventions

- Strict env validation lives in `lib/config.ts` — new env vars go there (or are
  documented in `docs/self-hosting.md` if read directly) AND in `.env.example`.
- Fail fast; no silent fallbacks. Tool-call failures go through
  `lib/tools/resilience.ts` and degrade gracefully.
- No user content in logs or Sentry. Every log line and Sentry event goes through
  `lib/report/` (`report`, `logLine`, `diagnostic`); a 5xx answer is built by
  `failureAnswer`, and a route handler is exported through `withReporting`. A
  direct `console.*` or `Sentry.capture*` call fails
  `tests/source-scan/reporting-scan.test.ts`.
- Tests accompany every behavior change; suite must stay green with only the
  dummy env in `.env.ci`. Every run has those variables, so a test that needs one
  absent unsets it itself (`vi.stubEnv(name, undefined)`).
- Stage files explicitly in commits (no `git add -A`).
