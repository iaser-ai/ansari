# spir-484: ask for agreement to the terms (#484)

## Specify, 2026-12-24

- No spec existed, so this one starts from the issue. The owner ruled that it ships before the new
  app launches, web first.
- The issue's owner choices are D1 to D7 in the spec, each with a recommendation. Three are not in
  the issue's list and came out of reading the code:
  - Guests are real accounts with JWTs, so "signed in" has to say whether it includes them (D3).
  - The step covers the rail, which holds the only in-app account deletion (D4).
  - The app bundles the terms text, so an app and server on different versions could record agreement
    to text nobody saw. The app shows the step only when the versions match, and D5 asks for a
    check on the POST.
- Recommended shape: the app stays mounted and covered. Unmounting would lose a typed question,
  because the composer's text lives in the component.
- Review round: all three reviewers asked for changes, and all were taken bar two optional cuts. The
  main ones: the app did not send its client id to `apps/api`; a failed "I agree" could trap someone
  behind the step; and a cross-package version test could pass from a cache.
- Next: `spec-approval`, where the owner answers D1 to D7.
- For the plan (architect, 2026-12-24): #468 may give the privacy page its own effective date, and
  would make that split in `apps/frontend/constants/legal.ts` itself. The terms version stays
  `2026-10-06`. The version check here reads the terms' own date (`TERMS.effectiveDate`), never the
  shared `EFFECTIVE_DATE` constant, so it holds before and after the split.
- UX direction from the user, 2026-12-24, with the spec at its gate: a short centred card (title, one
  sentence linking the terms and the Privacy Policy, "I agree", log out, contact line) instead of
  the full terms on the step. The spec's step, D7 and criteria are revised to it. The sentence also
  covers being 18 or older and the Privacy Policy; the row still stores the terms version only.
- Ruling main-12, 2026-12-24: the spec is approved (card version) with one change. Guests are asked
  too (D3); the other six went as recommended. The spec is updated wherever D3 shaped it. Five guest
  points go to the plan. `lib/auth/context.tsx` is not edited without telling the architect, because
  #535 changes how sessions and the guest start there.

## Plan, 2026-12-24

- Five phases: record and version, routes, app logic, card, platform check.
- **Migration surprise.** `RELEASE.md` freezes app migrations until the contract PR, because the last
  drizzle snapshot still holds the legacy columns. Tried in a scratch copy: a plain generate stops on a
  rename prompt about `tokens`. Generating with the pre-cutover schema files put back temporarily
  gives only the new table, and the contract PR still sees exactly its four drops. This needs the
  architect's agreement.
- The migration is `0013`, because #524 already uses `0012`.
- The cover is a plain view, not a `Modal`, so the sign-in sheet can open above it on iOS.
- Found while planning: the transport reads the token when it sends, so a 401 retry after an account
  switch could record agreement for the wrong account. The plan aborts it and tests it.
- No Android SDK on this machine; an Android build is asked for early.
- Review round: Codex asked for changes, Gemini and Claude commented. Main results: a try settles at 10 s
  even if the token refresh hangs; react-query's automatic refetches are off for this read; Android
  stays a criterion only the owner can waive. Kept against advice: `DEPLOYED_THROUGH` moves in this PR,
  and the version scan imports the two constants.
- Architect: migration method agreed; this PR merges before #524. App architect: file list agreed; while
  the app is covered, no other sheet presents.
- Plan approved by the owner, 2026-12-24 06:15Z, with the five guest points as written. One addition from
  the app architect: the card leaves the keyboard alone while the sign-in sheet is open.

## Phase 1, 2026-12-24

- The table, the version constant, the helper and scan 9 are in. The generated SQL holds only the table,
  its unique constraint and its foreign key; a second generate with the real schema gives exactly the
  four contract drops. The architect reviewed the files and approved moving `DEPLOYED_THROUGH`.
  Nothing has been applied to any environment.
- The parity test failed on the missing table until the constant moved, so it does guard it.
- The four races (two writers, a rolled-back writer, deletion first, acceptance first) pass on a real
  Postgres outside the repository, each order forced by a held transaction.
