# Specification: an evaluation endpoint for Mistral 5 Flash (a third model id on /v1/chat/completions)

Issue: #605. Precedents: #74 (forced Inkling mode), #90 and #95 (Inkling's configuration), #399 (in-stream errors), #402 (the model that answered), #393 (pinned Gemini model).

## Problem Statement

Mistral 5 Flash cannot be evaluated as Ansari's answering model. A comparison with Gemini means something only if both answer through the same pipeline: the same system prompt, search tools, tool limits, time budget and citations. Today that pipeline runs on Gemini or Inkling only. Calling Mistral directly would measure the bare model, not Ansari on that model.

Affected: whoever runs the evaluation, through an API client's key on `/v1/chat/completions`. No user of the web app, the phone apps, WhatsApp or MCP is affected, and none may be.

## Current State

- `POST /v1/chat/completions` serves two model ids. `ansari-facilitator` (also used when `model` is omitted) runs on the server's primary backend. `ansari-facilitator-inkling` runs every call of the request on Inkling, with no other provider able to answer it. Any other id gets 400 `model_not_found`.
- Inkling not configured: 503, code `inkling_not_configured`, fixed wording.
- The facilitator takes a `provider` option of `gemini` or `inkling`. Whichever client serves a call, it yields the same events and returns the model turn in Gemini's format, so history has one format.
- A Gemini request can leave Gemini for Inkling twice over: the second retry after an empty final answer, and one rescue after a terminal error. A forced Inkling request has neither.
- The stored assistant row names its provider and model in `model_provider` and `model_id`, both free-text columns.
- The route ignores `reasoning_effort`, along with every other field it does not know. `temperature`, `top_p` and `seed` are accepted and have no effect.
- A failure is logged and sent to Sentry as the error's type name, its `code` and its call sites, never its message. A provider failure whose error has no `code` cannot be told from any other.

## Desired State

A caller holding an `api` key posts the same request as today with `"model": "ansari-facilitator-mistral"` and gets an answer that Mistral 5 Flash wrote through the whole Ansari pipeline, in the same response shape. If Mistral cannot answer, the request fails.

### R1. Routing

| `model` in the request | Served by |
|---|---|
| omitted, `ansari-facilitator` | as today |
| `ansari-facilitator-inkling` | as today |
| `ansari-facilitator-mistral` | Mistral, for every model call of the request |
| anything else | 400 `model_not_found`; the message lists the three ids |

Authentication, rate limits, message caps, letter-answer mode, the thread history limit, thread logging and the refusal of `stream: true` are the same for all three. The response's `model` is the id the caller sent. `GET /v1/chat/completions` lists the three ids, the new one last.

### R2. Not configured

A request for the Mistral id on a server without `MISTRAL_API_KEY` gets 503, `type: server_error`, `code: mistral_not_configured`, with a fixed wording of its own that names the model id. It is answered at the point where Inkling's 503 is: after validation, before anything is stored or any model is called. The wording and code of Inkling's answer do not change.

### R3. Only Mistral answers

For a request that names the Mistral id:

- Every call (tool rounds, the retry, the synthesis pass) goes to Mistral.
- An empty final answer is retried once, on Mistral. This is what a request pinned to one Gemini model gets. The second rung, Inkling, does not exist for it, whether or not Inkling is configured.
- A terminal error is not rescued by any provider. The request ends in the route's existing 500, `code: facilitator_failed`.
- One HTTP attempt is made per call, whatever it fails with; repeating a request is the harness's decision.
- A call that fails before the time budget's soft deadline (95 seconds by default) fails the request. A call that fails at or after it, for any reason, leads to the one closing synthesis pass, as it does today for every model. That pass is also a call to Mistral, so an answer that comes of it is still Mistral's. This is kept as it is so that the three ids differ in the model alone, but for one message: in that pass Mistral gets the closing instruction twice, in the system prompt as the others do and again as the last user message. Without it Mistral called tools although none were offered (4 of 4 live calls), and the request failed; with it, it answered (3 of 3). If it calls a tool all the same, the request fails, even with text beside the call.

