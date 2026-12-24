# PIR Plan: Google's web button matches Apple's, and the sheet locks while Google's window is open

## Understanding

**The button.** On the web Google draws its own button (`apps/frontend/lib/auth/providers/google.web.tsx:85-103`), at `size: 'large'` (40 px) and `filled_black` in dark mode. Our Apple button is 50 px (`components/AuthSheet.tsx`, `styles.provider`). At `large`, Google swaps in the two-line "Continue as ..." form for a returning person. Two more faults found while reading:

- Google's button is at most 400 px wide and Apple's is not, so they differ on any sheet wider than that (a large phone in landscape, a small tablet).
- A locked Google button only ignores the pointer. The keyboard can still reach it.

**The lock.** The sheet turns busy only when a credential arrives (`onGoogleCredential`), because nothing tells it that an attempt began.

**What was measured** (throwaway pages, desktop Chrome 159, dummy client ids, Google's current library):

| Question | Result |
|---|---|
| When does `click_listener` run? | After Google's `window.open`, in the same call. It also runs when the window was blocked. |
| Can the page watch Google's window? | No. Chrome reported it `closed` 0.4 s after opening, while it was still on screen (seen on Google's error page, which is what a dummy id gets). |
| Does page focus work? | With Chrome in front, `document.hasFocus()` turned false as the window opened. It did not turn true by itself when the test tool closed the window, only at the next click. With Chrome not in front it stayed true. So focus needs the time limit behind it. |
| Apple: closed and blocked window | `popup_closed_by_user` and `popup_blocked_by_browser`, reported at once. The existing code already frees the sheet on both. |
| `outline_dark` theme | Google's library drops it unless Google has switched it on, so we cannot rely on it. |

## Proposed Change

### 1. The button

Google, Apple and "Log in" are the same height and width on the web; "same size as Log in" is part of the acceptance. The question is which height. Measured at `medium`, in all eight languages, on a 320 px phone (280 px of room):

| Height of all three | Google's label | Languages whose label fits a 320 px phone | Verdict |
|---|---|---|---|
| 45 px | 19.7 px | 7 of 8 (not Indonesian) | |
| **46 px** | **20.1 px** | **6 of 8** (not Indonesian or Urdu) | **(a), recommended** |
| 47 px | 20.6 px | 4 of 8 (not Tamil or French either) | |
| 50 px | 21.9 px | 2 of 8 (only Arabic and Bosnian) | (b), shown beside it |

I recommend 46: the tallest height at which most languages fit, and its label is the closer of the two to the 15.5 px on "Log in". These widths come from Google's placeholder; its final button uses another font, so they are measured again once there is a real client id.

**At dev-approval the owner sees (a) all three at 46 and (b) all three at 50**, and picks. The height is one constant.

Other options, all rejected: `large` scaled to match (the personalised form stays); `large` under 200 px wide (cannot fill the width); our button over a hidden Google one, or our own sign-in flow (ruled out by the brief).

How it is done:

- Google: `size: 'medium'` (32 px), `theme: 'outline'` in both modes, requested width divided by the scale, `transform: scale(height / 32)`. Proportions are kept, as Google's branding page requires. Text stayed sharp in Chrome.
- Apple on the web: the same height, with its label at 43% of it, as Apple's own guideline says: 19.8 px at 46, 21.5 px at 50. Its mark grows in proportion. Colours stay as in #526.
- "Log in" / "Create account" on the web: the same height. Its 15.5 px label and its corners do not change. The email and password fields stay at 50 px.
- Google's button cannot be wider than 400 px before scaling (575 px at 46, 625 px at 50), so on wider sheets the sheet's content is capped at that width and centred. All three stay equally wide.
- Where Google's label needs more room than there is, its scale drops until it fits. At 46 on a 320 px phone that makes Google's button about 45 px in Urdu and 43 px in Indonesian, beside 46 for the others.
- The iOS and Android buttons are all ours, already match, and do not change.

