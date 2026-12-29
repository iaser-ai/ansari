# pir-530: required-update and maintenance screens (apps/frontend, iOS and Android)

## Plan (2026-12-24)

- The check is a plain `fetch` with no bearer and a 5 s timeout, at start and on background to active.
- The blocking screens replace the app instead of covering it: a native `Modal` presented later would go
  above any cover. The gate sits in `RootLayout`, directly inside
  the auth provider, so #484's terms card unmounts with the rest.
- The update notice is not a toast: toasts are at `zIndex` 1000, above #484's card at 500.
- The server's minimum is compared with the binary's own build number (`CFBundleVersion` /
  `versionCode`), counted by EAS. Only builds on the `production` channel act on the version answers.
- Open: the actual EAS counters need someone signed in to EAS to compare with the released builds.
- Revised after the architect's review: a small conflict with #484 in `RootLayout` is expected; the
  takeover is announced once (`onAppBlocked`) so #484's waiting question can be dropped; "Try again" on
  the maintenance screen; the brief flash of the app at start is stated and accepted.

## Implement (2026-12-24)

- Built as planned. iOS Simulator, Release build on the `production` channel against the real route: all
  three answers, a dead and a stalled API, an open sheet, Arabic, dark and the largest text pass. A
  `preview` build is not blocked by the same minimum.
- After a blocking screen clears, the reader is on the home screen, not where they were. The sign-in sheet
  comes back if it was open, because its store outlives the tree.
- Two finds at the largest text size: the hamza over a first-line alef was clipped, and the notice, which
  cannot scroll, now stops growing at 2x.
- Android: built, waiting for the shared emulator.
- Android emulator, same matrix: passes, and Back leaves the app from a blocking screen. Two more finds
  there: Android scales a fixed `lineHeight` less than the text, which cut descenders at 2x, so the new
  screens set none.
- The light-mode home background is much darker on that emulator than on iOS (the ambient shadow video).
  Not part of this change; reported.

## Review (2026-12-25)

- The owner approved `dev-approval`. `develop` (with #532 and #540) is merged in; #540 also fixed the dark
  home background noted above.
- Two changes the architect asked for after the try-out: the sign-in sheet is closed when a blocking screen
  takes over and stays closed; the Play install-referrer permission that `expo-application` brings is blocked.
- Both checked on an Android release build. The merged permissions differ by that one line, and the app
  still sends its build number. The sheet, open at the takeover, does not come back.
- PR #544 opened. Review found that the language sheet, the message menu and the drawer came back too (fixed), and that a
  question asked just as maintenance starts can be sent after it clears. The architect's order: #484 merges
  first, then that fix is made on its home screen together with `onAppBlocked`.
- Waiting for #484 to merge. Then, in one piece: take `develop` in and resolve `RootLayout`; drop the question
  on a takeover (during creation, during the navigation delay, on a late creation failure, while agreement is
  awaited), with #484's `dropQuestion` on `onAppBlocked` and a test for each; move `NativeChrome` and
  `WebManners` above the gate if that is small, so Android's navigation buttons follow the theme.
- #484 merged; `develop` is in, with the gate around the terms step. A question on its way is dropped at a takeover, and the
  home screen opens nothing afterwards.
- Surprise: a navigation asked for just before the takeover does arrive after it. expo-router's queue is above the root layout,
  and the late push even mounted the root layout a second time. The gate dismisses what lands; a test runs the real router.
- `putAwayQuestion` is in the `PUT_AWAY` list rather than registered through `onAppBlocked`: same loop, and it cannot be missed
  because a component was not mounted. The home screen does use `onAppBlocked`.
- Android release build: maintenance with the terms card up, and with the conversation being made, both end at home with nothing
  sent. Bars follow dark under the screen.
- A second review found two more: the side menu's delayed sheets opened under the screen and came back, so the same list is put
  away again when it clears; and an app started on a conversation's address before anything was drawn kept that address.
- The owner approved the merge of PR #544 (ruling app-19, 04:54 UTC). Security and the main architect had said yes on the last
  product head. Merged last, from porch's merge task.
- Left for later: compare EAS build numbers with the released apps before setting a minimum, try the App Store link on a real
  iPhone, and have the seven draft translations reviewed.
