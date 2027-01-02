# PIR Plan: Quran text in an answer comes from a search, not from memory

## Decisions for the reviewer

1. **Option 1, the prompt rule, now.** The check in code (option 2) is not built unless the measured run misses its marks. Its design is settled below, so that would be a small second step.
2. **One code change goes with the rule: a search for a verse range returns the verses.** Without it the rule would stop Ansari quoting Al-Fatihah in Arabic (see "Why the rule needs the range search").
3. **The rule costs about one more search, and the model call that goes with it, on a follow-up that quotes a verse again.** The marks below say how much slower is acceptable.

## Understanding

The prompt tells the model to give a verse's "ayah number, Arabic text, and translation" (`apps/api/lib/ai/prompts/facilitator.ts:25-26`). It says hadith may come only from search results (`:28-29`). It says nothing about where Quran text comes from.

Three things push the model towards its memory:

- **On a later turn the earlier search results are gone.** Only the earlier answer is replayed (`lib/facilitator/history.ts`), so a model that quotes the verse again copies its own text or recalls it.
- **When a search is unavailable**, the prompt says to continue with "your own knowledge" (strategy 10).
- **A verse next to the ones it found.** In the #393 runs flash searched, received 17:23, and added 17:24 from memory.

### Earlier work: #98

In September PR #101 wrote a much longer rule for the same problem. With it, a weak Gemma model searched on 19 of 19 requests for a verse; before, it had searched on 4 of the 12 that were asked both times. The owner closed it unmerged because the evidence was only from Gemma, and Gemini was thought to verify reliably. #393 has since measured Gemini not doing so, and this issue was started on that evidence. I take two things from #98: the rule says it applies however sure the model is, and there is no code that decides from the question when to search (the owner rejected that). I leave out its length and its hadith part.

## Proposed Change

### 1. The rule

It goes in the shared prompt straight after the hadith paragraph. That is above the citation heading, so WhatsApp gets it too. Proposed text:

> QURAN TEXT COMES FROM THE SEARCH, NOT FROM MEMORY:
> - Write the Arabic of a verse only by copying it from a search_quran result you received for the current question. This holds however well you know the verse, and also for a verse you quote only in passing.
> - Results from earlier questions are no longer available to you. To quote a verse again, search for it again.
> - To get a verse you can name, search for its reference and nothing else, such as 2:255. For consecutive verses or a short surah, search for the range and nothing else, such as 112:1-4. One search returns up to ten verses.
> - If you have no search result for a verse (it was not found, the source is unavailable, or you can make no more searches), give its reference and explain its meaning in your own words, without the Arabic.
> - A verse that stands inside a hadith or tafsir passage you are quoting may stay as part of that passage.

