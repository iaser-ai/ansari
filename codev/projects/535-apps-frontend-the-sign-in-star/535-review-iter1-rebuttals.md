# Review 535: answers to the first round

Nothing is disputed in Codex's three points. Each was reproduced by a test that failed, then corrected.

## Codex
1. **A renewed JWT saved late:** agreed. `write` hands the session it saved to `putRight`, which no longer takes that one for another tab's while somebody else is signed in. Tests: "a renewed JWT saved late" and "a session put back late" in `session-storage.test.ts`.
2. **The old version's tokens:** agreed. `loadSession` leaves the clear to its caller, which makes it only while the step is wanted and puts storage right if it lands late. Test: "the old version's tokens, with its read / its clear late".
3. **A deletion and the other tabs:** agreed. The session is ended in storage, and the others told, whoever this tab holds by then. Test: "a deletion that ... once its tab has moved on" in `tabs.test.tsx`.

## Gemini
- The deletion: as above.
- Forgetting Google's account though somebody else is signed in: kept. Only the next account chooser changes.
- The second, unconditional clear in `end`: kept. In a browser, storage fails for reading and clearing alike, and a phone has no other writer.

## Claude
1. **The step's timer:** agreed. It ends with the step. Test: "one that is never handed back holds up nobody".
2. **What the scan does not see:** said in the test's comment.
3 to 6. Digests inside a step and the refresh path when signed out stay as they are. The comment on setting state while rendering and the README line are done.

## From the architect's review
- A deletion's ending is not shown once somebody else has been signed in since. Test in `DeleteAccountScreen.account.test.tsx`.
- `streamChat` looks at who is held in the turn it is called in. Test in `streaming.test.ts`.

## Since then
The first correction works another way now: a session that a sign-in replaced is remembered as lost, and a step that was given up begins no write. `putRight` is as it was. The review file says why.
