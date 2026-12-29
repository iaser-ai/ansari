# Review: an evaluation endpoint for Mistral 5 Flash (#605)

## Summary

`POST /v1/chat/completions` serves a third model id, `ansari-facilitator-mistral`, which runs the whole Ansari pipeline on Mistral 5 Flash. No other model ever answers such a request, and Mistral answers no other. It was built in four phases, all commits in one PR.

**What was and was not tried live.** The endpoint itself has not run against Mistral: the builder has no key. A key holder ran two probe scripts on 2026-12-28 that send Mistral the client's own request bodies. They settled most open points and found one defect, now fixed. The next section says what is known, and what is left for staging.

## What the live probes showed

Twenty calls in all: six, then fourteen.

| Question | Answer |
|---|---|
| May a user message follow tool results? | Yes. This had been the largest risk |
| Efforts `low`, `high`, `max` | All accepted |
| `temperature` | Refused at 0 (400, code 3051), so not sending it is right. `top_p` was not tried |
| Tool calls | An id on every call, two or three calls in a turn, arguments as text |
| Reasoning | `thinking` chunks in a list, no signature. Its size is reported as `reasoning_tokens` |
| An answer's text | A list with a `text` chunk, then plain strings, in one stream; sometimes only one of the two. `finish_reason` is `stop`. The tests have this mix |
| After the `finish_reason` | No further frame with content or usage |
| **The closing call**, which offers no tools | **Called tools all the same, 4 of 4.** The request would have failed at every soft deadline |

Three forms of the closing call were tried, three times each. With `tool_choice: none`, alone or with the tools declared, all six ended in text, but three of the six opened by announcing searches that could not follow, and one looks like nothing else. With the closing instruction repeated as the last user message, all three were direct answers. That form is built. Gemini's and Inkling's closing calls are unchanged.

**Not probed**, and what would happen:

- The closing call after more than one tool round, or when no tool has run yet (two user messages in a row then). A refusal is a 500.
- The model calling a tool even with the instruction repeated. The request fails with a 500, also when there is text beside the call.
- The instruction together with `tool_choice: none`. Not built; the next thing to try if the closing call still calls tools on staging.

## Live check on staging

Whoever holds an `api` service key runs this after the merge, with `MISTRAL_API_KEY` set on staging's apps/api. `$API` is staging's API origin and `$KEY` the service key.

```bash
ask() { curl -sS -w '\nHTTP %{http_code}, %{time_total}s\n' "$API/api/v1/chat/completions" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d "$1"; }
```

**1. A question that needs a search.** The probes never saw a whole request: tool rounds with real results, then an answer.

```bash
ask '{"model":"ansari-facilitator-mistral","messages":[{"role":"user","content":"What does the Quran say about patience in hardship? Search the Quran and cite the verses."}]}'
```

Expected: 200, `"model":"ansari-facilitator-mistral"`, an answer that cites verses, and nothing in it that reads like the model thinking aloud. A sentence before a search ("Let me look…") is part of the answer, as for the other ids.

If it is 500 `facilitator_failed`, find the log line `[chat-completions] facilitator error:` and read its `code`. (Its `name` is a shortened class name in a production build and says nothing.)

| `code` | Meaning | What to do |
|---|---|---|
| `mistral_http_401…`, `mistral_http_403…` | The key is refused | Check `MISTRAL_API_KEY` |
| `mistral_http_404…`, or a 400 on every question | The model id may have changed (public preview) | Check the id in Mistral's model list; set `MISTRAL_MODEL` |
| `mistral_http_429…` | Mistral's rate limit. There is no retry, on purpose | Repeat more slowly |
| `mistral_http_400…` or `mistral_http_422…` on some questions | Mistral refuses something in this history | Open an issue with the code |
| `mistral_malformed` | The stream differs from the documentation, or a tool call was cut off by the completion cap | Try a higher `MISTRAL_MAX_TOKENS` or `"reasoning_effort":"low"`; if it stays, open an issue with the code |
| `mistral_stream_cut`, `mistral_finish_unknown` | The stream differs from the documentation | Open an issue with the code |
| `mistral_timeout` | No complete answer in the time left | Try `"reasoning_effort":"low"` |
| none, name `SynthesisIncomplete` | The closing call gave no answer, or called a tool | Open an issue: `tool_choice: none` is the next thing to try |

