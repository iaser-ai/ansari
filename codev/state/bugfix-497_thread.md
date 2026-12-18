# bugfix-497: Google's web button on a white box in dark mode

**Investigate.** Reproduced on staging in headless Chromium 158 with a dark system preference: an
opaque white rectangle the size of Google's iframe. Light mode is fine. The issue's diagnosis holds:
the page is `color-scheme: dark`, the iframe inherits it, and Google's document is light. Setting
`color-scheme: light` on the host element of the live staging page, and nothing else, removed the box.

**`normal` does not work.** The issue offered it as an alternative. On this page the box stays,
because `normal` falls back to the page's `<meta name="color-scheme" content="light dark">`.

**Fix.** `colorScheme: 'light'` on the div Google draws into (`google.web.tsx`). The regression test
checks the element handed to `renderButton`, on a light and a dark page; both cases fail without the fix.

**How it was checked.** Google does not draw its iframe on `localhost` with staging's client id. So the
fixed web export was served to the test browser in place of staging's own files (CDP `Fetch`
interception, local to that browser; staging itself was untouched). Screenshots only count once the
iframe has a size and the sheet has stopped moving: before that, Google shows a plain HTML placeholder
that never has the white box, which looks like a false pass.

**Screenshots.** `codev/reviews/assets/bugfix-497/`, cropped to the button. Left column is staging as
deployed, right column is the fixed build, light above dark. Light mode is unchanged. In dark mode the white box is gone.

**Headless trouble.** On this machine `/usr/bin/chromium` is a wrapper that adds `--ozone-platform=wayland`
from `~/.config/chromium-flags.conf`. That puts even a `--headless=new` run on the live desktop, where
`document.visibilityState` can read `hidden` and frames stall: Google's iframe never settled, which looked
like a light-mode failure. The cure is to launch `/usr/lib/chromium/chromium --headless=new --ozone-platform=headless`.
A forced `Page.captureScreenshot` on a stalled page hangs instead of helping.

**PR #501, CMAP.** codex APPROVE; claude APPROVE (minor notes). gemini lane skipped: the mise install makes
`agy` a symlink to `antigravity`, which codev's `isRealAgyCli` rejects as the IDE launcher, even with
`CODEV_AGY_BIN` set. The same skip shows on other builders' recent gemini files. Following claude's note,
the light "after" shot was recaptured: it loads the fixed bundle and differs from staging's by 27
anti-aliased pixels, so the earlier byte-identical pair was a coincidence of deterministic rendering.