And in the other direction: Mistral serves no request that does not name its id. `PRIMARY_BACKEND` does not accept `mistral`. Neither the ladder nor the rescue can select it. No other route offers it.

What enforces both: the provider is fixed when the request starts, and the only code that changes it afterwards requires that the request is at that moment being served by Gemini (not merely that it is not being served by Inkling).

### R4. Provenance

`model_provider` is `mistral`. `model_id` is the `model` value Mistral's own response carries, or the configured id if the response has none. No migration is needed: the columns are free text, and only the code's type for the provider gains a value. A failed request stores no assistant row, as today.

### R5. Reasoning effort

Mistral 5 Flash takes `reasoning_effort` of `low`, `high` or `max`, and its reasoning cannot be turned off.

- The caller may send `reasoning_effort` with one of these values. Any other value of any JSON type, for the Mistral id, is 400 `invalid_body`, also on a server where Mistral is not configured, with a message naming the field and the three values. `null` counts as absent.
- Absent: `MISTRAL_REASONING_EFFORT` applies, default `high`.
- The effort is always sent to Mistral explicitly, because Mistral's sources disagree about what applies when it is omitted.
- For the other two ids the field stays ignored, whatever it holds, as today.
- The value used is not stored or returned. The harness knows what it sent.

### R6. The request sent to Mistral

- `POST` to `MISTRAL_BASE_URL` with a bearer token: `model`, `messages`, `max_tokens`, `reasoning_effort`, `stream: true`, and `tools` where the pipeline offers tools. Nothing else. Mistral's schema forbids unknown fields, and `stream_options`, which Inkling is sent, is not in it.
- `max_tokens` is always `MISTRAL_MAX_TOKENS`. The caller's `max_tokens` keeps its one present use, a hint for letter-answer mode, and is never forwarded: reasoning counts against the cap, so a caller's 16 would leave no answer.
- No `temperature` and no `top_p`. This model refuses any value but 1.0. So answers are sampled at 1.0 and, unlike Inkling's at 0, vary from run to run; an evaluation should repeat each question. The caller's `temperature`, `top_p` and `seed` have no effect, as for the other ids.

### R7. Tools and history

- History stays in the one Gemini format. Tool declarations, tool calls and tool results are converted on the way out, and the model turn on the way back.
- Parallel calls are supported: each result goes back as its own `tool` message, carrying the `tool_call_id` of its call and the tool's name.
- Within one request, a turn that called tools is sent back to Mistral as it came: its reasoning, its text and its calls under Mistral's own ids. Mistral's documentation says that stripping the reasoning "significantly degrades output quality", which would make the evaluation unfair to the model.
- What is sent back is one assistant message: a list with one `thinking` chunk holding the turn's whole reasoning (with its signature if Mistral gave one) and one `text` chunk holding its whole text, each only if there was any; an empty string if there was neither. Chunks of an unknown type are neither shown nor sent back.
- Mistral's `arguments` may be a JSON string or an object; both are accepted. A streamed piece of a call belongs to the call whose id it carries, or, without an id, to the latest call at its index, so two calls that arrive without an index are not merged.
- This reasoning is held apart from the Gemini-format turn, in memory, for the life of the request. It is sent to Mistral only. Between requests nothing is held: the endpoint is stateless and a caller's history is text.
- A tool call or result in history for which no Mistral id is held is an error, not something to repair: this endpoint's incoming history is text only, so no supported request can produce one.
- After each tool round the pipeline sends its fixed continuation instruction as a user message, as for the other models. Mistral's published validator accepts a user message after tool results; its documentation does not say. If the live check shows a refusal, the fallback is to append that instruction to the system prompt for Mistral, the way the synthesis pass already adds its own instruction. It is not built ahead of that evidence.
- The answer is put together by the route as for the other ids: all visible text the request streamed, which can include a sentence written before a tool call. That is what the other ids return, so the comparison is of like with like. One difference, added in the PR review: text of a Mistral call that then fails is not part of the answer. Without that, a call cut off at the soft deadline would leave its fragment in front of the closing pass's answer. The other two ids have that defect today and are not changed here.

