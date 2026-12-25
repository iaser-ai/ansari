# bugfix-540: the Android home screen's background is much darker than on iOS in light mode

- Reproduced on a `develop` release build, Android emulator (API 37). Light: paper L* 57.3 against 91.0 on
  the iOS Simulator. Dark: right already.
- The clue was the arithmetic: the paper is 231, Android showed 139, and 139/231 is 0.60, the layer's day
  strength. So the clip was drawn at the right strength, and the paper under it added nothing.
- Cause: a React Native view on Android says it has no overlapping rendering unless
  `needsOffscreenAlphaCompositing` is set, so Android applies its opacity to each child's draw instead of to
  the group. The clip's TextureView is opaque by default, and Android draws an opaque one with the `SRC`
  blend, which replaces what is under it. At 0.6 that is 0.6 of the clip over black. Read in React Native's
  `ReactViewGroup.kt` and in AOSP's `RenderNodeDrawable.cpp` and `Layer.cpp`.
- Dark mode escaped because its blend and filter already composite the layer as a group.
- Fix: that one prop on the ambient layer. Paper L* 90.9 after; iOS the same before and after.
- Trap: an iOS Simulator build made with code signing off cannot read the secure store and stays on the
  session spinner. A blank page still gives plausible L* numbers, so look at the captures before averaging.
- Open: not seen on a real Android phone, before or after.
- Reviews: three of three approved, nothing blocking. The owner approved the `pr` gate on 2026-12-25 at 02:33 UTC.
  PR #542 merges into `develop` next. The look on a real Android phone is still open.
