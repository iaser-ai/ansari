# bugfix-160: source lists titled "References" or "Sources"

- The issue names the prototype; the code now lives in `apps/frontend/lib/citations.ts`. `CITATIONS_SECTION` is also what `document-citations.ts` reads, so the fix is in that regex and both paths follow it.
- Root cause: the regex named only "citations", and a plain `exec` takes the first match. Now three words, and `citationsSectionStart` scans forward and keeps the last match; both files call it.
- `PENDING_HEADING` (the streaming hold-back) knew only "citations" too: "**Sourc" would have flashed before being cut. Its prefixes are now built from the same word list.
- Known limits, both following from "cut at the last heading": an answer with two lists in a row ("Citations:" then "Sources:") keeps the first one on screen; and an answer whose only such heading is a mid-answer "## Sources" loses what follows it, as "## Citations" always did.
- Proof: 23 of the new cases fail on the old `citations.ts`, all pass on the new one.
- Review (codex, REQUEST_CHANGES): the first version found the last heading with a lookahead, which backtracked for most of a second on a line padded with 50 spaces. Replaced by the scan, and the heading patterns now let each run of spaces match in one place only. `PENDING_LK_ID`, older, had the same flaw in the same streaming path (8 s on 2000 spaces) and got the same rewrite. All three rewrites compared with the old patterns on a million random strings each: no difference.
- Flaky: `apps/api/tests/contract/legacy-users-contract.test.ts` failed once in porch's check (404 from its own auth server), passed alone. Unrelated; reported to the architect.
- Review round 2: gemini APPROVE, codex COMMENT, claude APPROVE. Their shared note is done: the padding test now reaches the unfinished-heading pattern (it hangs if the old pattern is put back).
- The architect accepted that two lists in a row keep the first, and asked for the documents to agree: arch.md, lessons-learned.md and the code comments that said only a `Citations` heading is cut now name all three and "last". Older plans, reviews and threads stay as the record of their time. The prompts still ask for `Citations`, so their text stays.
- Not done: Arabic list titles still show, as before. `apps/eval/lib/answer.ts` has its own copy of the heading pattern and still takes the first match.
