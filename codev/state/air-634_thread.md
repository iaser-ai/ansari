# air-634 thread

Issue #634: move `search_hadith` and `search_quran` from version 1 to version 2 of Kalimat's
search. Version 1's published end was 30 June 2026.

## 2026-12-31: implement

**Real responses first.** I have no key. The architect made 18 requests I wrote (nine queries,
each on both versions) and gave me the raw bodies. The queries are well-known texts and verse
references of my own choosing, and one nonsense string.

**What they show.**

- Same records, same order, same values on both versions, for all nine queries: five Quran
  queries with results (two topics, a verse, a verse range, a surah name), three hadith queries,
  and the nonsense query on the Quran, which finds nothing on both.
- I ran the old tools on the version 1 bodies and the new tools on the version 2 bodies: the tool
  results are equal in all nine cases. That was a one-off check, not committed.
- Version 2 always answers `{ data: { results, total_results_num }, meta }`. Version 1 answered
  a bare array or an envelope, depending on the query (#383).
- The published specification is not exact. It says `totalResultsNum` and `textHighlighted`; the
  API sends `total_results_num` and `text_highlighted`. It shows `sourceBook` as `bukhari`; the
  API sends `Bukhari`, as version 1 did. The tools read none of the misnamed fields.
- A nonsense hadith query still gets five hadith, on both versions.

**Decisions.**

- The response check accepts version 2's shape only. Version 1's shapes are refused as
  `invalid_body`: version 1 names its item fields differently, so accepting them would give
  documents with the text missing.
- The version 1 fixtures are replaced by version 2 ones, cut to one or two whole items.
- `quran_chapter` and `quran_range` items still become documents ("Quran 94", "Quran 2:1-5"), as
  before. That is #386, not this issue.
- `tool-citability.test.ts` is also changed by the open #627. I kept my change off the lines it
  edits.

**Checked that the tests can fail.** A lenient unwrap (`results ?? []`) fails 26 of 36; reading
version 1's `en_text` and dropping `getMetadata` fails 2.

## 2026-12-31: pr

- PR #639, base `develop`. The local build and the `api`, `auth`, `eval` and `frontend` test
  suites passed.
- Reviews: Gemini APPROVE, Claude APPROVE, Codex COMMENT (no verdict against; its sandbox could
  not run the tests, so it asks for green CI). No code change came out of them.
- All three noted that only the envelope is checked, not each record, so a renamed field inside a
  valid envelope would give a citable source without text. That was so on version 1 too, and is
  #386, which this issue leaves out.
- `gh pr edit` fails here on GitHub's removed Projects (classic) field and changes nothing. I
  edited the PR text through `gh api`.
- Still open: the new code has not itself called the provider. The before-and-after check on
  staging is the architect's, after the merge.
