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
- Seen in headless Chromium at 1100, 390 and 320 px: the row wraps and nothing overflows. Images are on `review/585-trace`, never merged.

## Review
- Gemini, Codex and Claude all APPROVE, no key issues. Mended from Gemini's note: the two French strings now have the no-break space before the colon, as every other French string has.
- Left as they are, for the owner: a source that could not be searched is in full ink, so its words can be read; English uses a colon in the new strings and none in the older spoken ones ("Fiqh done").
- Not checked: a phone or Simulator, the largest text sizes, a right-to-left interface, a real screen reader, a live failed search.

## Approved, last entry before the merge
- CI on `8f54af63`: 8 of 8 green, the end-to-end suite included. The owner approved the PR on 2026-12-31 at 08:34 UTC; the architect relayed it.
- For whoever works on this next: the app reads `status` off the `tool_result` frame now. A new failure status in apps/api must be added to `NOT_SEARCHED` in `lib/chat-trace.ts`, or the row will say "nothing found" for it.
