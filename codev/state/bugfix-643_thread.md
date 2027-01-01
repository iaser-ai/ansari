# bugfix-643: the paper grain covers only a corner on iPhone and Android

## Investigate

- `PaperBackground.tsx` is the same on `develop` as at this branch's base.
- Sizing, read in React Native 0.88.1 (`Image.ios.js`, `Image.android.js`): a bundled
  picture's own width and height are put first in the view's style, and the
  caller's style after them. `absoluteFill` sets four edges and no size, so 96 by 96 stands.
- A second fault waits behind the first, on Android only. `ReactImageView` tiles into a
  bitmap in physical pixels, and its `start_inside` scale never goes above 1. Once the view
  fills the screen, a tile is 96 physical pixels, about 37 points at 2.625x, not 96 points.
  iOS tiles in points and is not affected.
- Seen on an iPhone 17 Simulator (iOS 27.3, Release build of the base): the texture stops at
  exactly 288 by 288 pixels, 96 points, in light and in dark. It is the picture's own size.

## Fix

- iOS: the grain's width and height are named, 100% each. Android: the grain is laid on a page
  smaller by the screen's density and scaled back up, so its tile is 96 points with no new image
  files, and its bitmap is one seventh of a full-screen one at 2.625x.
- iPhone Simulator, before and after: grain to every edge; off in a conversation and on About;
  fades as before; memory 84 MB both; the shadow arrives about 0.95 s after the page both.
- First measurements that were wrong and were replaced: "page shown" read from the background's
  brightness took the grain itself for the page; the logo's appearing is the right mark.
