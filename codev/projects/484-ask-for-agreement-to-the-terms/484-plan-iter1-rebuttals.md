# Plan 484, round 1: answers

Codex asked for changes; Gemini and Claude commented. Every point was taken except those marked
**Kept**. The architect's and the app architect's answers are in the same revision.

## Codex (request changes)

- **A refresh that hangs defeats the 10 s limit.** Changed. Each try is raced against the limit and
  settles at 10 s; the signal is aborted, so a late refresh sends nothing. Tested.
- **The #524 procedure is incomplete.** Changed. The architect set the order: this PR first, #524
  renumbers after it. The real collision is the journal's `idx` 11; #524 has no snapshot file.
- **Phase 5 weakens the Android criterion.** Changed. It stays a criterion. If it cannot be run, the PR
  says it is unmet and only the owner can accept that.
- **Per try or per read.** Stated: 10 s for each try, about 33 s for a read with its two retries.

## Gemini (comment)

- **React-query refetches by default.** Changed: switched off for this read, and tested.
- **Host component, `flex: 1`, `zIndex`.** All three stated.
- **Do not switch the focus trap off under the sign-in sheet.** Changed, together with the app
  architect's rule that nothing of the card's takes focus while that sheet is open: a card already
  showing stays registered and silent; one that arrives later waits until the sheet has closed.
- **`inert` must go before focus returns.** Changed: a layout effect.
- **`request.json()` needs its own `try`.** Stated.
- **Check the abort before the refresh too; handle the abandoned promise.** Both stated.

## Claude (comment)

- **Leave `DEPLOYED_THROUGH` at `0011`.** **Kept.** Moving it in the PR that adds the migration is this
  repository's practice and what the issue asks for. It declares the deploy order; it does not claim
  the migration has run. The plan now gives the reason, and the architect sees the files first.
- **The #524 collision is `idx` and the snapshot.** `idx`: changed. Snapshot: #524 adds none.
- **Scan 9 should read text, not import.** **Kept as an import.** `TERMS.effectiveDate` is given through
  another constant, which #468 may rename, so reading text would be the fragile choice. Tried here:
  test, typecheck and lint pass. The missing file floor, near-miss and printed output are added, with
  why the scan lives in that package.
- **Two scenarios without a test** (log out while busy, completed deletion). Both added.
- **Focus trap.** As under Gemini.
- **`apiFetch` reaches every caller.** Risk row and regression test added.
- **`ROUTE_FILES`.** Stated.
- **Cut `terms-step-layout.test.ts` (optional).** **Kept**: it is cheap and holds the mount order.