**2. Quran and hadith in one question**, at each effort. Add `"reasoning_effort":"low"`, then `"max"`:

```bash
ask '{"model":"ansari-facilitator-mistral","messages":[{"role":"user","content":"Compare what the Quran and the hadith say about honesty in trade. Search both and cite both."}]}'
```

Expected: 200, with verses and hadith cited. `max` may use up the 120-second budget; the answer then comes from the closing call. `FACILITATOR_REQUEST_BUDGET_MS` raises the budget.

**3. The closing call.** Set `FACILITATOR_REQUEST_BUDGET_MS=30000` on staging for this one check (the model then has 5 seconds before the closing call) and ask question 2 three times. Expected: the log line `[facilitator] request-budget short-circuit` with `terminalPath: 'done'` and a `toolCallCount` above 0, and 200 with an answer, not an announcement of more searches. If no tool had been called, raise the budget by a few seconds and repeat. Remove the variable afterwards.

**4. The stored rows and the usage:**

```sql
SELECT created_at, model_provider, model_id, input_tokens, output_tokens, thinking_tokens
FROM messages WHERE role = 'assistant' AND model_provider = 'mistral'
ORDER BY created_at DESC LIMIT 10;
```

Expected: one row for each 200 above and none for a failure; `model_id` is what Mistral's response names; `thinking_tokens` above 0.

**5. The other two ids.** Ask question 1 with `"model":"ansari-facilitator"`, and with `"model":"ansari-facilitator-inkling"` where Inkling is configured, then read the rows of all three:

```sql
SELECT created_at, model_provider, model_id FROM messages
WHERE role = 'assistant' ORDER BY created_at DESC LIMIT 3;
```

Expected: `ansari-facilitator` is `gemini` with the model in `GEMINI_MODEL`, unless a fallback answered: then `model_id` is the one in `GEMINI_FALLBACK_MODEL`, or the provider is `inkling`. `ansari-facilitator-inkling` is `inkling`. Neither is ever `mistral`.

Not reachable by this check: which wording Mistral uses for a prompt that is too long (both known ones are recognised). The pipeline refuses a request at about 200,000 tokens, well below the model's 1M window.

### For the evaluation itself

- **Read `model_provider` and `model_id` of each stored row, not the response's `model`.** The response repeats the id that was asked for. A request for `ansari-facilitator` can be answered by the Gemini fallback model or, after empty answers or an error, by Inkling, and still says `ansari-facilitator`. For a model-to-model comparison report those samples apart. The Mistral and Inkling ids have no fallback: a sample is that model's or a failure. The two columns name the model of the request's last call.
- **Compare `total_tokens`, not `completion_tokens`.** Mistral counts reasoning inside `completion_tokens`, as Inkling does; for `ansari-facilitator` on Gemini `completion_tokens` leaves reasoning out. The numbers are passed on as each provider sends them. `completion_tokens_details.reasoning_tokens` holds the reasoning, where the provider reports it.
- Ask each question more than once: this model samples at a fixed temperature of 1.0.

## The real server, before the merge

Run on commit `0d4179d8`, the last one that changes code: the production build under `next start`, `NODE_ENV=production`, a real Postgres with the repository's migrations, and local stand-ins for Mistral, the key check and Usul.

| Request | Seen |
|---|---|
| A question with two parallel searches, fragments split inside Arabic letters | 200 in 0.4 s. Each result went back under its own call's id; the row says `mistral` and the response's model id |
| The same, with the connection left open and silent after the tool turn | 200 in 3.2 s; both searches ran |
| Time running out during the first search, with a stand-in that calls tools unless the last message is a user's, as Mistral did | 200; two calls to Mistral; the second had no tools and ended in the instruction |
| A refusal that echoes the input | 500 `facilitator_failed` after one call; no assistant row |
| `reasoning_effort: medium`; a misspelt id; no key; a wrong key | 400 `invalid_body`; 400 `model_not_found`; 401; 401 |
| No `MISTRAL_API_KEY` | 503 `mistral_not_configured`; no call, no row |

