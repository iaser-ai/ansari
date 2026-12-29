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

**Checked so far.** Unit tests and types. Two mutations: the old fault put back fails the new test, and the foot taken out of the
list fails four. jsdom lays nothing out, so the count of rows drawn is for a Simulator.
