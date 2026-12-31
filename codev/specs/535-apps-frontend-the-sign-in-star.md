# Specification: the sign-in started last wins

## Problem Statement

In `apps/frontend`, every way of signing in saves and applies its session whenever its answer arrives. A person who closes the sign-in sheet while one attempt is finishing, and then signs in another way, can end up signed in as the first one. The same family of faults exists between two tabs of one browser, when the device's storage does not answer, and when a request made for one account is sent after the account has changed.

It affects everyone who signs in: email, sign-up, Google and Apple, on the web and on phones. It must be fixed before the web switch (#305) and before testers get a phone build. The security architect reviews the change in full.

## Current State

- `attempts` counts each log-in, sign-up, provider sign-in and log-out as it starts, but only the guest reads it (`guestCheck`). A late email, sign-up or provider answer is applied over a newer session.
- `inOrder` runs each save and clear of the stored session one at a time, inside one tab. If a storage call never settles, everything after it waits for ever, a log-out included.
- A log-out waits without a limit for the sign-in service. If the answer never comes, the person stays signed in. If clearing the storage fails, the screen stays signed in too.
- A tab saves or clears the stored session without looking at whose it is. A refresh, an ended session or a log-out in one tab can replace or remove what another tab signed in to.
- Posting a provider's token has no limit.
- Creating a conversation cannot be cancelled; its answer is only ignored.
- A request takes whatever token is held when it is sent. The recording of an agreement, a question and the deletion of an account belong to one account only by the order of the code.
- `lib/auth/context.tsx` imports `dropQuestion` from `lib/askGate`, so the session layer depends on a screen's flow.
- A late success from a closed sign-in card closes a card opened since (left to this issue by #532).

## Desired State

### 1. The last one started wins

1. A log-in, a sign-up, a provider sign-in and a log-out each take the next number of `attempts` when they start. There is no second counter.
2. A result is applied only if its number is still the latest. This is asked after the sign-in answer (before `/token`), again inside the storage step before saving, and again after the save.
3. An attempt beaten during its own save is undone in the same step: storage goes back to what it held when the step began. So a losing session is never applied, and is never what storage holds once its step has ended.
4. A beaten attempt that a person started has its new session ended at apps/auth, once and without waiting (section 8).
5. A beaten attempt ends quietly: its promise resolves, and nothing is shown. An attempt that failed for its own reason still rejects.
6. If the last attempt started fails, an earlier one it beat does not come back. Whoever was signed in stays so.
7. The automatic resume of a stored guest takes no number, and never wins over an attempt a person started (`guestCheck`, unchanged).
8. **A log-out always ends the session it was started for**, on the server, in storage and in every tab, even when a later sign-in has landed. The screen is signed out only if that session is still the one held. It never touches another session. So a later sign-in that fails leaves the device signed out.
9. The order is by start inside one tab. Across tabs there is no common order of starts: storage keeps what was saved last.
10. `readStoredSession` takes no number (it already gives way to one started since). Neither does a deletion or a session found dead: those are held to the session they are about.
11. With nothing else started, a session still lands after the sheet is closed, as #466 decided. A late success from a closed card does not close a card opened since.

### 2. Saving and applying are one step

1. The check, the save and the change on screen happen in one step of `inOrder`, for every way of signing in. No network request runs inside a step.
2. A refreshed JWT is used, and saved, only if the session held is still the one it was refreshed for. If it cannot be saved it is still used in memory.
3. A log-out, an ended session and a deleted account sign the screen out at once. Clearing storage follows as its own step, and the screen does not wait for it.
4. A session that was logged out, found dead, replaced by a sign-in in this tab, or whose attempt lost is never taken up from storage again: not at launch, by a question, by a guest or by an undo. It counts as nothing stored. A tab knows this from the notice (5.7) and from its own memory; on a phone, only until the app is restarted.
5. **A record is whole or it is nothing.** The three stored parts are checked against each other when read. Parts of two sessions read as "no session", never as a session. The one exception keeps a person signed in: when only the JWT does not match, as after an interrupted refresh, it is dropped and a new one is minted from the session. Records saved before this change have no check and are read as today. Tokens with no name part at all read as no session.

### 3. Storage that does not answer

**The rule: a step is given up 15 seconds after it starts, and the queue goes on.**

- The caller gets the existing storage error. A sign-in is not applied.
- A given-up step starts no further write, a phone's second round of one write included. The one exception is the notice of an ended session (5.7): the session did end here, the notice only signs out tabs that hold that same one, and without it another tab would go on with a logged-out session until its next refresh.
- A write already begun cannot be cancelled and, on a phone, may land late. **Nothing repairs storage then.** (Changed on 2026-12-26: the repair this section first asked for was built and taken out, as too much code for storage that stalls for over 15 seconds.) What a restart then opens as: signed out, when the record's check reads a mixture as no session (2.5); or the sign-in that was given up, whose session is ended at apps/auth (8); or, when **two** late writes of the account before make a whole record of it again, that account. So on a phone a sign-in **ends at apps/auth the sessions it takes the place of** (8), and a rebuilt one is refused at its next refresh, 15 minutes at most. That request can fail to arrive; the rebuilt one then lasts until it expires, which is rarer still. This run of the app takes none of them up (2.4).
- **So somebody whose own sign-in worked can be signed out by a restart**, when an older write lands over theirs. They stay signed in while the app runs, and have to sign in again after it is closed. It takes a phone whose storage stalled for over 15 seconds and then answered, with a sign-in in between. Their session is not ended at apps/auth: no device holds it after the restart, and it expires, 30 days at most.
- The guest's credentials have no such check: a late save or deletion of them can replace the ones stored since.
- The read before a write is part of the step. If it fails, on a phone or on the web, a sign-in ends in the storage error and writes nothing. A log-out clears all the same on a phone; in a browser it leaves what it could not read, which may be another tab's.
- 15 seconds, because a guest's own 10-second wait must end first (a case #484 tests).
- At launch the session and the guest are read in one step, so the limit covers both. Storage that does not answer opens the app signed out after it, as storage that cannot be read does today. Nothing is cleared.

### 4. Limits on requests

- **Posting a provider's token: 60 seconds in all**, on the web and on phones: the post, `/token` and the save together. At the limit the promise rejects with the existing "couldn't reach" text, which frees the sheet, and the requests are aborted. The abort is final: an answer, or a save that completes, after it is never applied.
- These limits run side by side and the first to pass decides: a save that hangs shows the storage error after its 15 seconds, without waiting for the 60.
- Email log-in and sign-up get no new limit on their requests. They are not asked for here, and Close always frees the sheet.
- **Log-out: nothing waits for it.** The person is signed out at the tap, and nothing more is sent with that session. The sign-out request goes on by itself (`keepalive` on the web) and its answer is ignored. Its token lives only in the request already sent.
- **What a log-out does not reach:** a JWT already minted works until it expires, at most 15 minutes. On a phone, if the request never reaches the server and the storage cannot be cleared either, a restart signs the person in again.

### 5. Several tabs of one browser

"The same session" means the same session token.

1. A **refresh** saves only if the stored session is still the one refreshed. Otherwise the new JWT lives in this tab's memory only.
2. A **log-out**, an **ended session** and a **deletion** clear storage only if the stored session is the one that ended. This tab is signed out either way.
3. A **sign-in** a person makes replaces whatever is stored: it is the newest choice in this browser. Other tabs keep the session they hold until they are reloaded.
4. A guest never replaces a stored session (#484). A guest whose own session died takes a stored session only if it belongs to the same account; otherwise the tab stays signed out until its user asks something.
5. **Reading the stored session never clears it.** An empty or partial read answers "none" and removes nothing. The one exception is the upgrade from the old sign-in: when the old refresh token is present and there is no apps/auth session, the session's four keys are deleted, as today. Any other leftover part stays, unread, until the next save or log-out.
6. Reading and writing are one step across tabs, by a lock shared between them (Web Locks).
7. **A log-out reaches the other tabs.** When a session is logged out, deleted or found dead in one tab, that tab leaves a notice in the browser's storage, naming the session by a hash and never by its token. The last few are kept, so one does not hide another. A tab that holds that same session signs itself out, on hearing the notice or on coming back to the front. A tab that holds any other session does nothing.
   - A notice only ever signs out. No tab takes a session on, or changes account, because of what another tab stored.
   - It takes no number: it is not something this tab's user started, so a sign-in in flight here goes on.
   - A guest's session found dead in another tab is brought back here as if this tab had found it dead (#484). One that was logged out is not.
   - If the notice cannot be written, the other tab finds out at its next refresh, when apps/auth refuses the session.
8. **Fallback.** Where a browser has no Web Locks (Safari before 15.4, or a plain-http page that is not localhost), every check above still runs, immediately before its write. This is best effort: in theory another tab's write can fall between the two.
9. A tab still running an older version of the app has none of this until it is reloaded.

So a tab may hold a session that differs from the stored one, but only because another tab stored it.

### 6. Requests belong to an account

1. A request may name the account it is for, taken at the person's action (for a question, when the gate lets it through), not when the request is built. If the token held belongs to another account, it is not sent and fails.
2. Every `apiFetch` request carries the token read when it was made, by value, and its one retry after a 401 carries the refreshed token that was checked.
3. These name their account: reading and recording the agreement, creating a conversation, sending a question. The deletion of an account carries the JWT minted for it, by value.
4. A token whose account cannot be read matches nothing but the identical token, by value.
   A retry after a 401 stays as strict as today: never when either token cannot be read. With nobody signed in, a request that names an account is not sent.
5. **A deletion belongs to the account that confirmed it**, from the tap to the end, Apple's part and a retry included. If another session is held by then, nothing is disconnected or deleted, and what the first one ends in changes nothing on the other's page.
6. A request that is not sent shows what its failure shows today: the question goes back to the composer (a new conversation), the thread offers to send it again (a follow-up), the card says it was not recorded (an agreement), the page says the session has ended or that nothing was sent (a deletion).
7. Creating a conversation takes an abort signal. This builds on what home already has (`stillAsked`, and its takeover listener from #530). Home aborts it when a log-out starts, when the account changes, and when the update or maintenance screen takes over. The question goes back to the composer as today. A conversation the server had already made stays there, empty.

### 7. The session layer knows no screen

`auth-bridge` gains one notice, "who is signed in is changing": `leaving` when a log-out starts, `changed` when a different session or nobody is put in place. The gate drops its waiting question on `leaving`; home cancels a conversation being made on either. Nothing under `lib/auth/` imports `lib/askGate`.

### 8. What a dropped sign-in leaves behind

| What | On the device | On the server |
|---|---|---|
| A person's attempt whose session is known and is not applied: beaten, over the 60 seconds, `/token` failed, or the save failed | nothing | its session is **revoked** by a sign-out, best effort: a failure is ignored |
| On a phone, the session a sign-in takes the place of, held or stored | nothing | **revoked** the same way, after the storage step. A guest's too, as at a log-out; its credentials stay. In a browser it is left to expire, as another tab may hold it |
| An attempt given up before its session was known | nothing | **only forgotten**: the session, if one was made, expires |
| A dropped guest's session | nothing | **only forgotten**: it expires. It is not revoked, because one sign-up may be shared by two taps, and the second may still be using it |
| A dropped guest's credentials and account | **kept** as the device's one guest, and used the next time a guest is needed. Deleted only when apps/auth refuses them, as today | the account stays, and is that same guest |

A session at apps/auth expires after 30 days; that is the most a forgotten one lives.

The credentials are kept because they are the only way back to that account. They hold nothing until the guest asks a question.

### 9. What each rule means on a phone

A phone has one copy of the app and so no tabs.

| Rule | On a phone |
|---|---|
| The last one started wins; one step; limits; requests by account; the notice | the same |
| Whose session is stored, before a write or a clear | the same check, which there guards against the app's own late writes |
| The lock across tabs, its fallback, and the notice of a log-out | not used: `inOrder` alone orders the steps |
| Storage that does not answer | mostly a phone's case: the Keychain or Keystore can be slow, and a write cannot be cancelled |
| Reading never clears | the same |

## Success Criteria

- [ ] Each earlier way of signing in (email, sign-up, Google, Apple) against each later one and a log-out, with the earlier one held at its answer, at `/token` and at its save: the last one started stays, and storage and screen agree.
- [ ] The same with a log-out between two sign-ins.
- [ ] A stored guest being signed back in never wins over any of them.
- [ ] A step whose storage never settles delays later steps by 15 seconds at most; a write that completes after that never makes a restart open for good as the account before: it is refused at its next refresh, as long as the request that ended it arrived.
- [ ] A log-out signs the screen out at the tap, whatever its request or the storage does, and nothing is sent with that session afterwards.
- [ ] A refresh's save interrupted at any point leaves the person signed in to the same account after a restart.
- [ ] A tab opened after a log-out does not sign in as that session, even if it is still stored.
- [ ] A provider post or `/token` that never settles frees the sheet at 60 seconds, a save that never settles at its 15, and nothing that answers later is applied.
- [ ] A log-out followed by a sign-in that fails ends signed out.
- [ ] A log-out whose clearing fails or hangs signs the screen out, and no later question or guest brings that session back in this tab.
- [ ] Stored parts of two sessions never read as a session.
- [ ] A guest whose session died does not take on another account's stored session.
- [ ] A late success from a closed card does not close a card opened since.
- [ ] A deletion confirmed for one account never deletes, or disconnects, another.
- [ ] Two tabs over one storage: a log-out, a refresh and an ended session in one do not change what the other holds or what is stored, unless it was the same session.
- [ ] Two tabs holding the same session: a log-out in one signs the other out, also when storage holds a third session by then. A tab holding another session is untouched, and no tab ever takes a session on from a notice.
- [ ] The sign-out request is never aborted.
- [ ] An agreement, a new conversation, a question or a deletion is never sent with another account's token.
- [ ] A conversation being made is aborted on a log-out, a change of account and a takeover.
- [ ] A test fails if `lib/auth/` comes to import the gate.
- [ ] An empty or partial read of storage removes nothing.
- [ ] A beaten attempt's session is signed out at apps/auth; the winner's never is.
- [ ] Each race is tested against the real storage module, and tabs as two copies of the app. Each test of a fault named here has been seen to fail on the code before this change; the cases that already held are marked as such.
- [ ] Before the merge, the built app has been tried in two real tabs of one browser.
- [ ] #484's guest cases and #532's sheet cases pass unedited.

## Constraints

- `useAuth()` keeps `status`, `session`, `isGuest`, `logout`, `loginAsGuest`, `resumeGuest`, `resuming` and `readStoredSession` as they are. A refresh keeps `session.sessionToken`, on which the terms card is keyed.
- One counter (`attempts`) and one queue (`inOrder`).
- The app only: no change to what `apps/auth` or `apps/api` accept, no new interface text, no new dependency.
- Tokens are never logged.
- The security architect reads the plan before anything is built, and the whole change before the merge.

## Assumptions

- `localStorage` answers at once, so on the web only waiting for the lock can be slow, and that wait can be cancelled. A late write is a phone's case.
- #484, #532 and #530 are merged, and no other open pull request changes these files.

## Solution Approaches

### Approach 1: extend the one counter and the one queue (recommended)

Give every attempt the check the guest already has, bound each step, and take a shared lock inside it. Small, and built on what #484's tests already hold. Risk: medium, all of it in one file that every sign-in uses.

### Approach 2: follow whatever another tab stores

Each tab would take on what another stores. (A notice that only signs out the same session is part of Approach 1.) It needs no lock, but it changes who a tab is signed in as without its user, and an event arrives after the write, so it does not close the gap.

### Approach 3: a state machine for the session

Clearer in principle, but it rewrites the guest's part, which must keep its tests unedited.

## Open Questions

- **Critical, Important:** none.
- **Nice-to-know:** none.

## Test Scenarios

1. The matrix of the first two criteria, with storage and screen compared after each.
2. The last attempt fails after beating an earlier one: the earlier one is not applied.
3. A save, a clear and a read that never settle; a save and a clear that complete after they were given up on, with somebody else signed in since and with nobody.
4. A clear that fails: signed out on screen, and the next question does not sign that session back in.
5. Two tabs as two copies of the app over one `localStorage` and one lock, with and without the lock.
6. A request naming account A while B is held is not sent; a 401 retry carries the checked token.
7. A log-out drops the waiting question through the notice.
8. **Before the merge, by the builder:** the built app in two real tabs.
9. **On staging after the merge:** email log-in, log-out, a returning guest, Google and Apple, and two tabs.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A slow phone takes over 15 s to save | Low | Sign-in shows the storage error | Trying again works. A late write is not repaired: see section 3 |
| The limit ends a sign-in the server accepted | Low | The person signs in again | Existing text says so; the session expires |
| Another tab holds the lock | Low | A step waits | A step holds it only for storage, and waiting ends at the limit |
| Tests pass over doubles and the browser differs | Medium | Tabs cross in production | Two real tabs are tried before the merge, and again on staging |

## References

- Issue #535 and its comments; #466, #484, #530, #532; #264 (tokens in web storage).
- Section 3 of the #532 plan, the earlier design.
- `codev/resources/arch.md`: the agreement step; Google and Apple in the app.
