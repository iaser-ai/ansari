# bugfix-586: Google's button flickers when the sign-in sheet opens (web)

**Investigate.** Reproduced with a production export of the unfixed code, served to a throwaway
headless Chrome in place of staging's files (CDP `Fetch`, local to that browser, as in bugfix-497;
Google draws its real button only on an allowed origin). No click, no sign-in.
Google puts one wrapper in our host. It holds the stand-in and, below it, the iframe. For about 33 ms
the iframe has its size and the stand-in is still there, so the host is 64 px tall instead of 32. Our
frame centres it and scales it from its centre: everything jumps up 23 px and two buttons show.

**The clip.** Google's iframe is larger than its button (6 px above and below, 10 px at the sides,
by negative margins), and its focus ring is drawn there. A frame that always clips at the button's
height would cut the ring. So the clip has to depend on what Google has drawn.

**Fix (layout only).** The frame and the scaling start from the top, so whatever Google adds below moves
nothing above. While two buttons are present, and only then, the host is clipped from below by the second
one's height. Both heights are measured, so a taller form fits too. The measurement is applied with
`flushSync` in the `ResizeObserver`, which runs before the browser paints; a plain update came a frame late.

**The wait before Google's script answers** (about 1 s) is no longer a hole: the existing frame has a flat
tint in the pill's shape (`waitingFill`), decided with the architect. No element, no words, nothing to
press; it goes with Google's first button, or with the whole frame when the script fails.

**Checked** frame by frame (screencast) at 1200, 390 and 320 px, in English, Indonesian and Urdu, light and
dark: no frame with two buttons, nothing outside the button's place changes at 1200 and 390. The labels are
scaled down only at 320, not at 390. Focus ring and hover look as before.

**What remains is Google's.** For about 50 to 80 ms its iframe shows the logo without the label, then
the label in another typeface, a few pixels over. At 320 px its final label can be wider than the
stand-in's, so the button gets up to 2 px lower in height. Neither can be hidden without covering Google's button.

**A trap.** A `requestAnimationFrame` logger reads the page before `ResizeObserver` callbacks run in the
same frame, so it logs the clip one frame late. Judge by painted frames.

**PR #587, review.** codex APPROVE. gemini and claude REQUEST_CHANGES, both for what the architect's own
review found: any excess of the host over the iframe counted as a second button, so a pixel or two of
spacing or zoom rounding would have cut the final button away for good. Now it counts only from half the
iframe's height; a doubtful case cuts nothing. (claude also saw failing tests: it read the tree while the
old rule was put back on purpose, to prove the new cases fail on it.)

**A second one, from claude's note.** Changing the frame's height inside the `ResizeObserver` made Chrome
report "ResizeObserver loop completed with undelivered notifications" on the page at 320 px, where the label
is scaled down. The unfixed page had none. Only the clip and the tint, which change no size, are now applied
before the paint; width and height follow in a plain update, as they did before this fix. No such error in
any of the nine configurations, all run again on the final build.

**Second review round, on the changed code.** gemini, codex and claude APPROVE. From claude's notes, at the
architect's word: the flush before the paint now runs only when the clip or the tint really changed, so a
callback that brings only a width goes through a plain update. Three configurations looked at again after
that: the swap is clean and the page reports no error.

**Approved.** The owner approved the `pr` gate (22:09 UTC, 2026-12-26), the waiting tint included. CI was green on
the code. Not checked before the merge: Safari, Firefox, a real phone, a real sign-in.
