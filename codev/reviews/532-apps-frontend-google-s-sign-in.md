# PIR Review: Google's web button matches the others, and the sheet locks while a sign-in window is open

Fixes #532

## Summary

On the web, Google's, Apple's and "Log in" buttons now share one height (46 px, the owner's choice) and one width, with labels of about the same size. The sign-in sheet locks as soon as Google's or Apple's button is clicked and is always freed again: when the person comes back, when the window was blocked, on a failure, or after 60 seconds at most. Close always works.

- **Google's button** is still Google's own, drawn by its library at `medium` and scaled evenly. Nothing is laid over it. `medium` never shows the two-line "Continue as ..." form. It is white in both modes.
- **Google reports only a click and a credential**, never a cancelled, closed or blocked window. The end of the wait is therefore read from our own page: it has focus, or is visible, again.
- **Late results.** A late credential is used only if no email, guest or Apple attempt is in flight and none is being posted. Google does not say which click a credential answers, so one from an earlier window also serves a second Google wait; its nonce is still checked. A late Apple cancel or failure never unlocks a newer attempt.
- **Also changed at the owner's request:** the gap between the provider buttons is 12 px, like the fields (it was 10, in the phone apps too), and "Log in" on the web has the providers' label size (19.8 px; it was 15.5).
- **Also fixed:** a locked Google button could still be reached with the keyboard; a late email or guest failure from a closed sheet could unlock one opened since; Google's stand-in button now follows the interface language (noted in #531; the final button is to be checked there).

The #466 nonce rules are unchanged, and so is the moment the sheet closes after a successful sign-in (#484). `lib/auth/context.tsx`, `lib/auth/api.ts` and `app/_layout.tsx` are not touched.

## Files Changed

- `apps/frontend/components/AuthSheet.providers.test.tsx` (+396 / -3)
- `apps/frontend/components/AuthSheet.tsx` (+176 / -44)
- `apps/frontend/lib/auth/providers/google.web.test.tsx` (+273 / -26)
- `apps/frontend/lib/auth/providers/google.web.tsx` (+99 / -23)
- `apps/frontend/lib/auth/providers/types.ts` (+9 / -1)
- `apps/frontend/lib/auth/providers/web-button.test.ts` (+48 / -0)
- `apps/frontend/lib/auth/providers/web-button.ts` (+55 / -0)
- `apps/frontend/lib/auth/providers/window-return.test.ts` (+133 / -0)
- `apps/frontend/lib/auth/providers/window-return.ts` (+76 / -0)
- `codev/`: plan, review, thread, architecture and lessons notes

## Commits

- `8ae94d58` [PIR #532] A provider start that threw would still free the sheet
- `46db657d` [PIR #532] Integration review points in the docs
- `ec66cdc2` [PIR #532] Integration review: a closed sheet's Google button cannot report a failure to the next; the width redraw keeps its test
- `9314fef2` [PIR #532] Review points answered
- `02d1440c` [PIR #532] A Google button that fails while waiting frees the sheet; a page hidden from the start counts as left
- `fcee5924` [PIR #532] Review + retrospective
- `95c17cb9` [PIR #532] docs: thread, the owner's try-out
- `57da20d2` [PIR #532] The provider buttons keep the fields' gap, and the three web labels share one size
- `426656f8` [PIR #532] docs: thread, iOS check
- `d06432a5` [PIR #532] docs: thread, build phase
- `62728424` [PIR #532] Coming back to the tab frees the sheet on an iPhone, where Safari reports no focus
- `474b0e9c` [PIR #532] Apple's web label stays on one line and shrinks to fit a narrow phone
- `1df31c8e` [PIR #532] Google's web button matches the others; the sheet locks while a provider's window is open
- `7b76a067` [PIR #532] Plan: auth context work moved to #535
- `dfedcad6` [PIR #532] Plan: automatic guest trigger, refresh check, no network inside the queue
- `84d89657` [PIR #532] Plan revised: newest sign-in attempt wins, save and apply are one step
- `21f3c7b0` [PIR #532] Plan revised: shared height with Log in, late sessions guarded
- `17dbede7` [PIR #532] Plan draft

## Test Results

- Build: ✓ pass. Tests: ✓ pass (`porch check`, before `develop` was merged in).
- With `develop` merged in: all 1706 frontend tests pass, the type check is clean, and lint has no errors.
- New tests cover each way a wait ends, the lock and its release for both providers, late results, the shared sizes and gap, and the library's language. Twenty rules were removed one at a time; a test failed each time.
- Run for real, with dummy client ids:
  - **Desktop Chrome, both providers:** window closed, window blocked, trying again, Close while waiting. All free the sheet.
  - **Safari on iPhone** (Simulator), both providers: closing the provider's tab frees the sheet.
  - **iOS app** (Simulator, release build): Google cancelled at the system prompt and on its page. Apple only as far as the system's request to sign in to an Apple Account.
  - **Sizes:** eight languages, at 320 px and desktop width, light and dark. The gap is 12 px throughout. At 320 px Google's button is lower than 46 only in Urdu (44.7) and Indonesian (42.4), because its label is too long.
- The owner tried the running sheet and approved `dev-approval`.

### Not tested

- **Google's final button.** Google refuses a localhost page for the existing client, so everything above shows the stand-in its library draws first. The final button's label widths and look, and what a returning person sees, are to be checked on staging.
- **A completed sign-in**, with either provider. That includes how long after the return a credential arrives (the sheet waits 1 second), and whether a button redrawn or disabled while Google's window is open still delivers it.
- **A real Apple cancel in the iOS app.** It needs a device: to be checked with the first phone build.
- Safari on the Mac.
- The Android app's gap, a narrower iPhone, and the phone app's "Sign up" face.

### Owed on staging

1. After this merge: look at the real button, light and dark, for a new and a returning person, at phone and desktop width.
2. After #535 merges: complete a sign-in with each provider on the web, one of them with the theme, width or language changed while Google's window is open; and in the iOS app.

## Architecture Updates

- **Cold:** `arch.md`, "Google and Apple in the app": how the wait for a provider's window ends, and the one button height on the web.
- **Hot:** nothing. No fact here changes decisions outside the sign-in sheet, which the map already leads to.

## Lessons Learned Updates

- **Cold:** `lessons-learned.md`, a new section for #532. Each lesson there is tagged `[From 532]`:
  - A popup's `closed` flag is not evidence that it closed. Applies when waiting on a third party's window; not when its library reports the close. *Went right.*
  - Safari on an iPhone reports no focus after a change of tab until the page is touched. Applies when something resumes on return to a tab; not to a desktop window. *Went wrong.*
  - Google's button can look finished when it is only the stand-in, and localhost never goes on a staging or production client. Applies when viewing the button locally; not on a deployed origin. *Went wrong.*
  - A release build of the app falls back to English silently for draft languages. Applies to native language checks; not to a localhost web build. *Went wrong.*
  - jsdom does not resolve react-native-web's `gap` or font sizes. Applies to sizes set in a `StyleSheet`; not to inline styles. *Went wrong.*
- **Hot:** only the map line in `lessons-critical.md` that leads to that section.

## Things to Look At During PR Review

- **`lib/auth/providers/window-return.ts`** holds the whole rule for when a wait ends. Someone who clicks our page while Google's window is still open gets a usable sheet after about 1 second. Google gives no signal that tells this apart from a closed window. Finishing in that window still signs them in. Once the page has been hidden during a wait, being visible again ends it, whether or not it has focus; that includes minimising and restoring a desktop window.
- **`components/AuthSheet.tsx`, `startProvider` and `onGoogleCredential`:** which late results are used and which are dropped. A late Apple token is always dropped once a second Apple attempt has started, because Apple's library keeps one nonce at a time.
- **`google.web.tsx`:** only a mount, a new client id or an arriving credential calls `initialize`. The end of a wait, a new width or a new language never does.
- **Posting a token has no time limit**, as before. The limit, and a late sign-in replacing a newer session, are #535.
- **Google may change its `medium` size.** Its button would still fit, but its height would differ from the others until the constant is updated.
- **The three labels are larger than before** on the web, about 20 px. Google's font size cannot be set. The owner saw this and kept it.

- **The three reviews.** Gemini and Claude approved; Codex asked for changes.
  - Fixed: if redrawing Google's button failed while the sheet waited, the sheet stayed locked until closed. It now unlocks.
  - Kept: a credential from an earlier Google window is accepted during a second wait. It is what the plan says, and the person has just finished that window. The text here claimed more than that and is corrected; a test now covers it.
  - Hardened: a page already hidden when the wait begins counts as left.
  - Left: when Google's window opens after more than 2 seconds, the "isn't available" line stays until the next attempt or a credential.

- **The architect's integration review.** Three points, all done: a failure from a closed sheet's Google button is ignored, like its other reports; the test that a width change keeps the nonce is back; `arch.md` says that Google's whole button is smaller where its label does not fit. Added at the architect's request: if a provider's start ever threw, which none should, the sheet is freed with the usual line.

## How to Test Locally

- **View diff**: VSCode sidebar → right-click builder pir-532 → **View Diff**
- **Run dev**: VSCode sidebar → **Run Dev**, or `afx dev pir-532`. Without a client id that allows localhost, Google's stand-in shows. Do not add localhost to the staging or production client.
- **What to verify**:
  - The three buttons are equally high and wide, light and dark, on a phone and a desktop width.
  - Click Google: everything but Close is disabled. Close its window: the sheet is usable about a second later, with no message.
  - Block pop-ups and click Google: after 2 seconds a line says Google sign-in isn't available, and the sheet is usable.
  - Click Google, then Close: the sheet closes, and opens unlocked the next time.

## Flaky Tests

- `apps/frontend/components/AuthSheet.providers.test.tsx`, "a new attempt clears the last one's copy" (from #466), failed once in about 30 runs here and took ten later tests with it. Its second click could land just before react-native-web enabled the button again; the click was lost, and its unused stub answer reached the tests after it. Losing that click on purpose gives the same 11 failures. Fixed here: the test waits for the button, and the stub is reset after each test.