### R8. Reasoning never leaves

Reasoning arrives in `delta.content` as a list of chunks: `thinking` chunks, then one list that can hold both the last `thinking` chunk and the first `text` chunk, then plain strings. Only text is passed on. Reasoning is in no `text` event, no `text` or `raw_payload` value, no response, no log line and no Sentry event. A content chunk of a type the client does not know is not shown; it is dropped as reasoning is.

### R9. Failures

Each of these is an error of the call, never a short answer. What an error of a call leads to is in R3. Each error has a fixed `code`, so that the log and Sentry can tell them apart:

| Event | `code` |
|---|---|
| Any HTTP status but success | `mistral_http_<status>`, then `_<Mistral's code>` where the body gives one |
| An error frame inside the stream | `mistral_stream_error`, then `_<Mistral's code>` where the frame gives one |
| `finish_reason: error` | `mistral_finish_error` |
| A `finish_reason` other than `stop`, `tool_calls`, `length`, `model_length` or `error` | `mistral_finish_unknown` |
| The stream ends with no `finish_reason` (cut connection), even if `[DONE]` was sent | `mistral_stream_cut` |
| A malformed stream chunk; a tool call without a name or id, or with arguments that are not a JSON object; a `finish_reason` of `tool_calls` without a call | `mistral_malformed` |
| No complete answer within the call's timeout | `mistral_timeout` |
| A prompt refused as too long (R10) | `mistral_prompt_too_long` |

Mistral's code is used only if it is one to six digits, the form of every code Mistral documents; anything else is left out. No text from Mistral goes into an error, not even into its message: a validation answer can echo the input. The client reads that text for one purpose, to recognise a prompt that is too long, and then drops it. The caller is given fixed wording, as for every failure.

A stream with a `finish_reason` is complete whether or not `[DONE]` follows, and a last line without a newline is read like any other. After it the client reads on for at most three seconds, enough for the usage: a connection that stalls there must not use up the time in which the turn's tools could run.

A connection that fails before any answer keeps the runtime's own error, whose code (`ECONNREFUSED` and the like) already reaches the log.

`finish_reason` of `length` or `model_length` is treated as the output cap is today: with no visible text the request fails; with some, the text is the answer. That is about a turn that calls no tools. A tool call that arrived whole before the cap is run and the request goes on, as for the other ids; one that the cap cut off has arguments that cannot be read, and is `mistral_malformed`.

### R10. A request that is too long

- The pipeline's own limit comes first: from `THREAD_HISTORY_BLOCK_TOKENS` estimated tokens (200,000 by default) in the incoming messages the route answers 400 `context_length_exceeded` before any model is called. Mistral 5 Flash's window is 1M tokens, so this limit is reached first in practice. Tool results added later are not counted by it, today or here.
- If Mistral does refuse a prompt as too long (HTTP 400 with a message containing "maximum context length"; the two known forms are `Prompt <N> > <M> maximum context length` and `Prompt contains <N> tokens and 0 draft tokens, too large for model with <M> maximum context length`), the request fails with 500 `facilitator_failed` and the existing plain sentence that the conversation is too long. This recognition applies to Mistral's errors only. A refusal during the synthesis pass gets that pass's own sentence, that the answer is taking too long, as for the other models.

### R11. Configuration

| Variable | Default | Checked at parse |
|---|---|---|
| `MISTRAL_API_KEY` | unset: not configured | not empty when set |
| `MISTRAL_MODEL` | `mistral-5-flash` | not empty |
| `MISTRAL_BASE_URL` | `https://api.mistral.ai/v1/chat/completions` | https; http only when the host is `localhost` or in 127.0.0.0/8 |
| `MISTRAL_MAX_TOKENS` | 32768 | integer, 8192 to 256000 |
| `MISTRAL_TIMEOUT_MS` | 180000 | integer, 30000 to 600000 |
| `MISTRAL_REASONING_EFFORT` | `high` | `low`, `high` or `max` |

