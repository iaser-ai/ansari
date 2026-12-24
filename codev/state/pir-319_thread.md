# pir-319: create and share a read-only conversation link

## Plan
- The API already snapshots a thread, but returns a relative `share_url`. Plan: absolute URL from `FRONTEND_URL` on `apps/api`. Required in production mode, agreed by the main architect.
- Legacy web and the released mobile app read only `id` from the create response, so making `share_url` absolute does not affect them.
- The link is created on one tap and copied or shared on the next: browsers tie the clipboard and share panel to a recent tap, which a network request can outlast.
- Found: react-native-web's `Share` passes `navigator.share`'s rejection through, so cancelling the browser panel shows "Sharing is unavailable" today. To be fixed here.
- Found: `robots.txt` hides `/chat/` but not `/share/`. Raised as a plan question.
- Revised to the architect's brief: no route is removed; all `apps/api` work sits in one plan section, reviewed by the main architect before any API code; the sheet is mounted in the chat screen, because `_layout.tsx` is being changed for #484.
- No Android SDK or emulator was found on the build machine, so the Android run is an open gap.
- The main architect agreed the API section, adding: `FRONTEND_URL` must be an http(s) origin with no path, and no merge until it is set on the staging API.
- Local stack without Postgres or Docker: two `pglite-server` processes (`@electric-sql/pglite-socket` 0.3.5, `-m 20`, in a scratch folder), both journals applied, `apps/auth` and `apps/api` on top. Register, log in, create a thread, share and read signed out all worked against the unchanged code.
- Build requirement from the architect (for after plan approval): the terms card (#484) closes every open sheet when it appears and blocks new ones while it is up. The share sheet must cope with being closed at any moment, including between the hold menu's exit and its own opening, and while a link is being created. Afterwards nothing is copied or shared, no error shows, and the next Share starts clean. Needs a test. If this PR merges second, rerun `scripts/i18n-review.mjs` for the review sheets rather than resolving them by hand.
- Android can now be built and run on this Mac, which closes the gap noted above and in the plan's test section. `ANDROID_HOME=~/Library/Android/sdk`, `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home`, `./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a`, `adb reverse` for the Metro port. One emulator at a time (`Medium_Phone_API_37.0`); ask the architect before starting it.

## Implement
- **Found only by running it on iOS:** the system share panel never opened from a sheet. `Sheet`'s `onExited` fires when the exit animation ends, before iOS has taken the modal away; a panel presented in between goes with it, silently. The hold menu's existing Share had the same fault (a timer of the same length). Every unit test passed, since they stand `Sheet` in. Fix: `Sheet` gains `onDismissed`, driven by the modal's own `onDismiss` on iOS, and both sheets share from there.
- The share sheet's pending work lives in `lib/shareSheet.ts`, not in components, so one `closeShareSheet()` from anywhere also cancels a queued open or a queued share. That is what the terms card (#484) needs to call.
- Mutation-checked the closing guards. One survived because the stand-in sheet stopped drawing at once, unlike the real one; the stand-in now draws while it leaves.
- Real runs on the local pglite stack: Chrome (17 checks), Mobile Safari and the native app in the iOS Simulator, with link creation slowed to 10 s. The native run used an existing simulator build's native shell with this branch's JavaScript; no native dependency changed. Desktop Safari was not run: its automation is off on this Mac.
- Full `porch check` passes (build and tests). Do not run `next dev` in this worktree at the same time: the build check rewrites `.next` underneath it and the dev server starts answering 400.
- All seven draft languages checked at 320 px in Chrome: nothing cut off, Arabic and Urdu mirror, the address stays left to right.
- #484 (the terms card) is expected to merge after this. Its branch then resolves `Sheet.tsx` by keeping both sets of props, and adds the check against raising the system panel over the card. Nothing is added here for it.
- Android, on the shared emulator with a debug build of this branch: slow creation, failure and Try again, copy, the system panel for text and for the link, both hold menus, and Back while a link is being created (nothing late appears, the next Share is clean). Not done there: opening the link in the emulator's Chrome, which asks for its terms to be accepted first.
- For driving Android with `uiautomator`: it cannot read the home screen while the ambient video plays, and message text starts with an invisible direction mark, so match without it.

## Review
- The owner tried it and approved `dev-approval` (08:46 UTC).
- During the try-out, a second dev run in this worktree broke the first: two `next dev` processes shared `apps/api/.next`, and the older one answered 404. Fixed by running it from a copy of `apps/api`. Recorded as a lesson.
- **Do not merge until `FRONTEND_URL` is set on the staging API**, even with the `pr` gate approved: without it the new API does not start in production mode. The architect says when it is done.
- PR #538. Gemini, Codex and Claude all approved; their small points are fixed in the PR. `FRONTEND_URL` must not only be set but also pass the new rule (an `http(s)` address, no path): print the live value before merging.
- Integration review: five fixes. The one bug: the hold menu outlives the chat screen, so a Share tapped after that screen had gone opened on the next conversation. The store now ignores a request for a conversation that is not on screen. Also `noindex` in `legacy/frontend-web/Caddyfile`, a lint guard and one named list for `FRONTEND_URL`, and two stale comments.
- The owner approved the merge, and confirmed `FRONTEND_URL` is set on staging with a value that passes the new rule. CI green on the reviewed head. After the merge: check the staging API starts, that a new link carries the full address, and that `/share/*` answers with `X-Robots-Tag: noindex`. The same setting must be right in production before the promotion.
