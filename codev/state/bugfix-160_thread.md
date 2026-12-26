# bugfix-160: source lists titled "References" or "Sources"

- The issue names the prototype; the code now lives in `apps/frontend/lib/citations.ts`. `CITATIONS_SECTION` is also what `document-citations.ts` reads, so the fix is in that regex and both paths follow it.
- Root cause: the regex named only "citations", and a plain `exec` takes the first match. Now three words, and a lookahead that refuses a heading with another one after it.
- `PENDING_HEADING` (the streaming hold-back) knew only "citations" too: "**Sourc" would have flashed before being cut. Its prefixes are now built from the same word list.
- Known limits, both following from "cut at the last heading": an answer with two lists in a row ("Citations:" then "Sources:") keeps the first one on screen; and an answer whose only such heading is a mid-answer "## Sources" loses what follows it, as "## Citations" always did.
- Proof: 23 of the new cases fail on the old `citations.ts`, all pass on the new one.
