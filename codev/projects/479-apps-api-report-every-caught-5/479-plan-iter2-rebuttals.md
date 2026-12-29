# Plan 479, second review (hand-run at the architect's request, on 3177b073)

Codex: REQUEST_CHANGES. Claude: REQUEST_CHANGES. Gemini not run (CLI not installed).

## Codex

1. **`apps/api` excludes `tests/**` from typecheck, so a type-level test file there is
   checked by nothing.** Agreed; the plan's stated fact was wrong and is corrected. The
   compile-time assertions move to a source file under `lib/report/`, read by the existing
   `typecheck` task that CI's `api` job already runs. No new task or CI step.
2. **Phase 1 should pin the text of answers that already use fixed wording.** Declined.
   The order of steps was set by the architect after review: every assertion about text
   arrives with the wording phase. The plan now states plainly that this departs from the
   timing in one spec criterion, why existing tests hold those texts meanwhile, and that
   the criterion is met in full at the final commit.
3. **`PLACES` as the only place type conflicts with a place built from the route.**
   Agreed. `Place` is a `PLACES` value or a branded `UncaughtPlace` that only
   `uncaughtPlace(routePath)` produces, with validation and a constant fallback.
4. **Consumers both "report" and use `failureAnswer`.** Agreed. Each failure signalled to
   a client is one `failureAnswer` call and nothing else; nothing relies on the mark to
   remove a second report.

## Claude

1. **Type-level check has no mechanism.** Agreed; see Codex 1.
2. **`apps/eval`'s tests are typechecked and index the mirrored type.** Agreed, with the
   cheaper answer: eval's mirror stays a flat interface (each member of the union is
   assignable to it), recorded in a comment. No eval source change in that phase.
3. **CI: the `api` job runs `test:coverage`.** Agreed. The package defines both `test` and
   `test:coverage`; the sentence is corrected.
4. **Is `failure` required on the `error` kind?** Required in the type; consumers tolerate
   its absence at run time under a named condition, and the fixtures that build `error`
   events are updated.
5. **Keep `next` out of the files the engine reaches.** Agreed, stated as a constraint.
6. **Move the `apps/api/turbo.json` entry to the phase that adds the dependency.** Agreed.
7. **Clean tree before the phase 2 commit.** Agreed, stated as a condition of the commit.
8. **Cut the same-text-twice test.** Declined. It is the behavioural check the architect
   asked for, and the only one that fails if wording is chosen from the failure.