**Arabic (#531).** The library shows a placeholder until Google's iframe arrives, and with a dummy id the placeholder is all there is. It is English because we load the library without a language. Loading it with `?hl=<language>` made the placeholder Arabic, and at `medium` the logo stood clear of the label. The language comes only from our own list (`lib/i18n/languages.ts`) and is encoded; an unknown value adds no parameter. The origin and the rest of the address stay the same. The library is loaded once per page, in the language of that moment, and a language change never adds a second copy; the final iframe follows a later language change, as today. The iframe itself needs a real client id to check.

### 2. The lock

A new state, `google-waiting`, separate from `google` (posting the token). `click_listener` starts it. While it lasts, every control but Close is disabled and Google's button is dimmed.

A small watcher (`lib/auth/providers/window-return.ts`) decides when to free the sheet. "Away" means `!document.hasFocus()` or the page is hidden, so a phone tab and a desktop window follow one rule.

| What happened | What frees the sheet | What the person sees |
|---|---|---|
| Cancelled or closed window, desktop | Page has focus again for 1 s | The sheet, usable, no message |
| Closed tab, or back to our tab, on a phone | Page visible and focused for 1 s | The same |
| Came back with Google's window still open | The same rule | The same. Finishing in Google's window still signs them in |
| Blocked window, or none opened | Page never went away within 2 s | "Sign in with Google isn't available right now. Use your email below." (existing text) |
| No signal at all | **60 s after the click** | The sheet, usable, no message |
| Close | At once, always | The sheet closes |

The 60 s is checked against the clock, so a phone that pauses timers in a hidden tab frees the sheet on return.

**Accepted cost:** someone who clicks our page while Google's window is open gets a usable sheet about 1 s later. Google gives no signal that separates this from a closed window.

**If the sheet unlocks and then turns busy again.** A credential that lands after the 1 s is still accepted. The person sees the sheet become usable, then lock again with the small spinner under Google's button, then close, signed in. Anything typed stays in the fields until it closes. If they had already pressed "Log in", that attempt goes on and the credential is dropped. I expect this to be rare: a phone holds messages for a hidden tab and delivers them as the tab wakes, when the 1 s starts. That is reasoning, not a measurement. With a real client id I will time the gap between focus returning and the credential, on desktop and a phone browser. If 1 s is too short I will raise it to 2 s, which only makes a cancel feel slower.

**Apple on the web** keeps its own signals and gains the same 60 s limit, for the case where Apple never answers.

**What "nothing else has started" means after a release.** Every attempt in the sheet gets its own identity, because the provider's name is not enough:

- A late Google credential or Apple token is dropped while another attempt is in flight, and once one has succeeded, since the card is then closed. If the other attempt failed, it is used: the person has just finished that window, and nothing else is going on.
- A late Apple token is also dropped if a second Apple attempt has started, whatever became of it. Apple's library keeps one window and one nonce at a time, so an old attempt could otherwise post a token with the wrong nonce.
- A late Apple cancel or failure is ignored if anything has started since. Otherwise it would unlock the new attempt.
- A late email or guest failure from a card that was closed no longer frees, or writes an error on, a card opened since. Today it does. With the lock, it would unlock the sheet while Google's window is open or a token is being posted.

**Posting a token** stays as it is today: the sheet is locked until the answer or Close, with no time limit and no abort. The native system sheets, and email and guest sign-in, are unchanged but for the late failure above.

### 3. Moved to issue #535

A sign-in that finishes late can still replace a newer session, for example after closing the sheet mid-attempt. That fault exists today and this change does not make it easier to reach. Its fix is issue #535, with its own full security review: the newest attempt wins, saving and applying become one step, the automatic guest follows the same rule, and posting gets a time limit and an abort. **Nothing in `lib/auth/context.tsx` or `lib/auth/api.ts` changes here.**

### 4. Answers to the security architect

1. **No re-initialising on release.** Timers, focus and redraws never call `initialize`. Only an arriving credential mints a new nonce, as today. Close still remounts the button (`key={epoch}`), which is #466's deliberate way of dropping a late credential.
2. **Waiting is not posting.** A credential is accepted while `google-waiting`, or after a release when nothing else is in flight (section 2 says exactly when). It is dropped when another attempt (or a posting) is busy, when the epoch has moved on, or when its nonce claim is not the current one.
3. **A window that never opened** is freed after 2 s. All signals, and what is seen after each, are in the table above.
4. **Google's rendered button is what is clicked,** visible and scaled evenly. Nothing is laid over it.
5. **The limit is 60 s** for waiting, on the web, for Google and Apple. No wait outlasts it, and each way out has a test, listed below. Posting a token has no limit in this change: it ends with the answer or Close, as today. Its limit comes with #535. Native system sheets have no limit, as confirmed.

**Theme, width or language changes while Google's window is open:** the button is redrawn as today. That does not touch the nonce, the wait or the watcher, and in Google's code the link to the open window is made at the click, not at the draw. The redrawn button stays disabled until release.

**Not proven until a real sign-in completes:** that a button redrawn, or made `inert`, while Google's window is open still delivers the credential. Reading Google's code says it does. It is checked on staging after #535 merges, and the PR will list it as owed.

**When the sheet closes after a successful sign-in does not change (#484).** `closeAuthSheet()` still runs at the same point, right after `submitProviderToken` resolves.

## Files to Change

All in `apps/frontend`. No new interface text, so no catalogue changes. `app/_layout.tsx` is not touched.

- `lib/auth/providers/google.web.tsx`: size, theme, scale and fit; `click_listener`; the watcher; library language, with a comment naming Google's JavaScript API reference (`locale`), which documents `hl`; `inert` on the button's own wrapper while disabled, which closes the keyboard gap. Close is outside it.
- `lib/auth/providers/window-return.ts` (new) and `window-return.test.ts` (new): the rule in the table.
- `lib/auth/providers/types.ts`: `onAttemptStart` and `onAttemptEnd(reason)` on `GoogleRenderedButtonProps`.
- `components/AuthSheet.tsx`: `google-waiting`, the credential rule, the 60 s limit on waiting, an identity per attempt, Apple's web size, the shared height and maximum width, "Log in"'s web height.
- `lib/auth/providers/google.web.test.tsx`, `components/AuthSheet.providers.test.tsx`: tests.
- `tests/bundle-providers.test.ts`: only if the library's address with a language affects it.
- `codev/resources/arch.md`: the sign-in sheet and platform files paragraphs.

## Risks & Alternatives Considered

- **Focus behaves differently in Safari or on phones.** Only desktop Chrome was measured. Safari and iOS Simulator Safari are checked during implementation; the 60 s limit and Close hold whatever they show.
- **A slow computer takes over 2 s to open the window.** The "isn't available" line would show early. The credential is still accepted and clears it.
- **Google changes its `medium` size.** The fit rule keeps it inside the sheet, but heights would differ until we adjust.
- **Rejected: watching the window by wrapping `window.open`.** It changes a page-wide function, and Chrome's `closed` value was wrong.
- **Rejected: Google's FedCM button.** It brings the personalised form back.

## Test Plan

| Acceptance | Test |
|---|---|
| Same height, width, shape | `google.web.test.tsx`: `medium`, `outline` in both modes, width divided by the scale, the fit rule. `AuthSheet.providers.test.tsx`: Apple and "Log in" at the shared height, the width cap. Then the owner's eye. |
| Every way the wait ends | `window-return.test.ts`, fake timers: focus back, hidden then visible, focus lost again inside the 1 s, never away, 60 s, paused timers, stopped on unmount |
| The lock, both providers | `AuthSheet.providers.test.tsx`: locked from the click; freed on each reason with the right message; Close works; Google can be started again; Apple freed on cancel, unavailable and 60 s |
| Nonce and late credentials (#466) | `google.web.test.tsx`: release and redraw leave one `initialize`. `AuthSheet.providers.test.tsx`: accepted while waiting and after release; dropped when busy, posting or closed. Existing tests stay. |
| Late results in the sheet | `AuthSheet.providers.test.tsx`: after a release, a late Google credential or Apple token is used if nothing else has started, or if what started has failed; it is dropped while email, guest or the other provider is in flight; a late Apple token is dropped after a second Apple attempt; a late Apple cancel or failure does not unlock a newer attempt; a late email or guest failure from a closed card leaves a reopened card locked and unmarked |
| Posting is unchanged | `AuthSheet.providers.test.tsx`: locked past 60 s, until the answer or Close |
| The library's language | `google.web.test.tsx`: a known language is added, an unknown one is not, same origin and path; a language change and a reopened sheet leave one script |
| Keyboard | `google.web.test.tsx`: disabled makes the button's wrapper `inert`. `AuthSheet.providers.test.tsx`: Close stays usable. |

**In real browsers, by me:** Chrome and Safari on this Mac and Safari in the iOS Simulator, with cancelled, closed and blocked windows for both providers, using dummy ids. In the iOS app in the Simulator, as far as a build without real ids allows: starting and cancelling each provider. The review records what ran and what did not. If Safari's automation is off on this Mac, I will ask for it.

**At dev-approval:** the running sheet, before and after, light and dark, desktop and phone width, all three buttons at 46 and at 50, and Arabic.

**Needed from the owner, before dev-approval:**

1. A new development Google web client id that allows `http://localhost:8081`, in the untracked `apps/frontend/.env.local`. None allows localhost today; the architect is asking. It will show the real button and let me time the gap between focus returning and the credential. Every server refuses its sign-ins, by design.
2. The owner signed in to Google in that browser, with an account that has approved that client before. Only this can show that the personalised form is gone.

**After this merge, on staging:** a quick look at the real button.

**After #535 merges, on staging:** a completed Google sign-in, including one where the theme, width or language changed while Google's window was open; a real Apple sign-in, which needs https; and real sign-ins in the iOS app.
