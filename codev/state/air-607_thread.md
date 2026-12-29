# air-607: long lists of saved conversations, the drawer's part

**Scope, set by the architect.** The drawer only. Paging `GET /api/v2/threads` is separate work, not decided here:
nothing in `apps/api` or the generated client changes, and the app still reads the whole list. The PR is part of #607 and does
not close it.

**Cause.** From a text scale of 1.4 the drawer's column was a scroll with the list inside it, and the list was told not to scroll
(#589). A list that does not scroll has no window, so it draws every row.

**Change.** At those sizes the list is the column: the heading is its header and the foot its footer. It scrolls by itself, so it
draws only the rows near the screen. Below 1.4 the tree is as it was: heading, list, foot. The heading, a row, the words for an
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
- **A change nobody had named:** crossing 1.4 while the app runs no longer builds the column afresh, so the list keeps its place.
- The look on Android, and the swipe to delete, are owed before the owner is asked.
