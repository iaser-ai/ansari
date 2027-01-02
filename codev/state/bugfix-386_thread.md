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

## 2027-01-02, fix

- `soundItems` (`kalemat-response.ts`) keeps the items that pass the tool's own check and counts the
  rest. No sound item left: `invalid_body`, as for a wrong body.
- Quran labels (`quran_chapter`, `quran_page`, `quran_range`) go first, by type and unreported. What
  remains and is not a whole verse is malformed, an id that is not `N:N` included: if Kalimat changed
  its id format, silently keeping nothing would be this same bug again.
- So labels beside only malformed verses degrade; they do not answer "no verses found".
- The report carries `droppedItems`, in Sentry's extras and at the end of the log line, and only when
  there is a number. Every other degraded line is as it was.
- Also fixed: a `gradeEn` that is not a string threw inside `.trim()` and lost the whole call.
- Without the fix 50 of the 87 cases in `kalemat-response-shape.test.ts` fail; with it all pass.
- Also fixed, as the architect agreed: #479 turned `degraded — errorClass=` into a literal
  `degraded %s errorClass=` in the log line. No scan refuses a dash (seven other lines have one), so
  the dash is back. The Sentry message is unchanged. Alert rules in the Railway and Sentry
  dashboards were not checked.

## 2027-01-02, pr

- Build and the tests of `apps/api`, `apps/auth`, `apps/eval` and `apps/frontend` pass on the final
  code (porch's checks). Nothing was asked of the live provider.
- PR #654. Reviews: gemini APPROVE, claude APPROVE, codex REQUEST_CHANGES. Codex's two points, answered
  without a code change because the issue decides both:
  - *Partial drops do not advance the facilitator's degraded counter.* Decision 3: a call that still
    returned sources must not advance it. The report with `droppedItems` is what makes a drop visible.
  - *The required fields rest on version 1 counts.* The decision was made knowing that. A count on
    version 2 needs the real key, so it is the architect's to order. If a required field is absent on
    some version 2 items, those items are dropped and each such call is reported, so it would show.
- Codex's second point is settled: the architect measured version 2 on 2027-01-02 (148 searches, 652
  items; none would be dropped as malformed). The figures are in a comment on the issue.

## 2027-01-02, merge

- The owner approved the merge at 07:27 UTC (ruling main-28).
- For whoever works on verse ranges next: `search-quran.ts` leaves out `quran_range` items by type
  (`LABEL_TYPES`) before it checks the rest, and `kalemat-response-shape.test.ts` expects "no verses
  found" for `quran-verse-range.json`.
- Not checked: alert rules in the Railway and Sentry dashboards that may match the old log line text.
