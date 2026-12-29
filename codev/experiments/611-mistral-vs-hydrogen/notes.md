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

## Approach

**Pairing.** The two runs are joined on the exact question text. Where Mistral answered a question more
than once, the last answer counts, as it is the one the benchmark's client kept after a resend.

**Type.** Seven types come from fixed opening phrases (which book, which chapter, fill the blank, what
grade, which surah, how many ayahs, and an ayah asked for by number). Everything else is fiqh. A fiqh
question that opens by asking a named school's position is a *school ruling*; the rest are *other
fiqh*. The benchmark's own split of those (multi-step, components, comparing schools) was not rebuilt.

**Searched or not.** The stored input tokens are the sum over a request's model calls. One call with no
search costs a base plus a slope on the question's length. The line was fitted on each model's lowest
answers and the distance above it read for every answer.

**How much.** Tokens above that floor, compared between the models on the same question; *same* means
within a factor of 1.5. This is an amount of searching and reading, not a count of searches.

## Environment & Reproduction

Python 3 standard library over the private export. The scripts and the paired data stay beside the
export, outside this repository, because they hold or print benchmark questions. No model was called.

## Results: first finding (stored fields only)

Both runs answered the same 7,070 questions. They differ on 607. The published score covers 6,808.

**The floor is clean.** No answer of either model lies between 200 and 2,600 tokens above its floor.
Mistral answered 76% of all questions without a search, Hydrogen 38%.

| Type | Questions | Differ | Searched, H / M (%) | Differ: M did not search | Differ: M searched | Published loss |
|---|---|---|---|---|---|---|
| Hadith grading | 1,000 | 157 | 83 / 72 | 20 of 277 (7%) | 137 of 723 (19%) | 117 |
| Hadith source | 1,000 | 84 | 85 / 22 | 73 of 778 (9%) | 11 of 222 (5%) | 84 |
| School ruling | 408 | 78 | 57 / 50 | 10 of 202 (5%) | 68 of 206 (33%) | 45 |
| Other fiqh | 648 | 173 | 42 / 52 | 29 of 313 (9%) | 144 of 335 (43%) | 12 (of 384 scored) |
| Hadith fill the blank | 1,000 | 33 | 58 / 7 | 28 of 930 (3%) | 5 of 70 (7%) | 29 |
| Hadith chapter | 1,000 | 22 | 47 / 15 | 18 of 854 (2%) | 4 of 146 (3%) | 22 |
| Ayah by number | 1,066 | 33 | 68 / 1 | 32 of 1,059 (3%) | 1 of 7 | 31 |
| Surah of an ayah | 833 | 27 | 50 / 1 | 26 of 824 (3%) | 1 of 9 | 25 |
| Ayah count, and one control | 115 | 0 | 0 / 0 | 0 | 0 | 0 |

How much Mistral searched on the differing questions, against Hydrogen on the same question:

| Type | None, H did | Less | Same | More | Only M did | Neither did |
|---|---|---|---|---|---|---|
| Hadith grading (157) | 20 | 2 | 19 | 109 | 7 | 0 |
| Hadith source (84) | 73 | 3 | 4 | 4 | 0 | 0 |
| School ruling (78) | 5 | 0 | 10 | 48 | 10 | 5 |
| Other fiqh (173) | 13 | 0 | 13 | 74 | 57 | 16 |
| All (607) | 193 | 5 | 49 | 241 | 76 | 43 |

**Two different problems.**

1. *It does not search.* Hadith source, fill the blank, chapter, and the two ayah types: 177 of 199
   differences are answers Mistral gave without a search. Most were questions Hydrogen did search for.
2. *It searches more and still parts from Hydrogen.* Hadith grading and fiqh: 349 of 408 differences
   came after a search, usually a longer one than Hydrogen's. In grading, the share that differ climbs
   from 7% with no search or a short one to 40% in the answers that read most.
   More reading marks a harder question; it is not shown to cause the difference.

**Whose error.** Source and chapter differences equal the published net loss (84 and 22), so in every
one Hydrogen was right and Mistral wrong. In grading, Mistral was right on at most 20 of the 157.
This rests on the published counts and on the stored answers being the ones scored.

**Direction, grading.** Mistral chose "weak" 170 times, Hydrogen 91. The largest moves are sound to
weak (45) and "not a hadith" to weak (41); 58 of the 59 differences on questions Hydrogen called
"not a hadith" came after a search.
**Direction, source.** Mistral leans to Sahih Muslim: 41 of the 84 wrong answers.
**Rulings.** In 67 of 78 both models chose an option about the right school, so it is the ruling that
is read differently, not the school.

**Sampling noise is large.** Mistral cannot be run at temperature 0. When the run was restarted,
15 grading questions were answered twice: the two letters agree on 9. A small sample, but one
Mistral answer to a grading question is not a stable measurement.

**Not explanations.** Letters: among differing answers Mistral gave A 161, B 159, C 141, D 146.
The route takes the first standalone A to D of the upper-cased text, so an English "a" written before a
search could be read as the answer A; among answers with a search Mistral has no excess of A
(450, Hydrogen 457). Without a search its visible answer was always the bare letter. Time of day: the
hourly swings follow the order of question types; grading differs 15.5% before noon UTC and 17.0%
after. Slow answers: 13 counted answers took 95 seconds or more, 7 of them differ.

### Verdicts

| | Verdict | Counts |
|---|---|---|
| H1 where | Holds, barely | 319 of 607 (53%). It missed the largest group, other fiqh (173), which costs little in the score |
| H2 searched less | **Falsified for grading**, the other way round. **Not met for source** at the level set | Grading: no search in 13% of differing, 30% of agreeing. Source: 87% against 77%, p = 0.04 |
| H3 rulings do not follow searching | **Falsified** | No search in 13% of differing, 58% of agreeing, p < 0.001 |
| H4 no artefact | Holds for the three named | See above. Sampling noise was not among them, and should have been |

After the fact, not registered: among source questions Hydrogen searched for, Mistral differs on 11.7%
(73 of 624) without a search and 5.0% (11 of 221) with one, p = 0.004.

### Which causes could instructions remove (provisional)

- *No search on hadith source*: plausible. If searching brought the 624 down to the 5.0% seen when
  Mistral did search, about 42 fewer would differ. An upper-end guess: Mistral chose which to search.
- *Grading and rulings after a long search*: not decidable from the stored fields. The record may not have
  come back, may have carried the grade and been overruled, or a failed search may have been read as
  "weak". Only the first is out of reach of instructions.
- *Sampling noise*: no instruction removes it.

### Limits

- November's rows do not name the model that answered; that all of them are Hydrogen is taken from
  the run's label.
- What was searched for and what came back is not stored. Cause counts by search content are not given.

## Next Steps

Waiting for the architect's word. Nothing below is built.

1. *Smallest way to record the searches*: the facilitator already returns them on its last event and the
   message table already has the column; `/v1/chat/completions` drops them. Passing them to the stored
   answer is a few lines in that one route. The response does not change.
2. *A control in every re-run.* The 607 were picked because they differ, so some will agree on a second
   try with nothing changed. Each measurement needs the unchanged instructions run on the same questions.
