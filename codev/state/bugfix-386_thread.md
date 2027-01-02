# bugfix-386 thread: the Kalimat tools do not check the fields of each result item (issue #386)

## 2027-01-02, investigate

**Reproduced** with the recorded version 2 responses. With `id`, `sourceBook`, `text` and
`chapterNumber` removed from the two hadith items, `search_hadith` returns a normal, citable
result titled `undefined - Chapter undefined: Belief, Hadith 54 (…) (LK id undefined)`, with no
Arabic in the document and nothing reported. The unchanged `quran-topic.json` gives a citable
`Quran 94` whose text is only the surah's name.

**Cause:** `kalematResults<T>()` (`apps/api/lib/tools/kalemat-response.ts`) checks that `results` is
an array and then casts it to `T[]`. Neither tool looks at an item before building a document.

**Who reads the degraded line and Sentry message:** in this repository only tests of `apps/api`
(`resilience`, `kalemat-resilience`, `usul-retry`, `facilitator-*`). `apps/eval` captures console
lines but counts four other phrases (`lib/score.ts`, `requestEvents`). A reader outside the
repository was not checked. So the existing wording stays, and the number dropped is added as a
field, only when there is one.

**Scope:** fits BUGFIX (three files in `lib/tools`, tests).
