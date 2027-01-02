# pir-394: Quran text in an answer comes from a search

## 2027-01-02, plan

- Plan: option 1 (prompt rule), plus expanding a verse-range search into its verses. The check in code waits for the measured run; if built, the comparison moves to a shared package.
- #98 / PR #101 (closed unmerged, September) wrote a longer rule for the same problem. It was shelved because its evidence was from Gemma only. #393 supplies the Gemini evidence.
- Found while planning: the facilitator refuses a fourth `search_quran` in a row, and a range query returns a label with no text. A rule alone would therefore have stopped Ansari quoting Al-Fatihah in Arabic.
- Found while planning: a later turn does not see earlier search results, only the earlier answer. That is why the follow-up quotes in #393 had no search behind them.
- Read from the recorded #393 results, no model called: on version 1, `Quran 94:4` returned 106:4, while `94:5` alone returned the right verse. Version 2 has to be asked before building.
- Not checked: nothing was run against a model or Kalimat. Which models staging and production run today is an assumption, marked in the plan.
