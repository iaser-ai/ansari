# experiment-611 thread

## 2026-12-29: hypotheses, then the first finding

The builder prompt names a spec file that does not exist. Issue #611 and its first comment are the spec.
Hypotheses and criteria were committed before the data was opened (`e0676c4c`).

The searches are not stored for these requests, but input tokens separate "no search" from "searched"
without overlap for both models. The result is two problems, not one:

- Where a hadith is from, and the smaller recall types: Mistral mostly answers without searching.
- Hadith grading and fiqh: Mistral searches more than Hydrogen on the questions where they part.

Two of the four hypotheses fell (H2 for grading, H3). H2 for sourcing missed the level set in advance; the
stratified test that does show it was made after the fact and is labelled so in the notes.

A surprise that changes the plan: Mistral, sampled at temperature 1, gave the same letter on 9 of 15
grading questions it happened to answer twice. A re-run of only the differing questions will look like an
improvement even with nothing changed, so every re-run needs an unchanged control.

Stopped here, waiting for the architect's word. No model was called and nothing was built.
