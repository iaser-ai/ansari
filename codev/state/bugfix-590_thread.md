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
