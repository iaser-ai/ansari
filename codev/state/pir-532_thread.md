# pir-532: Google's web button and the sign-in lock

## 2026-12-24, plan

- Measured before planning, in desktop Chrome with dummy ids. Google runs `click_listener` even when its window was blocked. Chrome reports Google's window as `closed` while it is still on screen, so the window cannot be watched; page focus can.
- Apple JS reports a closed and a blocked window by itself, at once.
- `medium` removes the personalised form, but its label is large once scaled: 22 px at 50 px high, 19 px at 44. The plan recommends 44 for both provider buttons and lets the owner compare.
- Google's English label in Arabic (#531) is the library's placeholder; loading the library with a language fixes it. The final button needs a real client id to check.
- Safari, the iOS Simulator and the final (non-placeholder) button are not checked yet.

## 2026-12-24, plan revised after the architect's review

- "Log in" now shares the height too. Recommended 46 px, the tallest at which Google's label fits a 320 px phone in most languages (6 of 8); 50 px is shown beside it. This replaces the 44 above.
- A provider sign-in could apply its session late, over a newer one. The plan adds an abort at the 60 s limit and a guard in the auth context. The guard also covers closing the sheet mid-attempt, where the fault exists today.
