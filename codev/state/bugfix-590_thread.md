# bugfix-590: Android cuts the marks on the first line of Arabic and Urdu text

## Investigate, 2026-12-27

- **Why Android cuts, from React Native 0.88's source.** The Android text view draws past its box unless its
  overflow is `hidden`, and its native default is `visible`. That is what #576 read, and why it expected no cut.
  But `Libraries/Text/Text.js` gives every text a default style of `overflow: 'hidden'`
  (`defaultTextToOverflowHidden`), so in JavaScript every text is clipped unless its own style says `visible`.
- **What follows from that, if the emulator agrees:** `overflow: 'visible'` on Android changes no box, so it moves
  nothing and takes no tap. The room #576 makes on iOS is not needed.
- A selectable text on Android is still drawn by the system's text view, which clips whatever the overflow.
- `locales/offered.json` offers only English on `develop`, so Urdu is not offered yet either. The fault still
  reaches people today through Arabic and Urdu in answers, questions and conversation titles.
- **Reproduced on `develop`** on an Android 17 emulator: an Arabic question loses its fatha at the default size, and at
  the largest the sign-up title reads "انشئ" and an Urdu heading "اداب". English loses the last row of a serif g, q and p.

## Fix, 2026-12-27

- **`overflow: 'visible'` for every text on Android.** English changes only by the ink that was cut.
- **The terms card's 8 points of padding were moving its link taps on Android**: the lower third of the Terms link did
  nothing and the line above opened it. The padding is no longer needed, so it is gone there and on the blocking screen.
  iOS never had it.
- **It was not enough, and the first pictures did not show it.** Open a source from an answer, close it, and the marks
  behind were cut again. A debugger showed React Native's `onDraw` taking its cutting branch: a text that is updated and
  keeps its size has no layout for one paint. The view's flags all read healthy, since the cut is in what was painted.
- **So a text that may hold Arabic is painted once more when its updates stop.** Two frames after the update was too
  early: the sign-up title's fade commits its own updates, unseen by React, and cut it again. Hence 300 ms.
- **Cost, a streamed Urdu answer of 433 words:** about 6,100 updates of texts with Arabic, 23 repaints. English: none.
- A selected word, a scrolled source sheet and a held link survived a repaint every second.
- **For whoever tests on Android:** `uiautomator` reads the screens; letters typed by `adb` trigger the development menu
  (r reloads). Look at a screen again after something on it has been opened and closed.

## Review, 2026-12-27

- **PR #598.** The iPhone card (Simulator) and the web are pixel-identical before and after; every tap on the card landed.
- Claude approved, Codex commented, Gemini asked for changes. All three found that the repaint would undo a text's own
  `overflow: 'hidden'`; no text has one today. It now repaints with the overflow the text has. A caller's ref is no longer
  attached again at every render (Gemini, Claude).
- **Not changed:** a text whose parent renders more often than every 300 ms is never at rest and stays cut (Claude). Only a
  streaming answer is known to do so, and it comes to rest.
- The integration review had two small points: a caller's ref could keep a native text that React Native had replaced, and
  the scan test's comment claimed too much. Both done.
- **The final code on a new emulator, Urdu:** Terms and Privacy each opened its page, "Not now" closed the card and sent
  nothing, "I agree" was sent once. After closing a source the marks are whole, at the default and the largest size.
- **Flaky:** a timing test in `lib/citations.test.ts` missed its limit by 45 ms once, beside an Android build.

## Before the merge

- The owner approved the `pr` gate on 2026-12-28, 22:17 UTC.
- **Left for later:** text made selectable is still cut on Android; a link's underline can sit under the wrong words in a
  right-to-left line; holding an answer after "Select text" opens the menu again. The repaint can go when React Native's
  `onDraw` no longer cuts a text that has no layout (`useRepaint` says how to check).
