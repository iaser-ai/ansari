# Plan 605, review round 1: answers

All three reviewers ran. The working-tree warnings name two untracked builder files: `.builder-state.md` is the builder's own note, written while the lanes ran; `.builder-launch.json` is not the builder's edit. Neither is committed.

## Codex

- **Timeout at both call sites.** Agreed. Phase 3 now gives the rule, the time left or the configured cap, whichever is less, for both calls, and tests it both ways. With no time left nothing is sent. Every row of the failure table now runs on both sides of the soft deadline.
- **Fake timers with the real config.** Done differently: the timeout row runs in Phase 3, where `config` is mocked and a few milliseconds can be set. Phase 4 no longer repeats it.
- **Provenance and log labels.** Agreed. The response's model id is stored as sent, the form check is gone, and log lines print the configured id. Tested with a marker.
- **A tool round on the wire.** Agreed. Phase 4 gains a case over a real loopback connection with interleaved fragments of two calls. The check on the running server includes a tool round, and the plan says how the tool and the database are supplied.
- **The guard check that cannot fail.** Agreed; rewritten, with the two guards broken together to prove the second.
- **`resetReportFloor()`.** Agreed; before each case.
- **"The unknown-model fixture sends the already-served Inkling id."** Not so. It sends `ansari-facilitator-inklng`, a deliberate misspelling (`openai-compat.test.ts`, the `model_not_found` case). Unchanged.
- **Defer the two docs corrections.** Not taken. They are two lines in the tables this work edits, and the project's rule is to fix a small adjacent defect in the same PR and name it. The other two reviewers accept them.
- **Carry the test constraints into the plan.** Done, with the architect's new load limit. The spec's line is corrected too.

## Claude

- **Guard check, timeout row, timeout cap.** Done, as above.
- **`reasoningEffort` guard.** Agreed: it tests for `undefined`, not for the key.
- **Empty `arguments`.** Decided: malformed, which is R9 as written.
- **Report floor; `SchemaLike` moves too.** Done.
- **Cut the third run of the failure table.** Done: Phase 4 keeps four failures.

## Gemini

- **`name` on tool messages; what may be dropped after a `finish_reason`; empty `choices`; a success without a body; arguments that are not an object.** All now stated in Phase 2 and tested.
- **Option guards.** Stated in Phase 3, with the combinations that must keep working.
- **Guard check; report floor.** Done, as above.
- **No `next` import, no config read at load.** Stated.
- **`MISTRAL_API_KEY` in the test environment; the pin's stand-in.** Both taken.
- **Cuts.** The model-id form check is cut. The code for unmatched history stays: it is the one failure that would mean a defect of ours. The check on the running server stays: the role's rules require it before the merge.
