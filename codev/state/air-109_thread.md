# air-109 thread

## Issue #109: a skipped tool call looks like a search that found nothing

The streamed `tool_result` frame said only `{tool, query, resultCount}`. Now:

- `status` is added, read off the record persisted for the same call
  (`ToolResultStatus`), so frame and record cannot disagree. One helper,
  `toolResultEvent` in `lib/facilitator/agent.ts`, builds every frame. The budget-skipped
  record is therefore built before its frame is sent; it used to be after.
- `resultCount` now counts citable documents only.

## The issue's premise was off

The issue says a search that found nothing sends `resultCount: 0`. It sent 1: the search
tools return a "No Results" notice document, and `documents.length` counted it. The
same went for the limit, unknown-tool and unavailable notices. With `status` alone, "found
nothing" and "one result" would still have looked the same (both `ok`, 1). Raised with
the architect, who approved counting through `citabilityOf`. Every real result in the four
search tools is citable and every notice is not (`tests/tool-citability.test.ts` pins it
through the real tools).

## Consumers

Only `apps/frontend` parses the frame, and it ignores unknown fields. The legacy apps use
the raw-text route, which sends no tool frames; WhatsApp uses `/v2/chat/complete`.

## Flaky test, already there

`tests/toolcalls-routes.test.ts`, "turn 2 history contains no document text…": the expected
message order sometimes comes back wrong. Seen on develop's copy of the file too (2 of 15
runs). Likely cause, not proven: two messages stored in the same millisecond, so the order
falls to the random id. Left running.

## PR review (#563)

Gemini, Codex and Claude all approved. Applied from their notes: `resultCount` is counted
from the stored record too, not only `status`; the `degraded` wording in `arch.md` no longer
contradicts itself; a stale test comment. Nothing in `apps/frontend` displays `resultCount`
today: it is stored in the trace but never read.

## Approved, last entry before the merge

The architect's review asked for one home for the count: `citableResultCount` in
`db/schema/messages.ts`, now used by the stream frame and by `apps/eval`. The owner approved
the PR. For whoever works on this next: `status` values are now a wire contract, and a tool
that forgets `citations.enabled` on a real result makes it look like an empty search.
