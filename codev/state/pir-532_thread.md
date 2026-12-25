# pir-532: Google's web button and the sign-in lock

## 2026-12-24, plan

- Measured before planning, in desktop Chrome with dummy ids. Google runs `click_listener` even when its window was blocked. Chrome reports Google's window as `closed` while it is still on screen, so the window cannot be watched; page focus can.
- Apple JS reports a closed and a blocked window by itself, at once.
- `medium` removes the personalised form, but its label is large once scaled: 22 px at 50 px high, 19 px at 44. The plan recommends 44 for both provider buttons and lets the owner compare.
- Google's English label in Arabic (#531) is the library's placeholder; loading the library with a language fixes it. The final button needs a real client id to check.
- Safari, the iOS Simulator and the final (non-placeholder) button are not checked yet.

## 2026-12-24, plan revised after the architect's review

- "Log in" now shares the height too. Recommended 46 px, the tallest at which Google's label fits a 320 px phone in most languages (6 of 8); 50 px is shown beside it. This replaces the 44 above.
- A provider sign-in could apply its session late, over a newer one. The plan adds an abort at the 60 s limit and a guard in the auth context. The guard also covers closing the sheet mid-attempt, where the fault exists today.

## 2026-12-24, plan revised after the security architect's review

- The guard now covers every way of signing in: the newest attempt started wins, and sign-out counts as one. Saving and applying a session become one queued step, so storage and screen cannot disagree.
- Found while planning it: the automatic guest needs a second condition, that no session is held. Otherwise it could replace an email login that started before it. A dropped automatic guest runs again when nothing is held, so nobody is left without a session.
- Not proven until a real sign-in on staging: that a button redrawn or made inert while Google's window is open still delivers the credential.

## 2026-12-24, last points before the owner

- "Run the dropped guest once more" had a gap: a second login that started during the rerun and failed left no session. Now whichever attempt ends last starts the automatic guest if nothing is held. It stays bounded, because a guest that itself fails starts no other.
- The auth context work goes in its own commits, for a separate security review.

## 2026-12-24, split

- The auth context work (newest attempt wins, one save-and-apply step, automatic guest, posting limit and abort) moved to #535, for its own security review. The reasoning is in this thread and in earlier versions of the plan. This change stays in the button and the sheet.
- Kept here, because the lock needs it: a late email or guest failure from a closed card must not unlock a reopened one, and late Apple results are matched to their own attempt.

## 2026-12-24, built

- Google, Apple and "Log in" share one constant, `WEB_BUTTON_HEIGHT` (46), in `lib/auth/providers/web-button.ts`. Measured in Chrome in all eight languages at 320 px. At 46, Google's button is lower only in Urdu (44.7) and Indonesian (42.4).
- Surprise 1: Apple's Bosnian label wrapped on a 320 px phone, once enlarged. It now stays on one line and shrinks to fit, like Google's.
- Surprise 2: iPhone Safari does not report focus after a change of tab until the page is touched, so the sheet stayed locked on return. A page that was hidden now counts as back once it is visible. This differs from the plan, which wanted focus as well.
- Google's button is white in both modes, so it no longer needs to know the theme, and a theme change no longer redraws it.
- Checked with dummy ids, Google and Apple each. Desktop Chrome: window closed, window blocked. iPhone Safari in the Simulator: tab closed. Close was checked while waiting for Google, in Chrome.
- Not checked: Safari on the Mac, which needs a setting only the owner can turn on; Google's final button, which needs a real client id.
- Each of 11 guards was removed in turn; a test failed every time.

## 2026-12-24, the iOS app in the Simulator

- A release build with dummy ids. The native buttons are unchanged: 50 px, Apple first.
- Google cancelled at the system prompt, and closed on Google's page: the sheet is free each time, with no message.
- Apple, on a Simulator with no Apple Account: the system asks to sign in to one. Closing that frees the sheet. A real Apple sheet, and its cancel, need a device or an account.
- `expo run:ios` asks for a signing certificate even for the Simulator when Sign in with Apple is on. `xcodebuild` with an ad-hoc signature works.

## The owner's try-out: 46, and two asks, 2026-12-24

- The owner chose 46 px and asked for two things: the gap between the provider buttons should match the gap between the fields, and
  did the provider labels look bigger than "Log in"?
- **Gap.** It was 10 against 12. One constant now sets both. Measured at 12 in all eight languages, light and dark: on the web at 320 px
  and on desktop, on both faces; in the iPhone app in the Simulator, on "Log in". On the web, Google's frame now shrinks with its button,
  or the gap would have looked larger where a long label makes the button smaller.
- **Labels.** They were bigger on the web: Google 20.1, Apple 19.8, "Log in" 15.5. "Log in" is now 19.8. Google's font cannot be set, only
  its button's size, and Apple's guideline ties its label to 43% of the button's height. Google's `large` would give about 16, but
  brings back the personalised form the plan ruled out. The owner has this choice before the gate.
- **The real Google button has still not been seen on this Mac.** Google refuses localhost for the staging client, and localhost must not be
  added to it: a page on a developer's machine could then get sign-ins that staging accepts. A separate development client is the way.
  Until then Google's library shows its own stand-in, which looks like a finished button.
- A trap for the next person: a release build shows only the offered languages and silently falls back to English. A first
  native run "in seven languages" was English seven times; the button's label in the output gave it away. A build on the
  preview channel shows the drafts.

## Review, 2026-12-24

- The owner kept the label size after seeing the page, and approved the dev review.
- `develop` merged in with no conflict. A trap: after a merge that adds interface text, `tsc` fails on the new keys until `pnpm run gen:types`
  is run, because the key types are a generated, ignored file.
- The review lists what is still owed: the real Google button and completed sign-ins on staging, and a real Apple cancel on a device.
- Reviews: Gemini and Claude approved, Codex asked for changes. Its first point was a real fault: a failed redraw of Google's button while
  waiting left the sheet locked. Fixed. Its second is the plan's rule; the text had claimed more, and is corrected.
- An existing provider test turned out to be flaky (a click just before react-native-web enables the button). Fixed in the test.
- The architect's integration review: three small points, done (a closed sheet's Google button cannot report a failure to a reopened one; the width-change test is back; `arch.md` on the smaller Google button).
- Security said yes. Added with it: a provider start that threw (none should) would still free the sheet.

## Merge, 2026-12-25

- The owner approved the PR. It merges into `develop` as #541.
- Still owed after the merge: the real Google button on staging; completed sign-ins with Google and Apple once #535 is in; a real Apple
  cancel in the iOS app with the first phone build.
