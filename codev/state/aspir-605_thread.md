# aspir-605 thread

Issue #605: a third model id, `ansari-facilitator-mistral`, on apps/api's `/v1/chat/completions`.

## 2026-12-28: specify

- Read the Inkling path (#74, #79, #90, #95, #399): the client, the facilitator's `useInklingRung`
  flag, the route's model routing, config, the failure-text table and the tests that pin them.
- Mistral's own documentation is being read before the spec is written: the model id, reasoning
  output, tool-call rules and the too-long answer are taken from there, not from memory.
- From the architect (owner's rule): no `Co-Authored-By` and no "Generated with Claude Code" line
  in any commit or in the PR body. When the plan exists, send the architect one line with the
  estimate of when the PR will be ready.

Spec drafted. What Mistral's documents settled:

- The id is `mistral-5-flash`; `mistral-5-0-flash` is an alias of it. Both public reports were right.
- A sibling client, not a shared one. Mistral sends reasoning as chunks inside `content`, forbids
  unknown fields (Inkling's `stream_options` among them) and wants reasoning replayed with tool calls.
- The model refuses any `temperature` but 1.0 (from Mistral's own client code; its docs do not say
  so). Answers vary from run to run, so an evaluation has to repeat questions.
- `reasoning_effort` is `low`, `high` or `max`, chosen per request, default `high`.
- `lib/report` logs an error's name and `code` only, so the client puts Mistral's status and error
  code in `code`. Otherwise a bad key and a rate limit would look the same in the log.

Spec review: Codex and Gemini asked for changes, Claude commented; all three ran. Main changes:
every failure has a fixed code and no text from Mistral enters an error; made-up tool-call ids are
gone; behaviour after the soft deadline stays the same as for the other models and is now stated.
Largest risk left: Mistral refusing a user message after tool results. Only the live check can tell.

## 2026-12-28: plan

Four phases: configuration, the client, the facilitator, the endpoint. The facilitator's boolean
"on Inkling" becomes a three-valued `backend`; its rescue and its second retry then require Gemini,
not merely "not Inkling". That edit has a phase of its own because it is what keeps another model
from answering a Mistral request.

Found on the way and fixed in Phase 1: `docs/self-hosting.md` lists `TINKER_API_KEY` twice and
gives an old default for `GEMINI_MODEL`.

Plan review: Codex asked for changes, Gemini and Claude commented; all three ran. All three caught
that one of the "prove the guard bites" checks could not fail, because an earlier condition already
kept Mistral out of that branch. Also added: the timeout rule for Mistral's calls, a test over a
real loopback connection, and the response's model id stored as sent but never logged.
The load limit for heavy work is now 48, or 15 GB of available memory (architect).

## 2026-12-28: Phase 1, configuration

The six `MISTRAL_*` variables parse, fail out of range, and are declared in `turbo.json`,
`.env.example` and `docs/self-hosting.md`. Nothing reads them yet. The URL rule compares the parsed
host, so `http://localhost.example.com` is refused; Inkling's prefix rule accepts it and is left alone.
The two doc defects found while planning are fixed.

## 2026-12-28: Phase 2, the client

`mistral-client.ts` makes one call; `openai-wire.ts` holds the helpers moved unedited out of the
Inkling client, whose diff is those removals and one import. Every stream chunk is checked against a
schema, so anything malformed is one code. A stream is complete only with a `finish_reason`; after
it a broken body or the timer no longer fails the answer, an error frame still does.

The stand-in and the table of failures are in `tests/helpers/mistral.ts`, for the next two phases
too. Four tests use a real loopback server: a redirect, a refused connection, a timeout, and that the
connection closes when the consumer stops early.

Fourteen single changes to the client were each tried against the tests. Thirteen failed a test at
once; the fourteenth showed a case that passed for the wrong reason, which is now fixed. The tests
also found one real bug: a chunk without `model` was refused (zod wants the key even for `unknown`).

## 2026-12-28: Phase 3, the facilitator

`backend` (`gemini`, `inkling` or `mistral`) replaces the boolean. It is fixed when the request
starts and changes only from Gemini to Inkling, in two places that both require Gemini. One helper
opens every call. `config` can only select Inkling or Gemini: anything else reads as Gemini, as it
did before. My first version passed the value through, and 96 tests in suites whose mocked config has
no `primaryBackend` failed; no assertion was changed to fix that.

The plan's "prove the guards bite" checks, one change at a time, each restored:

- Rescue condition back to "not on Inkling": 34 tests fail, the failure table seeing one call to Inkling.
- "Inkling available" no longer excluding Mistral: the two-empty-finals test fails, because a third
  call is made and answers.
- That one and the switch condition together: the same test fails, the request now being on Inkling.
- The switch condition alone: nothing fails, as the plan says. Both are kept.

Eight more single changes (timeout, effort, the logged model id, a copied history turn, and so on)
each fail a test. One passed at first: not clearing the answering model before the closing call. It
has a test now, for that call and for an ordinary next call.

## 2026-12-28: Phase 4, the endpoint

`ansari-facilitator-mistral` is served. `reasoning_effort` passes the request schema as any value and
is read for this id alone, so the other two ids ignore it whatever it holds. A bad effort is 400
before the key is looked at. The 503 has its own entry in the failure texts.

`mistral-endpoint.test.ts` runs the real route down to the stored row over pglite, and once against a
real loopback server that sends two parallel calls in interleaved fragments, cut inside lines and
inside Arabic letters. Planted markers (reasoning, echoed input) are searched for in the response, the
rows, the log and Sentry; the search is first shown to find a marker in each.

Twelve single changes to the route and the client were tried against these tests; each fails at least
one. No existing assertion was changed: the lists of failure answers and wordings gained one entry.

## 2026-12-28: review

The whole diff was read again against the spec; nothing had to change. No existing test lost or
changed a line. The review holds the live check for staging, its first question one that needs a
search: that is the only way to learn whether Mistral takes a user message after tool results.
`arch.md` and `lessons-learned.md` have their entries. Left as a follow-up: Inkling's URL rule compares
a prefix, not the host.

PR #606 is open. First review round: Gemini and Claude approve, Codex asks for one change, and is right.
A call that fails after the soft deadline left its text in front of the closing answer. The tests had
read the facilitator's `finalText`, not what the route returns. The Mistral client now holds its text
until the answer is proven complete; 23 tests fail on the old client. The other two ids have the same
defect on develop and are left as they are, because the issue says so: a follow-up for the owner.

Second round: Gemini and Claude approve. Codex wants a turn that hits the output cap to run no tools.
Not taken: the other two models run a call that arrived whole, and the comparison must treat all three
alike. The spec now says so, and two tests pin it (a whole call runs, a cut-off one fails).

Third round: Gemini and Claude approve, Codex comments. Its one point, refusing text that follows a
`finish_reason`, is not taken: nothing is known to follow it, and a refusal could only fail good answers.
Next is the `pr` gate, which is the owner's. After it: the PR's head running against stand-ins.

## 2026-12-28: integration review, live probes, and the real server

Two probe scripts, not committed, were run by a key holder: the client's own bodies, sent to Mistral.
Accepted: a user message after tool results, all three efforts. Not as expected: the closing call,
which offers no tools, called tools 4 times out of 4, so every request at its soft deadline would have
failed. Repeating the closing instruction as the last user message gave three direct answers of three;
`tool_choice: none` gave text that often only announced more searches. The first is built, for Mistral
alone. A tool call there now fails the request even with text beside it: before, "I'll check other
passages" was returned as the answer.

From the integration review: after a `finish_reason` the client waits three seconds at most, so a stalled
connection no longer eats the time for the tools.

Verify, on commit 3a2ef5a2: the production build under `next start` with a real Postgres and stand-ins
for Mistral, the key check and Usul. Seen: a tool round answered and stored; the stall answered in
3.2 s; time running out answered by the closing call; a refusal 500, a missing key 503, bad input 400
and 401. No reasoning, echo or key in any response, log line or database dump. The run also showed that
a production build logs a shortened class name for every custom error; the code is intact. Left alone.

Tests on that commit: apps/api 2,676 passed, 17 skipped (they need a real Postgres); apps/eval 150 passed.

Second reading by the integration review: a turn that ends in `finish_reason: tool_calls` and holds no
call was taken for an answer; it is `mistral_malformed` now. One of my own tests had that combination as
valid. The review now says to compare models by the stored `model_provider` and `model_id`, since the
default id can be answered by a fallback. The server run was repeated on commit 0d4179d8, the last one
that changes code, with the same results. Tests there: apps/api 2,680 passed, 17 skipped; apps/eval 150.

## 2026-12-29: approved, and verified on the PR head

The owner approved the PR (ruling main-7, 03:46 UTC). Verify, on the approved head 40f6041a, whose code
is that of 0d4179d8: the production build under `next start` once more, with a real Postgres and
stand-ins for Mistral, the key check and Usul. Seen: three ids listed; a tool round with two searches
200 and stored under `mistral`; a stall after the tool turn 200 in 3.2 s; time running out 200 from the
closing call; a refusal 500 after one call with no row; bad effort and unknown id 400; no key and wrong
key 401; no Mistral key 503. No reasoning, echoed input or key in any response, log line or dump.

Not run: the endpoint against Mistral itself. That is the live check in the review, on staging after the
merge. This is the last entry before the merge.
