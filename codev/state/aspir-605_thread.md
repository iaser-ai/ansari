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