An out-of-range value fails validation; nothing is clamped. The timeout caps a call and never extends it past what is left of the request's time budget (120 seconds by default). Each variable is in `turbo.json` `globalEnv`, `apps/api/.env.example` and `docs/self-hosting.md`.

## Success Criteria

- [ ] S1. A request for the Mistral id runs a full tool round and a final answer against a stand-in Mistral server, with the real pipeline, and returns the unchanged response shape with `model: ansari-facilitator-mistral`.
- [ ] S2. The request bodies seen by the stand-in hold exactly the fields of R6.
- [ ] S3. With Gemini and Inkling both configured, no failure of a Mistral request (HTTP error, in-stream error, empty finals, timeout) causes a call to either.
- [ ] S4. With Mistral configured, no request for the other two ids causes a call to Mistral, including when Gemini fails and Inkling is not configured.
- [ ] S5. No key: 503 `mistral_not_configured`, nothing stored, no model called. Inkling's 503 is unchanged.
- [ ] S6. Reasoning text planted in the stream appears in no event, no persisted value, no response and no log line, and does appear in the next request to Mistral of the same request.
- [ ] S7. Parallel tool calls, whole or in fragments, are dispatched, and each result carries its own call's id.
- [ ] S8. The stored row has `model_provider: mistral` and the model id from Mistral's response.
- [ ] S9. `reasoning_effort`: each allowed value reaches Mistral, a bad one is 400 for the Mistral id, and any value is ignored for the other two.
- [ ] S10. Each row of R9 fails the request when it happens before the soft deadline, after exactly one call, with the `code` given there. After the soft deadline it leads to one synthesis call, to Mistral. Input echoed by Mistral, in a message or in a `code`, reaches no log line and no Sentry event.
- [ ] S11. Both too-long wordings give the plain sentence.
- [ ] S12. Every variable's default, bounds and URL rule are tested, and each is in the three places of R11.
- [ ] S13. Every existing Inkling and routing test passes without a change to what it asserts, except where one lists the served ids or the failure wordings.
- [ ] S14. The review holds the exact live check for staging and says plainly that no live call was made.

## Constraints

- The issue has no "Baked Decisions" section. Its Shape, Configuration and Out of scope sections are followed as requirements.
- Inkling's behaviour and variables do not change. The mobile contract is frozen. No response shape changes beyond the new id.
- No live call to Mistral, no key, no Railway variable and no production log is available to the builder.
- Failure answers use fixed wordings and go through the reporting module; no user content in logs or Sentry.
- Tests run one command at a time with two workers; heavy work waits while the one-minute load is above 48 or less than 15 GB of memory is available (the architect's limit of 2026-12-28, in place of the issue's 30).

## Assumptions

- The model is in public preview (released 2026-12-17). Its id, limits and accepted parameters can change. The id, URL, cap and effort can be changed by variable; the set of effort values cannot.
- Not stated in Mistral's API documentation, taken from Mistral's own published code or model card, the refusal of `temperature` and `top_p`; the values `low`, `high` and `max` for this model; and that a user message may follow tool results (R7). Two live probes on 2026-12-28 confirmed all of it but `top_p`, which was not tried.
- Not documented at all: whether tool calls stream whole or in fragments (both are handled) and which too-long wording this model uses (both are recognised). The probes settled two more: usage reports reasoning tokens, and a request may hold earlier tool calls while declaring no tools.
- Usage: Mistral counts reasoning inside `completion_tokens` and, though undocumented, reports it apart as `reasoning_tokens`. Both are passed on as sent, as for Inkling. Gemini's `completion_tokens` leaves reasoning out, so only `total_tokens` compares across the ids.

## Solution Approaches

### Approach 1: a sibling client, sharing only neutral helpers (recommended)

A Mistral client beside Inkling's, with the same interface. The parts that know nothing of either provider (reading server-sent events, converting tool declarations) move, unchanged, to a place both use.

- For: the two APIs differ in most of what a client does: the content format, required tool ids, replay of reasoning, forbidden fields, error bodies, the proof that a stream is complete. Inkling serves production rescues, and its request building and error handling are left alone.
- Against: two message converters.
- Risk: low.

