# bugfix-623 thread: the fiqh encyclopedia search returns nothing (issue #623)

## 2026-12-30, investigate

**The issue's likely cause is wrong: the ids are right.** Usul's public book lookup
(`GET https://api.usul.ai/search/books?ids=…`, no token) names book `pet7s2sjr900zvxjsafa3s3b`,
version `MT3i8pDNoM`, as الموسوعة الفقهية الكويتية, and marks it searchable by meaning and by
keyword. The Tafsir ids are right too.

**Cause: Usul's semantic (vector) index holds nothing for this book, and that is the only index
our tool asks.** Measured on Usul's public in-book search (`GET /search/content`, no token):

| Book | semantic | keyword |
|---|---|---|
| Mawsuah | 0 on every query | 3,065 for الصلاة |
| Tafsir encyclopedia | 50 on every query | 1,202 |
| al-Zuhayli, al-Fiqh al-Islami | 50 | 1,361 |
| Durar fiqh encyclopedia | 0 | 314 |
| Encyclopedia of legal maxims | 0 | 550 |

- A nearest-neighbour search always has a nearest neighbour. A book in that index answered a
  total of 50 to every query tried, so an empty semantic answer means "not indexed", never
  "nothing found". Our tool reported it as "No results found", with status `ok`.
- Not known: why the index lacks the book, and since when.
- Usul's keyword search requires every word by default: 3 of 7 long queries came back empty.
  Joined with `OR` (any word, best match first), 7 of 7 had results, and the first pages were on
  the topic judging by the words they matched.
- A query in English finds nothing in the keyword index: the book is in Arabic.

**Scope:** fits BUGFIX. The Usul client, the two Usul tools, a live check script, tests.

**Rejected:** changing to another book that is indexed (al-Zuhayli). It would change the source
answers cite, which is the owner's choice, and the Mawsuah itself is still reachable.

## 2026-12-30, fix

- `search_mawsuah` asks Usul's keyword index (`/v1/content-search`), same book and version, words
  joined with `OR`. That route sends no `text`: the passage is built from `highlights`, the parts
  that matched, with the `<em>` marks removed.
- An empty answer from the semantic index is now a failed source (`empty_index`), so Tafsir can no
  longer fail silently as the Mawsuah did. Checked first: two indexed books answered 50 to all 40
  semantic calls, English, Spanish, `?` and `zzzz qqqq` included.
- **Second fault found:** Tafsir searches had been coming back empty too, a good part of them, and
  were stored as normal answers. By the rule above those were failures at Usul. By day: every
  one came back empty until early October 2026, every one since has had results, and no day has
  both. So Usul's semantic index lacked the Tafsir and then got it back. A retry would have
  recovered nothing, so none is added.
- An Arabic query that finds nothing in the keyword index is reported as a warning and stays a
  normal "no results" answer: one rare word can truly be absent, so failing the source would be
  wrong. A query in another script is not reported.
- `scripts/check-search-tools.ts` asks each tool, live, one query that must have results, and says
  whether the semantic index has the Mawsuah again.
- The old code fails 9 of the tests; the new code passes them.
- **Live check:** run by the architect with staging's keys on the fix: 4 of 4 tools passed with 5
  citable results each; the semantic index still lacks the Mawsuah. Not yet seen on staging itself:
  the architect checks that after the merge.

## 2026-12-30, pr

PR #627. Reviews of c91ce4ff: gemini APPROVE, claude APPROVE, codex REQUEST_CHANGES. Codex was right
on both points, and gemini had seen the first: a keyword result whose highlights are all blank
became a citable `[…]`, and the live check could call the semantic index "back" on results without
text. One step in the Usul client now builds every result's passage for both searches, drops a
result without words, and fails the source when none has any. Also corrected: two comments, and the
type of a page number (Usul sends a number). Not taken: telling the models that the Mawsuah needs
Arabic, which the issue leaves out.

Second codex reading, of 64bbc5a2: comments only, no blockers. The live check was run again on that
code and passed for 4 of 4 tools. The api suite passed (2,712, 17 skipped). After that only a test
changed: it no longer depends on the shell's Usul address. Open for the owner: whether the tool's
description should tell the models that the Mawsuah needs Arabic.
