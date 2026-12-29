# bugfix-585 thread

## Investigate
- Reproduced on current develop (`cc49ea5b`). Frames built from the API's own record shape, one per `status`, each with `resultCount: 0`, went through `traceReducer` and `sourceProgress`. All five (`ok`, `degraded`, `budget_skipped`, `limit_refused`, `unknown_tool`) gave the identical entry and the identical `done` state, so the row lit the source as a finished search.
- Cause: `ChatStreamEvent` does not name `status`, `traceReducer` drops it, and `sourceProgress` calls every resolved call `done`. `resultCount` was recorded but never read.
- The API already sends what is needed (#109). No API change.

## Fix
- `traceReducer` now reads one outcome per call off `status` and the count: found, empty or unavailable. An unknown status counts as `ok`. A frame with no status claims nothing about a 0, because a server older than #109 also sent 0 for a skipped call.
- `sourceProgress` gains `empty` and `unavailable`. The searches that ran decide: a refused or failed call never hides what another found, so "nothing found" then a refusal at the tool limit still reads "nothing found".
- The row says it in words after the source's name, on screen and to a screen reader with the same string. Every other state leaves the row's text as it was.
- Wording is drafted in all eight catalogues and is the owner's to approve. The seven translations are unreviewed drafts; only English is offered today.

## Checks
- Seven new tests fail on the old `lib/chat-trace.ts` and pass now. Frontend suite 3201 of 3201, typecheck clean, end-to-end 41 of 41 (Chromium and WebKit).
