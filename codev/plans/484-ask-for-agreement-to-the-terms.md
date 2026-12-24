# Plan: Ask for agreement to the terms in the new app, and record it

**Specification**: [codev/specs/484-ask-for-agreement-to-the-terms.md](../specs/484-ask-for-agreement-to-the-terms.md) (approved, ruling main-12)

> **Amended on 2026-12-24: see *Amendment 1* at the end. Its spec is approved (ruling main-18);
> this part of the plan awaits approval.** It replaces G2, G3 and the
> statement that `lib/auth/context.tsx` is not edited.

## Executive Summary

The spec's Approach 1: the app loads normally, asks `apps/api` whether the account has agreed, and
covers itself with a card when it has not. Five phases, all commits in one PR: the table and the
version, the two routes, the app's logic, the card, then the check on real platforms.

Two choices shape the app half:

- **The cover is a plain full-screen view, not a `Modal`.** It sits last inside the app's own root.
  The sign-in sheet is a `Modal`, so it opens above the card without two modals being presented side
  by side, which iOS does not do reliably. The view also gets the web shell's height and the
  interface direction from the root, which a web `Modal` does not.
- **The card's logic is mounted per account**, keyed on the session token, which a token refresh does
  not change. A change of account unmounts it: requests are aborted, and late answers have nowhere to
  land.