- It is worded as a condition on what is written, not as an order to search. The prompt also reaches the closing call, where no tools are offered, and Mistral has failed there by calling tools anyway (#605).
- It covers the Arabic only, as the issue does. Translations stay as they are.
- The comment above the prompt cites #394 and the #393 figures, as `apps/api/CLAUDE.md` asks.

### 2. A range search returns the verses

**Why the rule needs it.** The facilitator refuses a fourth `search_quran` in a row (`agent.ts:206-213`), and a range query returns only a label with no verse text. So a model that obeys the rule could fetch three verses at most. Al-Fatihah has seven, Al-Ikhlas four. Raising the limit instead would loosen it for every kind of question.

**What changes in `search-quran.ts`.** When Kalimat answers with a `quran_range` item (id `2:1-5`), the tool looks up each verse by its reference, all at once, and returns them as ordinary `Quran 2:1`, `Quran 2:2` … results.

- At most ten verses. For a longer range it returns the first ten and tells the model which were left out.
- Each lookup gets one attempt of at most 10 seconds, and counts only if the returned id is the verse asked for. A missing verse is named to the model. If none arrive, the call fails as "temporarily unavailable", as today.
- The range comes from Kalimat's own item, and is used only if its first verse, such as `2:1`, is written in the query. This is needed: asked for `Quran 94:4`, Kalimat answers with the range 106:4-4, the wrong surah. Such an item is left out, never turned into verses.
- The tool's description says that it accepts a reference or a range, written alone: `94:4`, not `Quran 94:4` or a surah's name.
- The model sees one tool call. No API response changes shape; a range can now give ten source documents where other searches give up to five.

**With #386**, which leaves `quran_range` items out and starts today in another builder, in the same file: this handles them first, and a range that cannot be expanded is still left out. Whichever lands second adapts the one test they share. I do not do the rest of #386 here.

### 3. Harness additions, to measure it

- **Question set `v2.json`**: v1 unchanged, plus about six questions: Al-Ikhlas and Al-Fatihah in full, 2:1-5, a passage longer than ten verses, and two more conversations that quote a verse again. It becomes the default set.
- **Report**: tool calls, `search_quran` calls and median time, separately for first turns and follow-up turns. Today these are only averaged over everything.
- **Models**: `inkling` and `mistral` accepted in `--models`, through the facilitator's existing `provider` option. Today only Gemini models can be run.
- **`--budget-ms`**, so that the closing call can be provoked and checked.

## How the cost and the effect are measured

The architect runs it, since it needs real keys. I hand over the exact commands. **Baseline and rule are both run again**, because the prompt and Kalimat's API have changed since #393. The baseline is this branch with the rule and the range search taken out, so both sides have the same questions and report.

**Gemini, full set:** `gemini-3.7-flash` (production) and `gemini-4-hydrogen` (staging), as the architect read them on 2 January; three baseline/rule pairs, alternating, one conversation at a time. For two models that is about 650 requests, roughly 2.5 hours and 13 US dollars, from #393's times and its unconfirmed prices.

**The other models that can answer:** `gemini-3.1-pro-preview` (the fallback, by the code's default), Inkling (the rescue) and Mistral (the benchmark id, on staging only). The Quran and follow-up questions, once each way, plus a few Mistral requests forced into the closing call. `gemini-4-argon` is left out: #393 rejected it.

Marks, fixed now, for flash and hydrogen, each over its three runs:

| Measure | Mark |
|---|---|
| Quotes of a verse no search returned | 0 |
| Quotes not from a search in the same turn | 0 |
| Failed quotes (wrong text or wrong reference) | No more than baseline |
| Expected verses quoted correctly | No fewer than baseline |
| Quran quotes per answer | At least 90% of baseline, so the rule does not pass by making answers quote less |
| First turns: tool calls per answer | At most 0.3 above baseline |
| First turns: median total time | At most 15% above baseline |
| Follow-up turns: tool calls per answer | At most 1 above baseline |
| Follow-up turns: median total time | At most 5 seconds above baseline |
| Errors and budget syntheses | No more than baseline + 1 |

For scale, in #393 a search took about 1.1 s, and flash's follow-ups took 3.5 s without a search (one turn) and 6.5 s with one (median of four).

For the other three the figures are reported, with one mark: no request fails that passed on the baseline.

If a mark is missed I may reword the rule once and run the rule side again. If it is still missed, I bring the cases to the architect and do not call it good enough myself.

## Why not the check in code now

- **It could not stop a wrong verse without slowing every answer.** Answers are streamed. To check before showing, the whole answer must be held back: in #393 flash's first words came at 4.9 s and its end at 9.8 s (medians), so people would wait about twice as long to see anything.
- **As a monitor afterwards it only counts.** It would show a later drift, which is real value, but the harness shows the same before a model is deployed.
- **It needs a person to read its findings.** The comparison is about 1,300 lines, and its first versions flagged dozens of correct quotes.

**What the rule cannot do:** it makes quoting from memory rare, it does not make it impossible. If you want production watched whatever the run shows, choose option 3.

**If it is built:** the four files (`arabic.ts`, `answer.ts`, `quran-refs.ts`, `score-quran.ts`) move to a shared package, `packages/quran-quotes`, used by both `apps/eval` and `apps/api`. They are pure functions, so they move as they are. A copy would drift.

## Files to Change

- `apps/api/lib/ai/prompts/facilitator.ts:1-6, 31` — the rule, and the comment with its evidence
- `apps/api/lib/tools/search-quran.ts` — range expansion, tool description
- `apps/api/tests/facilitator-prompt.test.ts` — the rule is present once, above the citation heading, and in the WhatsApp prompt
- `apps/api/tests/kalemat-response-shape.test.ts` — range cases, from the recorded fixtures
- `apps/eval/run.ts`, `apps/eval/lib/report.ts`, `apps/eval/questions/v2.json`, `apps/eval/README.md` and their tests — harness additions
- `codev/resources/arch.md` — at review: the rule and the range search

## Risks & Alternatives Considered

- **How version 2 answers a reference** (nine searches by the architect on 2 January, each asked once):

  | Query | Answer |
  |---|---|
  | `112:1-4`, `1:1-7`, `2:1-5`, `2:255-270` | The range item asked for |
  | `94:4` | 94:4 |
  | `94:5 94:6` | Both verses |
  | `Quran 94:4` | Range 106:4-4, **wrong** |
  | `Surah Ash-Sharh 94:4-6` | 94:4 and 94:6, **94:5 missing** |
  | `Surah Al-Ikhlas` | The surah's name only |

  So a range written alone works, and words around it do not. The rule and the tool's description both ask for the reference alone. A model that adds words can still get an incomplete answer, and the rule then allows it only the verses it received.
- **More requests to Kalimat:** up to eleven for one range search. Staging's key allows 600 a minute and 100,000 a day, so this is far inside it. Production's key was not read.
- **Answers may quote less Arabic.** The marks on quotes per answer and expected verses are there to catch it.
- **The prompt grows by about 250 tokens per model call.** The #611 benchmark script stops when input tokens differ from those it stored, so its reference figure must be reset after this is deployed.
- **WhatsApp is not in the harness.** It gets the same rule; I ask for two WhatsApp questions on staging.
- **Rejected: the model writes only the reference and the server inserts the verse.** It is the only real guarantee, but it changes streaming, stored answers and every client.
- **Rejected: keep earlier search results in the history.** It would save the repeat search, but every later turn would carry them, and #70 removed tool parts from stored history on purpose.

## Test Plan

- **Unit, no keys:** the prompt tests above. For a range: all verses in order; more than ten; one missing; one answered with a different verse; all failing; and a single reference or a topic still making exactly one request. For the harness: the new options, and the first/follow-up split on a hand-made run.
- **The closing call:** the existing Mistral and budget tests still pass. Live behaviour is checked with `--budget-ms`.
- **Measured:** the runs above, before `dev-approval`. Their reports are committed and the results table goes in the PR. `selfcheck.ts` is run on each results file, so that "no failed quotes" means something.
- **By hand at `dev-approval`,** on a worktree with keys:
  1. Ask "What does the Quran say about relief after hardship?", then "Write that verse again in Arabic". The second answer runs a Quran search.
  2. Ask for Al-Fatihah in Arabic. All seven verses appear, each with its source.
  3. Ask for 2:1-20 in Arabic. The answer gives verses it fetched, and no Arabic for any it did not.
