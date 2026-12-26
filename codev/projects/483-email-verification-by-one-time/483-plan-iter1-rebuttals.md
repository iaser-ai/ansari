# Answers to the plan's reviews (iteration 1)

Verdicts: Gemini REQUEST_CHANGES, Codex REQUEST_CHANGES, Claude APPROVE. Phase numbers are those of the revised plan, which has nine.

## Codex

1. **Verify can set cookies.** Right: `getSessionFromCtx` runs there and passes its cookies on. Phase 3 adds a guard that drops `Cookie` and `Authorization` before the library sees the request. Tested with live, expired and unrelated sessions.
2. **Closing contradicts the spec.** Right. Closing now gives the attempt up, pending verification or pending log-in alike (Phases 7 and 8).
3. **The cutover's import makes unproven marks.** Taken: the import marks guests only (Phase 5).
4. **The limiter's accounting.** Taken, by order and not by rollback. The IP is counted before the hour and the day, so the loser spends neither and keeps its live code. It does spend the 60 seconds, and the plan says so.
5. **D3 in the release steps.** Taken: on staging too, again after the rule is turned back on, and until none are left.
6. **A race test before its limiter.** Taken: moved to Phase 4.
7. **Sessions left after a failed deletion.** Taken, by changing the order: the sessions end before the mark is written, in `beforeEmailVerification`. A failure leaves the account unverified. This departs from the spec's words ("after verification") and keeps its purpose; the plan says so.
8. **The measurement is optional.** Kept. It is small, and an index would have to go into Phase 5's migration.

## Gemini

1. **No origin check on verify; one spelling.** Both taken (Phase 3).
2. **The second copy of better-auth.** Taken: `tooManyAttempts()` in `packages/auth` (Phase 4).
3. **Plugin options.** Taken: both off and pinned; the callback is not set while the rule is off.
4. **Smaller points.** All taken: the reporter for resets, the newsletter test, the clock in the failed-insert test, a malformed address refused before it is counted, the index, the exact shape of the migration's statement, live sessions only in `end-sessions`, a guest's follow-up log-in in the layer (503) and in the app (outside the `catch`).
5. **The check at start.** Taken as suggested, only with the setting `true`. It goes beyond the spec, so the plan marks it as the architect's to strike.
6. **The double attempt at deleting sessions.** Gone: the new order makes it unnecessary. The digits of other keyboards stay.

## Claude

1. **Phase 2 too large.** Split in two, not three: the setting first, with no behaviour; then the rule with its mail and route. The rule without the mail would refuse people and send them nothing, which is not a state worth a commit.
2. **Plugin defaults.** Taken: both written out and pinned. The spec's "the library's default" is meant for the 3 attempts, not the 10 minutes, but it can be read both ways.
3. **The answer to the loser of two sign-ups.** Taken: named, with what the layer and the app do, and tested. Accepted as it is.
4. **The two-column test.** Taken: the request spells the address in capitals.
5. **The measurement's engine.** Taken: a real Postgres, in Phase 4, before the migration is written.
6. **Which clock.** Taken: said, and the pruning is first shown to delete a row.
7. **Newsletter.** Taken.
8. **The app's guest generator.** Taken.
9. **Who moves `AUTH_DEPLOYED_THROUGH`.** Taken: with the apply line, after the owner applied it in production.
