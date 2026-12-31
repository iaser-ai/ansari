# Review: apps/whatsapp: remap a user's account when Meta changes their BSUID

## Summary

When Meta changes a person's business-scoped user ID (BSUID), the same human arrives at Ansari as a second auth user and the old one — its thread, messages and `/expiry` preference — becomes unreachable. Meta sends a `system` message on the existing webhook carrying `system.user_id` (new) and `system.previous_user_id` (old); we discarded it twice over. Four phases now: the parser classifies a `system` message instead of throwing on it, `apps/auth` gets a one-`UPDATE` remap route, `apps/whatsapp` acts on the notice and counts the outcomes, and the runbook and governance docs describe the release step.

## Spec Compliance

- [x] AC1: A `system` payload is classified before the required-field checks, asserted for both the Meta-shaped payload and the one that used to parse (Phase 1)
- [x] AC2: A `system` payload creates no auth user, no app row and no session (Phase 1)
- [x] AC3: A rotation notice with a known old BSUID and a free new BSUID updates the account row; the user id and the user's data are unchanged (Phase 2)
- [x] AC4: The remap is a single `UPDATE`; a source-level test refuses any delete path (Phase 2)
- [x] AC5: A unique violation on the new BSUID is caught, logged as orphaned, and answered 200 (Phase 2)
- [x] AC6: A duplicate delivery is a no-op and answers 200 (Phase 2)
- [x] AC7: The endpoint answers 200 for every outcome, including every skip (Phase 2)
- [x] AC8: No BSUID appears in any log line; the user id does (Phases 2, 3)
- [x] AC9: `remapped` and `orphaned` counts are logged — joined by `failed` and `unmappable` so the rate cannot overstate itself (Phase 3)
- [x] AC10: An ordinary unsupported message still receives its existing notice (Phase 1)

## Deviations from Plan

- **Phase 3:** an extra test proving Meta is answered *before* the remap runs (mutation-checked: awaiting the remap first makes it fail).
- **Phase 3:** review added `failed` and `unmappable` counters, a Sentry report for non-401 remap failures, and a clearer failure log; `orphaned` is logged at WARN.
- **Phase 4:** the runbook title stays `# Service keys runbook (specs 329, 314, 441)` — a docs test pins it exactly; the new section names spec 359.

## Consultation Feedback

### Plan (Round 1)

#### Claude
- **Concern:** adding `remap` to the registry would silently make the exchange require it, refusing every live key → **Addressed**: the exchange names `['mint']` literally and a test pins that a mint-only key still exchanges.
- **Concern:** phase 2's "failure injected between the read and the write" test cannot be written against a single `UPDATE` → **Addressed**: restated as the follow-up `SELECT` failing and a source-level no-delete assertion.
- **Concern:** `expectedOutputs.ts` is a record of Python behaviour, not a place for new TypeScript tests → **Addressed**: the fixture row is filtered at the iteration, new cases live in `parseWebhook.test.ts`.
- **Concern:** a benign `ineligible: 'accounts'` alert from a mid-exchange remap is unlisted → **Addressed**: risk-table row and runbook sentence.

### Phase 1 (Rounds 1–2)

#### Claude
- **Concern (round 1):** `systemMessage`'s `extra` parameter is unused and will fail lint → **Rebutted** with evidence: it is spread (`...extra`); `pnpm run lint` passed before any change (exit 0).
- **Concern (round 1):** the "payload that parses today" shape is not asserted → **Addressed**: added the `from_user_id`-bearing system case.
- **Concern (round 1, nit):** `messageId` computed above the system branch → **Addressed**: moved below its check.
- **Concern (round 2, nit):** a malformed system message holding an identifier would let production send the unexpected-format notice → **Addressed**: the system branch throws its own error with no `replyTo`, and a test pins it.
- Round 2 verdict: APPROVE.

### Phase 2 (Round 1)

#### Claude
- **Concern:** the remap route reused `sendExchangeAlert`, so its events were labelled `whatsapp-exchange-*` → **Addressed**: own label `sendRemapAlert` / `whatsapp-remap-*`.
- **Concern (non-blocking):** `from_bsuid === to_bsuid` reports `remapped` → **Addressed** in the function comment (Postgres does not raise on a same-value update; harmless and still 200).
- **Concern (non-blocking):** the outage (500) log line was outside the leak scan → **Addressed**: the leak assertion now covers it.
- Round 1 verdict: APPROVE.

### Phase 3 (Round 1 — real hermes review, after the earlier lanes were down)

