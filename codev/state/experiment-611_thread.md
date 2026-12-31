# experiment-611 thread

## 2026-12-29: hypotheses, then the first finding

The builder prompt names a spec file that does not exist. Issue #611 and its first comment are the spec.
Hypotheses and criteria were committed before the data was opened (the commit marked `[Phase: hypothesis]`).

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

## 2026-12-29: the re-run prepared, no call made

The architect took recording the searches out of this branch (issue #612). Prepared while it is built: the
halves (seed 611, balanced by type and by whether Mistral had searched), a runner tested against a local
stand-in, and draft instructions for the Mistral id. All in the notes.

Two things a later reader might miss. "Search before you answer" must stay out of the closing call, where
Mistral already tended to call tools it was not offered and a tool call fails the request. And the
agreeing sample needs its own unchanged run: with sampling fixed at temperature 1, some letters change by
themselves, and that would be read as harm done by the new instructions.

## 2026-12-29: instructions A built, not deployed

`MISTRAL_SEARCH_RULES` goes into the Mistral calls that offer tools and nowhere else. Two existing tests
pinned Mistral's prompt as the bare shared one; they now expect the rules too. No other assertion changed.
The full apps/api suite passes (2,687, 17 skipped for want of a real Postgres).

Order matters: recording the searches (issue #612) goes to staging first and alone, then the control runs, and
only then may this change be deployed. Deployed together, there would be no baseline.

## 2026-12-29: the control is complete

All 2,021 answers, last at 18:45:29 UTC. Two things worth carrying to other evaluations. Asking Mistral the same
607 questions again with nothing changed removed 44% of the differences, so any before-and-after on questions
picked for being wrong needs an unchanged run beside it. And on hadith source, Mistral agreed with Hydrogen in 53 of
56 answers when it searched and 31 of 112 when it did not, which is the case instructions A are built for.

The API key's limiter is not a rate: it counts calls and forgets only after a minute with none. A steady
client is refused at its 301st call however slowly it asks.

Next is the export of the searches. Draft B waits for it.

## 2026-12-29: instructions A up for review, not merged

One pull request: A with its tests, the leak-check gap, and the notes. Every added line and every commit
was compared with the 7,069 paired questions in the halves (all 7,070 but one control question) for a shared run of five words. Merging deploys A to staging and
ends the control's baseline, so it waits for the owner's word.

## 2026-12-30: A tested on staging; it mostly passes and is not done

Merged on the owner's word, then step 1 and step 2 ran as planned. Source questions are now always searched (84 of 84, from 30) and agree
with Hydrogen in 67 of 84, from 42. BATIK is 100 of 100. Failed requests came out undecided. Fiqh had dropped a little, so it got a check of its own, with marks
fixed first: also undecided, on schools' rulings. A stays on staging; production is the owner's decision. The figures are in the notes.

Three things for a later reader. A check that "the new build answers" needs a question the old build never searches for:
five calls on other questions proved nothing. An empty result with status `ok` hid a search that has found nothing
at all (issue #623); it took reading the results, not the statuses, to see it. And a rule meant for texts also made Mistral search more on
fiqh, which it does not name: look at what a rule does to the questions it is not about.

## 2026-12-30: one more line for grading, on test

The owner kept A and chose to test the last line of draft B: a text that was not found is not thereby weak. The plan and its marks were committed before the
line itself. Sizing the marks showed that two runs of A are too few to see a gain of the likely size, and that more can be had only
while A alone is on staging, so the plan asks for a baseline before the merge. A test that needs its own "before" has to take it before the change is deployed.

## 2026-12-31: the grading line was not followed, and comes out

Merged on the owner's word (#626), then step 1: Mistral called a text weak against Hydrogen 40 times in 158, and 41 times without the line. It needed 31 or fewer.
The check call's token count showed the line was in the prompt, so this is a line without a visible effect, not a line that never arrived. Where nothing was found,
the place it speaks of, the count was 32 with it and 32 without. Step 2 was not run.

For a later reader: asking first whether a rule is followed, before asking whether it helps, cost 158 calls and saved 512. Telling Mistral to do something (search)
worked at once; telling it, in one sentence, how to weigh what it found showed no effect.