Planted reasoning, echoed input and both keys were in no response, no line of the server's log and no part of a dump of the database.

## Spec Compliance

- [x] S1: a tool round and an answer through the real route, in the unchanged shape (Phase 4, `mistral-endpoint.test.ts`).
- [x] S2: exactly the fields of R6, bodies compared whole (Phases 2 and 4).
- [x] S3: no failure of a Mistral request reaches Gemini or Inkling, with both configured (Phase 3, every row of the failure table; Phase 4).
- [x] S4: no request for another id reaches Mistral, with Inkling configured and not (Phases 3 and 4).
- [x] S5: 503 `mistral_not_configured`, nothing stored, no model called; Inkling's 503 unchanged (Phase 4).
- [x] S6: planted reasoning is in no event, row, response or log line, and is in the next request to Mistral (Phases 2 to 4).
- [x] S7: parallel calls, whole and in fragments, each result under its own call's id (Phases 2 to 4).
- [x] S8: `model_provider` and the model id of Mistral's response in the stored row, read from pglite (Phase 4).
- [x] S9: `reasoning_effort` (Phase 4; Phase 2 for what is sent).
- [x] S10: each failure has its `code`, after one call before the soft deadline, and leads to one closing call to Mistral after it. Echoed input reaches no log line and no Sentry event (Phases 2 to 4).
- [x] S11: both too-long wordings give the plain sentence (Phases 3 and 4).
- [x] S12: defaults, bounds, URL rule, and the three places each variable is declared (Phase 1).
- [x] S13: no line was removed or changed in any existing test file; five gained lines, two of them lists of answers and wordings.
- [x] S14: the live check above, and a plain statement of what was and was not tried live.

The whole diff was read again against the spec in this phase. The PR reviews and the live probes then found three defects in it, now fixed (below). Security: the key goes only to an https URL or to this machine, redirects are not followed, and no text from Mistral reaches a log, Sentry or a caller other than as the answer.

## Deviations from Plan

- **Phase 1**: none.
- **Phase 2**: changed after the PR review. The client yields a call's text once, when the answer is proven complete, and not piece by piece; and it waits at most three seconds for what may follow the `finish_reason`.
- **Phase 3**: the facilitator reads `config.primaryBackend` as `inkling` or else `gemini`, and does not pass it through, because many suites mock `config` without it. As a side effect `mistral` could not be selected there even if validation let it in. After the live probe, Mistral's closing call ends in the closing instruction, and fails if it calls a tool.
- **Phase 4**: one more sentence of `docs/self-hosting.md` was reworded, so that its table of refusals reads as the service key's only. It had claimed to cover the whole endpoint.

## Consultation Feedback

One round each for the spec and the plan, as the protocol sets, and the PR's rounds. Phases had no consultation of their own. No `CONSULT_ERROR`. The full answers are in `codev/projects/605-apps-api-an-evaluation-endpoin/605-specify-iter1-rebuttals.md` and `605-plan-iter1-rebuttals.md`.

### Specify Phase (Round 1)

#### Gemini (REQUEST_CHANGES)
- **Concern**: error codes beyond HTTP statuses, and whether a provider's code is safe to log → **Addressed**: a fixed code for every failure; Mistral's own only as one to six digits.
- **Concern**: when a stream counts as complete → **Addressed**: `finish_reason` decides, `[DONE]` does not.
- **Concern**: too-long wordings, source of `max_tokens`, replay format, validation order, URL near misses → **Addressed**: each stated in the spec.
- **Concern**: credentials inside the base URL → **Rebutted**: the runtime's `fetch` refuses such a URL, so it fails loudly.
- **Concern**: keep made-up tool-call ids; perhaps cut the per-request effort → **Rebutted**: no supported request needs made-up ids, and Codex asked to drop them; the issue prefers a per-request effort.

