# Plan 484, round 2 (phases 6 to 8): answers

All three asked for changes. Every point was taken; the two partly taken are marked. Amendment 1 of the plan is rewritten.

## Raised by more than one reviewer

- **The undo of a guest's save could wipe a log-in** (Codex, Gemini). Every save and clear goes through one queue, and a
  guest's save, check and undo are one step of it. This is the smallest part of #535's queue.
- **The 10 and 30 seconds had no design** (Codex, Gemini). A tap waits 10 seconds; the sign-up lives 30; what arrives after the
  tap gave up is never put in place. One set of credentials for each visitor, used by every retry, so a
  lost or late answer makes no second account.
- **Files missing from the tables** (all three). All named, with a list for the whole amendment.
- **The composer's contract** (all three). `onSend` may answer `send` or `keep`; the field keeps its text until `send`; other
  texts come back through `restored`.
- **The storage error's text** (Gemini). The fixed message, in phase 6.

## Codex

- **`askGate` as a state machine.** Written out: its states, the order `mayAsk` works in, and each way out.
- **Phase 6 leaves a visitor unable to ask.** `ask()` makes the guest itself until phase 7 puts the card in front.
- **Cut the phase 5 walk.** **Partly**: it is built history and stays as the record; phase 8 is the one still to run.

## Gemini

- **The visitor's card against the per-account step.** The host owns the visitor's agreement, the step does not mount
  meanwhile, and it then starts from the server's answer.
- **Reading a session another tab saved.** `readStoredSession()` on `useAuth()`.
- **"Checking" apart from "asking".** Two states in the home screen and the thread.
- **"Log in" from the card, and leaving by a route.** A mark on the question, and a rule on the path.
- **The `sub` helper, the loop on a second 401, and the signed-out thread.** In phase 6: a session that dies within a minute of
  being resumed is not resumed again.

## Claude

- **The visitor's card would show "Log out" and "Delete account".** The card is told whom it is for, with a table.
- **A map from criteria to proofs.** Added, the two that are not unit tests included.
- **Stale comments in the source.** Phase 8's criterion now covers comments.
- **"Do not merge between 6 and 7".** Said, and phase 6 no longer breaks asking.
- **Which phase removes the "Continue as guest" strings.** Phase 6.

## From the architects, in the same revision

- Ruling main-17: one PR; the line about the server half is gone.
- App architect: no cost for people who have agreed, as a criterion with a test.
- Security: the `sub` check on a resumed session, and storage put back after a failed check.