- Scan 9 was also tried on the real files: a changed text, date, version or hash, and a missing file, each
  fail it. It imports from two other apps, so `repo-scans`' cached typecheck now hashes those two files.
- `RELEASE.md` has the method for generating before the contract PR, and a section for this release.
- For later: #468 also edits `constants/legal.ts`, so a merge of `develop` is expected there.

## Phase 2, 2026-12-24

- `GET` and `POST /api/v2/terms/acceptance` are in, with their two failure texts and places.
- The route tests use the real `apps/auth`, real JWTs and the migrated schema. The database failure is
  made by renaming the table away, which is what code deployed before its migration would meet.
- The deletion-first race also runs through the POST handler on a real Postgres: 401, not 500, no row.
- Only the route and its helper name the table. The frozen contract suite passes unedited.
- Fixed in passing: `apps/api/README.md` listed the preferences route as `GET/POST`; it is `GET/PUT`.

## Phase 3, 2026-12-24

- The app's logic is in: `lib/api/terms.ts` (the two requests, ten seconds each) and `hooks/useTermsStep.ts`
  (`needed`, `busy`, `failed`, `agree`). Nothing mounts it yet; that is phase 4.
- `apiFetch` neither refreshes nor retries for a caller that has aborted. Everyone else gets the refresh
  and one retry, as before.
- The tests run the real session provider, transport, query client and schemas; only `fetch`, storage and
  the clock are stand-ins. Twelve deliberate breakages (no abort on unmount, no cancelled read, a missing
  version check, and so on) each fail at least one test.
- One addition to the plan's shape: the hook takes `onGaveUp`, and the card will show the notice from it,
  because the notice's wording arrives with the other strings in phase 4. It runs from an effect, so a
  second failure caused by a dead session says nothing: the sign-out has already removed the step.
- Android now runs on this Mac, so the Android check is planned for phase 5, before the PR.

## Phase 4, 2026-12-24

- The card is in: `TermsStep` (the cover and the card), `UnderCover` (the app, out of reach but never
  remounted) and `lib/termsCover.ts` (whether the app is covered). A `Sheet` neither presents nor stays up
  while the app is covered, except the sign-in sheet.
- `inert` is set and removed from the store's own notice, not from a render: a render would come after
  `useOverlayFocus` has tried to give focus back, and an inert element cannot take it. `inert` also takes
  focus away before that hook notes where it was, so `UnderCover` notes and returns it.
- A closing sheet's focus trap pulls focus back while it leaves, then drops it. The card checks once after
  the exit and takes focus if nobody has it.
- "I agree" is never `disabled` while busy, only marked busy: a disabled button loses keyboard focus.
- Two small differences from the plan. The key is in `TermsStepHost`, in `TermsStep.tsx`, so the account
  tests run the real one instead of a source scan. On narrow windows the footer is two lines without the
  dot between the address and "Delete account"; on wide ones it is the approved single line.
- Twenty-one deliberate breakages were tried. Two were missed at first (no key, a sheet that presents for
  one render); each now has a test that fails on it.
- So far this is proved in jsdom only. Real browsers and phones are phase 5.

## Phase 5, 2026-12-24

Everything ran on this Mac: `apps/auth` and `apps/api` on a local Postgres built from both journals, and the
app from the Expo dev server or a debug build. Nothing touched staging. Real models were not called.

What was run and seen:

- **Web, desktop, Chrome.** New visitor, card, agree by keyboard, a typed question, sign up, card, agree,
  reload, log out. A second browser signed in to the same account is not asked. Tab stays in the card;
  Escape and outside clicks do nothing. The sign-in sheet opens above and returns focus to "Log in". A
  question being typed when the card arrives is kept, and the composer gets focus back. Light and dark.
- **Web, phone width.** An open language sheet leaves when the card arrives and does not come back. In
  Safari on the iOS Simulator the card sits above the toolbar, and the page returns to full height when the
  card arrives with the keyboard up.
- **iOS Simulator, app** (iPhone 17e; iPhone SE for the small screen). The same walk; the sign-in sheet over
  the card; an open sources sheet leaves for good; logging out without agreeing writes no row and the next
  sign-in asks again. At the largest text size with the longest draft (Tamil) the card scrolls to its end.
