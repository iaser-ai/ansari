# Plan 479, iteration 1: answers to the reviews

Gemini: lane skipped (CLI not installed). Codex: REQUEST_CHANGES. Claude: REQUEST_CHANGES.

## Codex

1. **Two public builders where R7 requires one.** Agreed. `failureAnswer` is the one
   exported function; its `as` argument names the shape (JSON, textless, the two stream
   shapes) and the per-shape builders are private.
2. **`turbo run lint typecheck test build` in one command races over `.next/types`.**
   Agreed. Each task is its own command, run in sequence.
3. **The suite guard could load Sentry ahead of per-file mocks.** Agreed. The counter is a
   leaf file that imports nothing; the setup file imports only it, and a test proves a
   partial `@sentry/nextjs` mock still applies.
4. **No phase is removable.** Noted; none removed.

## Claude

1. **Replacing `captureRequestError` drops the request from the uncaught event, and the
   #333 suites assert it.** Agreed, and it bears on the spec's event contract. The module's
   `onRequestError` handler now keeps the request context the way `captureRequestError`
   does (isolation scope, normalized request). The #333 suites must pass with their
   assertions unedited; the floor's effect on their item counts is checked and, if needed,
   met with a fresh reporter, never a changed assertion.
2. **Indexed access `FacilitatorStreamEvent['usage']` does not compile on a union.**
   Agreed. A `FacilitatorUsage` type alias is exported and the five places in two route
   files use it; `apps/eval`'s mirror narrows by kind. Named in the engine phase.
3. **The route phase is too large.** Agreed. Split in two along the pin groups: the
   wrapper, the helper and the user/account/health routes; then the thread, share and
   service-key routes. Nine phases now.
4. **Fixed-or-not is decided by a reader and never pinned.** Agreed, with a behavioural
   rule instead of the suggested source rule: each entry is run with two different planted
   failures; an entry pinned with text must answer the same text twice, an entry marked for
   change must answer differently. Neither text is written down.
5. **Minor.** The diagnostic route is listed (no 5xx of its own, still wrapped).
   `middleware` stays synchronous and gets a synchronous wrapper. Each phrase `apps/eval`
   counts stays in the line's first string argument. The apps/auth revert check is done
   last and undone before the commit.
