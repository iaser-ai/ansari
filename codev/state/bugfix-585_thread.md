# bugfix-585 thread

## Investigate
- Reproduced on current develop (`cc49ea5b`). Frames built from the API's own record shape, one per `status`, each with `resultCount: 0`, went through `traceReducer` and `sourceProgress`. All five (`ok`, `degraded`, `budget_skipped`, `limit_refused`, `unknown_tool`) gave the identical entry and the identical `done` state, so the row lit the source as a finished search.
- Cause: `ChatStreamEvent` does not name `status`, `traceReducer` drops it, and `sourceProgress` calls every resolved call `done`. `resultCount` was recorded but never read.
- The API already sends what is needed (#109). No API change.
