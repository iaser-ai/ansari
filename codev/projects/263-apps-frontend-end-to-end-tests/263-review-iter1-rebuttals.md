# PR 584, review round 1: answers

Gemini and Claude approved; Codex asked for changes. All of Codex's points are taken.

**Web sockets go around the block on other origins (codex).** Right. Every web socket is now blocked and fails the test: the app has none. `harness.spec.ts` proves it.

**The submitted question is never checked (codex).** Right. The Ask flow checks that it arrives as written, and a new fault changes it on its way and must stop there. The mock refuses a question that is missing or empty, and that fails the test.

**The agreement could go unrecorded (codex).** Right. The flow checks that the account has agreed when its question arrives. A new fault answers the agreement and does not keep it.

**An error in the mock kills the run (gemini, claude).** It now answers 500 and fails the test, with a harness test for it. The static server stays inside its folder and takes a malformed address.

**"Not now makes no account" is asked too early (claude).** It is asked later now: after the question was sent again and the card came back.

**`.prettierignore` (claude).** The three generated folders are added.

**The YAML anchor is unproven for pushes (claude).** Declined: GitHub reads the whole file for every event, so a bad alias would have failed the pull request's runs too.

**The sheet found by its title, `elementHandle`, the port test's closer, streams open at a reset (claude, gemini).** Left as they are. The spec allows accessible names; the handle is how the test knows that a page was replaced; the port is always taken while that test runs; closing the page ends a stream.

The suite is 36 tests now: 11 flows, 16 faults, 9 for the harness. No app file changed.
