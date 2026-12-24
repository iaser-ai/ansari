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

| Option | Result | Verdict |
|---|---|---|
| **A. `medium`, scaled evenly to 44 px; Apple also 44 px** | Google's label 19 px. No personalised form. | **Recommended** |
| B. `medium`, scaled to 50 px | Label 22 px, against 15.5 px on "Log in". Too wide for a 320 px phone in Urdu, French, Indonesian, Tamil and Turkish, and slightly in English. | Second choice |
| C. `large`, scaled to 50 px | Label 17.5 px, but the personalised form stays. | Fails the acceptance |
| D. `large` under 200 px wide | No personalised form, but cannot fill the width. | Fails the acceptance |
| E. Our button over a hidden Google one, or our own sign-in flow | | Ruled out by the brief |

With A:

- Google: `size: 'medium'` (32 px), `theme: 'outline'` in both modes, requested width divided by the scale, `transform: scale(44 / 32)`. Proportions are kept, as Google's branding page requires. Text stayed sharp in Chrome.
- Apple on the web: 44 px high, with its label about 18 px and its mark in proportion. Apple's own guideline sets the label at 43% of the button's height, which is 19 px here. Colours stay as in #526.
- The two provider buttons share one maximum width, 550 px (400 x 1.375), centred.
- If Google's label needs more room than the sheet has, the scale drops until it fits. At 44 px only Indonesian on a 320 px phone was too wide (289 px for 280), so that button would be about 1 px lower than Apple's.
- The height is one constant. **At dev-approval the owner sees 44 and 50 side by side and picks.** 44 leaves both provider buttons 6 px lower than "Log in"; 50 does not, but its labels are much larger.
- The iOS and Android buttons are both ours, already match, and do not change.

**Arabic (#531).** The library shows a placeholder until Google's iframe arrives, and with a dummy id the placeholder is all there is. It is English because we load the library without a language. Loading it with `?hl=<language>` made the placeholder Arabic, and at `medium` the logo stood clear of the label. The library is still loaded once per page, in the language of that moment; the final iframe follows a later language change, as today. The iframe itself needs a real client id to check.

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

**Apple on the web** keeps its own signals and gains the same 60 s limit, for the case where Apple never answers. **Posting a token** (either provider, web) gains it too, because the auth client sets no time limit on that request: the sheet is freed with the existing "Couldn't reach Ansari" line. A result that arrives after a release is used only if nothing else has started. The native system sheets, and email and guest sign-in, are unchanged.

### 3. Answers to the security architect

1. **No re-initialising on release.** Timers, focus and redraws never call `initialize`. Only an arriving credential mints a new nonce, as today. Close still remounts the button (`key={epoch}`), which is #466's deliberate way of dropping a late credential.
2. **Waiting is not posting.** A credential is accepted while `google-waiting`, or after a release when nothing else has started. It is dropped when another attempt (or a posting) is busy, when the epoch has moved on, or when its nonce claim is not the current one.
3. **A window that never opened** is freed after 2 s. All signals, and what is seen after each, are in the table above.
4. **Google's rendered button is what is clicked,** visible and scaled evenly. Nothing is laid over it.
5. **The limit is 60 s** for each stage: waiting, then posting. No provider path on the web outlasts it. Each way out has a test, listed below. **For you to confirm:** native system sheets keep no limit, since the operating system always answers them.

**Theme, width or language changes while Google's window is open:** the button is redrawn as today. That does not touch the nonce, the wait or the watcher, and in Google's code the link to the open window is made at the click, not at the draw. The redrawn button stays disabled until release.

**When the sheet closes after a successful sign-in does not change (#484).** `closeAuthSheet()` still runs at the same point, right after `submitProviderToken` resolves.

## Files to Change

All in `apps/frontend`. No new interface text, so no catalogue changes. `app/_layout.tsx` is not touched.

- `lib/auth/providers/google.web.tsx`: size, theme, scale and fit; `click_listener`; the watcher; library language; `inert` while disabled, which closes the keyboard gap.
- `lib/auth/providers/window-return.ts` (new) and `window-return.test.ts` (new): the rule in the table.
- `lib/auth/providers/types.ts`: `onAttemptStart` and `onAttemptEnd(reason)` on `GoogleRenderedButtonProps`.
- `components/AuthSheet.tsx`: `google-waiting`, the credential rule, the 60 s limits, Apple's web size, the shared maximum width.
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
| Same height, width, shape | `google.web.test.tsx`: `medium`, `outline` in both modes, width divided by the scale, the fit rule, the 550 px cap. `AuthSheet.providers.test.tsx`: Apple's web size. Then the owner's eye. |
| Every way the wait ends | `window-return.test.ts`, fake timers: focus back, hidden then visible, focus lost again inside the 1 s, never away, 60 s, paused timers, stopped on unmount |
| The lock, both providers | `AuthSheet.providers.test.tsx`: locked from the click; freed on each reason with the right message; Close works; Google can be started again; Apple freed on cancel, unavailable and 60 s; posting freed at 60 s |
| Nonce and late credentials (#466) | `google.web.test.tsx`: release and redraw leave one `initialize`. `AuthSheet.providers.test.tsx`: accepted while waiting and after release; dropped when busy, posting or closed. Existing tests stay. |
| Keyboard | `google.web.test.tsx`: disabled means `inert` |

**In real browsers, by me:** Chrome and Safari on this Mac and Safari in the iOS Simulator, with cancelled, closed and blocked windows for both providers, using dummy ids. In the iOS app in the Simulator, as far as a build without real ids allows: starting and cancelling each provider. The review records what ran and what did not. If Safari's automation is off on this Mac, I will ask for it.

**At dev-approval:** the running sheet, before and after, light and dark, desktop and phone width, 44 against 50, and Arabic.

**Needed from the owner, best before dev-approval:**

1. A development Google web client id that allows `http://localhost:8081`, placed in the untracked `apps/frontend/.env.local`. Without it only Google's placeholder can be shown, not the final button.
2. The owner signed in to Google in that browser, with an account that has approved that client before. Only this can prove the personalised form is gone.
3. A real Apple sign-in on an https address (staging), since the sheet does not offer Apple over http. Real sign-ins in the iOS app need the owner's accounts too.
