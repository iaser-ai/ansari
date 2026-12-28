# Plan: an evaluation endpoint for Mistral 5 Flash

**Specification**: [codev/specs/605-apps-api-an-evaluation-endpoin.md](../specs/605-apps-api-an-evaluation-endpoin.md)

## Executive Summary

The spec's approach 1: a Mistral client beside Inkling's with the same interface (`GeminiStreamEvent` out, a Gemini-format turn in `GeminiResponse`), so the facilitator loop, history and persistence stay as they are. Only helpers that know neither provider move to a shared file, unchanged.

In the facilitator, the boolean "is this request on Inkling" becomes a three-valued `backend`. Every branch that today reads "not on Inkling" and means "on Gemini" is rewritten to say so. That is what keeps a Mistral request from being rescued, and it is the riskiest edit, so it has a phase of its own.

Four phases, each one commit, in one PR opened in the Review phase. No migration, no new dependency, no change to a Dockerfile, a lock file or a CI workflow.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "mistral_config", "title": "Mistral configuration, validated and documented"},
    {"id": "mistral_client", "title": "Mistral streaming client"},
    {"id": "facilitator_backend", "title": "Facilitator runs a whole request on Mistral"},
    {"id": "endpoint", "title": "The model id on /v1/chat/completions, proven end to end"}
  ]
}
```

## Phase Breakdown

### Phase 1: Mistral configuration, validated and documented

**Dependencies**: None

#### Objective

The six variables of R11 parse, fail loudly out of range, and are declared and documented. Nothing reads them yet.

#### Files to Create / Modify

- `apps/api/lib/config.ts`: six entries in `envSchema`; `config.mistral` returning `{ apiKey, baseUrl, model, maxTokens, timeoutMs, reasoningEffort }`; exported `MISTRAL_REASONING_EFFORTS = ['low', 'high', 'max']` and its type, which the route and the client also use. `PRIMARY_BACKEND` keeps its two values.
- `turbo.json`: the six names in `globalEnv`.
- `apps/api/.env.example`: a Mistral block, every line commented out (an uncommented placeholder key would read as configured).
- `docs/self-hosting.md`: a Mistral table. Two existing defects in the same tables are fixed in place and named in the PR: the duplicate `TINKER_API_KEY` row, and the `GEMINI_MODEL` default, which the code sets to `gemini-3.6-flash`.
- `apps/api/tests/mistral-config.test.ts` (new).

#### Implementation notes

- The URL rule parses the value and compares `hostname`: `https:` with any host, or `http:` with `localhost` or a dotted-quad `127.x.x.x`. Inkling's prefix pattern accepts `http://localhost.example.com`; it is not copied, and Inkling's rule is not changed. An unparseable value must give a validation issue and not a thrown `TypeError`, so the check uses `URL.canParse`, as `isWebOrigin` does.
- The API key is `min(1)` when set, as `INKLING_API_KEY` is.

#### Deliverables

- [ ] Schema, getter, constants
- [ ] The three places of R11
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] S12, in `tests/mistral-config.test.ts`.
- [ ] Existing `config.test.ts`, `inkling-env-config.test.ts` and `self-hosting-docs.test.ts` pass unedited.
- [ ] Typecheck, lint, build and tests pass.

#### Test Plan

`tests/mistral-config.test.ts`, with the real config module, a controlled `process.env` and `resetEnvCache()`:

- every default; every override;
- each bound on both sides (8191, 8192, 256000, 256001; 29999, 30000, 600000, 600001; a fraction; a word); efforts `medium` and an empty string refused; empty key and empty model refused;
- URLs accepted: https, `http://localhost:8000/...`, `http://127.0.0.1/...`, `http://127.8.9.10/...`. Refused: `http://example.com`, `http://localhost.example.com`, `http://127.0.0.1.example.com`, `ftp://localhost`, `not a url`;
- `PRIMARY_BACKEND=mistral` refused;
- each of the six names is in the uncommented part of `turbo.json`'s `globalEnv`, in `.env.example` and in a table row of `docs/self-hosting.md`. The reader is first proven on a name that is only in a comment. All three files are already in this suite's turbo `inputs`, so a cached pass cannot hide an edit.

### Phase 2: Mistral streaming client

**Dependencies**: Phase 1

#### Objective

`streamMistral` makes one call to Mistral and yields the event vocabulary the facilitator reads. R6 to R10 hold at the level of one call.

#### Files to Create / Modify

- `apps/api/lib/ai/openai-wire.ts` (new): `ssePayload`, `sseData`, `toJsonSchema` and `toOpenAiTools`, moved without edits from the Inkling client.
- `apps/api/lib/ai/inkling-client.ts`: imports them. No other line changes.
- `apps/api/lib/ai/mistral-client.ts` (new): `streamMistral(message, options)`, `isMistralConfigured()`, `MistralError`.
- `apps/api/tests/helpers/mistral.ts` (new): stream builders and the table of failures (R9: what the stand-in sends, the `code` expected). Phases 2, 3 and 4 run the same table.
- `apps/api/tests/mistral-client.test.ts` (new).

