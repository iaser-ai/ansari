# bugfix-651: one log call, one physical line (apps/api)

## Investigate
- Reproduced on Node 22 (the image's version) and Node 26. The issue's sample command, seven short
  fields, prints one line on both. What breaks a line: fields longer than about 72 characters
  together, or a list of more than six items, anywhere in the fields. The short-circuit line has six
  fields and breaks by length.
- Cause: `write` in `apps/api/lib/report/index.ts` hands the fields to the console as an object, and
  the console formats with its default break length. `report`'s lines go through the same function.

## Decision
- The fields stay an object, with a hidden print form (`nodejs.util.inspect.custom`) that Node uses.
  Turning them into text was rejected: `apps/eval`'s capture keeps the string arguments of a line and
  drops objects, so text would have put the fields into its stored results, and tests in
  `apps/api` read the fields as an object (`ip-rate-limit`, `history-limit`, `citable-documents-db`, others).
- The console's own limits (depth 2, 100 list items, 10,000 characters) are kept, so a line holds
  nothing it did not hold before.
- A line end in the text, or in a string given as the whole fields, is now written escaped.

## Found, not changed
- apps/auth and `packages/auth` write some lines the same way, and its alert lines are long enough to
  break. They call the console in many places with no function in common, so it is not the same
  small change.
- apps/whatsapp and apps/mcp write one JSON object per line.

## PR
- PR #652. Gemini, Codex and Claude approve; nothing was changed after the reviews. Claude suggested
  making the hidden property configurable: it would not help, since a frozen object is refused either
  way and setting the same value again is allowed.
- One cost, named by Claude: a record with several very long strings is now one very long entry, which
  Railway may cut, where before it was split. The fields written today are short.
- Still to do after the merge: read one long warning in staging's Railway log as a single entry.
