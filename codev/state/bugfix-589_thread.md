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