#### Implementation notes

**Request.** Exactly the fields of R6. `redirect: 'manual'`, so a redirect is a failed status and not a second attempt.

**Errors.** `MistralError` has a fixed message and a string `code`. `lib/report` logs only an error's name and `code`, and only a code of at most 64 characters from a safe set, which every code here meets. Mistral's own code is read from `code` or `error.code`, as a string or a number, and kept only as one to six digits. An error body is read for that code and for the too-long wording, then dropped; no `cause` is attached. An error frame is one with an `error` value or with `object: "error"`. A frame that is valid JSON but has no `choices` list is malformed.

**Which failure wins.**

- Before the response headers: our timer gives `mistral_timeout`; anything else is rethrown as the runtime raised it.
- After a success status, before a `finish_reason`: our timer gives `mistral_timeout`; a broken or ended body gives `mistral_stream_cut`.
- After a `finish_reason`: the answer is complete, and a broken body or the timer no longer fails it. An error frame still does.
- On a failed status, the status decides, even if its body cannot be read.
- On leaving the generator, for any reason, the timer is cleared and the request aborted, so a consumer that stops early holds no connection.

**Content.** `delta.content` may be null, a string or a list. In a list, `text` is yielded, the text inside `thinking` is accumulated, and any other type is skipped. A `thinking` value that is not a list is malformed.

**Tool calls.** Pieces are joined by id, or, without an id, to the latest call at their index (0 if absent). An id that is empty or the string `null` counts as absent. `arguments` as an object is taken whole; as strings, the pieces are joined and parsed once the stream ends. Calls are yielded after the stream ends, as Inkling's are.

**Replay.** For a turn that called tools, the reasoning, its signature and the call ids go into a module-level `WeakMap` keyed by the turn's `rawPayload` object. The facilitator pushes that same object into its history (`agent.ts`, `geminiHistory.push(response.rawPayload)`) and nothing copies it, so the next call finds it by identity; the entry goes when the request does. The Gemini-format turn itself holds only text and calls. Each tool result takes the next id of the turn before it. A call or result with no held id throws `mistral_history_unmatched`.

**Model id.** The response's `model` is used only if it has the form of a model id (letters, digits and `. _ : / -`, at most 100), because an existing log line of the facilitator prints it. Otherwise the configured id is used.

**Finish reasons.** `stop` and `tool_calls` become `STOP`, `length` and `model_length` become `MAX_TOKENS`: the words the facilitator's existing empty-answer code reads.

#### Deliverables

- [ ] Shared helpers moved
- [ ] The client
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] `inkling-client.test.ts` and `inkling-env-config.test.ts` pass unedited, and the diff of `inkling-client.ts` is removals and one import.
- [ ] At the level of one call: S2, S6, S7, and every row of R9 (S10).
- [ ] Typecheck, lint, build and tests pass.

#### Test Plan

`tests/mistral-client.test.ts`, with `fetch` stubbed and `config` mocked:

- the exact body with and without tools (compared whole, so an extra field fails), headers, URL; effort from the option and from the default;
- reasoning alone, then a list holding both, then strings; an unknown chunk type; an extra `p` field; a marker planted in reasoning is in no yielded event and nowhere in the final response object;
- two whole calls with and without an index; one call in fragments, with the id on the first only and on each; arguments as an object;
- replay: the second request's messages compared whole, for a turn with reasoning, text and two calls, for one without reasoning, for a signature, and for one with neither text nor reasoning (content is an empty string);
- history from a caller: plain text turns; a tool call or result with no held id throws;
- the failure table; also a body that breaks before and after the `finish_reason`, a `finish_reason` without `[DONE]`, a last line without a newline, a redirect, a refused connection keeping its own code;
- both too-long wordings; near misses (another 400, the same words with status 500) are not "too long";
- no planted input echo in any error's message, code, `cause` or JSON;
- one `fetch` per call in every failure; the request is aborted when the consumer stops early.

### Phase 3: Facilitator runs a whole request on Mistral

**Dependencies**: Phase 2

#### Objective

`runFacilitator(history, undefined, { provider: 'mistral', reasoningEffort })` runs every call on Mistral, and no other request can reach it.

#### Files to Create / Modify

- `apps/api/lib/facilitator/agent.ts`
- `apps/api/db/schema/messages.ts`: `ModelProvider` gains `'mistral'`. Type and comment only. `tool_call_orphans` uses the same type.
- `apps/api/tests/facilitator-mistral.test.ts` (new)
- `apps/api/tests/facilitator-prompt-too-large.test.ts`: added cases only.

