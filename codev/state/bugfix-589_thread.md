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
- **Default size: 0 pixels differ** from develop in the drawer and an answer, on iOS, Android and the web (phone width; the
  desktop answer differed only in a row's hover fade, caught half way).
- **Two traps in comparing before and after.** Metro serves the old bundle for some seconds after a file changes, so two
  "before" runs were of the fix: look for a word of the change in the bundle first. And a least height in place of an exact
  one moved the iOS disc by a fraction of a point, which only the pixel count showed.
- **The web's large font setting changes nothing**: the app sets its type in pixels.
- **Seen, left alone:** the home screen at the largest size (the emblem, greeting, suggestions, composer and disclaimer are
  taller than the screen; needs a scroll or a redesign); in the drawer's foot, the language's own name runs off the
  row from the middle accessibility sizes; in the Arabic interface an English question sits high in its bubble on iOS, at
  the default size too.
- **Not checked:** a real phone, a small iPhone, Android with Arabic, a very long list of questions.
