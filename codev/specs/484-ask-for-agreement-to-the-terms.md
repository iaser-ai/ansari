# Specification: Ask for agreement to the terms in the new app, and record it

Issue #484. The owner ruled on 2026-12-24 that this ships before the new app launches (web first,
then phones).

**Seven choices belonged to the owner**, D1 to D7 under *Open Questions*. The owner decided them on
2026-12-24 (ruling main-12): every recommendation was accepted except D3, where guests **are** asked.
The rest of this spec follows the decisions, and marks where one shapes the text (for example "(D2)").
Asking guests raises five points that the plan settles for the owner; they are listed under D3.

> **Amended on 2026-12-24 at the user's direction, while the PR was open: see *Amendment 1* at the end.**
> A visitor now gets neither the card nor a guest account until they ask a question. The clauses it replaces are
> rewritten below where they stand; D2, D3 and the plan's G2 and G3 keep their old wording as a record, and the
> amendment rules over them. Everything it does not name stands.
> **Status: approved by the owner on 2026-12-24 (ruling main-18).**

## Problem Statement

Ansari has terms of service and no record that anyone agreed to them. The new app
(`apps/frontend`, web, iOS and Android) shows the terms on a page nobody has to open. Email
sign-up, email sign-in, and Google and Apple sign-in (#466) all end in a usable account with no
agreement asked for.

Affected: Ansari, which cannot show who agreed to what and when; and people with accounts, who are
bound by terms they were never shown.

## Current State

- `apps/frontend/app/terms.tsx` shows the terms from `constants/legal.ts`, held word for word to
  `constants/__fixtures__/terms.md` by a test. They carry an effective date, 2026-10-06, and no
  version. The text is English in every interface language, by design (#499).
- Nothing in either database records agreement.
- **Everyone in the new app has an account.** `apps/api` has no anonymous path, so a visitor who
  has not signed in uses a *guest* account the app creates by itself. The app knows it is a guest
  (`isGuest`); the server has no reliable mark for one.
- Signing in happens in a sheet over the current screen. The screen stays mounted, so a question
  already typed in the composer survives. The composer's text lives only in that component:
  unmounting the screen loses it.
- `DELETE /v2/users/me` deletes the `users` row, and threads, preferences and feedback go with it by
  cascade. What stays is a tombstone holding the id and two times, "no personal data". The deletion
  page is reached from the rail or at `/delete-account`.
- The old clients are `legacy/frontend-web` (production web, #305) and the released mobile app. They
  use the same `apps/api` and link to terms hosted elsewhere. They cannot show a new step.
- Requests from the new app to `apps/auth` carry `X-Ansari-Client` (`askansari-web`,
  `askansari-ios`, `askansari-android`). Its requests to `apps/api` do not.

## Desired State

**For a person.** A signed-in account that has not agreed to the current terms sees one step that covers the app, at start
and after signing in by any route: a short card with a sentence linking to the terms and the Privacy Policy, an "I agree"
button, and a way to log out. A visitor or a guest sees the app first, and the card when they send a question (Amendment
1). Agreeing removes the step, and that account is not asked again, on any device, until the terms version changes. A
guest account belongs to one device, so its agreement does too.

**For Ansari.** One row per account per version says which terms version was agreed to, when, and
from which client.

**For old clients.** Nothing changes: every route they use answers and behaves as before.

### The record

A new app-database table, `terms_acceptances`, defined with the other tables in
`apps/api/db/schema/`:

| Column | Type | Meaning |
|---|---|---|
| `id` | uuid, primary key | |
| `user_id` | uuid, not null, references `users.id`, delete cascades (D1) | the account |
| `terms_version` | text, not null | the server's version at that moment |
| `accepted_at` | timestamptz, not null | the server's time |
| `client` | text, nullable | the client id, read by the existing `getClientId`: the `X-Ansari-Client` header, else `?src=`; neither is null, malformed is `invalid` |

`(user_id, terms_version)` is unique. No code updates a row, and the only thing that deletes one is
deletion of the account. This is a rule of the code, not a database permission. Existing accounts
get no rows: nobody is recorded as having agreed before being asked.

The new app sends `X-Ansari-Client` on the acceptance POST, and on no other `apps/api` request.
Sending it everywhere would change the attribution already stored on threads and messages.

There is no screen or admin route for reading the record. Someone with access to the app database
reads it with SQL.

### The version

The current version is a constant in `apps/api`. Its first value is `2026-10-06`, the effective date
of the text (D6). It is not an environment variable, so a change is reviewed in a PR.

A person needs to agree when they have no row for the current version. Changing the constant asks
everyone again. Setting it back to an earlier value counts that version's earlier rows again.

Tests tie the three things that must move together: the constant equals the effective date the app
shows on the terms, and the SHA-256 of `terms.md` equals the one recorded beside that version.
Editing the terms without deciding on a version therefore fails a test. The files are in different
packages, so the test lives where the repo keeps its uncached, repo-wide checks (`apps/repo-scans`);
elsewhere a cached pass could hide a change on one side.

The Privacy Policy shares the same effective-date constant today. A change to that policy alone must
not ask everyone to agree to unchanged terms, so whoever makes it first gives the policy its own date.

### The two routes

Both take the user's own JWT through `requireUser`, so 401 and 503 mean what they mean elsewhere.
Neither is added to `/v2/users/me`.

**`GET /api/v2/terms/acceptance`** answers 200:

```json
{ "current_version": "2026-10-06", "accepted": false, "accepted_at": null }
```

`accepted_at` is an ISO 8601 time when `accepted` is true, and it is for the current version only.

**`POST /api/v2/terms/acceptance`** records acceptance of the current version and answers 200 with
the same shape, `accepted: true`.

- The recorded version and time are always the server's own.
- The app sends the version it displayed as `{ "version": "2026-10-06" }`. It is a check, never a
  value to store (D5). If it is not the current version, the answer is 409
  `{ "detail": "The terms have changed" }` and nothing is written. A body that is missing, is not
  JSON or has no `version` string is 422 `{ "detail": "Invalid terms version" }`, and nothing is
  written.
- Repeating it is harmless. A second tap, a retry after a lost answer, or two devices at once leave
  one row, and each gets the first acceptance's time. The unique constraint enforces this.
- If the account is deleted while the request runs (D1), no row remains once both have finished. If
  the acceptance commits first, it answers 200 and the deletion then removes the row. If the deletion
  commits first, the answer is the 401 a deleted account gets, not a 500.
- Any other failure is a reported 500 in the usual `detail` shape, with nothing written.

No other route reads the table. Any valid user JWT may call these two, including a guest's or an old
client's. They return and change only the caller's own record. The existing per-IP-and-bearer cap
covers them; no new limit is added.

### The step in the app

**When it is checked.** For every account, guests included, the app asks for the status:

- when a stored session is restored at start;
- after every sign-in or sign-up: email, Google or Apple;
- whenever the app starts using a guest account, new or stored;
- when the app returns to the front, if the last answer was not `accepted: true`.

Both requests give up after 10 seconds. The app's transport has no timeout of its own.

After `accepted: true` it does not ask again until the next start or sign-in. A web tab left open
across a version change is asked at its next load.

**When it is shown.** At once for a signed-in account, and for a guest when it sends a question: when the answer is `accepted: false` and `current_version` is the version of
the terms this build of the app carries.

**What it is.** An opaque, full-screen layer over the whole app, including any drawer, menu or sheet
that was open. On it is a single card in the middle, following the pattern the user gave on 2026-12-24. From top to bottom:

1. a short title;
2. one sentence saying that by tapping "I agree" the person confirms they are 18 or older and have
   read and agree to the Terms of Service and the Privacy Policy, both names being links;
3. "I agree", the one filled button, the full width of the card;
4. "Log out", as plain text below it;
5. a small footer: "Questions? Email feedback@askansari.ai", the address being a link, and a quiet
   "Delete account" link (D4).

The card uses Ansari's own colours, type and button shapes, in light and dark. The full terms are not
on the card: the links open the app's own `/terms` and `/privacy` pages. Nothing checks that a person
opened them. The wording is in D7.

It cannot be dismissed: no close control, and Escape, the Android back button, a swipe and a tap
outside do nothing. Keyboard and screen-reader focus stay inside it. Labels follow the interface
language and direction.

**What is behind it (D2).** The app stays mounted and loads normally, covered and unreachable. A
question typed before signing in is still there afterwards. Until the answer arrives, at start or
after signing in, the app is briefly usable. That is accepted, because the server enforces nothing.

**Where it is not shown.** On `/terms` and `/privacy`, so the card's links can be read; and on the public pages (a shared thread, forgotten and reset password,
`/delete-account`). It returns when the person moves to any other screen.

**What the controls do.**

- *I agree*: busy until the answer or the timeout.
  - Success: the step goes.
  - Offline, timeout or 5xx: the step stays, with an error and the button ready again. If the next
    try also fails, the step closes and the app says it will ask again. Someone who has pressed
    "I agree" is not locked out by our failure. The next check asks again unless a try was recorded.
  - 401: the existing refresh, then one retry. This covers a person who reads for longer than the
    JWT's 15 minutes. If the session is dead, the app signs out as it does elsewhere and the step
    goes.
  - 409: the status is read again. If the server's version is no longer this build's, the step
    closes with nothing recorded, and the person is asked once the app carries the new text. If the
    version still matches, or the read fails, it counts as a failed try.
  - Any other answer counts as a failed try.
- *Log out* (signed-in accounts; a guest's second button is settled in the plan): the existing log-out, available even while "I agree" is busy. The device
  is then signed out. Logging out records nothing itself, but an
  "I agree" already sent may still be recorded.
- *Delete account* (whether a guest sees it is settled in the plan): goes to `/delete-account`, which works as today.

An answer that arrives after the account has changed (logged out, or signed in as someone else) is
dropped. It neither shows nor clears a step for the new account. A routine token refresh is not a
change of account.

**When the status cannot be read** (offline, timeout, 5xx, or a 404 from an `apps/api` without the
route), the step is not shown and the app works. The read follows the app's existing retry rules and
is tried again when the app returns to the front or starts. A 401 follows the existing
refresh-or-sign-out path.

**When versions differ.** If the server's version is not the one this build carries, the step is not
shown. The person would otherwise be recorded as agreeing to text the app did not offer them. An installed
phone app asks once it has been updated; a web page asks after its next load.

### What this does and does not guarantee

- A row means this account pressed "I agree" in a client that said it carried that version of the
  terms. It does not show that the person opened them. A caller with a valid JWT can also post
  directly.
- The sentence also covers being 18 or older, which the terms already require, and the Privacy
  Policy. The row stores the terms version only. A change to the Privacy Policy alone asks nobody
  again; which policy was in force at `accepted_at` is known from the repository's history.
- The new app asks before a person's first question. It is not a barrier: an unreadable status opens the app, and the API
  refuses nobody.
- The card of a signed-in account cannot be dismissed, but its "Log out" leaves a usable, signed-out app, whose own card
  can be closed. So it is a request, and never a gate.
- **The server does not enforce agreement.** Before it could, all of these would have to be true:
  1. `legacy/frontend-web` is retired (#305).
  2. Released mobile versions without the step are retired or refused.
  3. Every supported version of the new app carries the current terms text, or can fetch it.
  4. There is a rule, and a reliable server-side mark, for accounts that never see the step:
     WhatsApp accounts, and system and API-client accounts.
  5. The status, acceptance, log-out and deletion routes stay open to someone who has not agreed.

## Success Criteria

Server:

- [ ] A user with no row for the current version gets `accepted: false`. After POST they get
      `accepted: true`, and one row holds the server's version, the server's time and the client id.
- [ ] A version other than the current one gets 409, a missing or malformed one 422, and neither
      writes a row.
- [ ] Repeated POSTs leave one row with the first time. Concurrent ones do too, shown with separate
      connections to a real Postgres (the suites run with `POSTGRES_TEST_URL`).
- [ ] Changing the constant makes the same user `accepted: false`; accepting adds a second row and
      leaves the first unchanged.
- [ ] Both routes answer 401 without a valid JWT and touch only the caller's rows.
- [ ] (D1) Deleting an account removes its rows. A POST racing the deletion leaves none in either
      order, and answers 401, not 500, when the deletion commits first.
- [ ] The frozen `/v2/users` contract suite passes unedited. No existing route reads the new table.
      Nothing under `legacy/` changes.
- [ ] The migration comes from `drizzle-kit generate` and only adds the table, its foreign key and
      its unique constraint.
- [ ] A check fails if the terms text, its effective date and the version constant disagree,
      whichever side changed, and it is never served from a cache.

App:

- [ ] The step appears for an account that has not agreed after email sign-up, email sign-in, Google,
      Apple, and a restored session. It does not appear for an account that has agreed.
- [ ] The step appears for a visitor and for a guest that has not agreed when they send a question, and never before. It
      does not appear for a guest that has agreed.
- [ ] An account named "Welcome Guest" is asked. (After a restart the app takes it for a guest, as it does everywhere
      else, so it is then asked at its next question. Accepted, and tested.)
- [ ] A visitor opening a shared conversation or a password-reset page sees no card, and no guest
      account is made for them, as today.
- [ ] Agreeing removes the step, and it does not return after a restart or on a second device.
- [ ] A row made from the app holds `askansari-web`, `askansari-ios` or `askansari-android` to match
      the platform. No other `apps/api` request gains the header.
- [ ] Log out from the step without agreeing leaves the device signed out and writes no row for the account.
      Signing in to it again shows the step.
- [ ] On a signed-in account's card, Escape, Android back, swipe and outside taps do not dismiss it, and keyboard focus cannot reach
      the app behind it.
- [ ] A question typed before signing in is still in the composer after agreeing.
- [ ] The card shows its parts in the order above. Its links open the terms, the Privacy Policy and an
      email to feedback@askansari.ai.
- [ ] The terms, the Privacy Policy and account deletion can be reached from the step without agreeing, and the
      step returns afterwards on any other screen.
- [ ] A failed acceptance keeps the step, shows an error and can be retried. A second failure closes
      it, and the next check asks again. A request that never answers ends at 10 seconds.
- [ ] Agreeing with an expired JWT and a live session succeeds without an error.
- [ ] An unreadable status, a 404, or a version this build does not carry shows no step.
- [ ] A late answer for a previous account has no effect on the current one.
- [ ] The step is checked running on web (desktop and phone width), iOS and Android, in light and
      dark, and in one right-to-left language.

## Constraints

From the issue and the architect's brief:

- Acceptance lives in the app database, never the auth database. Only `apps/auth` connects to the
  auth database.
- An append-only record beside `users`, with one row per acceptance.
- The current version is a server constant, and the server writes its own version and time.
- Two new routes on `apps/api`, bound to the user's own JWT, and not part of `/v2/users/me`.
- No breaking change for old clients. Their routes and the frozen `/v2/users` contract do not
  change, `apps/api` refuses nobody for not agreeing, and nothing under `legacy/` changes.
- Schema change by `drizzle-kit generate`, reviewed SQL, applied by a human at deploy. Never
  `db:push`. The architect is told before `DEPLOYED_THROUGH` is bumped.
- The terms text does not change.
- The app files touched are listed in the plan, so the architect can agree them with the app
  architect. Auth questions go through the architect to the security architect.

From the system:

- Deploy order is the migration, then `apps/api`, then `apps/frontend`. Code deployed before its
  table exists would make both routes fail with a 500, which the app treats as an unreadable status.
- New interface strings are added in English and, as drafts, in the seven other catalogues. Only
  English is offered to readers today, so this holds nothing back. It adds those strings to each
  language's pending review.

## Assumptions

- The text in `constants/legal.ts` is the text people should agree to at launch. If the owner changes
  it first, its effective date and the version change with it.
- Email verification (#483) is not needed here. If it arrives, its code screen comes before this
  step; neither depends on the other.

## Solution Approaches

### Approach 1: A covering step driven by a status route (recommended)

The app stays mounted, reads the status after sign-in and at start, and covers itself when agreement
is needed.

- **For:** one rule for every way of arriving; no delay at launch for people who have agreed; nothing
  typed is lost; an API outage does not lock anyone out.
- **Against:** the app is usable for the moment before the answer, and the account's own data loads
  behind the step.
- **Risk:** low to medium. The care needed is in focus, the back button and account switches.

### Approach 2: A gate that holds the app until the status is known

Nothing mounts until the server has answered.

- **For:** nothing loads or can be used before agreement.
- **Against:** every start waits for one more request, or needs a cached answer on the device.
  Signing in unmounts the screen and loses a typed question. It needs a timeout and a rule for
  outages, which reopens the gap it was meant to close.
- **Risk:** medium.

### Approach 3: A checkbox or passive line on the sign-up form

- **For:** the smallest change.
- **Against:** it misses sign-in, existing accounts and later versions. Google and Apple make no
  distinction between signing up and signing in, so it cannot cover them properly.

### Approach 4: Store acceptance as a preference

The `preferences` table already exists.

- **For:** no migration.
- **Against:** it is overwritten in place, so history is lost, and any client can write any value
  through the preferences route. It is not a record.

### Approach 5: The same step with the full terms on it

- **For:** the text is in front of the person when they agree.
- **Against:** a long legal page to pass on every first sign-in, most of all on a phone. The first
  draft of this spec had it; the user chose the short card with links instead.

## Open Questions

### Critical: the owner's decisions (all decided, ruling main-12)

Each keeps its recommendation as written before the ruling. D1, D2 and D4 to D7 were accepted as
recommended, as was a change to the Privacy Policy alone asking nobody again.

**D1. When an account is deleted, are its acceptance rows deleted or kept?**
Recommendation: **deleted with the account.** Deletion removes the email from both databases, so a
kept row would say only that an unknown id agreed on some date, which proves little about any person.
Making it useful would mean keeping an email or a hash of one, which goes against what the deletion
page and the tombstone promise.
The alternative keeps the row (id, version, time, client) with no link to `users`. The Privacy
Policy's retention clause appears to allow it, but that is a legal judgement for the owner.

**D2. Before agreement, does nothing load, or does the app load with input blocked?**
Recommendation: **the app loads, fully covered and unreachable** (Approach 1). The alternative is
Approach 2, at the costs listed there.

**D3. Are guests asked?** (Not in the issue's list; found while writing this.)
**Decided: yes.** The recommendation was no, so that a first-time visitor could ask a question before
seeing the card. The owner chose to ask everyone, so guest use is recorded too. The app recognises a
guest partly by the name "Welcome Guest"; that no longer decides who is asked, only which buttons
the card shows.

The plan settles these, each with a recommendation for the owner:

1. The guest card's second button, what it opens, and how the card and the sign-in sheet sit together.
2. What a guest who has agreed sees after signing up or logging in, since the record is per account.
3. When the first card appears for a new visitor, and what happens if making the guest is slow or
   fails.
4. Whether a guest sees "Delete account".
5. Shared-conversation links stay readable without the card, as *Where it is not shown* says.

**D4. Does the step also offer account deletion?** (An addition to the issue's design.)
Recommendation: **yes, as a quiet link.** The step covers the rail, which holds the only in-app way
to delete an account. Without the link, a phone user would have to agree to the terms before they
could delete the account, and Apple requires apps with accounts to offer deletion inside the app.

**D5. May the app say which version it displayed, as a check only?** (Adjusts the issue's wording
that the server ignores any version a client sends.)
Recommendation: **yes.** The server still records only its own version and time. The check covers
one case: the terms change while someone has the card open, and their tap would be recorded as
agreement to text the app never offered them. If the answer is no, POST takes no body, the 409 and 422 go away,
and that short window remains.

**D6. First version string, and a passive line on the sign-up form?**
Recommendation: **`2026-10-06`**, the effective date readers see on the terms, and **no passive
line.** The step already covers every way in, and a line would claim an agreement that nothing
records.

**D7. The wording.** The layout follows the pattern the user gave on 2026-12-24. Recommended text:

| Place | Text |
|---|---|
| Title | One quick thing |
| Sentence | By tapping "I agree", you confirm you are 18 or older and that you have read and agree to the Ansari [Terms of Service] and [Privacy Policy]. |
| Main button | I agree |
| Second button | Log out (the app's existing label) |
| Footer | Questions? Email [feedback@askansari.ai] · [Delete account] |
| Error, first failure | We could not record your agreement. Please try again. |
| Notice, second failure | We could not record your agreement. We will ask you again later. |

Square brackets mark links. The same wording works for a first agreement and for a later version.

### Important

The five guest points under D3, settled in the plan.

### Nice-to-know

- Whether a later version should say what changed. Not needed for the first version; decide it when
  the terms next change.

## Test Scenarios

Functional, server (on an in-process Postgres built from the real migrations, except the concurrent
cases, which need separate connections to a real Postgres):

1. Status before and after acceptance, and the stored row's contents, for each client id, an absent
   one and a malformed one.
2. A wrong, missing or malformed version writes nothing.
3. Two acceptances in sequence and at the same time.
4. A version change, a second acceptance, and a return to the earlier version.
5. Two users: neither sees nor changes the other's status.
6. Account deletion after acceptance, and racing it.
7. No token, a bad token, a deleted account's token, and `apps/auth` unavailable at first use.
8. A database failure answers a reported 500 with no database text in it.

Functional, app:

9. Each way of signing in, for an account that has and has not agreed; and a visitor, a new guest and a stored guest, at
   launch and when they send a question.
10. Agree; one failure then success; two failures; no answer; an expired JWT; a dead session; a 409
    with each outcome of the second read; a double tap; log out while busy.
11. Log out from the step, then sign in as a different account that has agreed.
12. Status and acceptance answers arriving late, after an account switch and after a token refresh.
13. Status unreadable, then readable when the app returns to the front.
14. From the card to the terms and back, and to the Privacy Policy and back; to account deletion, cancelled and completed.
15. Server version newer or older than the build's.

Non-functional:

16. Keyboard-only and screen-reader use of the step on web; VoiceOver and TalkBack on phones.
17. The smallest supported phone, with large text and the longest translation: the card scrolls if it
    must, and every control stays reachable.
18. The frozen contract suite and the existing sign-in, deletion and language suites stay green.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The code deploys before its migration (as in #165) | Medium | Medium | Migration first, stated in the PR; the architect is told before `DEPLOYED_THROUGH` moves; the app opens when the status fails |
| A version mismatch silently stops the step from appearing | Low | High | A test ties the app's text and date to the server constant; the pre-merge run shows the step appearing |
| The step traps someone (outage, small screen, focus) | Low | High | Log out always works; a second failed try closes the step; tested on small screens, mobile Safari and by keyboard |
| Launch puts the step in front of every existing account, and of a visitor who sends a first question | High | Medium | The owner's choice (D3); the card is short; one short request per start, and one insert per person |
| Clash with other work on the sign-in shell | Medium | Medium | Files listed in the plan and agreed with the app architect before building |
| Readers of the record assume it is enforced | Low | Medium | This spec and `arch.md` say it is recorded, not enforced |

## References

- Issue #484; #466 (Google and Apple sign-in); #483 (email verification); #305 (production web)
- `codev/specs/300-better-auth-migration.md` (two databases, deletion tombstone, frozen contract)
- `codev/specs/466-google-and-apple-sign-in-end-t.md`
- `codev/specs/499-apps-frontend-multi-language-s.md` (English legal text, string review)
- `codev/resources/arch.md`, Authentication & Authorization

## Amendment 1: no card and no guest until a question is asked

**Status: approved by the owner on 2026-12-24 (ruling main-18), with A1 and A2 both yes.** The user's direction, 2026-12-24: the card must not appear as soon as the site
opens, guest creation must wait until the person decides to log in or to ask a question, and the PR does not
merge without this.

In the user's words, 2026-12-24:

> the popup is displayed right after the website is launched, shouldn't guest creation be delayed until the user
> decides whether they want to login or ask a question?

and, given the flow below and the choice of doing it later with #535:

> expand the scope and do it properly, code is not mergable with this ux issue

### What changes in the approved decisions

| Decision | Was | Becomes |
|---|---|---|
| D2 | The app loads covered by the card | Only for a signed-in account that has not agreed. For everyone else the app loads uncovered |
| D3 | Guests are asked like everyone else | Still asked, before their first question is sent and not on arrival |
| G2 | A guest who agrees and then signs up is asked again | Unchanged for that case. Someone who signs up first is asked once, as that account |
| G3 | A new visitor's first card comes once the guest account exists | It comes when they send a question. "I agree" creates the guest |
| Checked | For every account, at start and after sign-in | The same. With no account there is nothing to check |
| Shown | As soon as the answer is "not accepted" | At once for a signed-in account. For a guest or a visitor, only when they send a question |

### The problem

As built, every new visitor gets the card before they have seen the app. The app also creates a guest account at
every first launch, so someone who opens the site and leaves has an account in both databases.

### What a person sees

| Who | At launch | When they send a question |
|---|---|---|
| New visitor, nothing stored | The app, no account, no card | The card. "I agree" creates the guest, records the agreement, then sends the question |
| Guest who has not agreed | The app, no card | The card, then the question is sent |
| Guest who has agreed | The app | The question is sent |
| Signed-in account that has not agreed | The card, as before | It has already been asked |
| Signed-in account that has agreed | The app | The question is sent |

- **Logging in or signing up creates no guest.** The card then comes once, if that account has not agreed.
- **Only "I agree" creates a guest.** Launch, log-out, account deletion, a dead session, leaving a public page and
  closing the sign-in sheet never do.
- **A log-out or a deletion leaves the device signed out, and it stays so.** Today it falls back to a guest.
- **A device that already has a guest keeps it.** The stored guest is signed back into at launch, in the background, and
  at the next question if nobody is signed in. That creates nothing, so a device never gets a second guest.
- **One rule for every guest.** One made before this change who has not agreed is also asked at its next question, not at
  launch.
- **"Send" means every way of asking:** the composer, a suggested question, "Try again", and a follow-up in a
  thread.

### The card for a visitor or a guest

- "Log in" opens the sign-in sheet above the card. After signing in, that account's own check decides whether the
  card stays. Once it is settled, a question from the home screen is sent from that account.
- **A follow-up in a guest's conversation is not sent after "Log in".** The conversation belongs to the guest. The app goes
  home, with the question in the composer.
- **It can be closed (A1).** This card answers something the person did, so it has a "Not now" control. Escape
  and Android's back button do the same. They return to where they were, with the question back in the composer
  and nothing created, recorded or sent.
- While "I agree" is being answered, nothing else on this card responds: not a second tap, not "Log in", not "Not
  now". Each try ends within 10 seconds.
- **The card and the sign-in sheet exclude each other.** The sheet cannot be opened while "I agree" is being answered,
  and "I agree" cannot be pressed while the sheet is open or busy.
- The card for a signed-in account is unchanged: it cannot be dismissed.

### Whose guest, whose agreement, whose question

`apps/api` has no anonymous path, so the server cannot be asked about someone with no account. The app shows a visitor
the card because there is no session, not because of an answer.

1. **One guest per device.** Two taps, or a tap while a stored guest is being signed in, end in one account.
2. **A guest never replaces anyone.** This holds for a new guest and for a stored one being signed back in. It is put in
   place only if nobody is signed in at that moment and no log-in, sign-up, Google or Apple attempt or log-out has
   started since it began. Otherwise it is set aside with its
   credentials saved, so the device uses that guest next time and does not make another.
3. **The agreement and the question belong to the account the tap made.** Both go out only while that same guest is the
   one signed in. If it is not, nothing is recorded or sent, and the question stays in the composer.
4. **"Log in" on the card is the person's own change of account.** The question is sent from the account they signed in
   to there, once its own check is settled, and only if that account is still the one signed in.
5. **Every waiting question ends in one of these ways:**

   | What happens | The question |
   |---|---|
   | The agreement is recorded | Sent |
   | The recording fails twice, or the server's version is not this build's | Sent |
   | "Log in" from the card, once that account's check is settled | Sent, unless it was a follow-up (above) |
   | The person reads the Terms or the Privacy Policy | Waits. Back on the screen it was asked from, the card is there again |
   | "Not now", Escape or Android back | Not sent. It is in the composer |
   | A log-out, a sign-in that did not start from the card, or going to any other screen, "Forgot password" included | Not sent |
   | The page is reloaded | Lost, like any typed question |

   So it can never go out later from another account. The composer keeps its text until the question is really sent.
6. **Signing in keeps the page.** Email, Google and Apple do, on phones and on the web, where both open a window of their
   own. That is why the question can wait in memory.
7. **Agreed is only what the server answers for that account.** The device keeps no record of its own.

### When something fails

"I agree" is now three steps: make the guest, record the agreement, start the conversation. Each fails in its own way.

- **"I agree" cannot make the guest.** The card stays open, keeps the question and says why:
  - a limit: "Too many attempts. Please wait a minute and try again." The button works again after a minute,
    or sooner if the answer says so. Guests share one ceiling with everyone, 30 sign-ups a minute, so this
    means Ansari is busy and not that this person did anything;
  - a fault, offline, or no answer in 10 seconds: "Couldn't reach Ansari. Check your connection and try again."

  Nothing is retried by itself and nothing is sent. The person can try again as often as they like, or choose "Not now".
- **The account is made but the device cannot save its credentials,** for any reason. This is shown and not swallowed: the
  card gives the existing fixed message about storage, never the system's own text, and no session is started. A retry saves the same account's credentials and does not make another.
- **The account is made and saved, and a later step fails.** The retry signs in to that guest.
- **The agreement cannot be recorded.** The first failure can be retried, for the same guest. After a second the question
  is sent, and the very next question asks again, in the same visit too. As before, our failure to record locks nobody out.
- **A sign-up answers after its 10 seconds.** A retry in the meantime waits for that same sign-up and does not start another.
  The app gives the sign-up up after 30 seconds, and a retry then starts a new one. A late answer saves its credentials only
  if the device has no guest saved, so it can never replace the guest in use.
- **A sign-up whose answer never comes** may leave an account nobody can reach, as it may today.
- **The conversation cannot be started.** The existing "Couldn't start that question" notice, with "Try again". The agreement
  is already recorded, so the card does not come back.
- **A stored guest is still being signed in when they send.** The app waits for that, up to 10 seconds, and shows no card
  before it knows.
- **A guest's status is not known yet when they send.** The app waits up to 3 seconds for it, then sends. A later "not
  accepted" counts for the next question; no card comes up after a question has gone. Meanwhile the
  composer shows its normal sending state with the question in it, and the page is not frozen.
- **The server's version is not the one this build carries.** A visitor's guest is created, nothing is recorded, and
  the question is sent. This is the existing rule for differing versions.

### Without an account

**Signed out is now a state the app can stay in.** No screen makes a call that needs an account while signed out: such a
call would be refused and start the refresh and sign-out path again. Until a person acts, the app makes no request that
creates or needs an account, and none to `apps/auth`, unless the device has a stored guest. (A request that needs no
account is allowed: #530 will ask `apps/api` at launch whether an update or maintenance applies.)

| Part | Shows | Fetches |
|---|---|---|
| Home | Greeting, suggestions, composer | Nothing. The suggestions are in the app |
| Rail and history | The existing empty state, with its "Keep what you've learned" and "Log in" block | Nothing. Today it reads the thread list at launch |
| Account corner | "Log in" and "Sign up", as for a guest today | Nothing |
| Language | Works. It is saved on the device and not in an account | Nothing |
| A question being typed | Stays in the composer. It lives in memory only, as today, so a reload loses it | Nothing |
| About, Terms, Privacy | Work | Nothing |
| The address of a conversation | The thread screen's existing layout for a state, saying the conversation needs its account, with "Log in" and the usual way home. This comes before any question carried in the address. After signing in: the conversation if it is theirs, else the state shown today for one that is not | Nothing |
| Shared conversations, password reset, deletion page | As today | As today, without an account |

### A device that already has a guest

- Its email and password are read from the device by `loadGuestCredentials()`: Keychain or Keystore on phones,
  `localStorage` on the web. They are kept on log-out. This does not change, and nothing new is stored.
- **At launch** the app waits only for the device's storage and never for the network. A saved session is restored with no
  request to `apps/auth`. If only the credentials are there, the app opens at once and signs in to that guest in the
  background. Until that answers, the rail and the address of a conversation show loading, and not "empty" or "needs its
  account", so nothing flashes at a returning guest.
- **After a log-out or a deletion** the stored guest is not signed into until the person sends a question or opens the
  app again. The question then goes through that guest's own check, so it brings the card only if that guest has not agreed.
- **If a guest's own session ends** (it expired), the app signs back in to that guest, once for each session that ended, so a
  person in the middle of a conversation keeps it. A message being sent at that moment may fail with its usual "Try again".
  If the sign-in fails, the conversation says it needs its account and keeps the typed text. This is the one automatic
  sign-in besides launch, and it creates nothing. A signed-in account whose session ends stays signed out and is never
  swapped for a guest.
- **A guest who has the credentials but has not agreed is signed in at launch and sees no card.** Its history is listed.
  The card comes when it sends a question. This happens for guests made before this release, after a version change, and
  after a recording that failed.
- **This is a sign-in only. It never becomes a sign-up.** If `apps/auth` refuses the credentials, they are forgotten and
  the person is a new visitor. If this happens as they send a question, that same question brings the card.
- If `apps/auth` cannot be reached, the credentials are kept and the app opens signed out. Sending a question tries that
  guest again. If that fails too, the existing "Couldn't start that question" notice shows, with no card and the question
  kept. The same holds after a log-out.

### Two tabs on the web

Tabs share the browser's storage and not each other's memory. Before showing a card or signing anyone up, a signed-out tab
looks in storage again: a session saved by another tab is used, then a saved guest. So a visitor who agreed in one tab and
asks in another is the same guest and is not asked again. If the other tab signed in to a real account, that account's own
check comes first, with its own card if it has not agreed, and the question is sent after it.

Two tabs that press "I agree" at the same instant can still make two guests. The device then keeps one, and the questions
asked from the other can no longer be reached. That is accepted as very unlikely.

### Phones

The rules are the same on iOS and Android. Two differences:

- Android's back button does what "Not now" does on this card. On the card of a signed-in account it still does nothing.
- An iPhone can keep Keychain items when the app is deleted. A reinstalled app may therefore find its old guest and
  resume it, as today. Clearing the browser's data makes a new visitor.

### New wording

| Place | Text |
|---|---|
| The visitor's and guest's card, below "Log in" | Not now |
| The address of a conversation, signed out | Log in to see this conversation |

Every other text named here exists already. Both go to the seven other catalogues as drafts.

### Unchanged

The table, the migration, the routes, the version and its scan, the wording, the frozen contract, the old clients, and
the rule that agreement is recorded and not enforced.

### Added success criteria

- [ ] Opening the app with nothing stored makes no request that creates or needs an account, and none to `apps/auth`, and shows no card.
- [ ] Leaving without asking creates no account in either database.
- [ ] A visitor's first question shows the card. "I agree" creates one guest, one acceptance row and one thread, in that order, and the typed question is the thread's first message.
- [ ] Every way of asking goes through the same check.
- [ ] Logging in or signing up, from the page or from the card, creates no guest. A home question waiting on the card is then sent from that account; a follow-up is not, and is in the home composer.
- [ ] Reading the Terms or the Privacy Policy from the card and coming back shows the card again with the question. Signing in from the rail or the corner there sends nothing.
- [ ] After a second failed recording the question is sent once, and the next question in the same visit asks again.
- [ ] A stored guest that has agreed and sends while it is still being signed in sees no card.
- [ ] A status that arrives after a question has gone shows no card until the next question.
- [ ] A sign-up that answers late never replaces a guest already saved.
- [ ] Another tab signed in to a real account that has not agreed: its own card comes first, and the question after it.
- [ ] "Not now", Escape and Android back restore the question and create nothing.
- [ ] A failed creation, or a failed recording, can be retried and never makes a second guest or sends the question twice.
- [ ] Two taps, and a tap while a stored guest is being signed in, make one account.
- [ ] A guest that arrives after a log-in, sign-up, provider sign-in or log-out has started is not put in place, and its credentials are saved.
- [ ] If the session is no longer the guest the tap made, nothing is recorded and nothing is sent.
- [ ] A slow guest sign-up then an email log-in, a slow stored guest then Google, and a slow guest then a log-out: the guest is dropped each time.
- [ ] A question waiting on a card is never sent after "Not now" or a log-out.
- [ ] The sign-in sheet cannot open while "I agree" is being answered, and "I agree" cannot be pressed while the sheet is open.
- [ ] Credentials that cannot be saved after a sign-up give a visible error, and the retry makes no second account.
- [ ] A refused stored guest leaves the app signed out and makes no account.
- [ ] Each screen that can be on show at launch makes no request that needs an account while signed out, with a test for each.
- [ ] A device's stored guest is signed in to at launch, without the launch waiting for it, and its questions are listed.
- [ ] A visitor agrees in one tab and then asks in another that was already open: one guest, no second card.
- [ ] While a stored guest is being signed in, neither the rail nor a conversation's address shows its signed-out state.
- [ ] After a log-out the device stays signed out. The next question uses the stored guest and makes no second one.
- [ ] The app opens with the network down, and with `apps/auth` never answering.
- [ ] The exit animation starts after the agreement, not before, for a typed and for a suggested question.
- [ ] A guest whose own session ends in the middle of a conversation keeps the conversation.
- [ ] Log-out, deletion and a dead session on a device with no stored guest leave the app signed out and usable.
- [ ] A signed-out person at the address of a conversation is told it needs its account, with "Log in" and a way home, and it loads after signing in if it is theirs.
- [ ] When the guest cannot be made, the card tells a limit from a fault.
- [ ] A signed-in account that has not agreed is still asked at once, and still cannot dismiss the card.

The success criteria and scenarios above the amendment are already rewritten to match these.

### Decisions of the owner (both decided, ruling main-18)

**A1. May a visitor or a guest close the card?** **Decided: yes.** Recommendation: **yes, with "Not now".** They had the app before they
pressed send, and nothing has been sent or stored. A card with no way back would trap them for asking a question.

**A2. Remove "Continue as guest" from the sign-in sheet?** **Decided: yes.** Recommendation: **yes.** The app is already open without an
account, so closing the sheet does the same thing. If the answer is no, it needs another label, because all it could do is close
the sheet.
