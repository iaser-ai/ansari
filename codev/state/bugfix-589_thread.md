# bugfix-589: the drawer and the source discs at the largest text size

## Investigate, 2026-12-27

- **Reproduced on develop**, iOS Simulator (iPhone 17e, iOS 27.3) at the largest accessibility size, against a mock.
- **"Ask Ansari" is cut**: the row is exactly 44 points tall whatever the text, and clips. The label is also wider than
  the row at that size and may not wrap.
- **The search field covers the "Questions" heading**: its slot is 44 points tall and the field in it is absolute.
- **Worse than the issue says: the past questions are gone.** The drawer's foot is pinned under a list that takes what
  height is left. At this size nothing is left, so the list is 0 tall and what follows the foot is off the screen.
- **The disc is empty**: it is 18 points tall and the figure's line height grows to about three times that, so no line
  fits the space the figure is given and iOS draws none.
- **A neighbour with the same fault: the source pill on a verse box**, a fixed 30 points.
- Nothing wrong at the foot of an answer: its pills, "View more", Copy and Share have a minimum height, not a fixed one.

## Fix, 2026-12-27

- **The drawer.** "Ask Ansari" and the search slot have a least height, not a fixed one, and the label may wrap. From a text
  scale of 1.4 the column under the search field scrolls as one, the foot at its end. 1.4 sits between iOS's largest
  ordinary size (1.35, where six questions still fit above the foot) and its first accessibility size (1.79). There a
  title may take three lines, clear of its actions button. The swiped "Delete" shrinks to its box: it broke inside the word.
- **The disc and the verse pill grow with the text.** Not the same way on both phones: iOS scales every size alike, Android
  scales large type by less than the scale it reports. A disc grown by that scale rose into the line above on Android, so
  there the figure's own line gives the height.
- **The language row wraps**: from the third accessibility size the language's own name ran off it.
- **Default size: 0 pixels differ** from develop in the drawer and an answer, on iOS, Android and the web (phone width; the
  desktop answer differed only in a row's hover fade, caught half way).
- **Two traps in comparing before and after.** Metro serves the old bundle for some seconds after a file changes, so two
  "before" runs were of the fix: look for a word of the change in the bundle first. And a least height in place of an exact
  one moved the iOS disc by a fraction of a point, which only the pixel count showed.
- **The web's large font setting changes nothing**: the app sets its type in pixels.
- **Seen, left alone:** the home screen at the largest size (the emblem, greeting, suggestions, composer and disclaimer are
  taller than the screen; needs a scroll or a redesign); in the Arabic interface an English question sits high in its bubble on iOS, at
  the default size too.
- **Not checked:** a real phone, a small iPhone, Android with Arabic.

## Review, 2026-12-27

- **Gemini approves, Codex comments, Claude asked for changes.** Taken: below the default text size the disc and the pill keep
  their size (mine shrank the disc); the words for an empty list and the first load's held rows get their own height in the
  one scroll. React Native's type file calls `adjustsFontSizeToFit` iOS only, but its Android code has it, and "Delete" is
  whole on Android at font 2.0.
- **Codex: the list in the one scroll is not virtualized.** Measured, not restructured: with 507 questions at the largest size,
  in a development build on the Simulator, the drawer opened and scrolled at once, was busy for about four seconds behind it
  and took some 300 MB more. A single list with the foot as its footer would avoid it, and would move the foot's markup.
- **Found while checking that:** a search made after scrolling down left what it found above the screen. A search now brings the
  column to its top.
- **Default size again on the final code:** 0 pixels on iOS and on the web at both widths; on Android only the status bar.
- **Second round:** Gemini and Claude approve. Codex asks for one virtualized list with the foot as its footer, for the measured
  cost above. Not taken here, and put to the architect: it moves about 150 lines of the foot's markup, the cost is only at the
  accessibility sizes and only with hundreds of questions, and the drawer answers at once meanwhile. React Native's warning about a
  list inside a scroll does not apply: it is skipped when the inner list does not scroll, and the log has none.
- **Known limit:** the 1.4 was judged on an iPhone 17e. A shorter phone shows fewer questions at 1.35, as it does today.

## The architect's review, 2026-12-27

- **The default size had been compared in English only.** Nothing wraps in the other seven languages, but the drawer did move: a
  line of Arabic or Urdu is about 30 points tall, so the ask row's new padding made it grow; the wrap moved the language
  row's text; and Android's search field is 49 points tall in Arabic, not 40. The larger padding and the wrap now apply from
  1.4 only, and on Android the field may use the gap above the heading, as it always has. Against develop: 0 pixels in all
  seven on iOS, and in Tamil, French, Urdu, Indonesian and Arabic on Android.
- **Android, 307 questions at font 2.0**, `removeClippedSubviews` off in the one scroll: every row looked at was drawn, the last
  included; a swipe and a tap at the end of the list landed on their own rows.
- **Lesson:** a default-size comparison has to cover each script, because a font's line height moves a layout without any wrap.

## Develop merged in, 2026-12-29

- #594 (the home disclaimer) and #598 (Android draws Arabic marks past the text's box) came in with no conflicts, and the PR's
  own changed lines are the same as before. Unit tests, types and the end-to-end suite pass on the merged code. #598 gives no
  text a new size, so the drawer was not looked at again on a device.
- The end-to-end suite uses fixed ports. With another run on the machine it fails almost whole with "Port 4730 … is taken" and
  a list of tests that says nothing of the cause: look for that line first.
- #593 (the guest's conversation) came in later the same day, also with no conflicts, though it changes the drawer. The drawer reads
  a new hook, so `LargeText.test.tsx`, which stands in for the whole API module, failed until it had that hook too. A clean merge
  is not a passing one.
- The merged head with #598 was looked at on an Android emulator after all, at font 1.0 and 2.0, English and Arabic: nothing overlaps.

## Before the merge

- The owner approved the `pr` gate on 2026-12-29, 02:51 UTC. The merge follows on the head porch names, once its checks pass.
- **Left for their own work:** one list with the drawer's foot as its footer, for very long histories; the home screen at the
  largest text size; an English question sitting high in its bubble in the Arabic interface on iOS.