`lib/auth/context.tsx` is not edited. The card only reads `useAuth()`: `status`, `session`, `isGuest`
and `logout`. The sign-in rework (#535) can therefore land before or after this.

## For the owner: the five guest points

| # | Point | Recommendation |
|---|---|---|
| G1 | A guest's second button | **"Log in"**. It opens the existing sign-in sheet above the card. Closing the sheet, or choosing "continue as a guest" in it, brings the person back to the card. |
| G2 | A guest agrees, then signs up or logs in | **Asked again, once, unless that account has already agreed.** The record is per account, and the sheet can log in to an account that belongs to someone else, so a guest's agreement is never copied. |
| G3 | A new visitor's first card | **After the guest account exists and the server has answered.** Until then the visitor sees today's short spinner, then briefly the app. If the guest cannot be made, there is no account to record against: no card, and the app behaves as it does today. The card comes with the next guest. |
| G4 | "Delete account" on a guest's card | **Hidden.** The deletion page offers a guest only a prompt to sign in. A real account whose name is exactly "Welcome Guest" is treated as a guest here, as it already is everywhere else in the app. |
| G5 | Shared conversations | **No card, and no guest account made**, as today. |

## Settled with the architect, 2026-12-24

| # | Point | Answer |
|---|---|---|
| A1 | One additive app migration before the contract PR | Agreed, made as below. The SQL holds only the table, its unique constraint and its foreign key. `RELEASE.md` is rewritten to say how to generate until the contract PR lands. The architect gets the SQL, the journal and the snapshot diff before the commit that moves `DEPLOYED_THROUGH` |
| A2 | The app file list | Agreed by the app architect, with the sheet rule in phase 4. Phases 3 and 4 start once the owner approves this plan |
| A3 | Android, and a real iPhone | Both wait on the owner. The architect asks for the iPhone build when phase 4 is done. Neither holds phases 1 to 4 |
| A4 | Order with #524 | This PR merges first and keeps `0013`. #524 then takes a number after it, so file order and apply order agree. If #524 merges first, I stop and tell the architect |

### The migration

`apps/api`'s last drizzle snapshot still lists the `tokens` table and three legacy `users` columns
that the code no longer has. I tried it in a scratch copy, with drizzle-kit 0.31.10:

- **A plain `drizzle-kit generate` cannot be used.** It stops to ask whether the new table is a
  rename of `tokens`. Answered either way, it would touch the legacy tables.
- **What works:** put the pre-cutover `users.ts` and `tokens.ts` back temporarily, generate, then
  restore the real files. The output is one `CREATE TABLE` with its unique constraint, and one
  foreign key. Nothing is edited by hand.
- **The contract PR is unaffected.** A second generate with the real schema then produced exactly the
  four expected drops (`tokens`, `password_hash`, `is_admin`, `session_version`) and nothing about
  the new table.

`RELEASE.md` forbids an app migration before the contract PR for two reasons: the 24-hour rollback
after the cutover, long past, and surprise drops, which this method prevents.

The file is named `0013_terms_acceptances`, because #524 uses `0012` today. The journal allows gaps
(there is no `0005`).

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "The acceptance record and the terms version"},
    {"id": "phase_2", "title": "The two acceptance routes"},
    {"id": "phase_3", "title": "The app's agreement logic"},
    {"id": "phase_4", "title": "The agreement card over the app"},
    {"id": "phase_5", "title": "Platform check and docs"},
    {"id": "phase_6", "title": "The app without an account"},
    {"id": "phase_7", "title": "Ask, agree, send"},
    {"id": "phase_8", "title": "Platform check and docs for Amendment 1"}
  ]
}
```

## Phase Breakdown

### Phase 1: The acceptance record and the terms version

**Dependencies**: None

#### Objective

The table, the version constant with the check that ties it to the text, and the one helper that
writes a row.

#### Files to Create / Modify

| File | Change |
|---|---|
| `apps/api/db/schema/terms-acceptances.ts` | new: the table as in the spec; unique constraint on `(user_id, terms_version)` |
| `apps/api/db/schema/index.ts` | export it |
| `apps/api/drizzle/0013_terms_acceptances.sql`, `drizzle/meta/_journal.json`, `drizzle/meta/0011_snapshot.json` | generated as above; the file and its journal tag renamed from drizzle-kit's `0011_` |
| `apps/api/lib/terms/version.ts` | new: `CURRENT_TERMS = { version: '2026-10-06', sha256: '…' }`; imports nothing |
| `apps/api/lib/db/terms-acceptances.ts` | new: `getAcceptance(userId, version)` and `recordAcceptance({ userId, version, client })` |
| `apps/api/tests/terms-acceptances-db.test.ts` | new, pglite on the real migrations |
| `apps/api/tests/terms-acceptances.postgres.integration.test.ts` | new, real Postgres |
| `apps/api/tests/schema.test.ts` | the new table's columns |
| `apps/api/tests/migration/migration-schema-parity.test.ts` | the exercised paths write and read an acceptance; `DEPLOYED_THROUGH` moves to `0013_terms_acceptances` |
| `apps/repo-scans/tests/terms-version.test.ts`, `tests/scan.ts`, `README.md` | new scan 9 |
| `RELEASE.md` | the "no app migration is generated" paragraph becomes instructions: how to generate until the contract PR lands, and which snapshot holds the legacy columns |

#### How it works

- **`recordAcceptance`** runs `INSERT … ON CONFLICT DO NOTHING RETURNING accepted_at`. If nothing
  comes back, a second statement reads the existing row, so a repeat gets the first time. A foreign
  key violation (`23503`, found through the `.cause` chain as `isUniqueViolation` does), or no row on
  the second read, means the account is gone: it returns `null`. Any other error is thrown. Each
  statement is atomic by itself, so no transaction is needed. The time is the database's `now()`.
- **Races with deletion** are settled by Postgres. The insert takes a key-share lock on the user's
  row, so it either commits before the delete, whose cascade then removes it, or waits and fails on
  the foreign key.
- **Scan 9** compares three things: `CURRENT_TERMS.version` with `TERMS.effectiveDate`; the version
  with the `Effective Date:` line in `terms.md`; and `CURRENT_TERMS.sha256` with the hash of
  `terms.md`, line endings normalised. It imports the two constants, whose files import nothing: the
  terms' date is given through another constant, so reading it as text would break when that constant
  is renamed. I tried the import: test, typecheck and lint pass. As the package's README asks, the
  scan has planted bad cases and a near-miss, fails if any of its three files is missing or empty, and
  prints what it compared. It lives here, not with `apps/api`'s scans, because the spec wants it never
  cached. It reads `TERMS.effectiveDate`, never `EFFECTIVE_DATE`, so #468 can split the privacy date freely. The
  `ansari-repo-scans` test task is already uncached.
- **`DEPLOYED_THROUGH`**: without the new exercised path the parity test would pass silently on a
  database missing the table. Moving the constant in the PR that adds the migration is this
  repository's practice: it declares that the migration goes on before the code, which is the deploy
  order here. Exercising the table only on the full journal would leave that declaration unmade. The
  architect sees the files before the commit that moves it (A1).

#### Acceptance Criteria

- [ ] The migration holds only the table, its unique constraint and its foreign key.
- [ ] A generate with the real schema, in a scratch copy, still yields only the four legacy drops.
- [ ] Scan 9 fails on each planted change (text, date, version, hash) and on a missing file, and passes
      when each is undone.
- [ ] Build and tests pass.

#### Test Plan

- **pglite:** first write; repeat keeps the first time; a second version adds a row and leaves the
  first unchanged; going back to the earlier version finds the earlier row; two users are separate; a
  missing user gives `null`; deleting the user removes the rows; another database error is thrown.
- **Real Postgres**, with interleavings forced by holding one transaction open and waiting until
  `pg_stat_activity` shows the other blocked: two writes at once; delete commits first; acceptance
  commits first. The file makes its own database on the `POSTGRES_TEST_URL` server and drops it,
  because `thread-lifecycle.postgres.integration.test.ts` migrates the shared one and may run at the
  same time. Like that file, it skips locally without the variable and fails in CI without it. I also
  run it here, against a Postgres installed outside the repository.

### Phase 2: The two acceptance routes

**Dependencies**: Phase 1

#### Objective

`GET` and `POST /api/v2/terms/acceptance`, exactly as the spec describes.

#### Files to Create / Modify

| File | Change |
|---|---|
| `apps/api/src/app/api/v2/terms/acceptance/route.ts` | new, modelled on `v2/preferences/route.ts` |
| `apps/api/lib/report/places.ts` | `termsAcceptanceGet`, `termsAcceptancePost` |
| `apps/api/lib/report/failure-texts.ts` | `getTermsAcceptance: 'Failed to get terms acceptance'`, `recordTermsAcceptance: 'Failed to record terms acceptance'` |
| `apps/api/tests/failure-answers/answers.ts`, `account-misc.pins.test.ts`, `no-error-text.test.ts`, `inventory.pins.test.ts` | the two 500s; the route added to `ROUTE_FILES`; handler count 33 → 35 |
| `apps/api/tests/terms-acceptance-routes.test.ts` | new |
| `apps/api/tests/terms-acceptances.postgres.integration.test.ts` | the delete-first race through the POST handler |
| `apps/api/README.md` | the routes in the table |

#### How it works

- Order in POST: `requireUser`, then the body, then the version, then the write. So a bad token is
  401 whatever the body holds.
- The body is read in its own `try`. (`v2/preferences`, the model for the rest, turns a bad body into a
  500.) A body that is not JSON, or has no `version` string, is 422. Another version is 409. `null` from
  `recordAcceptance` is the 401 `Token not found or expired` that a deleted account already gets.
- `client` comes from the existing `getClientId`. CORS already allows `X-Ansari-Client`
  (`tests/cors/cors.test.ts`).

#### Acceptance Criteria

- [ ] The spec's server criteria hold through the real handlers.
- [ ] The frozen `/v2/users` contract suite passes unedited, and nothing under `legacy/` changes.
- [ ] A search shows no code outside the new route and its helper naming the table, apart from the
      schema and tests.
- [ ] Build and tests pass.

#### Test Plan

`terms-acceptance-routes.test.ts` uses the harness in `tests/auth/helpers.ts`: the real `apps/auth`,
real JWTs, and an app database built from the migrations.

- Status before and after; the stored version, time and client, for each of the three app ids, an
  absent header and a malformed one.
- 409; 422 for a missing body, non-JSON, no `version` and a `version` that is not a string; no row
  written in any of them.
- Repeats; a changed constant (the version module mocked), then changed back; two users.
- 401 with no token, a bad token and a deleted account's token; 503 when `apps/auth` is down at first
  use.
- A database failure: 500, reported, with no database text in the answer.

### Phase 3: The app's agreement logic

**Dependencies**: Phase 2

#### Objective

Everything that decides whether the card shows and what a tap does, tested without its appearance.

#### Files to Create / Modify

| File | Change |
|---|---|
| `apps/frontend/lib/api/terms.ts` | new: `fetchTermsStatus(signal)` and `acceptTerms(version, signal)`, each limited to 10 s |
| `apps/frontend/lib/api/wire-schemas.ts` | the answer's schema |
| `apps/frontend/lib/api/http.ts` | for a caller that has aborted, `apiFetch` neither refreshes nor retries |
| `apps/frontend/hooks/useTermsStep.ts` | new: `{ needed, busy, failed, agree }` |
| `apps/frontend/lib/public-paths.ts` | `isTermsStepFreePath`: the public paths plus `/terms` and `/privacy` |
| `apps/frontend/lib/api/terms.test.ts`, `hooks/useTermsStep.test.tsx`, `lib/public-paths.test.ts` | tests |

#### How it works

- **Reading.** A react-query read using the app's default retry rules, under a key made fresh for each
  mount, so the session token is never in the cache. It refetches when `AppState` becomes active,
  only if the last answer was not `accepted: true` and no tap is in progress. Nothing else refetches
  it: react-query's own refetches on focus and reconnect are on by default, so they are switched off
  here and the answer never goes stale by itself.
- **How long a read can take.** Each try is limited to 10 s. With the app's two retries and their
  pauses, an unreachable server is given up on after about 33 s. The app is usable throughout.
- **`needed`** is true when the answer says `accepted: false`, its version equals
  `TERMS.effectiveDate`, and the step was not closed after that answer.
- **Agreeing.** One tap at a time. It cancels any read in flight, so an older "not accepted" cannot
  overwrite the result, then posts.
  - Success puts the answer in the cache, and the card goes.
  - A 409 reads the status once more. If the version is no longer this build's, `needed` becomes
    false. Otherwise it counts as a failure.
  - The first failure sets `failed`. The second closes the step and shows a notice. The next read that
    answers opens it again, with the count at zero.
- **The time limit** covers one whole try, its 401 refresh and retry included. The refresh cannot be
  aborted, so the try is raced against the limit. At 10 s it settles as failed, whatever the refresh
  is doing. The signal is aborted too, so a refresh that answers later sends nothing. The abandoned
  promise's rejection is handled.
- **Why `apiFetch` changes.** The transport reads the token at the moment it sends. If the person logs
  out while their "I agree" is being answered 401, the retry would carry the *next* account's token
  and record an agreement that account never gave. The abort on unmount, checked before the refresh and
  again before the retry, prevents it. A caller that has not aborted behaves as today.
- **The header.** Only `acceptTerms` sends `X-Ansari-Client`, from the existing `clientId()`.

#### Acceptance Criteria

- [ ] Every row of the spec's *What the controls do*, *When the status cannot be read* and *When
      versions differ* has a passing test.
- [ ] Build and tests pass.

#### Test Plan

`fetch` is stubbed; the transport, query client and schemas are real, and time is faked.

- Accepted, not accepted, 404, 5xx, malformed body, version newer and older.
- Return to the front after each kind of answer.
- Agree: success; failure then success; two failures, then asked again; no answer for 10 s; a refresh
  that hangs, settling at 10 s with no later POST; an expired JWT with a live session; a dead session; each 409 outcome; a double tap; log out while
  busy.
- Account changes: an answer after unmount; a 401 arriving after the next account is in place, with
  the assertion that no second POST is sent; a token refresh that must not remount.
- `apiFetch` without an abort still refreshes and retries once.
- No refetch on window focus or reconnect after `accepted: true`, or during a tap.
- Headers: the POST carries the right id for each platform. The GET carries none. A source scan finds
  the header named only in `lib/auth/` and `lib/api/terms.ts`, proved on a planted line.

### Phase 4: The agreement card over the app

**Dependencies**: Phase 3

#### Objective

The card, the cover, and everything that keeps the app behind it out of reach.

#### Files to Create / Modify

| File | Change |
|---|---|
| `apps/frontend/components/TermsStep.tsx` | new: the cover and the card |
| `apps/frontend/components/UnderCover.tsx` | new: wraps the app and makes it unreachable while covered |
| `apps/frontend/lib/termsCover.ts` | new: a module store, "is the app covered", like `lib/authSheet.ts` |
| `apps/frontend/app/_layout.tsx` | `UnderCover` around `AuthGate`; after it, before `ToastStack`, a small `TermsStepHost` inside the auth provider, which mounts `TermsStep` keyed on the session token when there is a session |
| `apps/frontend/components/Sheet.tsx` | while the app is covered, a sheet without the new `aboveCover` prop does not present, and an open one closes |
| `apps/frontend/components/AuthSheet.tsx` | passes `aboveCover` |
| `apps/frontend/locales/en/account.json` | six strings: title, sentence, button, footer question, error, notice |
| `apps/frontend/locales/{ar,bs,fr,id,ta,tr,ur}/account.json`, their `_provenance.json`, `locales/review/*.md` | drafts, made with `scripts/i18n-sync.mjs` and then translated |
| `apps/frontend/components/TermsStep.test.tsx`, `TermsStep.native.test.tsx`, `UnderCover.test.tsx`, `Sheet.cover.test.tsx`, `lib/terms-step-layout.test.ts` | tests |

"Log in", "Log out" and "Delete account" reuse existing strings. The address is `FEEDBACK_EMAIL`.

#### How it works

- **Shown** when `needed` is true and the path is not free of the step. The hook keeps running on
  those paths, so the card is there on the next screen.
- **Unreachable app.** On the web, `UnderCover` sets `inert` on the app's element, which stops focus,
  clicks and screen readers. On phones it hides the app from screen readers, and the opaque cover
  takes the touches. The wrapper is always mounted and fills the screen, so covering the app never remounts
  a screen: this is what keeps a typed question. `inert` is set and removed in a layout effect, so it
  is gone before focus goes back to where it was.
- **Stacking.** The cover's `zIndex` is between the rail's (30) and the notices' (1000).
- **Not dismissable.** `useOverlayFocus` traps Tab and swallows Escape, with a close action that does
  nothing. Android's back button is handled and ignored. There is no drag and no press outside. The
  keyboard is put away when the card appears, unless the sign-in sheet is open: someone may be typing
  their email there.
- **With the sign-in sheet.** For as long as the sheet is open, Google's window included, nothing of
  the card's takes focus or a key: #532 frees the sheet when focus returns to the page.
  - The card's Android back handler is removed while the sheet is open.
  - On the web, `useOverlayFocus` keeps a stack, and only the top overlay acts. A card already showing
    stays registered under the sheet and is silent. Taking it off and on again would move focus twice.
  - A card that arrives while the sheet is open does not register until the sheet has closed, because
    registering takes focus.
- **Other sheets** (sources, language, message actions) follow a rule about the state, not the moment.
  While the app is covered they do not present, and an open one closes through its own `onClose`. Its
  store is cleared, so it does not come back after "I agree". This also holds for a sheet that another
  one opens as it leaves, as the share sheet in #319 does. The drawer is part of the app and is covered
  in place.
- **Log out** does what the rail does: home, then `logout()`. It is never disabled by "I agree".
  `logout()` waits for `apps/auth` with no time limit of its own, as it does today. That goes to
  #535, and this PR lists it as known.
- **Small screens.** The card scrolls inside the cover, with the safe-area insets around it.

#### Acceptance Criteria

- [ ] The card's parts are in the spec's order, with the approved wording.
- [ ] Each control does what the spec says, for an account and for a guest (G1 and G4).
- [ ] The existing sign-in, deletion, language and layout suites pass unedited, except where a listed
      file adds a case.
- [ ] Build and tests pass, including the catalogue, literal and direction scans.

#### Test Plan

- **`TermsStep.test.tsx`** mounts the real `AuthProvider` with stubbed storage and auth client, as
  `context.test.tsx` does. It covers sign-up, sign-in, Google, Apple, a restored session, a new, a
  restored and a returned-to guest, and an account named "Welcome Guest", each agreed and not agreed.
  Then: log out without agreeing, and signing in again; signing in as an account that has agreed; log
  out while "I agree" is waiting; a completed deletion, then the guest's own card; a
  shared page and a reset page, with no card and no sign-up call; terms, privacy and deletion, with
  the card back afterwards.
- **A typed question** in a field inside `UnderCover` survives the card appearing and going.
- **Web:** Escape, outside presses, Tab and Shift-Tab; `inert` set and removed; the sheet opening
  above and closing, with focus back on "Log in"; focus back in the app after agreeing; no focus call
  from the card while the sheet is open, whether the card came before it or after.
- **Native file:** Android back is consumed, and is left to the sheet while the sheet is open; the
  keyboard is put away when the card appears, and left alone while the sheet is open.
- **`Sheet.cover.test.tsx`:** an open sheet closes through its `onClose` and stays closed after;
  one opened while covered never presents; the sign-in sheet does both freely.
- **`terms-step-layout.test.ts`** reads `_layout.tsx` for the mount order and the key, and is proved on
  a planted near-miss, as `public-paths-layout.test.ts` is.

### Phase 5: Platform check and docs

**Dependencies**: Phase 4. The Android and VoiceOver rows also need A3

#### Objective

See it work on real platforms, fix what that finds, and write down how it works.

#### Files to Create / Modify

| File | Change |
|---|---|
| `codev/state/spir-484_thread.md` | what was run and what was seen |
| `apps/frontend/README.md` | the step, beside the guest description |
| `codev/resources/arch.md` | the record, the version rule, the cover; that agreement is recorded and not enforced |
| Files from phases 3 and 4 | fixes found here |

#### Deliverables

The stack runs locally, never against staging: `apps/auth` and `apps/api` on a Postgres installed
outside the repository, built from both journals. Screenshots go in the PR, not in a commit.

| Where | What |
|---|---|
| Web, desktop width | The full walk: new visitor → card → agree → question → sign up → card → agree → reload → log out. Keyboard only. Light and dark |
| Web, phone width, in Safari on the iOS Simulator | Card above the toolbar; card arriving with the keyboard up; a typed question kept |
| iOS Simulator, app | The same walk; the sign-in sheet over the card; a sources sheet open as the card appears; the smallest phone with large text and the longest draft |
| Arabic, in a build that shows drafts | Layout and direction, on web and iOS |
| Android, and VoiceOver on an iPhone | Needs A3: back button, TalkBack, VoiceOver, the same walk |
| All | API stopped: the app opens. API stopped after the card appears: error, then notice, then asked again |

#### Acceptance Criteria

- [ ] Every row above is done and written in the thread.
- [ ] **Android is a spec criterion, so it is not mine to waive.** If it still cannot be run when the PR
      is ready, the PR says plainly that the criterion is unmet, and it merges only if the owner accepts
      that.
- [ ] A row in the database for each platform run holds that platform's client id.
- [ ] Build and tests pass.

#### Test Plan

The table above. Real Google and Apple sign-in need the deployed ids, so they are tried on staging
after the merge. Before it, phase 4 covers them through the same `startSession` they share with email.

## Every app file touched

For the app architect. All paths are under `apps/frontend/`.

- **New:** `components/TermsStep.tsx`, `components/UnderCover.tsx`, `hooks/useTermsStep.ts`,
  `lib/api/terms.ts`, `lib/termsCover.ts`, and the test files named in phases 3 and 4.
- **Changed:** `app/_layout.tsx`, `components/Sheet.tsx`, `components/AuthSheet.tsx` (one prop),
  `lib/api/http.ts`, `lib/api/wire-schemas.ts`, `lib/public-paths.ts` and its test,
  `locales/*/account.json`, `locales/*/_provenance.json`, `locales/review/*.md`, `README.md`.
- **Shared with other work:** `lib/api/wire-schemas.ts` is also added to by #319. The review lists are
  generated, so whoever merges second runs `scripts/i18n-review.mjs` again and never merges them by
  hand.
- **Not changed:** `lib/auth/context.tsx`, `constants/legal.ts`, `terms.md`, `app/terms.tsx`,
  `app/privacy.tsx`, `app/delete-account.tsx`, `package.json`. There is no new dependency or native
  module, so the build's runtime version does not change.

## Where each success criterion is proved

| Spec criterion | Phase | Proof |
|---|---|---|
| Status, then one row with version, time and client | 2 | `terms-acceptance-routes.test.ts` |
| 409 and 422 write nothing | 2 | same |
| Repeated and concurrent POSTs leave one row | 1, 2 | `terms-acceptances-db.test.ts`, `terms-acceptances.postgres.integration.test.ts` |
| A changed constant asks again and keeps the first row | 1, 2 | the db and route tests |
| 401 without a valid JWT; only the caller's rows | 2 | the route tests |
| Deletion removes rows; both race orders; 401, not 500 | 1, 2 | the Postgres test |
| Frozen contract unedited; no other route reads the table; `legacy/` untouched | 2 | the contract suite, a search, the diff |
| The migration only adds | 1 | review of the generated SQL, the parity test |
| Text, date and version cannot disagree; never cached | 1 | `apps/repo-scans/tests/terms-version.test.ts` |
| The card for every way of arriving, and not once agreed | 4, 5 | `TermsStep.test.tsx`, the walks |
| Guests: new, restored, returned to | 4 | `TermsStep.test.tsx` |
| "Welcome Guest" is asked | 4 | `TermsStep.test.tsx` |
| Shared and reset pages: no card, no guest | 4 | `TermsStep.test.tsx` |
| Does not return after a restart or on a second device | 4, 5 | `TermsStep.test.tsx`; two browsers in the walk |
| Client id per platform; no other request gains the header | 3, 5 | `terms.test.ts`, the rows from the walk |
| Log out without agreeing writes nothing; asked at the next sign-in | 4 | `TermsStep.test.tsx` |
| Not dismissable; focus stays in | 4, 5 | the web and native component tests, the walks |
| A typed question survives | 4, 5 | `UnderCover.test.tsx`, the walks |
| Order of the parts; links | 4 | `TermsStep.test.tsx` |
| Terms, privacy and deletion reachable; the card returns | 4 | `TermsStep.test.tsx` |
| Failure, retry, second failure, 10 s | 3 | `useTermsStep.test.tsx` |
| Expired JWT with a live session | 3 | `useTermsStep.test.tsx` |
| Unreadable status, 404, other version: no card | 3 | `useTermsStep.test.tsx` |
| A late answer has no effect on the next account | 3 | `useTermsStep.test.tsx`, `terms.test.ts` |
| Seen on web, iOS and Android, light, dark and right-to-left | 5 | the thread entry |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The migration carries the legacy drops | Low, as planned | High | The method above, tried already; the SQL is reviewed; a scratch generate is repeated before the PR |
| Code deploys before its table exists | Medium | Medium | The app opens when the status fails. The PR states the order: migration, `apps/api`, `apps/frontend` |
| #524 merges first | Low | Medium | Agreed order: this one first (A4). Both add journal entry `idx` 11, and the parity test compares names, not `idx`, so a careless merge would pass. #524 therefore moves to `idx` 12 and a later number; it has no snapshot. In the other order I stop and tell the architect |
| "I agree" is recorded for the wrong account | Low | High | Abort on account change, checked before the retry, with its own test |
| `apiFetch` is shared, so a change there reaches every request | Low | Medium | It acts only for a caller that has aborted; a test holds today's retry for the rest |
| `Sheet` is shared, so a change there reaches every sheet | Low | Medium | It acts only while the app is covered; each existing sheet is opened during the walk |
| #535 changes how sessions start | Medium | Low | Only `useAuth()`'s four values are read, and #535 keeps them, and the session token across a refresh |
| Android is not checked before the merge | Medium | Medium | Already with the owner (A3). Without it, the owner decides whether to merge |

## Documentation Updates

`apps/api/README.md`, `apps/frontend/README.md`, `apps/repo-scans/README.md`, `RELEASE.md` and
`codev/resources/arch.md`. Lessons, and any hot-tier change, go in the review phase.

## After the merge

Per environment, in this order: apply `0013_terms_acceptances.sql` as `RELEASE.md` describes (by a
human), deploy `apps/api`, deploy `apps/frontend`. Then on staging: one real Google and one real Apple
sign-in, each reaching the card and leaving one row.

## Amendment 1: the work

For Amendment 1 of the spec. Three more phases, in the same PR. Phases 1 and 2 stand as built.

**Order, settled 2026-12-24:** this project edits `lib/auth/context.tsx` first, and #535 is redesigned on top of it.
Security agreed, with the conditions below. The spec is approved, with A1 ("Not now") and A2 (no "Continue as guest") both
yes. Product code waits for the owner's approval of this plan.

**Sizes**, against the phases already built:

| Phase | Size | What makes it that |
|---|---|---|
| 6. The app without an account | Large, the riskiest | Session code: 8 source files, mostly removals in `context.tsx`, and a rewritten test suite of about 1,000 lines. Security reads it line by line |
| 7. Ask, agree, send | Large, like phases 3 and 4 together | One new store, 5 source files, two strings in eight catalogues, and a test for each ending of a question |
| 8. Platform check and docs | Medium, like phase 5 | Little new code. Four platforms from an empty device, new screenshots, and what the walk finds |

**For the launch:** the server half does not change, so its migration and routes can go ahead as they are. The app half cannot
launch before all three phases, and #535 must follow it before the web switch (#305). So this lengthens the path to the
switch by these phases, their reviews and the two owner gates (this plan and the PR).

**Review:** the PR now holds session code, so it is High tier: three reviewers, then security's own read.

### Phase 6: The app without an account

| File (`apps/frontend/`) | Change |
|---|---|
| `lib/auth/context.tsx` | The list below |
| `components/Sidebar.tsx`, `lib/api/hooks.ts` | The thread list is read only with a session. The empty text waits until `resuming` is over |
| `app/chat/[id].tsx` | With no session: no request, and its own state in the existing layout: the conversation needs its account, "Log in", and the usual way home. Loading while `resuming` |
| `components/AuthSheet.tsx` | "Continue as guest" goes (A2), with its strings if nothing else uses them |

**Exactly what changes in `context.tsx`:**

| Today | Change |
|---|---|
| `loginAsGuest()` signs in to the stored guest, or creates one | Split. New `resumeGuest()`: a sign-in only, never a sign-up; answers `resumed`, `none` or `failed`. `loginAsGuest()` stays, called only by "I agree": resumes the stored guest, else signs one up; answers with the guest it put in place, or that it was dropped. Both go through `guestInFlight` |
| A 401 on the stored guest falls through to sign-up in the same call | `resumeGuest()` calls the existing `clearGuestCredentials()` and answers `none`. Only `loginAsGuest()` goes on to a sign-up |
| A guest's session is applied whenever it arrives | In both guest functions, applied only if no session is held and the counter has not moved since the function began. Otherwise dropped, credentials saved. `loginAsGuest()` also checks just before the sign-up is sent. Both end in the same mint, save and `applySession` as every other sign-in: `startSession` takes one optional check, run after the mint and again after the save, and there is no second copy of it. If the check fails after the save, storage is put back to the session the app holds, or cleared if it holds none, and is never left as the dropped one |
| No order between attempts | One counter, `attempt`. `login`, `register`, `submitProviderToken` and `logout` add one when they start. The guest only reads it. This is not #535's queue: a late email, sign-up or provider answer replacing a newer session stays with #535 |
| A failed save of the credentials after a sign-up loses them | The attempt ends with the storage error's own text on the card, and no session is started. The credentials stay in memory, and the next `loginAsGuest()` saves and uses the same ones |
| Startup stays `loading` through the guest's round trip | `loading` lasts only until storage is read. With no session the app is `signedOut`, and `resumeGuest()` then runs in the background if credentials are stored |
| `deferGuest`, the held guest and the effect that runs when a public page is left | Removed, with their use in `_layout.tsx` and the comments in `lib/public-paths.ts`. `isPublicPath` stays: the rail and the card use it |
| The "never stay tokenless" effect, on every sign-out | Removed. Only a dead session that was the guest's calls `resumeGuest()`, once for that session and never again on a second 401. The check then also compares the `sub` of the new token with the `sub` of the session that died, and applies only if they are the same. A real account's dead session stays signed out, and so does one that only looks like a guest ("Welcome Guest"). After `logout` and `deleteAccount` the app stays `signedOut` |
| No sign that a background sign-in is running | `useAuth()` says so (`resuming`), so a conversation's address can show loading and `mayAsk` can wait |
| `useAuth()` | Gains `resumeGuest` and `resuming`. `loginAsGuest`, `status`, `session`, `isGuest` and `logout` stay |

**Changed by one line each:** `login`, `register`, `submitProviderToken` and `logout`, which bump the counter as they start.
`refresh`
records which session died, for the resume. `startSession` gains the optional check; without one it behaves as today.
**Not touched:** `applySession`, `checkSession`, `deleteAccount`, `freshAccountToken`, the transport bridges, and what
`lib/auth/store.ts` stores.

**One join to get right:** if "I agree" arrives while a resume is in flight, it waits for that attempt and signs a guest up
only if the answer was `none`. It never takes a resume's failure for its own.

**The same join across tabs.** Memory in one tab can be older than the browser's storage. So `mayAsk`, before any card, and
`loginAsGuest()`, just before a sign-up, read storage again: a stored session is applied, then stored credentials are
resumed. Test: two providers over one storage, B agrees, A asks; one sign-up, one guest.

**Checked: nothing else needs a token before a question.** `/api/health` needs none, and no screen calls it. The thread list
is the only request made at launch.

**What this does to #535.** Its rule "nobody is left without a session" becomes "signed out is a state, and a stored guest
is resumed at launch or at a question". Its automatic path remains, as an automatic resume, and builds
on the counter. It can no longer create an account, so its rules about dropped sign-ups
apply only to "I agree". The four values the card reads, and the stable `sessionToken`, do not change.

**Tests:** `context.test.tsx` cases that expect a guest to be created at launch, after a log-out, a deletion or a dead
session are rewritten to the new rule, not patched. This is the one suite whose existing expectations change, because the behaviour does.
New cases, one per condition: **a slow guest sign-up, then an email log-in; a slow resume, then Google; a slow guest, then a
log-out**; two taps; a tap during a resume; a log-in started after the tap and before the sign-up is sent (no sign-up goes out); a guest's
session that dies, then dies again (one resume each, no loop); a real account's that dies (no guest); a dead session
marked guest whose `sub` is not the stored guest's (no swap, signed out); a slow save, then a log-in (the log-in wins on screen
and in storage); a sign-up answering
after 10 and after 30 seconds; each other sign-in and a log-out starting during the
sign-up, before and after its answer, and before the save; a failed credentials save, then a retry; a refused stored
guest; and **one test per screen that can mount at launch** (home, thread, About, Terms, Privacy, shared thread, the
password and deletion pages, the rail, the account corner), each signed out, asserting that no request needing a token
is made.

**Acceptance criteria**

- [ ] With nothing stored, launch makes no request that creates or needs an account, and none to `apps/auth`.
- [ ] Launch waits for storage only; it completes with the network down and with `apps/auth` never answering.
- [ ] No path but `loginAsGuest()` signs anyone up, and nothing calls it until phase 7.
- [ ] Every new case above passes, and each fails when its rule is taken out.
- [ ] Between this phase and the next a visitor cannot ask a question. That is accepted inside one PR.
- [ ] Build and tests pass.

### Phase 7: Ask, agree, send

| File (`apps/frontend/`) | Change |
|---|---|
| `lib/askGate.ts` | new store: at most one pending question, and `mayAsk(question)`, which answers `send` or `keep` |
| `components/ChatInput.tsx`, `app/index.tsx`, `app/chat/[id].tsx` | Every way of asking waits for `mayAsk` before its exit animation and its request. On `keep` the question goes back to the composer |
| `components/TermsStep.tsx`, `hooks/useTermsStep.ts` | A signed-in account: as now. A guest or a visitor: only while a question is pending. "Not now" for these two only |
| `locales/*`, `_provenance.json`, `review/*.md` | The two new strings in the spec. If A2 is approved, "Continue as guest" leaves all eight catalogues. The review sheets are regenerated by `scripts/i18n-review.mjs`, never by hand |
| `lib/auth/error-text.ts`, `lib/auth/store.ts` | Any failed save of the credentials gives the fixed storage message, never the platform's text |

- **While the app waits** for a stored guest (up to 10 s) or for a guest's status (up to 3 s), the composer shows its normal
  sending state. If the stored guest cannot be signed in, the existing "Couldn't start that question" notice shows and the
  question is kept.
- **Creating the guest changes the session, and today that remounts the card.** So "I agree" for a visitor runs in the
  host, above the per-account key: create the guest, record, then answer `send`. The card stays up throughout.
- **Never the wrong account.** Each step of the card ends with an account: the guest that `loginAsGuest()` put in place, or
  the one that "Log in" from the card signed in. The recording and the question each check, just before they go, that
  the session held is still that account. If not, `mayAsk` answers `keep`. Tested for both.
- **The pending question** ends as in the spec's table, one test per row. A second failed recording sends it, then clears it.
  A follow-up is held with its conversation, so "Log in" to another account goes home with it instead of sending it.
- **After a second failed recording** `closedOn` is reset by the next `mayAsk`, so the very next question asks again.
- **How the app knows the account.** The app does not keep a user id, so the check is
  the `sub` of the session's JWT, which a refresh does not change. A token that cannot be read counts as another
  account: `keep`, not `send`. The abort in `lib/api/http.ts` stays as the backstop
  inside a request.
- **Card and sheet.** While "I agree" is in flight, "Log in" and "Not now" are disabled and `openAuthSheet` does nothing,
  wherever it is called from. While the sheet is open it covers the card, and "I agree" also ignores a press then; tested
  with the keyboard and with Android's back button. The buttons are marked disabled for assistive technology and ignore taps, but are not
  natively `disabled`, which would drop keyboard focus.
- **The wait after a limit** is 60 seconds, or `X-Retry-After` when it is shorter. `apps/auth` already exposes that header, and
  `toAuthError` must carry it on. The wait outlives "Not now".
- **Order.** `applySession` clears the query cache, so the thread is created only after the guest's session is in place.
- **The composer clears itself on send today** (`components/ChatInput.tsx`). It clears only once the answer is `send`.
- **One guest.** The credentials are stored before the token exchange, as today, so a retry signs back in.

**Tests:** one per row of the spec's waiting-question table; one per way of asking (composer, suggestion, "Try again",
follow-up); each failure in the spec; the card and the sheet excluding each other; "Not now", Escape and Android back; a
visitor's card opening from a real send in a mounted home screen.

**Acceptance criteria**

- [ ] Every *Added success criterion* of the spec that phase 6 does not cover has a passing test.
- [ ] A signed-in account's card behaves exactly as before, and its existing tests pass unedited. The tests that expect a
      guest's card at launch are rewritten.
- [ ] Build and tests pass, the catalogue scans included.

### Phase 8: Platform check and docs

The phase 5 walk again, from an empty device, on web at both widths, Safari on the iOS Simulator, the iOS app and the
Android app: open and leave (no rows in either database); ask, agree; ask, "Not now"; ask, log in; ask, sign up; log out;
each failure. New screenshots. `apps/frontend/README.md`, `arch.md`, the review and the PR body are rewritten to match.
The Android emulator needs the architect's word first.

**Acceptance criteria**

- [ ] Every walk is done and written in the thread, and each platform's rows hold its client id.
- [ ] No page of the documentation still says that the app makes a guest at launch.
- [ ] VoiceOver, a real iPhone and real Google and Apple sign-in stay for staging, as ruled (main-15).

### Order with other work

- **#532** changes the same sign-in sheet, and should merge before phase 6 touches it.
- **#319** (share links) will probably merge first. Then the `Sheet.tsx` conflict is mine, and so is its rule that the
  share sheet closes, and the system share panel does not open, over the card.
- **#536** conflicts in five documents when `develop` is merged, as already agreed.
- **#535** is rewritten on top once this spec is approved.

### Risks

| Risk | Mitigation |
|---|---|
| Clash with #535 in `context.tsx` | Settled: this first, #535 on top |
| The question is lost or sent twice across a sign-in | One pending slot, taken once; tests for each path |
| A screen assumes a session | Every `apiFetch` caller was listed: only the thread list runs before a person acts |
| A sign-up limit is reached as someone agrees | The card shows an error and can be retried; the question is kept |
