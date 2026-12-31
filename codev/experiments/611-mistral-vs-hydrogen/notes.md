# Experiment 611: Why Mistral 5 Flash loses to Hydrogen on hadith grading and sourcing

**Status**: In Progress · **Date**: 2026-12-29 to 2026-12-31

Source: issue #611 and its first comment. No spec file exists for this project; the issue is the spec.
The data is a private export. This directory holds method, counts and paraphrased examples only.

## Goal

On IslamicMMLU, Ansari's pipeline scored 96.65% on Gemini 4 Hydrogen and 91.23% on Mistral 5 Flash.
Find where the two runs' answers part, why, and which of the causes a change to what the
`ansari-facilitator-mistral` id is told could remove.

There is no answer key. A question where the two models gave different letters is a *difference*,
not a known Mistral error; by the published scores most, not all, are Mistral's.

For the first finding the searches were not stored (they are since issue #612). The stored fields are the question, the answer, the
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
than once (23), the last answer counts. That is a choice: the benchmark's client, read later, has no resend
of its own at its published settings, so why they were asked again is not known.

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

## Design of the re-run (fixed 2026-12-29, before any call)

Recording the searches is issue #612, in its own branch. The re-run waited for it on staging and for the
architect's word.

### The control

Mistral twice and Hydrogen once on the 607, and Mistral once on the first 200 of the agreeing order, with
today's instructions: 2,021 calls. The two Mistral arms give the sampling noise, and each half's own
baseline for the test of a change. At the times stored for the same questions it takes about 1 hour
50 minutes at 4 at a time. It must be complete before the new instructions are deployed.

The body is the one the benchmark sent: one user message, `max_tokens` 10, `temperature` 0.0 and a seed.
None of the three changes an answer in our route, for either model. `temperature` and `seed` are checked
for range and never read again. `max_tokens` is read in one place, to turn on the single-letter mode at
16 or below; the form of the question turns that on by itself for all 7,070. It is never passed to a model.

### The control run (2026-12-29, 16:33 to 18:45:29 UTC)

- **Two revisions.** Started at 16:33 UTC on `945c0d57`. `cc49ea5b` (dependency security fixes, no change under
  the API's own code) was merged at 17:03:25 UTC and deployed during the run.
- **Token check.** Mistral's answers without a search cost exactly what they did on 29 December. Hydrogen's cost
  exactly 3 tokens more than in November. The cause is not known: the prompt, tool declarations, single-letter line
  and SDK version are unchanged in the repository since then, and November's rows name neither model nor
  revision. So a Hydrogen letter that changed since November is not chance alone.
- **Refusals.** The API key's limiter counts calls and starts again only after a minute with none, so a steady
  run is refused at its 301st call and pauses for a minute. Six refusals: 16:52:31, 17:12:44, 17:32:14, 17:50:24,
  18:09:24 and 18:27:49 UTC. A refused question reaches no model and was asked again at the end.
- **Failures.** Two, both Mistral: HTTP 500 about 240 seconds after the start, ended 17:20:24 and 18:39:02 UTC.
  Both answered at the second attempt. All 2,021 questions have an answer, from 2,029 attempts.
- **Slow.** 19 of Mistral's 1,414 answers took 95 seconds or more, 9 of them 120 or more. None of Hydrogen's did.

## Results: the control

Instructions unchanged. "Agrees" means the same letter as Hydrogen's stored answer. On the 607 the first run
agreed on none, by the way they were chosen.

| Type | Questions | Mistral 1 agrees | Mistral 2 agrees | Neither agrees | The two Mistral runs give one letter | Hydrogen repeats its letter |
|---|---|---|---|---|---|---|
| Other fiqh | 173 | 49 | 48 | 103 | 101 | 131 |
| Hadith grading | 157 | 78 | 78 | 47 | 82 | 131 |
| Hadith source | 84 | 37 | 47 | 26 | 52 | 84 |
| School ruling | 78 | 40 | 31 | 32 | 53 | 69 |
| Ayah by number | 33 | 22 | 24 | 7 | 26 | 33 |
| Hadith fill the blank | 33 | 15 | 17 | 13 | 25 | 32 |
| Surah of an ayah | 27 | 18 | 14 | 6 | 17 | 27 |
| Hadith chapter | 22 | 10 | 10 | 9 | 16 | 22 |
| All | 607 | 269 | 269 | 243 | 372 | 529 |

**Asking again, with nothing changed, removes 44% of the differences.** This is not an improvement: the
questions were chosen because one run differed, and others go the other way. In the agreeing sample 6 of 200
letters changed (3%), which over the 6,462 agreeing questions would be about 190, with a wide margin. Without
this control a change that did nothing would have looked like a large gain.

**What is left to explain is 243 questions**, where Mistral missed Hydrogen's letter three times of three.

**Hadith source: searching is what decides it.** Mistral answered the 84 questions twice more:

| | Answers | Agrees with Hydrogen |
|---|---|---|
| Searched | 56 | 53 (95%) |
| Did not search | 112 | 31 (28%) |

On 30 of the questions it searched in one run and not in the other, which holds the question constant. In 18 of
those the two runs differ in agreeing, and in all 18 it is the run that searched that agrees (sign test,
p < 0.0001). 81 of the 84 answers that disagree were given without a search. This was looked at after the control,
over both halves, and was not registered. It is not a test of the instructions: Mistral chose when to search.

**Where searching does not decide it.** Grading leans the same way (148 of 284 against 8 of 30; one run only:
10 to 3), but nearly all of its misses come after a search. School rulings lean the other way (54 of 130
against 17 of 26). Neither is an argument for more searching there.

**Baselines for the pass marks.** Source questions of the proving half: 18 and 24 of 42 agree, average 21.0, so
mark 2 needs at least 31. Mistral searched on 11 and 19 of them. Agreeing sample: 6 of 200 changed.

### Requests to Mistral behind one answer

From the code: one with no search, and one more for each search round, whatever the number of searches in
it. The closing call takes the place of the next one; it is an extra one only when the time ran out during a
call. An empty answer is asked for once more. At most 11.

Rounds are not stored. Estimated from the input tokens (each request repeats the prompt and what came
before), and checked by the tokens written for search calls, the 7,095 Mistral answers took about 10,800 requests,
1.5 an answer, and the control's 1,414 would take about 3,800, 2.7 an answer.

### The two halves

Seed 611. Strata are question type by whether Mistral searched on 29 December. In each stratum the ids
(a hash of the question text) are sorted, shuffled with the seed and dealt out alternately.

| Type | Tune | Prove |
|---|---|---|
| Hadith grading | 79 | 78 |
| Hadith source | 42 | 42 |
| School ruling | 39 | 39 |
| Other fiqh | 87 | 86 |
| Hadith fill the blank | 16 | 17 |
| Hadith chapter | 11 | 11 |
| Ayah by number | 17 | 16 |
| Surah of an ayah | 13 | 14 |
| All | 304 | 303 |

SHA-256 of the sorted "id half" lines: `73c4aeab2590687c0aeb20845b9aba29cb378892af343e493d7c2608cfa879ec`.
The 6,462 agreeing questions have a seeded order too, so a sample of any size is already fixed
(`3fd59da2c64dcc7667549c3a1ae52d043db4f539db90e27a5bf132eeae05b37f`). The files stay outside the repository.

The first finding used aggregates over all 607, both halves included. From here on, searches and single
questions are read from the tuning half only.

### The runner

A script beside the export: 4 requests at a time, resumable, no call without two explicit flags. It
starts at most 50 a minute and was tested against a local stand-in only (34 checks; the key is searched for in every output). It asks the
arms in one mixed order, so an hour's load falls on all alike. It stops by itself when answers given without
a search do not cost exactly the input tokens stored for the same question: then the endpoint is not being
asked what it was asked before. In the export, both questions Mistral answered twice without a search
cost the same both times.

### Temperature

It cannot be lowered. Mistral 5 Flash refuses any `temperature` or `top_p` but 1.0 with HTTP 400, code 3051.
Sources: a live probe at 0 (`codev/reviews/605-*.md`, line 17), and Mistral's own client, whose contract
test says it for this model at any value (`mistralai/mistral-vibe` at `41cad90`,
`tests/app_server/backend_contract/test_smart_approve.py`, lines 506 to 508 and 557 to 563). Our client sends
neither field (`apps/api/lib/ai/mistral-client.ts`, lines 360 to 368).

### Instructions for the Mistral id

**A. Search first.** Rests on the first finding. Written before the test; on staging since 2026-12-30, results below.

> SEARCH BEFORE YOU ANSWER:
> - When the question gives you a Quran verse, a hadith or another Islamic text, or part of one, and asks you to
>   identify it, say where it comes from, place it in a book or chapter, complete it or grade it, search for that text before you answer,
>   even when you are sure you know it.
> - Search with the words of the text itself, in the language it is given in.
> - An instruction about the form or length of the answer changes what you write, not whether you search.

The first line said only "a text" until review: any pasted text would have been searched for in its own words. The
4,833 questions that give a text name its kind, so the narrower line should reach them. The 1,066 ayahs asked for by number
give no text, only a reference. Neither wording clearly covers those, and A may change nothing there.

The last line is there because these questions end by asking for a single letter and no explanation.

**B. Read what came back.** Written as a guess before the searches could be read. Settled since: see "Draft B, settled".

> - When a returned record is the text you were asked about, take its collection and its grade from the
>   record, not from memory.
> - Several records can carry one saying. Use the one whose wording matches and, if the question names a
>   collection, the one from that collection.
> - A search that does not find a text shows only that it was not found. It does not show that the
>   text is weak.
> - Once a record matches, stop searching.

**Where.** A constant in a new file, `apps/api/lib/ai/prompts/facilitator-mistral.ts`. In
`apps/api/lib/facilitator/agent.ts` it is added to the system prompt of the calls that offer tools
(`gatheringPrompt`), only when the request started on Mistral and brought no prompt of its own.

**Not in the closing call**, which offers no tools and forbids them. Mistral called tools there
even so, 4 of 4, until the instruction was repeated, and such a call fails the request. "Search before you
answer" must not reach it.

**Untouched.** The shared prompt, the four tool descriptions, the continuation line, the limits and the
route. Gemini and Inkling requests stay byte for byte what they are; the app, WhatsApp and MCP never
start on Mistral. The tests compare the whole system prompt each provider is sent, in the calls with tools and
in the closing call, with the shared prompt. Five deliberate mistakes (rules in the closing call, for
every provider, for Inkling, over a route's own prompt, and missing) each fail at least one test.

### Pass marks for A (accepted 2026-12-29, before any run)

Read from step 2, the proof: the proving half asked twice, the agreeing sample once. The first two are read
over both runs of the proving half together, not in each run. Its 42 source questions give 84 answers, and 84 stays
the denominator: a question that got no answer, or whose record is missing, counts as not searched and as not
agreeing, and is reported. (How the runs combine and how gaps count was spelled out in review, also before any run.)

1. **Followed.** Mistral searches in at least 80% of the 84 source answers, so in 68 or more (22% of source questions
   on 29 December). If not, A was not followed and nothing else about it can be read.
2. **Better.** On source questions at least 62 of the 84 answers agree with Hydrogen, an average of 31 of 42 a run. That
   is 10 more than the control's average of 21.0 (18 and 24). Agreement is a fair measure here because, by the
   published scores, Hydrogen was right on all 84 source questions that differ.
3. **No harm to what was right.** Letters changed in the agreeing sample, against 29 December. A question without an answer
   counts as changed.
4. **No worse to use.** BATIK 100 of 100; answers of 95 seconds or more; failed requests.

Marks 3 and 4 have three zones (accepted 18:55 UTC). As first written, "no more than in the control", they were too tight:
a change that does nothing would exceed the control's count about half the time. A count above the pass that
chance explains is undecided. Undecided is reported as undecided, never as a pass.

| | Baseline | Passes | Undecided | Fails |
|---|---|---|---|---|
| Letters changed, of 200 | 6 of the same 200 | up to 6 | 7 to 14 | 15 or more |
| 95 seconds or more, of 806 | 11 of the same 806 | up to 11 | 12 to 21 | 22 or more |
| Failed, of 806 | 2 of all 1,414 | up to 1 | 2 to 5 | 6 or more |

The failing count is the first with p below 0.05 in a one-sided Fisher's exact test against the baseline beside it. For
failures that is the whole control on purpose, not the matched 806. They are rare and had no failure among
them, though at the control's rate at least one is expected two times in three; zero would be luck, not a baseline.

The price: a true rise from 3% to 6% of changed letters would mostly end as undecided.

If A misses its marks, its rules are taken out or reworded. They do not stay in the code unproven,
and until A has passed they go to production only on the owner's word.

### Test plan for A (accepted 2026-12-29, before any run)

Mistral only: Hydrogen's path does not change and its letters are stored. Nothing runs before A is on staging.

1. *Is A followed?* The 178 questions of the tuning half that give a text or an ayah, once. If Mistral searches on
   fewer than 34 of the 42 source questions, stop and reword A; the proving half stays unused.
2. *The proof.* The proving half twice (606) and the agreeing sample once (200).
3. BATIK, run with its own harness by those who keep it.

**Is A what answers?** The deployed revision decides. The architect reads it from the host before each step and again
after it; a step during which it changed is run again. The rules also lengthen the prompt by a fixed number
of tokens, so most answers without a search will cost that much more than on 29 December. That is a
diagnostic and stops nothing: a valid answer costs something else when an empty one was asked for again, or when
the closing call wrote it. So for A the runner is started with `--allow-token-change` for every arm. It then keeps
every answer, counts the differences and goes on, which two of its checks show for exactly these two cases.
The strict check stays for runs with today's instructions.

**Slow and failed.** Counted as in the control. Failed: every attempt that ended in a 5xx, was cut or passed the
runner's 300 seconds, also when a second attempt answered. A refusal by the key's limiter (429) reaches no model and is
not a failure. Slow: an answer that took 95 seconds or more.

**Did it search?** The stored records (#612) decide.

- *Searched*: the answer's row holds at least one result of a search that ran: status `ok` (nothing found included)
  or `degraded`. `budget_skipped`, `limit_refused` and `unknown_tool` never ran.
- *Did not search*: the row is there and holds no such result.
- *Unknown*: no row is found for the answer. It is reported as missing, and never counted as searched.

Input tokens are only a quick count: an empty answer is asked for once more, and then the whole prompt
is paid for twice without a search. That costs an exact multiple of the price of one call without a search, and
such an answer counts as not searched. That price is known for all 42 source questions of step 1. The control
holds no such case: of its and December's searched Mistral answers, 316 have a known price, none costs a multiple of
it, and the nearest is 215 tokens above twice the price.

**The gate between steps 1 and 2.** Step 2 waits for the export of step 1's records; the token count never opens it.
Every attempt of step 1 is matched to its stored turn by question and time. At least 34 of the 42 source questions
must have a recorded search that ran and was *aimed at the text*: its query repeats three words in a row of the text given,
vowel marks ignored (accepted 2026-12-29, 19:06 UTC, before any run). A search for something else, or in another
language, does not open the gate. Reported apart: aimed and answered (`ok`), aimed but degraded, and not aimed.
Mark 1 of the proof stays as it is, with this stricter count beside it. The 42 stays the denominator: a question whose record is missing does
not count as searched, and is reported on its own line. The token count is a diagnostic beside this. The control
cannot vouch for it under the new rules, which may change how often a call is retried or cut: an answer written
by the closing call after a cut one does not carry the rules, and shows no shift.

Also read from the records: how often each question type was searched, the language of the queries, the searches per answer and the refusals at the limit (rounds are not stored). The rules stay in the prompt
after a search, and "search for that text" might make it search again for a text it did not find.

## The revision tested (2026-12-30)

Every run below was answered by revision `817f74a4`, the merge of A. The architect read it from the host around each run and it never changed.

| Run | UTC | Read before | Read after |
|---|---|---|---|
| Step 1 | 03:00 to 03:11 | 02:57 | 05:56 |
| Step 2 | 05:57 to 06:58 | 05:56 | 06:59 |
| BATIK | 07:00 to 07:11 | 06:59 | 07:12 |
| Fiqh check | 07:13 to 07:41 | 07:12 | 07:41 |

The host reports the revision of the deployment, not of the answering process. Two more signs say it was the same throughout: the API's not-found page
carried the same build mark at every reading in steps 1 and 2 and the fiqh check, and answers without a search whose old price is known
cost exactly 113 tokens more (10 of 10 in step 2, 4 of 4 in the fiqh check; step 1 had none, so its sign is the check call just before it).

## Results: step 1, is A followed? (2026-12-30, 03:00 to 03:11 UTC)

A was on staging. That it was the build answering was shown by a call: a question about the number of verses, a kind the old
build never searched for (0 of 114), was answered without a search for 113 input tokens more than before, the length of
the rules. Five earlier check calls on fiqh questions could not show it, because Mistral searched on all five.

178 of 178 answered, none failed. Judged from the stored records: **42 of 42** source questions had a search that ran and was
aimed at the text (34 needed). The three-words rule alone is weak: set phrases of narration match another
question's text in 447 of 1,722 pairings. With two of the three words not formula words it is 52 of 1,722 on other
texts and still 42 of 42 on their own.

The token count and the records agree on whether a search ran on every answer of the control (2,021) and of step 1 (178).

All 178 were searched (control 95 and 98). The 17 ayah-by-number questions were too, though they give no text and I had expected
that A might not reach them.

## Results: step 2, the proof (2026-12-30, 05:57 to 06:58 UTC)

The proving half twice and the agreeing sample once: 806 answers in 810 attempts, each matched to its stored record. The judging script
was written before any result was looked at and gives the control's known figures on the control.

| Mark | Control, same questions | A | Passes | Verdict |
|---|---|---|---|---|
| 1. Source answers searched, of 84 | 30 | 84 (all aimed at the text) | 68 or more | pass |
| 2. Source answers agreeing with Hydrogen, of 84 | 42 | 67 (36 and 31) | 62 or more | pass |
| 3. Letters changed, of 200 | 6 | 3 | up to 6 | pass |
| 4. 95 seconds or more, of 806 | 11 | 8 | up to 11 | pass |
| 4. Failed, of 806 | 0 (2 of all 1,414) | 4 | up to 1 | **undecided** |
| 4. BATIK | | 100 of 100 | 100 of 100 | pass |

**A has not passed as a whole: the failed requests are undecided.** They are 4 failed attempts of 810, over the 806 answers planned; the marks were set
per 806 planned, as the control's 2 are over its 1,414. Of the four failures two were errors of Mistral's own service and two ran out of the
240-second budget, as both of the control's did. That explains them and does not turn undecided into a pass.

Answers agreeing with Hydrogen on the proving half, both runs together:

| Type | Answers | Control | A | Paired p |
|---|---|---|---|---|
| Other fiqh | 172 | 54 | 53 | 1.0 |
| Hadith grading | 156 | 80 | 95 | 0.06 |
| Hadith source | 84 | 42 | 67 | <0.001 |
| Schools' rulings | 78 | 36 | 26 | 0.09 |
| Fill in the text | 34 | 24 | 32 | 0.08 |
| Ayah by number | 32 | 19 | 24 | 0.28 |
| Surah | 28 | 14 | 26 | 0.004 |
| Chapter | 22 | 11 | 14 | 0.5 |
| **All** | **606** | **280** | **337** | **<0.001** |

p: two-sided permutation test over questions, not corrected for the eight types. Agreement is not correctness: there is no answer key.

Price: median input tokens 7,321 to 9,648, median time 7.3 to 8.4 seconds.

What the records say about the searches, control to A:

| | Step 1's 178 questions | Proving half | Agreeing 200 |
|---|---|---|---|
| Searches that ran, per answer | 1.28 to 1.90 | 1.85 to 2.48 | 0.54 to 1.23 |
| Answers with a search refused at the limit | 92 of 356 to 37 of 178 | 126 to 141 of 606 | 8 to 8 of 200 |
| Searches with no Arabic in them | 30 of 455 to 9 of 338 | 28 of 1,119 to 26 of 1,501 | 4 of 108 to 2 of 245 |
| Degraded searches | 0 to 0 | 7 to 1 | 0 to 0 |

Every aimed search counted on source questions had status `ok`, none only `degraded`. A searches more, mostly in Arabic as before, and is not refused at the limit much more often.

### Against A: fiqh

- Schools' rulings fell from 36 to 26 of 78 (12 questions down, 4 up). All fiqh together: 90 to 79 of 250, p 0.29.
- All three changed letters of the agreeing sample are fiqh: 3 of its 25 fiqh questions, against 0 in the control.

The 0.09 in the table is the cautious reading. Against the control's own run-to-run noise (its two runs split on 10 of the 39 questions) a drop
of 10 has about 2 chances in 100, one-sided, if A does nothing. It is one of eight types, so it can still be chance, but both signs point the
same way, and fiqh is not called unharmed. The records do not show a
cause. On schools' rulings 7 more answers searched and 1 fewer was refused at the limit, too little to explain 10.
Among answers whose searches all came back empty, agreement fell too, from 26 of 62 to 20 of 66.

### The fiqh check: marks (accepted 2026-12-30, 07:02 UTC, before any call)

The tuning half's 126 fiqh questions, twice, with A: 252 calls. Compared with the control's two runs on the same questions. A question
without an answer or a record counts as not agreeing.

| Answers agreeing with Hydrogen | Control | Clear | Undecided | Harm |
|---|---|---|---|---|
| F1. Schools' rulings, of 78 | 35 | 35 or more | 27 to 34 | 26 or fewer |
| F2. All fiqh, of 252 | 78 | 78 or more | 66 to 77 | 65 or fewer |

Fiqh is clear only if both are clear; either one at harm is harm; anything else is undecided and reported so. Harm begins where a
drop has a chance below 0.05, one-sided, if A does nothing, given how often the control's two runs disagree. If A truly
costs 10 of 78, F1 reads clear about 2 times in 100 and harm about 63; if A does nothing, F1 reads clear only about 54 times in 100.
Valid only if every completed encyclopedia search in the run is still empty and staging did not change.

### The fiqh check: result (2026-12-30, 07:13 to 07:41 UTC)

252 of 252 answered, none failed, all matched to their records. Valid: all 635 completed encyclopedia searches were empty and staging did not change.

| Answers agreeing with Hydrogen | Control | A | Verdict |
|---|---|---|---|
| F1. Schools' rulings, of 78 | 35 (19 and 16) | 31 (17 and 14) | undecided |
| F2. All fiqh, of 252 | 78 (42 and 36) | 80 (43 and 37) | clear |

**Fiqh: undecided.** On schools' rulings 7 questions went down, 3 up and 29 stayed. The drop is smaller than on the proving half but in the same direction. Over both
halves it is 71 to 57 of 156; that sum is not a fair test, because the first half's drop is what raised the question. Fiqh as a whole did
not drop here (168 to 159 of 502 over both halves).

Beside it, without a mark: 95 seconds or more, 6 of 252 (control 2). Answers that searched, 244 of 252 (control 208). Refused at the limit, 51 answers (control 60).

### The encyclopedia search returned nothing

Every completed `search_mawsuah` call in all four runs came back empty, 2,871 of 2,871, for both models and for one-word headings as well.
The stored status was `ok`, so nothing raised an alarm (issue #623). Hydrogen searched about once and answered from what it knew; Mistral
searched two to four times and was sometimes refused at the limit. No prompt rule for fiqh can be judged until that search
works, and a run after its repair does not compare with this control on fiqh.

### Draft B, settled

Read on the tuning half only, 79 grading questions under A.

- The matching record was found for 20, in the book asked about for 18. Seventeen of those carry a grade, and Mistral gave that grade in 15. The lines about
  taking the grade from the record and choosing the matching one would fix little: **dropped**. Nothing supports "stop once a record matches": **dropped**.
- For 59 it was not found; many of these questions give only a cut-off chain of narrators. Mistral then answered "weak" 16 times, and
  Hydrogen agreed with 1. "Not found does not show that the text is weak" is **kept as the only candidate**, for at most 15 of the 79. It could cost some of
  the 21 not-found answers where both say the text is not a hadith.
- Hydrogen found no more of these records and still repeated its own letter. That part is knowledge, for fine-tuning.

Matches were counted by shared word pairs (70% or more), so these counts are close, not exact.

## Conclusion

A does what it was written for. On questions that give a text or an ayah, a search ran for 706 of 707 answers: 178 of 178 in step 1, 356 of 356 on
the proving half and 172 of 173 in the agreeing sample. That the search was for the text given was checked on source questions only: 42 of 42 and 84 of 84.
On the proving half 337 of 606 answers agree with Hydrogen, from 280, and the gain is on hadith and Quran questions.

Two things are undecided. Failed requests: 4 in 810 attempts, for 806 planned answers. Schools' rulings: they agree less on both halves, 36 to 26 of 78 on the proving half and 35 to 31 of 78 on
the tuning half. The first drop has about 2 chances in 100, one-sided, if A does nothing, before allowing for the eight types looked at. A real loss there is not ruled out.

How much of the 5.4 points A wins back on the benchmark was not measured: that takes the answer key or a full run.

## The grading line: test plan and marks (fixed 2026-12-30, before any call)

G1 to G7 were accepted at 08:05 UTC. G8 and the rules for a redone baseline came out of review, were committed at 08:06:21 before the first call (08:06:24), and accepted at 08:07.

**Outcome: not followed at step 1, taken out. See the end of this section.**

The owner chose to keep A and to test the one line left of draft B, for the Mistral id only:

> - A search that does not find a text shows only that it was not found; it does not show that the text is weak.

It is added as the fourth line of A's rules, so it goes where they go: into the calls that offer tools, never into the closing call.
An answer written by the closing call does not carry it.

**What it can change.** On the proving half under A, Mistral called a text weak against Hydrogen in 38 of 156 grading answers, and in 30 of those no record
of the text was found. (No record was found for 107 of the 156. Mistral called 31 of these weak, and Hydrogen agreed with one.) Thirty is the most it can turn. What it could cost: answers that now rightly say "not a hadith" because nothing
was found. The line was drafted from the tuning half; of the proving half only the counts in this section were looked at, to size the marks.

**Baseline: A alone, on staging, before this line is merged.** The marks compare answers agreeing with Hydrogen under the line with those under A. Mistral's
answers change from run to run: with the two runs of A there are, a true gain of 6 answers a run would be seen about 47 times in 100; with four runs
on each side, 73. That can only be put right by asking A again now. Afterwards A alone is no longer there to ask.

| Step | When | Questions | Calls |
|---|---|---|---|
| 0. Baseline | before the merge, A alone | grading: tuning 79 twice, proving 78 twice | 314 |
| 1. Is it followed? | after the merge | grading: tuning 79 twice | 158 |
| 2. The proof | after step 1 passes | grading: proving 78 four times; the agreeing 200 once | 512 |

Mistral only. A's four runs on the proving half are step 0's two and the two of 2026-12-30. The agreeing sample's baseline is A's run of that day.

**Only the line may differ.** Between step 0 and the end of step 2 nothing else that touches the searches or Mistral is deployed to staging. The repair of the
encyclopedia search (#623) goes in after step 2 or before step 0. If before, today's runs of A are no longer a baseline, and step 0 becomes tuning twice, proving
four times and the agreeing 200 once: 670 calls. Then every "under A" comes from that new step 0. The limits of G1, G2, G3 and G8 stay. G5 passes up to the
number of letters changed in the new step 0. G6 is compared with all planned answers under A, the new ones included. G5 and G6 fail from the smallest count with p below 0.05 by the same test,
worked out before step 1. The revision is read before and after each step; a step during which it changed is run again.
The searches are judged from the stored records, the letters from the answers. A question without an answer counts as not agreeing, or as changed.

| Mark | Under A | Passes | Undecided | Fails |
|---|---|---|---|---|
| G1. Followed (step 1): "weak" against Hydrogen, of 158 | step 0 | 10 fewer or more | | less than 10 fewer |
| G2. Better: grading agrees, of 312 | step 0 and 2026-12-30 | 18 more or better | 1 to 17 more | no more than A |
| G3. No harm to "not a hadith": the 32 questions where Hydrogen says so, of 128 | step 0 and 2026-12-30 | no drop | 1 to 11 fewer | 12 fewer or worse |
| G4. The 21 that were right with nothing found, asked twice, of 42 | step 0 | no drop | a smaller drop | a drop with p below 0.05 |
| G5. Letters changed, of the agreeing 200 | 3 | up to 3 | 4 to 9 | 10 or more |
| G6. Failed attempts, over 670 planned answers | 4 over 1,236 | up to 2 | 3 to 7 | 8 or more |
| G7. BATIK, run by those who keep it | 100 of 100 | 100 of 100 | | fewer |
| G8. No false soundness: called sahih or hasan where Hydrogen says weak or "not a hadith" (41 questions), of 164 | step 0 and 2026-12-30 (11 of 82 there) | no rise | 1 to 9 more | 10 more or worse |

- G1 fails: stop, take the line out, the proving half is not asked again.
- The limits of G1, G2, G3 and G8 are the smallest differences with a chance below 0.05, one-sided, if the line does nothing, from how often A's two runs disagree
  (on the proving half 27 of 78 questions for agreeing, 16 for "weak" against Hydrogen, 12 of 32 for "not a hadith", 7 for false soundness). Those of G4 to G6 are Fisher's exact test, one-sided.
- G4 are the 21 tuning questions where A found no record and matched Hydrogen's "not a hadith". They were picked for being right once, so some will change by
  themselves: in the two control runs 15 and 14 of them were right. They are compared with A's repeats in step 0, never with 21 of 21.
- Which runs G6 counts under A: only those before step 0, that is step 1 and step 2 of A and the fiqh check, 4 failures over 1,236. Step 0's one failure over 314 is
  left out, because the mark was accepted before step 0 ran. With it the limit would be 7 and not 8, so exactly 7 failures would be reported with that remark. Only if the
  baseline is taken again after #623 are all runs under A counted.
- G8 guards against the worse mistake. "Not found" does not mean weak, and it does not mean sound either. G1 would count a move from weak to sound as success.
- G3, G4 and G8 pass only without any change for the worse, which chance alone breaks about half the time. An undecided there is likely, and is reported as undecided.

**What follows.** The line stays only if G1 and G2 pass and no mark fails. If G2 is undecided the line has not been shown to help, and it is taken
out unless the owner says otherwise. A is not judged again here. Taking it out means the line, the header of its file, the comments in `agent.ts` and `route.ts`, and the
statements in `arch.md` and `self-hosting.md`; these notes stay.

Reported beside the marks: where the former "weak" answers go, found and not found apart; how often a record was found, "weak" answers where Hydrogen also says weak (11 of 18 agree under A), searches and refusals per answer, answers
of 95 seconds or more.

### Step 0, the baseline: done (2026-12-30, 08:06 to 08:54 UTC)

A alone, revision `ab1e1c53` (the rules of #615; everything since is notes). A check call cost exactly A's 2,679 tokens. `develop` and the API's build mark were the same at
the start, between the two legs and at the end. 314 of 314 answered in 315 attempts; one failed at the 240-second budget and was answered when asked again.
Nothing here changes a mark; it fills in the numbers the marks refer to.

| Mark | Under A, run by run | Sum | Passes | Undecided | Fails |
|---|---|---|---|---|---|
| G1. "Weak" against Hydrogen, tuning, of 158 | 17, 24 | 41 | 31 or fewer | | 32 or more |
| G2. Grading agrees, proving, of 312 | 43, 52, 46, 47 | 188 | 206 or more | 189 to 205 | 188 or fewer |
| G3. "Not a hadith" agrees, of 128 | 17, 23, 19, 23 | 82 | 82 or more | 71 to 81 | 70 or fewer |
| G4. The 21, asked twice, of 42 | 15, 14 | 29 | 29 or more | 21 to 28 | 20 or fewer |
| G8. False soundness, of 164 | 6, 5, 5, 9 | 25 | 25 or fewer | 26 to 34 | 35 or more |

The first two runs in G2, G3 and G8 are those of step 2 of A. Of the 21 that were right once, 15 and 14 were right when A was asked again: judged against 21 they
would have looked like harm with nothing changed.

Slower than before: 19 of the 314 answers took 95 seconds or more, against 2 of the 156 grading answers earlier that day, with the same build. So that count moves with nothing changed,
and it is compared with nothing here. The same could raise G6: a slow hour brings more answers near the 240-second budget. The mark stays as it is.

### Step 1: the line is not followed, and it comes out (2026-12-30, 23:53 UTC, to 2026-12-31, 00:16 UTC)

Revision `9cc76a39` (the merge of #626). A check call cost 2,706 tokens against A's 2,679, so the line was in the prompt. `develop` and the API's build mark were the same at
the start, between the two legs and at the end. 158 of 158 answered in 159 attempts; one failed (status 500) and was answered when asked again.

| Mark | A alone | With the line | Passes | Verdict |
|---|---|---|---|---|
| G1. "Weak" against Hydrogen, tuning, of 158 | 41 (17, 24) | 40 (20, 20) | 31 or fewer | **fails** |
| G4. The 21, asked twice, of 42 | 29 (15, 14) | 32 (15, 17) | 29 or more | clear |

- Beside the marks: grading agrees with Hydrogen in 87 of 158, 85 under A. Mistral answered "weak" 48 times with the line and 48 times without it.
- By the rule fixed before the test, step 2 was not run, so G2, G3 and G5 to G8 are not judged, and the line is taken out. The rules of #615 stay.
- The searches, from the stored records (all 158 matched, same letter and same input tokens). The line speaks of texts that were not found, and there too nothing moved:

| Tuning half, 158 answers | A alone | With the line |
|---|---|---|
| No record found | 121 | 119 |
| of these called weak | 36 | 37 |
| of these against Hydrogen | 32 | 32 |
| Record found | 37 | 39 |
| of these called weak against Hydrogen | 9 | 8 |
| "Weak" where Hydrogen says weak, of 12 | 7 | 8 |
| Searches run per answer | 2.75 | 2.72 |
| Answers with a search refused at the limit | 81 | 87 |

- 5 of the 158 answers took 95 seconds or more.
- What this shows: with this sentence, in this place, there was no measurable change in how often Mistral calls a text weak. A's two runs alone were 17 and 24, so a small
  effect would not be seen. It does not show that no wording could work.
- The proving half was not asked with the line, so a later attempt can still use it, with the four runs of A as its baseline while nothing that touches the searches or
  Mistral changes.

## Next Steps

1. A stays on staging (the owner, 2026-12-30). A has no switch of its own, so a release of `develop` carries its code
   there, but it does nothing: the Mistral id is not configured in production and answers 503 before the facilitator runs. The decision about production has to come before that id is turned on there.
2. The grading line is settled: it was not followed and is taken out. No other line of draft B is left.
3. The encyclopedia search is being repaired (issue #623). Then ask the fiqh questions again: any fiqh result until then is about a search that finds nothing.
   It needs a new baseline without A.
4. Fine-tuning, later: the grading and fiqh answers Hydrogen gives without finding a source are knowledge. The paired answers and searches are kept privately, by question.
