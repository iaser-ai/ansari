# PIR Review: Required-update and maintenance screens on iOS and Android

Fixes #530

## Summary

The iOS and Android app now asks `POST /api/v2/app-check` when it starts and each time it returns from the background. It sends no token.

| Answer | What the reader sees |
|---|---|
| `maintenance_mode` | A maintenance screen in place of the app. It asks again every 30 seconds, or at once on "Try again", and clears by itself |
| `force_update_required` | A screen in place of the app, with one button that opens the store |
| `update_available` | A notice with "Later" and "Update now", once per start of the app |
| No answer in 5 seconds, or an error | Nothing changes: the app is never blocked by a failed check, and a blocking screen that is up stays up |

- **Only store builds obey the build numbers**, that is, builds on the `production` update channel. Preview, development and local builds are never told to update. Every build obeys maintenance.
- **The number compared is the binary's own build number**, so an over-the-air update does not satisfy a required update.
- **The text is in all eight languages.** The seven translations are drafts, waiting for review.
- **No server change.** The web does not ask; that is #419.

### Two changes made after the owner's try-out

1. **What was open no longer comes back after a blocking screen clears.** When the screen takes over, it puts away the sign-in sheet, the language sheet, the message menu, the phone's side menu (also one swiped halfway) and any notices. `lib/toast.ts` gained a function to clear them; the others' files are unchanged.
2. **Google Play's install-referrer permission is removed.** `expo-application`, which reads the build number, brings it in, and the app does not use it. It is blocked in `app.json` (`android.blockedPermissions`). Permissions of the built Android app, before and after:

   ```diff
     android.permission.ACCESS_NETWORK_STATE
     android.permission.INTERNET
     android.permission.READ_EXTERNAL_STORAGE (maxSdkVersion 32)
     android.permission.SYSTEM_ALERT_WINDOW
     android.permission.USE_BIOMETRIC
     android.permission.USE_FINGERPRINT
     android.permission.VIBRATE
     android.permission.WAKE_LOCK
     android.permission.WRITE_EXTERNAL_STORAGE (maxSdkVersion 32)
     chat.ansari.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION
   - com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE
   ```

   The app built without it still sent its build number (120).

### A question on its way when the screen takes over

Written after #484 was merged in, because it is on #484's home screen. The question is dropped, the app comes back at home, and nothing is sent. The reader has to ask again.

- **Waiting for agreement to the terms, or for the account's status:** the takeover drops it, with the card, the hold on the sign-in sheet, and a follow-up on its way to the home composer (`putAwayQuestion` in `lib/askGate.ts`).
- **The conversation is being made, or was made and the exit animation is playing:** the home screen neither opens it nor shows the "couldn't start" notice, whether creating it succeeds or fails. It uses #484's own path for an account that changed. The empty conversation stays in the reader's list.
- **The navigation was already asked for:** it does arrive after the takeover. expo-router's queue is above the root layout and goes on while the app is unmounted, so the conversation would have opened, and sent its question, once the app was back. The gate now dismisses whatever lands while it is up. `tests/takeover-navigation.test.tsx` shows this against the real expo-router: without the dismissal, three of its tests fail.
- **The app was started on a conversation's address with a question in it.** A phone can do this, through the app's own `ansarichat://` scheme. Once a screen has been drawn, the router goes home by itself when the app unmounts. If maintenance is answered before the session has been read from storage, nothing had been drawn and the address was kept, so the gate now goes home there too. The same test file covers both.

Also from review: the phone's side menu opens the sign-in and language sheets a moment after it starts to close, so a takeover in that moment was followed by a sheet that came back with the app. Everything that is put away at the takeover is now put away again when the screen clears, which covers any timer or late request.

As a result, a link opened while a blocking screen is up also leads to home once it clears.

Also moved: the window's colours, status bar and navigation bar are set above the gate, so they follow light and dark under a blocking screen.

## Files Changed