No route or type outside `apps/api` reads `ModelProvider` (searched). The one consumer that branches on it, `/v2/chat/complete`, tests for `inkling` and never gets a Mistral turn.

#### Implementation notes

`let backend: 'gemini' | 'inkling' | 'mistral'` replaces `useInklingRung`. Every reader, one by one:

| Place in `agent.ts` | Becomes |
|---|---|
| Opening the stream, main loop and synthesis | one helper that switches on `backend`; the Gemini and Inkling branches pass the options they pass today |
| `currentProvenance` | Mistral: the response's model id, else the configured one |
| `answeringGeminiModel` set after a response, both places | set for Gemini and Mistral, renamed `answeringModel`; Inkling still names its configured model |
| `logEscalatedAnswer` | only when `backend === 'inkling'` and the request did not start there |
| Empty final: model named in the log | by `backend` |
| Empty final: Inkling available | also requires that the request is not on Mistral; checked first, so `isInklingConfigured()` and its one-time warning are not reached. Mistral then gets one retry |
| Empty final: switch to Inkling | requires `backend === 'gemini'` |
| Rescue after an error | requires `backend === 'gemini'` |

- `config.mistral` is read only when `backend` is `mistral`: many suites mock `config` without it.
- `model` (a pinned Gemini model) with any provider but Gemini throws, as it does for Inkling. `reasoningEffort` with any other provider throws.
- `userFacingModelError` also recognises a `MistralError` whose code is `mistral_prompt_too_long`. The two text patterns stay as they are.

#### Deliverables

- [ ] The `backend` change and the two options
- [ ] The provider type
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] At the level of the facilitator: S3, S4, S8, S10, S11.
- [ ] All existing facilitator, provenance and `primary-backend` suites pass without a changed assertion (S13).
- [ ] The guards are proven to bite: with the rescue's condition set back to "not on Inkling", and separately the empty-final one, a named test fails. Both are restored, and the result is recorded in the thread.
- [ ] Typecheck (also of `apps/eval`, which compiles this file), lint, build and tests pass.

#### Test Plan

`tests/facilitator-mistral.test.ts`: real loop, real clients for Mistral and Inkling, real tools, a `fetch` stub that dispatches by URL, and a counted stand-in for `streamGemini` (the pattern of `tests/primary-backend.test.ts`). Inkling and Gemini are both configured throughout.

- a tool round with two parallel calls, then an answer: both tools run, the second request carries reasoning, text, ids, results and then the continuation instruction, in that order;
- an empty final then an answer: two Mistral calls. Two empty finals: an error after exactly two. Nothing to Gemini or Inkling;
- every row of the failure table before the soft deadline: one Mistral call, an `error` event carrying that code, no other provider called. The timeout row uses a small configured timeout;
- a 429 and a cut stream after the soft deadline: exactly one more call, to Mistral, without `tools`, and its answer is the result. The clock is faked and moved by the stand-in, as in `facilitator-budget.test.ts`, so the test does not depend on machine load;
- the budget reached while tools run: the synthesis pass replays the held turn and its ids;
- a synthesis pass that fails, and one refused as too long: that pass's own sentence;
- provenance: from the response, from the configuration when absent, on `error` events;
- the other direction: a Gemini request that fails, that ends empty twice, and an Inkling request that fails, each with Mistral configured, with Inkling configured and not: no request to Mistral;
- a marker in reasoning is in no event and in no `rawPayload` or tool record;
- the option combinations that throw.

`tests/facilitator-prompt-too-large.test.ts`: the Mistral code gives the plain sentence; another Mistral code gives the default.

### Phase 4: The model id on /v1/chat/completions, proven end to end

**Dependencies**: Phase 3

#### Objective

A caller can use `ansari-facilitator-mistral`, and the whole path is tested through the real route.

#### Files to Create / Modify

- `apps/api/src/app/api/v1/chat/completions/route.ts`: the third id; `reasoning_effort` in the schema as an optional unknown value; the check, the 503, the listing, the header comment.
- `apps/api/lib/report/failure-texts.ts`: `mistralNotConfigured`, naming the model id and `MISTRAL_API_KEY`.
- `apps/api/tests/failure-answers/answers.ts`, `no-error-text.test.ts`, `service-key.pins.test.ts`: the new answer, `completions-503-mistral`, and its wording. These lists must name every wording, so they grow; no existing entry changes.
- `apps/api/tests/openai-compat.test.ts`: added cases only.
- `apps/api/tests/mistral-endpoint.test.ts` (new).
- `docs/self-hosting.md`: in the endpoint's section, the three ids, `reasoning_effort`, and the two model-related `503` codes.
- `apps/api/README.md`: the endpoint's row names the model ids.

