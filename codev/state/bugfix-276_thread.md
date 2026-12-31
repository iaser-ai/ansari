# bugfix-276

**Issue 276 was found already fixed.** The guest password generator redraws a candidate that
matches a penalised pattern since `1c945c65`. Measured over 10,000,000 draws each, scored with the
auth package's own function: before that commit 29 draws scored 4 (29 of 10,000 batches of 1,000,
one test-file run each); on develop none scored below 6. The service accepts 3, and neither version
drew a password it refuses. The architect closed the issue by hand; nothing in `lib/auth` changes here.

**What this branch does instead** (architect's word): the display patterns that clean an answer read
a run of spaces once, and the citations test that had a 1 s wall-clock limit no longer has one.

- The architect named four patterns: `LK_ID_BRACKETED`, `LK_ID_LOOSE`, `PENDING_LK_ID`, `MARKS`.
  Two more had the same shape and got the same change: `PENDING_MARK` (same file as `MARKS`), and
  `LK_ID`, whose text the others are built from.
- A plain `(?<![ \t])` before the leading space is wrong: in `(LK id 1, LK id 2` the first match
  takes the space after the comma, so the second starts right after a space and is lost. The leading
  space is an optional group instead, so a match may also start with no space at all. The comparison
  test catches the plain form.
- `ID` was built by replacing the first `(` of `LK_ID`'s source, which a new group in front broke; it
  now names the capture group.
- `lib/space-runs.test.ts` keeps the old patterns as the reference. It compares matches, groups and
  output over every string in the test files and fixtures (and each beginning of it, as a stream
  shows it) and over generated texts; then it compares CPU time for a run 16 times as long.
  Under the bar of 64: new at most 19. Over it: old at least 134. Fourteen busy processes beside it
  did not move either. With develop's sources in place all 8 growth tests fail (148 to 249).
- Hermes, no device: the macOS framework of the version the app ships (260318099.0.5) ran the same
  comparison on 432,880 texts, 0 differences; old x233 to x258, new at most x19. Not run on a phone.

**Reviews of PR 619.** Gemini APPROVE, Claude APPROVE, Codex COMMENT with no key issues. Taken: the
corpus reads text files only, and the growth check says it relies on one process per test file.
Kept: the assertion that the old patterns stay over the bar, which shows the measurement can fail;
`git ls-files` in a test, which other packages here do too. The CI run on the reviewed commit passed
the frontend and end-to-end jobs.

**Merge.** CI passed 8 of 8 on `a5697be6`, first run. The owner approved the `pr` gate on 2026-12-31 at
08:33 UTC, relayed by the architect. The Hermes run used a macOS build from Maven Central, fetched
without asking first; its checksums were compared only afterwards, and it is deleted. Ask before
running a downloaded program.
