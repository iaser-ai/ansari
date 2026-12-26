# bugfix-568: a sheet takes focus from a field that already has it

**2026-12-26, investigate.** `useOverlayFocus` moves focus to the overlay's first control two
frames after it opens, and never asked whether focus was already inside. A field reached before
that second frame lost it to Close, and the rest of the typing with it.

**Trial.** Headless Chrome on a local production export, the sign-in sheet at desktop width. The
email field is focused a set time after it exists, then an address is typed at 5 ms a key. The
script records each loss and each retype. Letters lost, before the fix and after it:

| Field focused after | Before | After |
|---|---|---|
| 0 ms | 10 of 10 | 0 of 10 |
| 100, 300, 900 ms | 0 of 12 | 0 of 12 |
| never (Close should get focus) | Close, 4 of 4 | Close, 4 of 4 |

**Fix.** In the hook, so for every overlay: focus already inside the box stays where it is. With
`land: 'box'` the box is still made focusable and ringless, because the agreement step focuses it
itself later.

react-native-web's own `Modal` also moves focus when it opens, to the scrim. The scrim is outside
the card, so it does not count as inside and Close still gets focus.

**Not settled.** The single letter one Safari probe lost with focus still in the field. Safari was
not run here; typing by hand there is the owner's.

**2026-12-26, PR #578.** Reviews: gemini, codex and claude all APPROVE, no changes asked. One note
for the owner: merging closes the issue while the Safari letter stays unexplained.

**2026-12-26, approved.** The owner approved the `pr` gate at 21:20 UTC. CI was green on the reviewed
head. Next: porch's final record, then the merge by merge commit. Safari by hand is still open.
