# air-607: long lists of saved conversations, the drawer's part

**Scope, set by the architect.** The drawer only. Paging `GET /api/v2/threads` is separate work, not decided here:
nothing in `apps/api` or the generated client changes, and the app still reads the whole list. The PR is part of #607 and does
not close it.

**Cause.** From a text scale of 1.4 the drawer's column was a scroll with the list inside it, and the list was told not to scroll
(#589). A list that does not scroll has no window, so it draws every row.

**Change.** At those sizes the list is the column: the heading is its header and the foot its last item (first its footer, which
was wrong: see the look on Android). It scrolls by itself, so it draws only the rows near the screen. Below 1.4 the tree is as it was: heading, list, foot. The heading, a row, the words for an
empty list and the foot became named pieces, so most of the diff is moved lines (read it with `git diff -w --color-moved`).

**Decided.** The new-question button and the search stay pinned above the scroll, as #589 left them. The issue offers them as the
list's header; pinned, search is in reach from anywhere in a long list, and no focused field sits inside a list that recycles.

**Unit tests.** Two mutations: the old fault put back fails the new test, and the foot taken out of the list fails four. jsdom lays
nothing out, so the rows drawn were counted on a Simulator.

## Measured, 2026-12-30

iPhone 17e Simulator, iOS 27.3, development build, 507 invented conversations, a fresh launch each time, the drawer opened once.
Busy is the time the app used more than half a core.

| Text size | Rows mounted, develop -> fix | Busy | Memory added |
|---|---|---|---|
| largest (3 runs each) | 507 -> 25 | 5.8-6.5 s -> 0.3-0.4 s | 454-607 MB -> 3-30 MB |
| largest ordinary (1 run) | 67 -> 67 | 1.0 s -> 0.9 s | 21 MB -> 44 MB |
| default (2 runs, 1 run) | 77 -> 77 | 1.0-1.1 s -> 1.0 s | 46-131 MB -> 46 MB |

- **Pixels:** 0 differ in the drawer at the default size (English, Arabic), at the largest ordinary size, and in the opening view at the largest.
- **At the largest size, English and Arabic:** the end of all 507 is reached by flinging, with the foot whole. In English, a search
  from the end comes back to the top, and a tap on row 493 opened that conversation.
- **320 points wide:** no 320-point iPhone runs this iOS and the Simulator has no Display Zoom, so the drawer was held in a 320 x 568
  box by a temporary edit. All of it is reached in both directions. In Arabic at the largest size only about one line shows under the
  pinned button and search: the same geometry as before this change, not improved by it.
- **Not checked:** a real phone, Android, a swipe to delete at the largest size.

**Traps.** Expo's development bundle compiles `.env.local` in and lets it win over inline values, `EXPO_NO_DOTENV` or not: move the
link aside, and look for the hosts in the bundle before the first launch. The developer menu opens over the app at each launch and
takes the first tap. The accessibility tree lists rows off the screen too, which counts mounted rows without a debugger.

## Review, 2026-12-30

Gemini, Codex and Claude approve. Taken: the loading test passed even with the held rows gone, because its stand-in drew nothing;
now it looks for them. Named in the PR: on Android the list at large sizes takes the default of detaching rows outside its window.

**The architect's own three reviews** approve too. Taken from them:

- The list is given no `extraData`: a drawn row follows the swiped-open and open rows only because the row function is new when they
  change. A comment says so, and two tests fail if that function is frozen. The test's list had to skip unchanged rows, as the real
  one does, before it could see this.
- **A change nobody had named:** crossing 1.4 while the app runs no longer builds the column afresh, so the list is no longer
  sent back to its top. It keeps its place only roughly: row 35 became row 23 after a trip to the default size and back.

## The look on Android, and iOS again, 2026-12-30

**It found a fault in this change.** React Native's list puts its footer after the last row *drawn*, not after the last row. In a quick
scroll the foot, "Log out" and all, passed by between the questions, after row 279 or 311 of 507: in 3 of 3 recordings. The foot is now the
list's last item, and items are drawn in order. After that: 0 early sightings in 752 frames on Android and 1257 on iOS.

- **A check that hid it:** the first iOS run called the end reached at the first sight of the foot. A check for the end has to see the
  last row. The recording, read frame by frame, is what showed it.
- **Android emulator (API 37), 507 conversations, text at 2.0, opening the drawer (1 run each, Arabic):** develop 7.1 s of processor time and 388 MB
  more; now 1.1 s and 48 MB.
- **Both phones, English and Arabic, largest size:** rows stay drawn in a fast scroll on Android (tallest gap 10% of the list); the end is reached with
  row 507 above the foot. A swipe to delete and a long press ask about their own row (English on both; Arabic in the narrow view).
- **320 x 568, Arabic, largest:** on Android this is a true display size, on iOS a temporary box. In the one-line view on iOS the swipe
  opens and its button asks about the right row.
- **Default size:** 0 pixels differ from develop on iOS (English) and on Android (Arabic) in 2 of 3 runs. In the first Android run "Delete account"
  had lost its underline; not seen again, cause not known.

**Reviewed again on the mended code:** Gemini, Codex and Claude approve; 41 of 41 end-to-end tests pass. Claude checked that the foot may be
unmounted when it is far off the screen: its measurements are kept outside it, so its links do not jump when it comes back.

## Before the merge

- The owner approved the `pr` gate on 2026-12-31, 08:24 UTC. The merge follows on the head porch names, once its checks pass.
- **#607 stays open:** the app still downloads the whole list. Paging the API is its other part, and its contract is not decided.
- **Left unexplained:** the underline of "Delete account" missing in one first launch on an Android emulator.
