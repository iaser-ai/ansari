# PR 606, review round 1: answers

All three reviewers ran.

## Codex

- **Discard partial text from failed Mistral calls.** Agreed, and fixed as suggested. `streamMistral` yields a call's text once, after the stream is proven complete and its tool calls are read, so a call that fails yields no event at all. Text before a successful tool call is kept.
  - Tests: two in `mistral-endpoint.test.ts`, a whole answer and letter-answer mode with a stray "A", each asserting the response and the stored row after a successful search round. Every row of the failure table now also asserts that the client yields nothing, and that the facilitator's `text` events after the soft deadline are the closing answer alone. On the old client 23 tests fail.
  - Two tests of a consumer that stops early are gone, because there is no longer an event before the end of the stream. The connection is still closed when the client gives up on a stream, tested against a real server.
  - The other two ids do the same as Codex describes, on develop too. The issue says that they must behave exactly as before, so they are unchanged and the review lists it as a follow-up for the owner.

## Claude

- **`mistral_malformed` can also mean a tool call cut off by the cap.** Added to the live check's table.

## Gemini

- **Compare the number of held ids with the number of calls.** Not taken. Both lists are built together from the same calls and nothing changes the turn afterwards, so the check could not be reached by any test.