#### Implementation notes

- Order in the handler: key, JSON, schema, `stream`, model id, `reasoning_effort` (Mistral id only), configured or not, then everything as today. So a bad effort is 400 on a server without a key too.
- `null` is read as absent. For the other two ids the value is never looked at.
- The call stays an object literal at the call site, `{ provider, reasoningEffort }`, because `tests/source-scan/facilitator-model-pin.test.ts` refuses a spread, a variable or a `model` key there.
- `config.mistral` is read only for the Mistral id.

#### Deliverables

- [ ] Route, wording, listing
- [ ] Documentation of the endpoint
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] S1 to S13, each by the test named in the table below.
- [ ] Typecheck, lint, build and tests pass.

#### Test Plan

`tests/openai-compat.test.ts` (facilitator mocked): the id reaches the facilitator as `provider: 'mistral'`; each effort, `null` and absent; bad efforts of every JSON type are 400 `invalid_body`, with and without a key configured; any value is ignored for the other ids; 503 with nothing stored and no model call; Inkling's 503 as before; the unknown-id message and the listing hold the three ids in order.

`tests/mistral-endpoint.test.ts`: the real route, facilitator, tools, Mistral and Inkling clients, config and reporting module, with pglite for the database. Stand-ins: `fetch` by URL (Mistral, Inkling, the search provider, the key check at apps/auth), `streamGemini` counted, Sentry and `console` captured.

- a search and an answer: the response compared whole, the stored thread and messages, `model_provider`, `model_id`, usage;
- every row of the failure table: 500 `facilitator_failed`, one Mistral call, no other provider, the code in the log and in the Sentry event, no assistant row;
- planted markers, one in reasoning and one in an echoed input (in a message, and in a `code`), are in no response, row, log line or Sentry call. The search is first shown to find a marker planted in each of the four;
- both too-long wordings; the thread history limit still answers 400 first;
- letter-answer mode with `max_tokens: 16`: the request to Mistral carries the configured cap;
- a default-id request that fails on Gemini, with Mistral configured and Inkling not: no request to Mistral.

## Where each success criterion is tested

| Criterion | Decisive test |
|---|---|
| S1 | `mistral-endpoint.test.ts` |
| S2 | `mistral-client.test.ts`, `mistral-endpoint.test.ts` |
| S3, S4 | `facilitator-mistral.test.ts`, `mistral-endpoint.test.ts` |
| S5 | `openai-compat.test.ts`, `failure-answers/service-key.pins.test.ts` |
| S6 | `mistral-client.test.ts`, `facilitator-mistral.test.ts`, `mistral-endpoint.test.ts` |
| S7 | `mistral-client.test.ts`, `facilitator-mistral.test.ts` |
| S8 | `mistral-endpoint.test.ts` (the row in pglite) |
| S9 | `openai-compat.test.ts`, `mistral-client.test.ts` |
| S10 | `mistral-client.test.ts`, `facilitator-mistral.test.ts`, `mistral-endpoint.test.ts` |
| S11 | `facilitator-mistral.test.ts`, `mistral-endpoint.test.ts` |
| S12 | `mistral-config.test.ts` |
| S13 | the existing suites; the diff of `tests/` is checked for changed assertions |
| S14 | the review document |

## After the phases

- **Review**: the exact live check for staging (R7's message order first, then the other unconfirmed points of the spec's Assumptions), and the plain statement that no live call was made.
- **Verify, before the merge**: the PR's head running as a real Next.js server against two local stand-ins, one for Mistral's endpoint (the loopback exemption allows http) and one for the key check at apps/auth. This also shows that the production bundle reads the stream as the tests do. The stand-ins are scratch files and are not committed.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A "not Inkling" test in the facilitator is missed and Gemini-only behaviour applies to Mistral | Low | A Mistral request answered by another model | The table in Phase 3 lists every reader; isolation tests with everything configured; the guards are shown to bite |
| Gemini or Inkling requests change | Low | Production answers | Their branches pass the same options; existing suites are not edited |
| The held reasoning is lost because something copies the turn | Low | Every search request fails | It fails with its own code, and the replay is asserted through the real loop, the synthesis pass included |
| Mistral behaves differently live | Medium | Requests for this id fail | Fixed codes in the log; the live check |
| Tests that depend on time fail on a loaded machine | Medium | Flaky suite | Faked clocks; no assertion on real elapsed time |

## Documentation Updates

- Phase 1: `docs/self-hosting.md` (variables), `.env.example`.
- Phase 4: `docs/self-hosting.md` (endpoint), `apps/api/README.md`, the route's header comment.
- Review phase: `codev/resources/arch.md`, a paragraph on the Mistral backend in the facilitator section; `codev/resources/lessons-learned.md` as the work shows. The always-on files change only if a fact there becomes wrong.