- **Arabic,** on the web and iOS: direction, layout and the mixed-direction email line are right.
- **Android emulator, app.** The same walk; the back button never dismisses the card, and closes the sheet
  above it first. With TalkBack on, focus lands on the card's heading. Stepping through by swipe could not
  be driven from here; the accessibility tree holds the card alone, in reading order.
- **Failures.** Status unreachable: the app opens. Failing after the card appears: error, then the notice,
  then asked again. A request that never answers ends at ten seconds.
- The database rows hold `askansari-web`, `askansari-ios` and `askansari-android`.

**Not run before the merge:** VoiceOver, and a real iPhone. The owner decided (main-15) to try both on
staging after the merge and before the release. Real Google and Apple sign-in are also for staging.

Found and fixed, each invisible to jsdom:

- **Two first requests of a new account** (older than this work, in `resolve-user.ts`). The step made every
  new guest send two at once. The loser could fail on the unique email of the account's own new row and was
  refused with a Sentry alert. On a real Postgres two inserts at once failed this way in about a third of
  rounds. The row is now looked up by id first. The Postgres test races new accounts until the failure has
  happened five times, and fails without the fix.
- **A focus ring on arrival.** Focus went to the first link, so a new visitor saw a ring around "Terms of
  Service". The card itself takes focus now (`land: 'box'` in `useOverlayFocus`). The first attempt moved the
  ring to the card, because the app's own focus rule is `!important`; only a screenshot showed it.
- **Arabic on iOS.** The first line was clipped, so "أمر" lost its hamza. The card's texts have headroom
  now. Other headings with a tight line height probably have the same fault; passed on, not fixed here.
- **A wrapped "I agree"** in long drafts was off centre and touched the button's edges.

For whoever drives a phone from a script: an empty accessibility tree on iOS was the system's "Save
Password?" prompt, and on Android `uiautomator` fails while anything animates and leaves the old dump behind.

## Review, 2026-12-24

- The whole diff was read again and the review document written. The scratch generate was repeated: with the
  real schema it still gives exactly the four contract drops.
- Lint and typecheck pass over the whole repository.
- `arch-critical.md` now says a plain generate in `apps/api` is wrong until the contract PR.
- Next: the PR's three reviews, then the `pr` gate. The table must be on staging before the merge.

- PR reviews: Gemini, Codex and Claude approve. Security and the app architect found no blocker.
- **Correction to the phase 5 entry.** The first-request race does not fail "in about a third of rounds" everywhere.
  On a quiet machine it was three or four of 500, so the test that waited for five was flaky. It is replaced by one
  that forces the failure on a real Postgres. Without the three lines of the fix it failed in all three runs; with them it
  passed in every run.
- `develop` is merged once #468's PR is in, on the architect's word.

## Scope change, 2026-12-24

- The user, directly: the card must not come as soon as the site opens, and a guest account must not be made until the
  person asks a question or logs in. The PR does not merge without this.
- The cause is older than the card: the app has always made a guest at launch, because `apps/api` has no anonymous path.
  The card made it visible.
- Amendment 1 is in the spec and the plan, awaiting approval. The server half stands. `lib/auth/context.tsx` has to
  change, so the order with #535 is settled before any code.
- Amendment 1 went back through the gates. The spec is approved (main-18), with "Not now" and without "Continue as guest".
  One PR for everything (main-17). The plan for phases 6 to 8 had its review round; all three reviewers asked for changes.
- The most useful finds: the undo of a guest's save could have wiped a log-in from storage; a visitor's card would have
  shown "Log out"; and using one set of credentials for each visitor means a lost answer never makes a second account.
- **Phases 1 to 5 are recorded a second time on 2026-12-24.** Going back to the spec for Amendment 1 made porch list them as
  not done. They were built, checked and committed earlier the same day, and nothing in them changed. On the architect's
  word, `porch done` was run again for each, with porch's own build and test checks and no code change.
  The suites really ran for phase 1 (about two minutes). For phases 2 to 5 turbo answered from its cache, because no code had
  changed, and only the uncached checks ran again.

## Phase 6: the app without an account, 2026-12-24

