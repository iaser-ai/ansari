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