- **The check:** `apps/frontend/lib/app-check/` (`binary.ts`, `check.ts`, `state.ts`, `store-link.ts`), `hooks/useAppCheck.ts`
- **The screens:** `components/AppCheckGate.tsx`, `BlockingScreen.tsx`, `UpdateNotice.tsx`
- **Where they are mounted:** `app/_layout.tsx` (+40 / -31, almost all of it indentation)
- **A question on its way:** `lib/askGate.ts`, `app/index.tsx`
- **Text:** nine new `common:` keys in `locales/*/common.json`, with their provenance and review sheets
- **Dependency and config:** `expo-application` in `package.json` and `pnpm-lock.yaml`; `app.json`
- **Tests:** seven new files beside the code and `tests/takeover-navigation.test.tsx`; `app.config.test.ts`, `tests/native-lazy-imports.test.ts`, `components/SignedOut.test.tsx` and `lib/askGate.test.ts` extended
- **Docs:** `apps/frontend/README.md`, `RELEASE.md`, and the plan, review, thread, architecture and lessons notes in `codev/`

## Commits

- `fedde382` [PIR #530] What opens under a blocking screen is put away when it clears, and an app started on a page ends at home
- `a0895d6d` [PIR #530] Docs: a question on its way, the router above the gate, and what the check may do
- `bb13144b` [PIR #530] A question on its way when a blocking screen takes over is dropped, and nothing opens afterwards
- `e56cce6c` [PIR #530] Merge develop with #484 and #536: the gate around the terms step, the window's chrome above the gate
- `d668be28` [PIR #530] A half-open side menu and waiting notices do not come back after a takeover
- `a513b99c` [PIR #530] A takeover listener that fails holds nothing else back
- `553f987b` [PIR #530] The side menu stays closed after a takeover too
- `f922c4b4` [PIR #530] The language sheet and the message menu stay closed after a takeover too
- `61d8dcc8` [PIR #530] Drop the Play install-referrer permission that expo-application adds
- `cafa3e25` [PIR #530] The sign-in sheet stays closed after a blocking screen clears
- `deaff8ee` [PIR #530] No fixed line heights: Android cut descenders at large text
- `98294fd3` [PIR #530] Keep the screens readable at the largest text sizes
- `1ee357b0` [PIR #530] Document the check and how to raise the minimum
- `83efd395` [PIR #530] Maintenance and required-update screens, and the update notice
- `28fcb1fe` [PIR #530] Ask app-check at start and on return, without a session

The rest are the plan, thread and porch records.

## Test Results

- **With `develop` merged in:** all 2399 frontend tests pass, the type check is clean and lint has no errors. The build and the whole repository's tests passed at the `dev-approval` check, before that merge and the later changes.
- **The tests were tested.** Covering the app instead of replacing it, ignoring the channel rule, ignoring the response status, and leaving any sheet, menu or notice up each made tests fail. So did removing each rule about a question on its way.
- **On release builds, against the real route run locally** (iOS Simulator and Android emulator): each of the three answers, an API that is down and one that never answers, a sheet open at the takeover, a preview build under the same minimum, Arabic, dark mode and large text. On Android, Back leaves the app from a blocking screen.
- **After the two later changes:** only Android was rebuilt and run. The sign-in sheet, open when maintenance took over, stayed closed after it cleared. On iOS that change is covered by the tests only, and so is everything else that is put away, on both platforms.
- **A question on its way, on an Android release build** against a local stand-in for the server: with the terms card up, and with the conversation still being made, maintenance on and then off led to home, and no question was sent. Without maintenance the same question opened its conversation. Under the screen, the status bar and gesture bar followed a change to dark. The moment of the exit animation, the side menu's late sheets and a start on a conversation's address are covered by tests only, the last two were changed after this run, and iOS was not run again.
- The owner tried the app and approved `dev-approval`, before all of these later changes.

### Not tested

- **The App Store link on a real iPhone.** The Simulator has no App Store, so it was seen to fall back to the web page. On the Android emulator the Play Store app opened.
- **The build counters.** The server compares numbers that EAS assigns. They must be compared with the released builds before a minimum is set; the commands are in the plan.
- **An answer being written when maintenance starts.**

## Architecture Updates

- **Cold:** `arch.md`, "Frontend chat display": the gate replaces the app rather than covering it, what survives a takeover, which builds obey what, that only an answer changes the screen, that the router goes on without the app, and what the unauthenticated answer may and may not do.
- **Hot:** only the map line in `arch-critical.md` that leads there.

## Lessons Learned Updates

- **Cold:** `lessons-learned.md`, a new section for #530. Each lesson is tagged `[From 530]`:
  - To block the whole app, replace it; do not cover it. Applies when nothing may stay reachable; not to a dismissible notice. *Went right.*
  - State in a module store outlives the tree it was shown in. Applies to a gate that unmounts the app; not to a change of route. *Went wrong.*
  - Unmounting the app does not stop its router. Applies to a gate inside the root layout; not to a navigation between mounted screens. *Went wrong.*
  - An Expo package can bring an Android permission no config mentions. Applies when adding a native module; not to JavaScript-only packages. *Went wrong.*
  - Android scales a fixed `lineHeight` less than the text. Applies where text may grow; not where it is held at its size. *Went wrong.*
  - `uiautomator dump` fails silently while the screen moves. Applies to the home screen; not to still ones. *Went wrong.*
- **Hot:** only the map line in `lessons-critical.md` that leads to that section.

## Things to Look At During PR Review

- **`app/_layout.tsx`:** the gate must stay directly inside the auth provider and around everything else. A test pins this. The terms step (#484) stands inside it, so its card is never over a blocking screen.
- **`components/AppCheckGate.tsx`:** how it leaves what lands under the screen, and its test, which loads the real expo-router with stand-ins for native modules. An expo-router upgrade may need that set-up adjusted.
- **What a takeover costs the reader:** an unsent draft or a question on its way is lost, and the app comes back on its home screen.
- **The app shows for a moment before a blocking screen at start**, while the first check is running. Waiting for the check would delay every start.
- **Turn maintenance on before the database goes down.** The switch is a server setting, so it needs a deployment, and that has to pass a health check that includes the database. `RELEASE.md` says so.

- **The three reviews.** Claude approved, Gemini approved with comments, Codex asked for changes.
  - Fixed: the language sheet, the message menu and the phone's side menu came back after a takeover, as the sign-in sheet had.
  - Fixed: a failing `onAppBlocked` listener would have left "Try again" stuck on "Checking…". The home screen's is now the first.
  - Fixed: a question asked just as maintenance starts could be sent once the app was back, above.
  - From the architect's review, fixed: a side menu swiped halfway stayed partly open; notices came back, including a "Try again" from a screen that was gone; an app started in the background did not ask again on first coming to the front.
  - Fixed: on Android, the navigation buttons did not follow a change between light and dark while a screen was up.
  - Left: on the About, Terms and Privacy pages the update notice sits at the height used where the app's top buttons are shown.

## How to Test Locally

- **View diff**: VSCode sidebar → right-click builder pir-530 → **View Diff**
- **Run the app**: it needs an iOS or Android build, since the web does not ask. Point `EXPO_PUBLIC_API_URL` at a local `apps/api`, and restart that API with the settings below. The app asks when it starts or returns from the background.
- **What to verify**:
  - `MAINTENANCE_MODE=true`: the maintenance screen takes over. Set it to `false`: the screen clears within 30 seconds.
  - `IOS_MINIMUM_BUILD_VERSION` or `ANDROID_MINIMUM_BUILD_VERSION` above the build's number: "Update required", on a build of the `production` channel only.
  - `IOS_LATEST_BUILD_VERSION` or `ANDROID_LATEST_BUILD_VERSION` above it: the notice. "Later" removes it until the next start.
  - Stop the API: the app stays usable.
