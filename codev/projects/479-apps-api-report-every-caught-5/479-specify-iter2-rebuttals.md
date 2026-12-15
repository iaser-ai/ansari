# Spec 479, specify, second review (after the owner widened the issue, #489)

Run at the architect's request on the revised spec. Gemini: lane skipped (CLI not
installed). Codex: REQUEST_CHANGES. Claude: REQUEST_CHANGES.

## Codex

1. **The list of answer shapes is incomplete.** Agreed. R7 no longer counts shapes: every
   shape in use is kept and pinned, including other JSON error bodies and the textless
   health answer, which goes through the same helper with no text.
2. **Name and code pass through unchecked.** Agreed. Each is passed only in the form of a
   token (bounded length and characters), and the spec states the guarantee as that bound
   and no more. Criterion added.
3. **The wrapper's fallback has no error value.** Agreed. It reports the named condition
   `UnreportedServerError` with the status as code; event and log shape are stated in R1.
4. **"Every 5xx" should mean 500 to 599.** Agreed, stated.
5. **Field typing contradicts itself.** Agreed. Two types: what a caller may pass (with
   `Error`) and what the module writes (without).
6. **A failed send adds a log line.** Agreed. Defined in R4: one named line, not sent, not
   floored, bounded by the floor on events.
7. **Drop the revert record from the spec.** Declined. The architect's brief for this issue
   requires each check to be shown failing with its fix reverted, and the review records
   it; the spec keeps it as an acceptance condition, limited to the guards.

## Claude

1. **`apps/eval` is affected: it captures this service's log lines and counts fixed
   phrases.** Agreed, and the earlier statement was wrong. R2 now requires the module to
   write through the live `console` and keeps every phrase `apps/eval` matches byte for
   byte; a criterion and a risk row are added, and the constraint is corrected.
2. **A textless failure answer fits none of the listed shapes.** Agreed; see Codex 1.
3. **Caught failures that answer no 5xx have no place and no floor.** Agreed. R1 gives each
   a place of its own and the floor; a designed recovery (retry, fallback) stays a
   diagnostic event. Criterion added.
4. **The backstop's claim is wider than its mechanism.** Agreed. Narrowed to exceptions,
   with what it does not cover stated.
5. **Some diagnostic messages include a word from a closed vocabulary.** Agreed. Allowed,
   and those messages keep their text.
6. **Branding the failure text means splitting the engine's stream event type.** Agreed,
   stated in R4, with `apps/eval`'s mirror.
7. **Say which answers R7 changes.** Declined in public text: the repository is public and
   the architect's brief excludes a list of sites. The spec states the rule (an answer
   whose text is not fixed wording today changes, to the default) and that the table is
   the list of all wordings in use.
8. **Tests run with Sentry disabled.** Agreed; the production-shaped files initialise it
   enabled.
9. **Size, and whether to split R7 out.** Noted for the architect; kept together.
