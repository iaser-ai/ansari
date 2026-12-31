# Spec 263, review round 1: answers

All three asked for changes, and I agree with nearly all of it. The spec is revised.

**Not every flow has a mock to break (all three).** Agreed. The scope now has a table naming each flow's fault, which may come from the mock, the static server or a script the harness puts in the page. A fault test passes only when the flow stops at the assertion the table names, so a bare "it failed" is not enough.

**The keyboard checks rest on unverified facts (all three).** Checked on this branch with Playwright 1.66.1's WebKit and an iPhone profile: the pointer is coarse, a tap shortens the shell from 659 to 343 points, it lets go by itself after the 0.7 s limit, and with the visible area faked at 400 it holds until blur. The spec now asks for the hold past that limit, and for the sheet to be measured against the shortened shell.

**`?kb=` (claude).** Not used, and the spec says why: with it the shim does not listen for the field being left, so the restore could not be shown.

**The mock must check who is asking (codex).** Added: bearer required, each account sees its own data only, and the question after a log-out is shown to come from the first guest.

**Environment scrub, ESLint and git ignores, turbo outputs, CI contract, selector policy, Caddy, draft languages (gemini, claude).** All added to Contracts or Assumptions.

**The 20 runs should not export 20 times (gemini).** Agreed; the plan runs the export once and Playwright repeatedly.

**Cuts.** Fault tests run in one project only, as suggested. Two cuts are declined. The reading pages keep their fault test, since the architect asked for every flow to be shown able to fail, and it is one quick test. Ask stays in the WebKit project, because reading a streamed response is browser code and Safari is what iPhone readers use.
