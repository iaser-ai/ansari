# pir-394: Quran text in an answer comes from a search

## 2027-01-02, plan

- Plan: option 1 (prompt rule), plus expanding a verse-range search into its verses. The check in code waits for the measured run; if built, the comparison moves to a shared package.
- #98 / PR #101 (closed unmerged, September) wrote a longer rule for the same problem. It was shelved because its evidence was from Gemma only. #393 supplies the Gemini evidence.
- Found while planning: the facilitator refuses a fourth `search_quran` in a row, and a range query returns a label with no text. A rule alone would therefore have stopped Ansari quoting Al-Fatihah in Arabic.
- Found while planning: a later turn does not see earlier search results, only the earlier answer. That is why the follow-up quotes in #393 had no search behind them.
- Read from the recorded #393 results, no model called: on version 1, `Quran 94:4` returned 106:4, while `94:5` alone returned the right verse. Version 2 has to be asked before building.
- The architect asked version 2 nine searches, once each. A range or reference written alone works. `Quran 94:4` still returns 106:4, now as a one-verse range, so a range is expanded only when its first verse is written in the query. Otherwise the change would have served the wrong surah's text.
- Models: production gemini-3.7-flash, staging gemini-4-hydrogen, fallback the code's default (architect, 2 January).
- #386 starts today in another builder and edits the same file, `search-quran.ts`.
- Nothing is built before the owner's word on the plan.