#### Codex (REQUEST_CHANGES)
- **Concern**: a late error leads to the synthesis pass → **Addressed** in the text; the behaviour is kept, because it is the same for every model and that pass is also Mistral's.
- **Concern**: which text is the answer → **Addressed**: stated; as for the other ids.
- **Concern**: provider error fields can carry the input → **Addressed**: none of Mistral's text enters an error.
- **Concern**: drop made-up ids → **Addressed**.

#### Claude (COMMENT)
- **Concern**: a user message after tool results may be refused → **Addressed**: a fallback is stated and is the first live check. It is not built ahead of evidence.
- **Concern**: codes for every failure, unknown finish reasons, behaviour after the soft deadline, synthesis without tools → **Addressed**.

### Plan Phase (Round 1)

#### Gemini (COMMENT)
- **Concern**: tool message `name`, empty `choices`, errors after a `finish_reason`, option guards, report floor → **Addressed**.
- **Concern**: cut the code for unmatched history and the check on a running server → **Rebutted**: the first is the one failure that would mean a defect of ours; the second is required before the merge.

#### Codex (REQUEST_CHANGES)
- **Concern**: the timeout at both call sites; provenance and log labels; a tool round over a real connection; a guard check that could not fail → **Addressed**.
- **Concern**: the unknown-model test sends an id that is served → **Rebutted**: it sends a deliberate misspelling, `ansari-facilitator-inklng`.
- **Concern**: defer the two documentation corrections → **Rebutted**: the project fixes small adjacent defects in place and names them.

#### Claude (COMMENT)
- **Concern**: the guard check, the timeout test's setup, Mistral's timeout cap, empty `arguments` → **Addressed**.
- **Concern**: running the failure table a third time adds nothing → **Addressed**: Phase 4 keeps four rows.

### Review Phase, the PR (Round 1)

#### Gemini (APPROVE)
- **Concern**: also compare the number of held ids with the number of calls, in case something ever changes the turn's parts (optional) → **Rebutted**: both lists are built together from the same calls and nothing changes them, so no test could reach the check.

#### Codex (REQUEST_CHANGES)
- **Concern**: a call that fails after the soft deadline leaves its text in front of the closing pass's answer, in the response and in the stored row; in letter-answer mode a stray "A" could win over the right letter → **Addressed**: the client holds a call's text until the answer is proven complete. Text before a successful tool call is kept. Two endpoint tests check the response and the row, and the failure tables of the client and the facilitator now check that a failed call yields nothing. On the old client 23 tests fail, those among them. The other two ids behave as Codex describes today; the issue says they must not change, so that is a follow-up.

#### Claude (APPROVE)
- **Concern**: `mistral_malformed` can also mean a tool call cut off by the completion cap (optional) → **Addressed**: in the live check's table.

### Review Phase, the PR (Round 2)

#### Gemini (APPROVE)
- No concerns raised.

#### Codex (REQUEST_CHANGES)
- **Concern**: a turn that reaches the output cap with a complete tool call still runs the tool and goes on, where R9 reads as if it must fail or end with its text → **Rebutted**: Gemini and Inkling do exactly this, and R9 says the cap is treated "as today". The final answer is a complete turn of Mistral's own, so ending the request would mark Mistral down for something the other two are allowed. A call that the cap cut off does fail. R9 now says both, and each has a test.

#### Claude (APPROVE)
- No concerns raised.

### Review Phase, the PR (Round 3)

#### Gemini (APPROVE), Claude (APPROVE)
- No concerns raised. Both agree with the answer on the output cap.

#### Codex (COMMENT)
- **Concern**: text or tool calls that arrive after a `finish_reason` are still taken; reject them (not blocking) → **Rebutted**: in Mistral's documented stream the `finish_reason` is on the last chunk, so nothing is known to follow it but usage. Refusing a complete answer for it would add a failure that only a live call could show to be right or wrong.

### Integration Review and Live Probes

