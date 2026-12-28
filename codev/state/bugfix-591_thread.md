# bugfix-591: footer links stacked, home disclaimer cut off

## Against develop first (2026-12-27)

- **Disclaimer.** The device run was at `fec0983f`. `5b7254c4`, already on develop, came after it
  and measures the disclaimer's height instead of fixing it at one line. Production web export,
  8 languages at 320, 360, 390, 430 and 768 px, Chromium and desktop WebKit: 80 of 80 whole.
- **Footer.** Stacked in all seven languages but English: the rule in `lib/colophon-layout.ts`
  working. The row is 226 px; Turkish, Bosnian and Indonesian need about 275 to 285, French about
  365. The drawer is 268 px wide on every phone, so a wider phone changes nothing.

## Decision on the footer

Three options were drawn: leave it, two lines, or shorter words. The app architect chose to leave
it: one look for seven languages. Shorter words are a matter for the translation review.
So: no change to the layout or the words, only a check that the rule holds.

## What the phones showed

At iOS's largest text size the disclaimer ran off the bottom of the screen: the home screen cannot
scroll. The browser has no such setting, so the web check could not show it. Fix: the disclaimer
stops growing at 1.5 times (`DISCLAIMER_MAX_SCALE`).

Seen whole with the fix, in Urdu, Turkish, Bosnian, Indonesian and French, at the normal and the
largest text size: iOS 27.3 Simulator (iPhone SE, 375 points wide) and an Android emulator set to
320 dp wide. The Simulator does not honour Display Zoom, so 320 points on iOS was not seen.
The footer on Android at 320 dp: English on one line, the four Latin languages one link per line.

Left alone, and told to the architect: at the largest text size the greeting on the home screen is
covered by the suggestions, and the emblem reaches the status bar.

## The pull request

#594. Reviews: Gemini and Claude approved, Codex commented with no blocker. Its two points are taken:
the unit test also refuses a limit below 1, which React Native reads as no limit, and the end-to-end
check counts the disclaimer's own box among those that can cut it (shown to catch it).
The greeting at the largest text size goes to the work on the largest text size.

The owner approved the pull request (2026-12-28, 22:11 UTC). It is merged from porch's merge task.