- Opening the app makes no account and, with nothing stored, no request. Signed out is a state it stays in. A stored guest is
  signed back in to in the background, by sign-in only; `loginAsGuest()` is the one path that signs a guest up.
- **Two things differ from the plan's wording, not from its rules.** A log-in is now put on screen inside its own step of the
  storage queue, so "saved but not yet on screen" can no longer happen; the guest's check still comes first in its step.
  And a refresh saves only while its session is still the one held, because the queue made that wait longer.
- `AuthError` carries the server's code (`lib/auth/api.ts`, not in the plan's table): the 409 rule needs it.
- "Log in to see this conversation" came with this phase, since its screen did. "Not now" comes with phase 7.
- Found by mounting the real screens signed out: a conversation's address with a question in it announced "Ansari is working on
  your answer" and used the question as its title. The question is now ignored until there is a session.
- Found and fixed, older than this work: "Try again" on the "Couldn't start that question" notice did nothing. It held the
  `ask` of a render in which the question was still pending.
- Each rule was taken out in turn (45 of them) and a test failed each time. Five had no such test at first and have one now.
- `AuthSheet.tsx` lost only the guest button, its handler and its strings; #532 changes the same file and will be merged in later.
- Until phase 7 a question asked signed out makes the guest without the card. No try-out from this commit.
- **Flaky test, not from this work:** `apps/auth/tests/client-ip.test.ts`, "a client-built x-real-ip list that no edge overwrote",
  failed once in porch's check with `fetch failed: other side closed` on the test's own local server. It passed eight times out of
  eight alone, and this branch changes nothing in `apps/auth` or `packages`. Left running; the check was run again.

## Phase 7: ask, agree, send, 2026-12-24

- Every way of asking goes through one gate, `lib/askGate.ts`: one question waits at a time, and it goes only from the account its
  wait ended with. That is read from the token the next request would carry, not from a render, because a sheet that closes
  can be drawn before the session it made.
- A visitor's "I agree" makes the guest, records, and lets the question go, on one card. An account's card is as before.
- **Choices the plan left open.** One "I agree" is over in ten seconds for the guest and the recording together. After two failed
  recordings the next question asks again for an account too, not only for a guest. A status whose read failed is read again
  for the question, and if it still cannot be read the question goes at once and does not wait the three seconds out.
  While "I agree" is answered the card's two links do not respond either.
- `logout` drops a waiting question when it starts, not when it ends: the sign-out call can take longer than the wait.
- react-native-web turns `aria-disabled` into the native `disabled`, which drops keyboard focus, so the card writes the attribute itself.
- Security's fix to `logout` is in its own commit: a slow log-out no longer wipes a log-in that landed meanwhile.
- About 80 rules were taken out one at a time. The first pass found eleven that no test held, two of them serious had they
  been wrong: the three-second wait ending under a card already up, and a dropped question answering for the next one.
- "Not now" is a draft in the seven other languages, as "Log in to see this conversation" is.

## Phase 8: the walk after Amendment 1, 2026-12-24

