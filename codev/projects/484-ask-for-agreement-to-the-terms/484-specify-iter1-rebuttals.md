# Spec 484, specify, round 1: answers

All three reviewers asked for changes. Every point was accepted except where marked.

## Raised by more than one reviewer

- **The app never sends `X-Ansari-Client` to `apps/api`** (Gemini, Codex, Claude). Changed. The app
  sends it on the acceptance POST only, so existing thread and message attribution does not change.
  A success criterion checks the stored value per platform.
- **Deletion race** (Gemini, Codex, Claude). Changed to state both orderings: 200 then cascade, or
  401 and not 500. Marked (D1).
- **The version test could pass from a cache** (Gemini, Claude). Changed: it lives in
  `apps/repo-scans`, uncached.

## Gemini

- **Timeout, 401 and 409 on POST.** Changed. Both requests end at 10 seconds; a 401 refreshes and
  retries; each outcome of a 409 is stated. Closing without a record when the server has moved to a
  newer version is intended, and the spec says so.
- **422 or 400.** 422 for every bad body, with its `detail`.
- **Stacking, and token refresh against account change.** Both stated.
- **Safari viewport and right-to-left in a web modal.** Left to the plan. The risk table names
  mobile Safari.
- **Duplicate title.** The step's title is now "Before you continue" (D7).
- **Cut the foreground re-check (optional).** Kept: it is how the step recovers from an outage
  without a restart.

## Codex

- **`getClientId` also reads `?src=`.** Description corrected; the shared helper is used as it is.
- **Record D1 to D7 before planning.** Stated at the top of the spec.
- **"Old clients: no route".** Reworded.
- **"Welcome Guest".** Moved from the assumptions into D3, so the owner accepts it explicitly.

## Claude

- **A failed POST traps the person.** Changed. The first failure can be retried; a second closes the
  step and the next check asks again.
- **Terms and Privacy share one effective date.** Stated: a change to the policy alone must first
  give it its own date.
- **Concurrency needs a real Postgres.** The criterion and scenarios name separate connections and
  `POSTGRES_TEST_URL`.
- **No way to read the record except SQL.** Stated.
- **Cut D5's version check.** Kept as a recommendation, as the reviewer also preferred. The owner
  decides.
- **Native focus containment, and reusing the document body only.** Left to the plan.
