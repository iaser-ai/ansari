# spir-479 thread

Issue #479: apps/api reports every caught 5xx to Sentry, one scrubbed shape for logs and events.

## 2026-12-12 — specify

- Read PR #477's `apps/auth/src/server-errors.ts`, the tally in `apps/auth/src/alerts.ts`
  and its test before writing. Architect brief received (reuse #477, no client-visible
  change, public repo so no inventory of call sites, tell the architect before the PR
  for the security review of `lib/auth-service/` and `src/middleware.ts`, no migration,
  no AI attribution).
- Spec drafted: `codev/specs/479-apps-api-report-every-caught-5.md`.
- Decisions taken in the draft, each open to the owner at the gate:
  - Shared workspace package for the pure parts of #477 (tally, call sites, scrubbed
    error, floor) instead of a copy in apps/api. apps/auth changes imports only.
  - Scope is `apps/api/src` and `apps/api/lib` (the issue says `src/`, but the engine
    it names lives in `lib/`), and every `console` method.
  - The place that answers reports; the facilitator hands its failure up.
  - Every route handler wrapped so an escaped error is rethrown scrubbed; `beforeSend`
    backstop for events the module did not build.
- PR #446 (open) touches the facilitator and adds a route: rebase expected.
