# Plan: Ask for agreement to the terms in the new app, and record it

**Specification**: [codev/specs/484-ask-for-agreement-to-the-terms.md](../specs/484-ask-for-agreement-to-the-terms.md) (approved, ruling main-12)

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

## For the architect, before building starts

| # | Needed | Why |
|---|---|---|
| A1 | Agree to one additive app migration before the contract PR, made as phase 1 describes | `RELEASE.md` says no app migration is generated until the contract PR drops the legacy columns. See *The migration* below |
| A2 | Agree the app file list with the app architect | *Every app file touched*, below |
| A3 | A way to run this branch on Android, and on a real iPhone for VoiceOver | This machine has Xcode and iOS simulators but no Android SDK. An EAS `preview` build of the branch would do. Needed by phase 5, not before |
| A4 | Which of this PR and #524 merges first | Both add a migration. The second to merge resolves the journal |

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

The alternative is to merge the contract PR first. That is cleaner, but it ties this launch blocker
to a destructive migration. **Recommendation: generate as above.**

The file is named `0013_terms_acceptances`, because #524 already uses `0012`. The journal allows gaps
(there is no `0005`).

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "The acceptance record and the terms version"},
    {"id": "phase_2", "title": "The two acceptance routes"},
    {"id": "phase_3", "title": "The app's agreement logic"},
    {"id": "phase_4", "title": "The agreement card over the app"},
    {"id": "phase_5", "title": "Platform check and docs"}
  ]
}
```

## Phase Breakdown

### Phase 1: The acceptance record and the terms version

**Dependencies**: None (A1 agreed)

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
| `RELEASE.md` | the "no app migration is generated" paragraph names this exception and the snapshot that now holds the legacy columns |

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
  `terms.md`, line endings normalised. It imports the two constants, whose files import nothing. It
  reads `TERMS.effectiveDate`, never `EFFECTIVE_DATE`, so #468 can split the privacy date freely. The
  `ansari-repo-scans` test task is already uncached.
- **`DEPLOYED_THROUGH`**: without the new exercised path the parity test would pass silently on a
  database missing the table. I tell the architect before the commit that moves it.

#### Acceptance Criteria

- [ ] The migration holds only the table, its unique constraint and its foreign key.
- [ ] A generate with the real schema, in a scratch copy, still yields only the four legacy drops.
- [ ] Scan 9 fails on each planted change (text, date, version, hash) and passes when it is undone.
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
| `apps/api/tests/failure-answers/answers.ts`, `account-misc.pins.test.ts`, `no-error-text.test.ts`, `inventory.pins.test.ts` | the two 500s; handler count 33 → 35 |
| `apps/api/tests/terms-acceptance-routes.test.ts` | new |
| `apps/api/tests/terms-acceptances.postgres.integration.test.ts` | the delete-first race through the POST handler |
| `apps/api/README.md` | the routes in the table |

#### How it works

- Order in POST: `requireUser`, then the body, then the version, then the write. So a bad token is
  401 whatever the body holds.
- A body that is not JSON, or has no `version` string, is 422. Another version is 409. `null` from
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
| `apps/frontend/lib/api/http.ts` | `apiFetch` does not retry after a refresh if the caller has aborted |
| `apps/frontend/hooks/useTermsStep.ts` | new: `{ needed, busy, failed, agree }` |
| `apps/frontend/lib/public-paths.ts` | `isTermsStepFreePath`: the public paths plus `/terms` and `/privacy` |
| `apps/frontend/lib/api/terms.test.ts`, `hooks/useTermsStep.test.tsx`, `lib/public-paths.test.ts` | tests |

#### How it works

- **Reading.** A react-query read using the app's default retry rules, under a key made fresh for each
  mount, so the session token is never in the cache. It refetches when `AppState` becomes active,
  only if the last answer was not `accepted: true` and no tap is in progress. Nothing else refetches
  it.
- **`needed`** is true when the answer says `accepted: false`, its version equals
  `TERMS.effectiveDate`, and the step was not closed after that answer.
- **Agreeing.** One tap at a time. It cancels any read in flight, so an older "not accepted" cannot
  overwrite the result, then posts.
  - Success puts the answer in the cache, and the card goes.
  - A 409 reads the status once more. If the version is no longer this build's, `needed` becomes
    false. Otherwise it counts as a failure.
  - The first failure sets `failed`. The second closes the step and shows a notice. The next read that
    answers opens it again, with the count at zero.
- **The time limit** covers the whole attempt, the 401 refresh and retry included. It aborts the
  request and also stops waiting for a refresh that never answers.
- **Why `apiFetch` changes.** The transport reads the token at the moment it sends. If the person logs
  out while their "I agree" is being answered 401, the retry would carry the *next* account's token
  and record an agreement that account never gave. The abort on unmount, checked before the retry,
  prevents it.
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
  that hangs; an expired JWT with a live session; a dead session; each 409 outcome; a double tap.
- Account changes: an answer after unmount; a 401 arriving after the next account is in place, with
  the assertion that no second POST is sent; a token refresh that must not remount.
- Headers: the POST carries the right id for each platform. The GET carries none. A source scan finds
  the header named only in `lib/auth/` and `lib/api/terms.ts`, proved on a planted line.

### Phase 4: The agreement card over the app

**Dependencies**: Phase 3 (A2 agreed)

#### Objective

The card, the cover, and everything that keeps the app behind it out of reach.

#### Files to Create / Modify

| File | Change |
|---|---|
| `apps/frontend/components/TermsStep.tsx` | new: the cover and the card |
| `apps/frontend/components/UnderCover.tsx` | new: wraps the app and makes it unreachable while covered |
| `apps/frontend/lib/termsCover.ts` | new: a module store, "is the app covered", like `lib/authSheet.ts` |
| `apps/frontend/app/_layout.tsx` | `UnderCover` around `AuthGate`; `TermsStep` after it, before `ToastStack`, keyed on the session token |
| `apps/frontend/components/Sheet.tsx` | a sheet closes when the app becomes covered, unless it has the new `aboveCover` prop |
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
  takes the touches. The wrapper is always mounted, so covering the app never remounts a screen: this
  is what keeps a typed question.
- **Not dismissable.** `useOverlayFocus` traps Tab and swallows Escape, with a close action that does
  nothing. Android's back button is handled and ignored. There is no drag and no press outside. The
  keyboard is put away when the card appears.
- **With the sign-in sheet.** While the sheet is open, the card's focus trap and back handler stand
  down. They return when it closes.
- **Other sheets** (sources, language, message actions) close when the card appears, because a native
  `Modal` would otherwise stay above it. The drawer is part of the app and is covered in place.
- **Log out** does what the rail does: home, then `logout()`. It is never disabled by "I agree".
  `logout()` waits for `apps/auth` with no time limit of its own, as it does today. Changing that
  belongs to #535, and I will report it to the architect.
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
  Then: log out without agreeing, and signing in again; signing in as an account that has agreed; a
  shared page and a reset page, with no card and no sign-up call; terms, privacy and deletion, with
  the card back afterwards.
- **A typed question** in a field inside `UnderCover` survives the card appearing and going.
- **Web:** Escape, outside presses, Tab and Shift-Tab; `inert` set and removed; the sheet opening
  above and closing.
- **Native file:** Android back is consumed, and is left to the sheet while the sheet is open.
- **`Sheet.cover.test.tsx`:** a sheet closes when covered; the sign-in sheet does not.
- **`terms-step-layout.test.ts`** reads `_layout.tsx` for the mount order and the key, and is proved on
  a planted near-miss, as `public-paths-layout.test.ts` is.

### Phase 5: Platform check and docs

**Dependencies**: Phase 4 (A3 for Android and VoiceOver)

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

- [ ] Every row above is done and written in the thread. Any row that could not be run is named there
      and in the PR as not run.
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
| #524 merges first and the journal conflicts | Medium | Low | The names differ. The merge keeps both entries, then the snapshot is regenerated and the parity test run |
| "I agree" is recorded for the wrong account | Low | High | Abort on account change, checked before the retry, with its own test |
| `Sheet` is shared, so a change there reaches every sheet | Low | Medium | It acts only when the cover appears; each existing sheet is opened during the walk |
| #535 changes how sessions start | Medium | Low | Only `useAuth()`'s four values are read |
| Android is not checked before the merge | Medium | Medium | A3 is asked for now, not at phase 5 |

## Documentation Updates

`apps/api/README.md`, `apps/frontend/README.md`, `apps/repo-scans/README.md`, `RELEASE.md` and
`codev/resources/arch.md`. Lessons, and any hot-tier change, go in the review phase.

## After the merge

Per environment, in this order: apply `0013_terms_acceptances.sql` as `RELEASE.md` describes (by a
human), deploy `apps/api`, deploy `apps/frontend`. Then on staging: one real Google and one real Apple
sign-in, each reaching the card and leaving one row.
