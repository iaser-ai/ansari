# Experiment 611: Why Mistral 5 Flash loses to Hydrogen on hadith grading and sourcing

**Status**: In Progress · **Date**: 2026-12-29

Source: issue #611 and its first comment. No spec file exists for this project; the issue is the spec.
The data is a private export. This directory holds method, counts and paraphrased examples only.

## Goal

On IslamicMMLU, Ansari's pipeline scored 96.65% on Gemini 4 Hydrogen and 91.23% on Mistral 5 Flash.
Find where the two runs' answers part, why, and which of the causes a change to what the
`ansari-facilitator-mistral` id is told could remove.

There is no answer key. A question where the two models gave different letters is a *difference*,
not a known Mistral error; by the published scores most, not all, are Mistral's.

The searches are not stored for these requests. The stored fields are the question, the answer, the
model, the token counts and the times. How much a model searched is read from its input tokens.

### Hypotheses (written before the data was opened)

- **H1 (where).** The differences concentrate in hadith grading, hadith sourcing and the schools'
  rulings, in proportions close to the published losses (117, 84 and 45 of 365).
  Falsified if these three types hold less than half of the differences.
- **H2 (searched less).** On hadith grading and sourcing, Mistral answered without any search more
  often on the questions that differ than on those that agree.
  Falsified if its no-search share on the differing questions is not higher than on the agreeing
  ones of the same type (Fisher's exact test, p < 0.01).
- **H3 (not the search).** For the schools' rulings the differences do not follow the amount of
  searching. Falsified by the same test at the same level.
- **H4 (no artefact).** Neither answer-letter bias, nor time of day, nor failed or cut requests
  explains more than a tenth of the differences.

### Success criteria for the first finding

1. Every differing pair has a question type, or is counted as untyped; the rule for the type is
   checked against the labels of the recovered questions, with the disagreement count reported.
2. The no-search floor of each model is shown from the distribution, not assumed. If no clean floor
   exists for a model, the finding says so and no search count is claimed.
3. Each of H1 to H4 gets a verdict with its counts, or the reason the stored fields cannot decide it.

What the stored fields cannot show: what was searched for, what came back, and whether it carried
the answer. That needs a re-run with the searches recorded, on the architect's word.
