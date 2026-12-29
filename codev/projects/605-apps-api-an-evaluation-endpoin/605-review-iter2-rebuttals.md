# PR 606, review round 2: answers

All three reviewers ran. Gemini and Claude approve and raise nothing new.

## Codex

- **Do not dispatch tool calls from a turn that reached the output cap.** Not taken; the spec is made clearer instead.
  - R9 says that the cap "is treated as the output cap is today". Today a turn with tool calls goes on whatever its finish reason: the facilitator reads the reason only for a turn without calls, and the Inkling client yields its calls after `length` just as this one does. The sentence about visible text describes a turn that ends the request.
  - The spec's purpose is that the three ids differ in the model alone. Failing Mistral where Gemini and Inkling go on would count against it in the comparison.
  - Nothing incomplete is returned. The call that runs arrived whole, with readable arguments; the answer comes from a later turn that is itself proven complete. A call that the cap cut off has unreadable arguments and fails as `mistral_malformed`.
  - R9 now states both cases. Two tests in `facilitator-mistral.test.ts` pin them: a whole call at the cap runs and the request is answered; a cut-off call fails after one request, even with visible text before it.
