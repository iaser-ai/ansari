# Spec 605, review round 1: answers

All three reviewers ran. The working-tree warning in the Gemini review is the builder's own edit of the spec, made while that lane was still running.

## Codex

- **Late errors enter synthesis.** Right that the draft misdescribed it. Not changed in behaviour: after the soft deadline any failed call leads to the synthesis pass for every model, and that pass is itself a call to Mistral, so no other model's answer can result. Exempting Mistral would make its pipeline differ from the one it is compared with. R3 now says this, S10 and scenario 7 test both sides of the deadline and count calls.
- **Which text is the answer.** The existing aggregation is kept, for the same reason: the other ids return it. Now stated in R7.
- **Provider error fields are not safe.** Agreed. R9 has a fixed code for every event, admits Mistral's code only as one to six digits, and puts no text from Mistral into an error. S10 covers an echo in `code` and in messages, in logs and in Sentry.
- **Drop synthetic ids.** Agreed. A call without a held id is now an error.

## Claude

- **User message after tool results.** The fallback is stated in R7 (the instruction moves to the system prompt) and is the first live check. It is not built now: Mistral's published validator accepts the order.
- **Codes for every row, unknown finish reasons.** Done in R9. An unknown reason fails.
- **After the soft deadline; too long during synthesis.** R3 and R10 now say what happens.
- **Synthesis without `tools`.** Added to the assumptions and the live check.
- **Small points.** R4 mentions the type; R10 names the variable and what it does not count.
- **Cut the detailed message.** Done, further than suggested: no provider text at all.

## Gemini

- **Codes and token safety.** Done, as above.
- **Completion rule.** `finish_reason` decides; `[DONE]` alone does not. Stated in R9, and scenario 5 is split.
- **Quote the wordings.** Done in R10.
- **`max_tokens` source.** Stated in R6.
- **Replay format, unknown chunks, object arguments, missing index.** Stated in R7. A call without a name or id is in R9.
- **Validation order, any JSON type.** Stated in R5.
- **URL near misses.** `http://127.0.0.1.example.com` added. Credentials inside the URL are not checked: the runtime's `fetch` refuses such a URL, so it fails loudly.
- **Keep synthetic ids (cheap).** Codex asked to cut them. Cut: no supported request reaches them, and a loud error is better than a made-up id in an evaluation.
- **Per-request effort could be cut.** Kept, as the issue prefers.
