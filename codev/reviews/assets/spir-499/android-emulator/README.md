# Issue 499 stage 1: Android emulator before | after (native preview builds)

- **Before** `d94b1919`: EAS workflow `01a28910-b7d2-7128-9c56-8a471600eb11`, Android build
  `66f3065d-b7ec-4261-b018-5bd6ac1ac112`. **After** `d5c9617a`: workflow
  `01a28922-7be4-7ddf-bc3e-fb160bfd9923`, build `e6712436-3602-4335-806c-1f74598c96f3`.
  Both are `preview` profile APKs and talk to staging.
- A fresh Pixel 7 emulator (API 36.1, 1080×2400), made for this check. AFTER was installed over
  BEFORE, so both read the same guest session and the same staging thread.
- 20 scenes, `<scene>-before.jpg` and `<scene>-after.jpg`. Compared on the lossless PNGs, below the
  status bar (its clock moves).

## Result: no visible change

| Scene | Animations | Differing pixels |
|---|---|---|
| home, sidebar, chat-top, chat-sources, sources-panel, toast | off | 0 |
| auth-login-empty, auth-login-submit-empty, auth-register | off | 0 |
| about-animations-off | off | 0 |
| about-0, about-3, terms | on | 0 |
| about-1, about-2 | on | 0 once aligned (the swipes landed 1 px apart) |
| chat-scripture | off | 80 once aligned (6 px apart), at most 1/255, in three rows under the header |
| auth-sheet-mid-drag, the sheet itself | on | 0 |
| auth-sheet-rest, auth-sheet-released, the sheet itself | on | 9 and 16 |

## The sheet mid-drag

- The sign-in sheet was held 300 px below its resting place with a finger still down, then put
  back and released.
- Its top corners grow as it is pulled, by the same amount in both builds:
  `auth-sheet-corners-rest-and-mid-drag.png` shows the top-left corner at 2×, in the order
  before at rest, after at rest, before mid-drag, after mid-drag.
- The whole-screen pairs for the three sheet scenes differ above the sheet only: the palm shadow
  behind the scrim is moving, because the drag needs animations on.

## Seen in both builds, not from this PR

With Android's "Remove animations" on, About can open blank: the header shows and the page body
never appears (`about-blank-clean-install-*.jpg`, 15 s after opening).

- BEFORE: blank on 4 of 6 opens. AFTER: blank on 2 of 4.
- After a clean install the first open was blank in both builds.
- Terms and Privacy rendered in the opens tried after the page had rendered once; Terms was also
  blank in the first two BEFORE runs.
- With animations on, About and Terms rendered every time.

## How it was run

- Taps by accessibility label where animations are off; by fixed coordinates where they are on
  (the label reader cannot read the screen while the app animates).
- The toast pair includes Android's own clipboard preview at the bottom left.

## Not covered

- Native iOS. The `preview` iOS builds are device builds and do not install on a Simulator.
- Signed-in scenes, forgot/reset password, a "not delivered" message, the share sheet, tablets.