#### Hermes (on `anthropic/claude-sonnet-5.6` via OpenRouter)
- **Concern:** the failure log wrongly said the person "keeps their old account until it is retried by hand" → **Addressed**: reworded; their next message creates a fresh account and nothing can retry the notice.
- **Concern:** a failed remap reached only stdout, not Sentry → **Addressed**: reports `whatsapp_remap_failure` unless the error is the expected pre-rotation 401.
- **Concern:** the 401 message assumed one cause → **Addressed**: names the check rather than the cause.
- **Concern:** the counters could overstate success (failed/unmappable excluded) → **Addressed**: added `failed` and `unmappable` to the totals.
- **Concern:** the error path was not leak-scanned → **Addressed**: asserted.
- **Concern:** the manual Meta end-to-end run is unverified → **N/A**: an operator step, noted in follow-ups; the fake signed-webhook path is tested.

### Phase 4 (Round 1)

#### Hermes (on `anthropic/claude-sonnet-5.6` via OpenRouter)
- **Concern:** the runbook relied on a user id that successful remaps never logged, and the eligibility-repair fallback could then delete the user → **Addressed**: the `remapped` log line now carries the user id; the runbook says not to delete on this basis and points the alert row at the caveat.
- **Concern:** `arch.md` said the remap route needs `['mint', 'remap']`; it requires `['remap']` → **Addressed**: corrected, and `['mint', 'remap']` named as the service's registry set.
- **Concern (minor):** "raises no Sentry event" only true of `apps/whatsapp`; budget wording → **Addressed**: runbook tightened.
- **Concern (minor):** "only new code" in arch.md overstated → **Addressed**: parser and `app.ts` named too.
- **Concern (wrong scope):** the prompt listed 1692 changed files → **N/A**: the PR is a fork branch; the reviewer's diff base was the fork's stale `develop`.

### Note on the earlier consultation lanes

Phase 3's first "approval" was a false pass: porch's verdict parser read a lane skip notice (`VERDICT: COMMENT`) and a connection-error log (no verdict → `COMMENT`) as approvals. A real review was run afterwards with hermes on `claude-sonnet-5.6` via OpenRouter.

## Lessons Learned

### What Went Well

- Catching the permission-derivation trap in the plan (not after a deploy).
- The source-level no-delete assertion and the mutation-checked ordering test.
- The review found real defects in the docs and log lines — the review was worth running.

### Challenges Encountered

- All four consult lanes went down at once; hermes was fixed by pointing it at OpenRouter (`provider: openrouter`, `api_key: ${OPENROUTER_API_KEY}` in two places, a working model).
- Porch treated failed lanes as approvals; caught by reading the review files.
- The upstream merge (1059 commits) needed a fresh `pnpm install` (`@sentry/browser` 11.29.0 was declared but not installed locally).

### What Would Be Done Differently

- Check a consult lane's output actually reviewed the code before counting it.
- Name a non-`remap` permission's release step (key rotation) in the runbook from the start.

### Methodology Improvements

- Porch's verdict parser should not treat a skip notice or empty/boot-failure output as a `COMMENT` approval.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md` — the BSUID remap paragraph (route, one-UPDATE rule, outcomes, accepted orphan rate) and a sentence in the WhatsApp service section.
- Routed: hot — `codev/resources/arch-critical.md` — the Authentication map line now names "the BSUID remap" so a reader is sent to the right section. No new fact added; the 10-fact cap was respected.

## Lessons Learned Updates

- Routed: cold — `codev/resources/lessons-learned.md` — the `## BSUID remap (spec 359)` section (six lessons: derived permission, permissions fixed at creation, one UPDATE, every outcome 200, count failures and WARN the orphan, a failed consult lane can look like an approval).
- Routed: hot — `codev/resources/lessons-critical.md` — one trigger added to the auth map line ("adding a permission to a service's registry entry …"). Cap respected (31 lines).

## Flaky Tests

- `apps/api` sentry/report-paths tests failed once under the porch tests check on 2026-12-21 (transient; passed on re-run). Not reproduced.

## Follow-up Items

- The branch name `issue/359-whatsapp-retention` is stale (now the remap scope); renaming would orphan PR #525, so it was left.
- A manual end-to-end run through Meta's test app sending a `system` payload by hand (operator step).
- After `apps/auth` deploys: rotate the WhatsApp key so it carries `whatsapp: remap` (the runbook's new section).
- The earlier abandoned retention scope (deleting inactive users) stays for the repo-wide retention policy, not this spec.
- **Accepted limit, left as-is (PR review):** two rotations delivered out of order (B→C before A→B) move the account only to B, so the person ends at C with a new account while the counter shows one remapped. Needs two number changes plus a delayed delivery; the spec's order-independence is for one notice, not a chain of two.
- **Considered, not built (PR review):** a bounded retry for a network error or 5xx on the remap. The `UPDATE` is idempotent, but a retry whose first call committed would report `no-user`; and the owner accepted one-shot failures with the counters. Revisit if `failed` shows up.