- **Concern** (Codex): a stalled connection after a complete tool turn uses up the time in which the tools could run → **Addressed**: three seconds at most after the `finish_reason`. A facilitator test has a stall after a tool turn; on the old client no search ran.
- **Finding** (live): the closing call called tools it was not offered, so the request failed → **Addressed**, as described above. Text beside such a call was even returned as the answer; that now fails.
- **Concern** (Codex, second reading): `finish_reason: tool_calls` without a call was read as a normal end, so a search announcement could be returned as the answer → **Addressed**: it is `mistral_malformed`, with a test for the ordinary call and one for the closing call.
- **Concern** (Codex, second reading): the default id can be answered by a fallback while the response still names it → **Addressed** in *For the evaluation itself* and in step 5 of the live check.
- **Finding** (live): `reasoning_tokens` is reported and is part of `completion_tokens` → **Addressed** in the text. The mapping stays, as it is Inkling's too.

## Lessons Learned

### What Went Well

- Reading Mistral's published client and message validator settled what the API pages leave out: the refused sampling parameters, the second too-long wording and the message order.
- One table of failures, used by the client's and the facilitator's tests, kept "every failure" meaning the same thing in both.
- Changing one line at a time and watching the tests found two tests that passed for the wrong reason or were missing, and showed that the isolation guards bite.

### Challenges Encountered

- **Reasoning has to go back to Mistral and nowhere else.** The Gemini-format turn is stored and shown, so it cannot hold it. The client keeps it beside the turn, keyed by the object itself.
- **"Not on Inkling" meant "on Gemini".** With a third provider, two guards would have let Inkling answer a Mistral request. Every reader of the flag was listed in the plan before the edit.
- **96 tests failed on a mocked `config` without `primaryBackend`.** Resolved in the facilitator, with no assertion changed.

- **The late-failure tests passed while the endpoint's answer was wrong.** They read the facilitator's `finalText`; the route joins the `text` events. The tests now read both.

### What Would Be Done Differently

- Check in the plan that each planned "break the guard" test can fail. One could not.
- Look at how the existing suites mock `config` before changing how it is read.

### Methodology Improvements

- None needed. The context refresh at each phase boundary worked because the state file held the open items and the thread held the reasons.

## Architecture Updates

- Routed: cold (`arch.md`, *Gemini facilitator & message history*): how the Mistral request is isolated, what the client holds and why, and what never reaches a log.
- Hot (`arch-critical.md`): no change. No fact there became wrong, and an evaluation-only model id is not something every builder must know.

## Lessons Learned Updates

Routed: cold (`lessons-learned.md`, new section *Mistral evaluation model (spec 605)*), eight lessons, each with its tag, when it applies and where it came from:

- [From 605] When a two-way flag gains a third value, rewrite every "not A" as the case it meant.
- [From 605] Before planning a "break the guard" check, ask whether another guard hides it.
- [From 605] Read a provider's own published client and validator, not only its API pages.
- [From 605] Give a provider's failures codes of your own, and keep none of its text.
- [From 605] Assert on what the caller receives, not on an inner field that should equal it.
- [From 605] Leaving tools out of a request does not stop a model from calling them.
- [From 605] In zod 4 an object key typed `z.unknown()` must be present.
- [From 605] Many suites mock `config` with only the fields they need, so a new read of it must accept a missing one.

Hot (`lessons-critical.md`): no lesson added. The map entry for spec 168 now names the new section too, so the number of topics is unchanged.

## Flaky Tests

No flaky tests encountered.

## Follow-up Items

- The live check above, by whoever holds the key.
- For `ansari-facilitator` and `ansari-facilitator-inkling`, a call cut off at the soft deadline after it has written some text still leaves that text in front of the closing answer. The same holds wherever a route joins the `text` events (`v2/mcp-complete` and the thread routes). It is older than this work, it changes what the other ids answer, and on a streaming route the text is already on the screen, so it needs a decision of its own. For an evaluation: in this rare case a Mistral answer is clean and a Gemini one may not be.
- In a production build `lib/report` logs a custom error's shortened class name (`g` for `MistralError`), since it reads the constructor's name. The `code` is unaffected. It concerns every custom error of apps/api and how Sentry groups them, so it is not changed here.
- `INKLING_BASE_URL` accepts `http://localhost.example.com`: its rule compares a prefix, not the host. Only an operator sets it. Left alone because the issue says that Inkling's variables do not change.