Everything ran on this Mac, as in phase 5: `apps/auth` and `apps/api` on a local Postgres, the app from the Expo dev server or a debug
build, from an empty device each time. Real models were not called; one check used a stubbed answer stream. `develop` was merged
first (e1762e98, with #319), so what was seen is the merged app.

What was run and seen:

- **Web, Chrome, desktop and phone width.** Open and leave: no request, and the same row counts before and after in both databases.
  Ask, agree: one guest, one row, one conversation with the question first. "Not now" and Escape; sign up and log in from the card; sign
  up from the page; log out and ask again from the stored guest; the terms and back; a follow-up after "Log in" goes to the home composer;
  a second tab. Failures: a limit, a fault, no answer (ends at ten seconds), storage that refuses, a recording that fails twice, a
  refused guest, no network, `apps/auth` never answering. Arabic and dark. A guest whose session dies in a conversation.
- **Safari on the iOS Simulator** (iPhone SE, a fresh one): the card fits above the toolbar, the keyboard goes when it comes and returns
  with "Not now".
- **iOS app** (iPhone 17e Simulator) **and Android app** (emulator): open and leave; "Not now", and Android's back button; the terms and
  back; agree; sign up from the card with a suggestion waiting; log out; log in from the card; no answer or no network; a recording that
  fails twice. One guest however often it was tried.
- The rows hold `askansari-web`, `askansari-ios` and `askansari-android`.
- No flash of the page before the card on the way back from the terms: both are drawn in the same frame.

**Not run before the merge,** as ruled (main-15): VoiceOver, a real iPhone, real Google and Apple sign-in.

Seven faults found and fixed, four of them older than this work. They are listed in the review document under "Phase 8". The two with the
widest reach: on the web every push rebuilt the screen underneath, and on Android with "Remove animations" on, new messages were invisible.

For whoever repeats this: an iOS driver whose companion outlives a simulator's restart throws taps away without an error, so restart it.
On Android `uiautomator` cannot read a screen with the shadow video on it; switch animations off, and also try once with them on. And
look at the pictures: two of my checks said PASS having compared nothing.

**Blank pages on Android with "Remove animations" on (#505).** Measured on the emulator with a debug build, About and Privacy in turn.
With `useEntrance`: none blank of 12 warm opens and none of 6 after a cold start. With the hook bypassed: 5 of 6 warm opens blank. In the
cold starts the page was the first thing opened from home; a link that starts the app was not tried.

## Review of the whole change, 2026-12-24

- Three reviews of the PR: Codex and Claude approve, Gemini comments on small things. The architect's integration review found one real gap, from
  security's read: a question in a conversation's address (`?q=`) was sent without the gate. Coming from home that is right, since the gate ran
  there, but an address can be opened by hand. Home now leaves a one-shot mark for the conversation it made; without it the question is asked
  about first, and nothing is drawn of it meanwhile. Checked in Chrome: by hand agreed and not agreed, "Not now", a reload, and from home.
- "Log in to see this conversation" broke in two on a wide window because the phone's gutter was used at every width.
- One line of the review document had said "Addressed" for a note I had not yet written. It is written now, and the document says so.

## The guest's sign-in has its own file (after the `pr` gate was requested)

Asked for by the person reading the PR. The guest part of `lib/auth/context.tsx` moved, line for line, to
`lib/auth/useGuestSession.ts`; `AuthProvider` keeps the session and hands the hook what it needs. No behaviour
changes. The scan for who makes a guest now names the new file and checks that neither auth file calls
`loginAsGuest` itself. Suite 1968 of 1968, types and lint clean, web export builds. Not walked in a browser yet.
The `db:generate` note in `apps/api` now says what "the contract PR" is. Both wait locally for the next push.

## Merged develop with #532 and #540

`AuthSheet.tsx`: #532's lock and its attempt numbers are kept whole. The guest button and its handler stay removed,
with the test steps that pressed it. The sheet's two entrances go through `useEntrance`, and the scan has no
exceptions left. Suite 2050 of 2050, types and lint clean.

How the lock and the card's "Log in" behave together (four new tests in `TermsStep.test.tsx`, and walked in Chrome):
the lock belongs to the sheet, and the question waits on the card beneath it with no time limit.

- The window ends in an account: the sheet goes; the question goes from that account, after its own card if it owes one.
- They come back without one: after a second the sheet is free. The question still waits, and email or another try sends it.
- They close the sheet while the window is open: the card answers again, and that window can sign nobody in any more.
- They close it while the credential is being posted: the session still lands. The question is not sent; it stays in
  the composer, and the account gets its own card.

Walked in Chrome on the merged build, with the guest's code in its new file: open and leave, Not now, "I agree", ask
again, reload, sign up, log out and ask again, log in from the card (agreed before, and not), `?q=` by hand, and a
guest whose session died. All pass. Google's library and its answer were stand-ins, and the page's focus was
simulated; the pop-up was a real one. Apple's button needs https, so it was not walked here.
A first run failed because Chrome refuses calls to local services from a page whose files are injected by the test
driver. Serve the build from a real port instead.

## Two findings about a change of account (review of the merged head)

Both were older than the refactor, and both were reproduced before anything was built.

- **A guest over another tab's account.** The visitor's card is up, another tab signs in, "I agree": the guest was
  written over the stored account. Now the tap reads the stored session first and hands the question to that account,
  which is asked for itself; the tap records nothing for it. The save of a guest reads storage again in the same
  ordered step, since requests lie between the two; that also covers a guest being resumed. If the account appears
  only while the guest is being made, the question stays in the composer.
- **A question sent again as the next account.** A 401 that arrived after a change of account was retried with the
  new account's token. Now `apiFetch` and `streamChat` retry only when the fresh token has the `sub` of the one the
  request was sent with, and a token that cannot be read is no match. Home hands a new conversation on only to the
  account the question was let through for; otherwise the question returns to the composer, unsent.
  The harm was a write as the wrong account and a card that did not come, not a leak.

Every rule was removed in turn, and a test failed for each. Two had no test at first. One of them, "the tap is not
that account's agreement", was hidden by a second protection: the card's request is aborted when the card goes.

Walked in Chrome on the build of these commits, all pass: every guest path again, the provider's window again, two
real tabs (an account that has agreed, and one that has not), a token the server refuses (the request is refused,
the token renewed, the request sent once more, for a conversation and for a message), and a change of account while
the conversation is being made. Suite 2078 of 2078.

Left to #535: `refresh()`, a dead session and a log-out writing to shared storage without looking; the moment
between the read and the save; a limit on making a conversation; what a dropped guest leaves behind.

## A question sent from a conversation nobody is looking at

A screen under a pushed one stays mounted. A conversation opened with a question in its address, and then left for
About, sent that question from there once the reader signed in or its read landed (reproduced in Chrome, three
ways). The effect now also asks whether its screen is focused, for a question home let through as well, so it waits
for the reader to come back, and sends once. A test router that calls every screen focused could not have shown
this: `SignedOut.test.tsx`'s now knows which screen is on show, and keeps each screen's own parameters.

From security's read: home carried the account in one ref for all the conversations being made. It now travels with
each one. Each rule was removed in turn and a test failed. Suite 2083 of 2083; the walks were run again.

The owner's word is that the terms table is on staging (main-20, 2026-12-25 03:25 UTC).

## Verify, before the merge (2026-12-25)

The owner approved the merge (ruling main-21, 03:52 UTC), and the terms table is on staging (main-20).

**Ran:** the head `b0d2b308` as a local install: the exported web app, `apps/api` and `apps/auth` in production mode,
each on its own scratch database with every migration applied, `0013` included. The served build was compared with
the one made from this head, and the two services' code has not changed since they were started.

**Saw**, in Chrome, 36 checks and none failed:

- Opening and leaving makes nobody. A question brings the card; "Not now" keeps the question; "I agree" makes one
  guest, writes one row (`askansari-web`, `2026-10-06`) and sends once. The next question brings no card.
- Signing up brings the account's own card, with its own row. Logging out makes nobody. "Log in" from the card sends
  the question from that account, after its own card if it owes one.
- Two tabs: a guest never replaces the account the other tab stored, and the tap is not that account's agreement.
- A refused token is renewed and the request sent once more. After a change of account it is not sent again.
- A question in an address waits until its conversation is on show, and is sent once.

**Not seen here:** an answer (no model is connected), real Google and Apple sign-in, VoiceOver, TalkBack by swipe and
a real iPhone. They stay on the staging list in the review.

Last entry: what follows is porch's record and the merge.

## Merged develop with #536 (crash reporting) and #543

#536 merged first, so the approved head conflicted, and nothing was merged. Five documents were resolved with both
sides kept: `RELEASE.md`, `apps/frontend/README.md`, `arch-critical.md`, `arch.md`, `lessons-critical.md`. No code of
this project changed: every code file is the one approved or develop's own, except two that git combined from both,
`constants/legal.ts` (here a comment, there the Privacy Policy's date and paragraph) and `ci.yml`.

Suites: frontend 2311, `apps/api` 2269 with 13 skipped, repo scans 33. Walked in Chrome with crash reporting on and a
collector on this machine: the earlier walks again, and a crash provoked while the terms card was up. It was
reported, the question stayed, and "I agree" then sent it once. No report held a question, an email or a token.