### Approach 2: one OpenAI-compatible client with a profile per provider

- For: one converter.
- Against: a flag for each difference above, inside the client that production falls back to. The issue requires that Inkling not change.
- Risk: medium.

### Approach 3: Inkling's client pointed at Mistral by `INKLING_BASE_URL`

- For: no code.
- Against: does not work. It sends `temperature: 0` and `stream_options`, reads content only as a string, and would record answers as Inkling's.

### Reasoning effort: per request or environment only

Per request with an environment default is chosen, as the issue prefers. It costs one optional field, and lets one deployment compare the three settings.

## Open Questions

**Critical**: none.

**Important**, each decided here:
- *Default effort.* `high`, the default Mistral's model card gives. `max` may not finish in the 120-second budget; the request then goes to the synthesis pass or fails. An evaluator who wants `max` can raise the existing `FACILITATOR_REQUEST_BUDGET_MS` on staging.
- *Retry on 429.* None, so that a rate-limited run is visible.

**Nice-to-know**:
- Mistral's prompt cache key could lower cost. It is not sent: it does not change answers.

## Test Scenarios

All against a stand-in for Mistral's endpoint.

1. Tool round then answer, through the route, real facilitator, real tools and real client.
2. Reasoning alone, reasoning and text in one list, then strings; an unknown chunk type; an extra `p` field in chunks.
3. Two parallel calls; a call in fragments; arguments as an object; malformed arguments; a call without a name.
4. The second request to Mistral replays reasoning, text and ids, then the results, in order.
5. HTTP 400, 401, 422 with echoed input, 429, 500; an error frame, with and without a code; `finish_reason: error`; an unknown `finish_reason` after visible text; a cut stream, with and without `[DONE]`; a timeout. Read as complete: a `finish_reason` without `[DONE]`; a final line without a newline.
6. Empty final once, then an answer; empty final twice, then failure.
7. The time budget running out: the synthesis pass runs on Mistral, without tools. A 429 on each side of the soft deadline.
8. Isolation in both directions (S3, S4), with every provider configured.
9. Not configured; bad and null `reasoning_effort`; the listing; an unknown id.
10. Configuration defaults, bounds and URL rule, with near misses such as `http://localhost.example.com` and `http://127.0.0.1.example.com`.

Live check, by whoever holds the key, on staging after the merge: written out in the review. Its first question is one that needs a search, because that exercises the tool-result order of R7.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Mistral's live behaviour differs from its documents and published code | Medium | Requests for this id fail | Failures are loud and carry Mistral's code; the live check covers each unconfirmed point |
| The change to the facilitator alters Gemini or Inkling requests | Low | Production answers | Existing suites stay as they are; isolation tests in both directions |
| Reasoning leaks | Low | Internal text shown or stored | It is never put in the Gemini-format turn; a planted marker is searched for in every output |
| Long reasoning exhausts the 120-second budget | Medium | Failed or thin answers at `max` | Effort per request; the budget is an existing variable; stated in the review |
| The preview model is renamed or withdrawn | Medium | Requests for this id fail | `MISTRAL_MODEL` |

## References

- Model: https://docs.mistral.ai/models/mistral-5-flash (ids `mistral-5-flash` and `mistral-5-0-flash`, 1M context, 256K output, public preview)
- Request and stream schema: https://docs.mistral.ai/openapi.yaml
- Reasoning: https://docs.mistral.ai/inference/conversations/reasoning
- Function calling: https://docs.mistral.ai/inference/conversations/function-calling
- Errors: https://docs.mistral.ai/resources/error-glossary
- Extra `p` field in stream chunks: https://docs.mistral.ai/resources/release-notes/2025-08-27-streaming-padding-parameter-security-fix
- Model card, effort values and sampling: https://huggingface.co/mistralai/NemoChonk-Flash-422B-A24B-Preview
- Mistral's own client, refusal of sampling parameters and the second too-long wording: https://github.com/mistralai/mistral-vibe
- Message order and tool-call id rules: https://github.com/mistralai/mistral-common
- `codev/resources/arch.md`: thread history limits (#400), model evaluation harness (#393)
