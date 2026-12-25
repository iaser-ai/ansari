# Plan: the sign-in started last wins

**Specification**: [codev/specs/535-apps-frontend-the-sign-in-star.md](../specs/535-apps-frontend-the-sign-in-star.md)

## Executive Summary

The spec's Approach 1: every way of signing in gets the check the guest already has, on the one counter (`attempts`) and the one queue (`inOrder`). The queue moves out of `context.tsx` to a file of its own, where each step gets a limit and a lock shared between tabs, and where every write says whose session it expects to find. All in `apps/frontend`. No change to what `apps/auth` or `apps/api` accept, no new text, no new dependency.

No phase starts before the security architect has read this plan, and the pull request is not merged before the security architect has read the whole change.

## Rules the phases share

### Every write and clear, and what it expects

"Whose" is the session token. Each check is made inside the step, under the lock, on a read made immediately before the write. The guard sits in one place, `lib/auth/session-storage.ts`, and no other file calls `loadSession`, `saveSession` or `clearSession`. A source scan holds that, with one exemption: `store.ts` itself, which defines them and clears at the upgrade (10).

| # | Write | Expects to find stored | When another session is stored |
|---|---|---|---|
| 1 | Save of a sign-in a person made | anything: it is the newest choice in this browser. What it finds is kept for the undo (3) | replaced |
| 2 | Save of a guest | nothing, or a session this tab has ended | not saved. The stored session is used instead, as today; a revived guest uses it only if it is the same account |
| 3 | Undo of a beaten or failed save | the session this step wrote, or no whole record | left alone |
| 4 | Save of a refreshed JWT | the session it was refreshed for | not saved; the JWT stays in memory. The same when nothing is stored |
| 5 | Clear at a log-out, an ended session, a deletion or a notice. Always made, whoever is held by then | the session that ended, or no whole record | left alone |
| 6 | Putting right after a late write, somebody signed in: saves the session held | the late session, the session held, or no whole record | left alone |
| 7 | Putting right after a late write, nobody signed in: clears | the late session, or no whole record | left alone |
| 8 | Save of the guest's credentials | none stored (as today) | the stored guest is kept |
| 9 | Deletion of refused guest credentials | the same email (as today) | kept |
| 10 | Upgrade from the old sign-in, at a read | the old refresh token and no apps/auth session token | untouched |

- The undo (3) puts back what the step found, or clears if it found nothing or a session that must not be adopted (below).
- **A failed read is not "nothing stored".** On a phone it is a rejected read; on the web, one where `localStorage` threw or is missing. Then writes 1 to 4 do not happen and a sign-in ends in the storage error; the clear (5) is made all the same. A delete that threw is a failed clear or a failed undo, on the web too. `store.ts` hides both on the web today; it stops doing so for the session. For a question asked with nobody signed in, a web read that fails still counts as "nobody", so the card and its storage text come as today.
- **Without the lock** (a browser that has none): on the web, the last look and the write are one synchronous run inside `store.ts`, with nothing awaited between them; everything that has to be awaited, the hashes included, is done before. This is best effort: in theory another tab's write can still fall between, and no criterion claims otherwise.

#### The check that makes a record whole

- The name entry gains `check: { session, jwt }`: for each of the two tokens, the first 16 hex characters of `sha256Hex` over the token's UTF-8 text.
- It never leaves `store.ts`: not logged, not returned by `loadSession`, not in a report.
- The name entry is written **first** and the tokens after it, so a save that stops anywhere never leaves a mixture that loads. This holds over a record from before this change too.

| What is read | Result |
|---|---|
| Both match | the session |
| `session` matches, `jwt` does not (a refresh save that was interrupted) | the same session **without a JWT**: the stored one is dropped, and a new one is minted from the session token before the first request goes. The person stays signed in |
| `session` does not match | no session |
| No `check` | an old record, read as today |
| No name entry, or one that cannot be parsed | no session. Every version has always written all three |
| `check` is `"unavailable"` | the session, but only where `sha256Hex` is unavailable too; elsewhere no session |

- When `sha256Hex` answers `unavailable` (a plain-http page), a save writes `check: "unavailable"`, never a record without the field. So it cannot pass for an old record, and the page keeps working without this protection.
- **A session without a JWT:** `apiFetch` and `streamChat` ask for the refresh first and send once, with the minted token. Until then its account cannot be read, so a question goes back to the composer.
- **When a write has settled:** `saveSession` and `clearSession` answer only once every one of their entry writes has settled, also when one has failed. The 15 seconds are counted by the queue, apart from this.
- **After a restart** in the middle of a step, storage gives the old session, the new one, or none, never a mixture. After an interrupted refresh save it gives the same session.
- **An older build reading a new record** (a rollback, or a tab not yet reloaded) works as it does today: the three entries keep their names and formats, and it ignores `check`, so the person stays signed in, without this protection. It writes all three entries without `check`, which the new build loads as an old record. If one of its saves stopped partway and left a `check` that no longer matches, the table above applies. It never reads the notice of Phase 3.

#### Sessions that must not be adopted

One question, `mayAdopt(session)`, is asked before **every** use of a session found in storage: at launch, in `readStoredSession`, in the guest's use of a stored session, and in the undo's put-back. It is no for:

- a session in the notice's list (Phase 3), and
- a session this tab has ended, or whose attempt has lost. That one is remembered **at the moment it loses**, in the same turn and before the queue moves on: its hash is worked out before its save begins, so nothing is awaited then. The last 20 are kept, as hashes, in memory only. Where no digest can be had, the token itself is kept in memory.

A stored session that may not be adopted counts as nothing stored. It stays, unread, until the next save or clear.

#### A write that settles after it was given up on

- It queues one look at storage, which writes only if storage is not what it should be (rows 6 and 7).
- That look has the same limit. If its own write is given up and settles late, it queues a look again, three in a row at most. A write that never settles queues nothing. After the third, the record's check and `mayAdopt` still hold: a mixture does not load, and a lost session is not adopted by this run of the app.
- **The guest's credentials (8, 9)** are put right too: if a late save or a late deletion has changed what this app last stored in time, those credentials are saved again. So a late write never costs the device its guest.

### The revoke can never name the winner

1. Each sign-in and sign-up at apps/auth makes a new session with its own token, also for the same account. A sign-out there deletes the one session whose token is the request's bearer.
2. An attempt keeps the token of its own answer in a constant of its own call, and that constant is what the revoke sends. It is never read from the session held or from storage.
3. An attempt has one outcome, set once: applied or given up. Only a given-up one revokes, and once given up it can no longer apply, whatever completes later. When the 60 seconds pass with the token known, the revoke goes at that moment and does not wait for a call that hangs.
4. As a last guard, no revoke is sent for a token equal to that of the session held.

Tested with two attempts for one account, in both orders of answering.

### The limits, and what the person sees

| Limit | What the person sees |
|---|---|
| Storage, 15 s | Signing in: the sheet is freed with the existing "Local storage is unavailable" text. Launch: the app opens signed out. Log-out: nothing, they are signed out already |
| Provider post, 60 s | The sheet is freed with the existing "Couldn't reach Ansari. Check your connection and try again." |

A log-out has no limit, because nothing waits for it: the person is signed out at the tap, and the request goes on by itself.

**What a log-out does not reach:**

- A JWT already minted works until it expires, at most 15 minutes, wherever it survives.
- On a phone, if the request never reached the server and the storage could not be cleared, the app shows signed out for as long as it runs, and a restart signs the person in again. They can log out again.
- After a log-out in one tab, a question asked there signs that tab in as the account another tab has stored meanwhile (`readStoredSession`, as #484 decided). This is intended.
- On the web the notice covers that case. It is left only where the browser refuses both the clearing and the notice, or has no Web Crypto (a plain-http page).

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "session_storage", "title": "Session storage: whole records, guarded writes, a limit and a lock"},
    {"id": "last_started_wins", "title": "The attempt started last wins, and a log-out always ends"},
    {"id": "tabs", "title": "A log-out reaches the other tabs"},
    {"id": "account_requests", "title": "A request belongs to its account"},
    {"id": "deletion", "title": "A deletion belongs to the account that confirmed it"},
    {"id": "change_notice", "title": "The session layer knows no screen, and a conversation being made is cancelled"},
    {"id": "trial_and_docs", "title": "Two real tabs of the built app, and the documentation"}
  ]
}
```

## Phase Breakdown

### Phase 1: Session storage

**Dependencies**: None

#### Objective

One place that reads, saves and clears the stored session, safely across steps, late writes and tabs.

#### Files to Create / Modify

- `lib/auth/store.ts`: `loadSession` removes nothing, except on the upgrade (10); the record's check; web failures told apart from "nothing stored"; an optional guard that `saveSession` and `clearSession` ask in the same turn as they write.
- `lib/auth/session-storage.ts` (new): `createSessionStorage({ held })`, giving `inOrder` and the guarded writes 1 to 7.
- `lib/auth/session-storage.test.ts` (new), `lib/auth/store.test.ts`, `lib/auth/store.native.test.ts`.
- `tests/fixtures/fake-locks.ts` (new): one lock manager for tests, shared by this phase and Phase 3 (jsdom has none). `tests/fixtures/old-store.ts` (new): the `loadSession` and `saveSession` of before this change.
- `lib/auth/context.tsx`, `lib/auth/useGuestSession.ts`: use it, with today's behaviour otherwise. The launch reads the session and the guest in one step.
- `tests/session-writes.test.ts` (new): the source scan, with a planted bad line and a near miss.

#### Deliverables

- [ ] `inOrder(step)`: waits its turn, then for the lock (`navigator.locks`, one name, exclusive), then runs the step. At 15 seconds from its turn the caller is rejected with `StorageUnavailableError` and the queue goes on. A step that does not get the lock within 5 seconds goes on without it, by the no-lock path. Steps that only read share the lock. A lock once given cannot be taken back, so nothing slow, and no request, runs inside a step.
- [ ] The step is told whether it is still wanted, and asks before each write **and before it applies anything**. A step given up on never changes the screen and does not undo by itself: putting right does. `useGuestSession`'s two credential writes ask too.
- [ ] The record's check, `mayAdopt` with the tokens remembered in memory, and putting right, as above.
- [ ] The web's guard and write in one synchronous run.

#### Acceptance Criteria

- [ ] The queue never waits more than 15 seconds for one step.
- [ ] A record written by the new code loads in the `loadSession` of before this change (run from a copy kept as a test fixture), and one written by the old code loads in the new.
- [ ] A read removes nothing, the table of the record's check holds, and an old record without a check still loads.
- [ ] `context.test.tsx` passes, with the one edit named under "Existing tests".

#### Test Plan

`session-storage.test.ts` over the real `store.ts`: on the web side with a real `localStorage`, on the phone side with a `SecureStore` double whose calls are held open. Each row 1 to 10 with its own session, with another and with none stored; a save, a clear and a read that never settle; a write that completes, and one that fails, after it was given up on, with somebody signed in since and with nobody; the lock absent; the lock held elsewhere. A sign-in's save (1) and a refresh's (4), each stopped after each single entry and followed by a cold start, over a record with a check and over one without: after a refresh, still the same account. A save given up on that completes whole before putting right runs, with a read and a guest's step queued between: neither signs in as it. Putting right that is itself late. A late credentials write. `localStorage` whose read throws, and whose delete throws. `sha256Hex` unavailable, at the save, at the read, and at both. One entry's write failing while another is still on its way and a newer session is saved meanwhile.

### Phase 2: The attempt started last wins

**Dependencies**: Phase 1

#### Objective

No late answer replaces a newer session, and a log-out always ends the session it was started for.

#### Files to Create / Modify

- `lib/auth/context.tsx`: `login`, `register` and `submitProviderToken` take their number and pass a check to `startSession`; the undo for every way of signing in; the revoke; the 60-second limit; `refresh`; one local sign-out used by `logout`, an ended session and a deletion.
- `lib/auth/api.ts` (still without any import from the app, since `apps/auth`'s contract suite runs it): an optional `AbortSignal` on `signInWithProvider` and `mintJwt`; `keepalive` on `signOut`.
- `components/AuthSheet.tsx`: `submit` closes the card only if it is still the card it began in; `submitFailureCopy` shows the storage error as itself (today a provider's shows "Couldn't reach Ansari").
- `lib/auth/last-started.test.tsx` (new), `lib/auth/api.test.ts`, `components/AuthSheet.test.tsx`.

#### Deliverables

- [ ] The check is asked after the sign-in answer, inside the step before the save, and after the save.
- [ ] A person's session that is known and not applied is revoked, once, not awaited, its failure ignored. A guest's is not.
- [ ] The provider limit covers the post, `/token` and the save. At the limit the promise rejects and the attempt can no longer pass its check, whatever completes later. It lives in the session layer, so the web and phones share it and the sheet needs no timer.
- [ ] `logout` signs out at the tap, in one turn: the session held is dropped, so no request, refresh, agreement or deletion can be made with it any more. The request to the sign-in service is sent and not waited for. The promise resolves when the clearing step has ended, and always resolves.
- [ ] A log-out always ends the session it was started for: the notice and the guarded clear (5) go out every time. Only the **screen** depends on who is held.
- [ ] `leaving`, which told the guest that a log-out was in the air, goes: there is no such time any more. A guest is not revived for a session that was logged out (Phase 3).
- [ ] Signing out locally and starting a guest's revival stay in one turn, so no frame shows a guest's thread as signed out (a case of #484).
- [ ] A beaten attempt resolves, also when it then fails on the network. An attempt that is still the latest rejects with its own error.
- [ ] A refreshed JWT is taken into memory only while the same session is held, on screen and for requests alike, then saved by row 4. A save that fails changes neither. Two sessions never share one refresh in flight.
- [ ] A revived guest uses a stored session only of the same account.

#### Acceptance Criteria

- [ ] The matrix below, with the screen and storage compared after each case.
- [ ] #484's and #532's cases pass unedited.

#### Test Plan

`last-started.test.tsx`: the real provider over the real `store.ts`; only the network is stood in.

- {email, sign-up, Google, Apple} earlier, against {email, sign-up, Google, Apple, log-out} later, with the earlier one held at its answer, at `/token` and at its save.
- A log-out between two sign-ins; a log-out, then a sign-in that fails; a later attempt that fails after beating one.
- A stored guest being signed back in, against each of the five.
- Two attempts for one account, answering in both orders: only the loser's token is revoked.
- A session known and not applied is revoked: `/token` failed, the save failed, the 60 seconds passed.
- A sign-out request that never settles: signed out at the tap, also behind a stuck step, and the request is not aborted. A question submitted two seconds later does not go as the account that left, nor does a request that met a 401. A clear that fails: a question and a guest after it do not bring the session back.
- A log-out of X with a sign-in Y landing before the clearing step runs: X is cleared or left out, Y stays on screen and stored.
- A provider post, `/token` and a save that never settle, then answer. A lone sign-in whose save completes after its limit is not applied.
- What each promise does: a beaten attempt resolves, on a late answer and on a late network failure.

`AuthSheet.test.tsx`: a late email success from a closed card leaves the open one; a provider's storage failure shows the storage text.

### Phase 3: A log-out reaches the other tabs

**Dependencies**: Phase 2

#### Objective

Two tabs do not disturb each other's sessions, and a session logged out in one is not left on screen in the other.

#### Files to Create / Modify

- `lib/auth/session-notice.ts` (new): writes and hears the notice. On the web only; on a phone both do nothing.
- `lib/auth/context.tsx`: leaves the notice at the local sign-out; hears it.
- `lib/auth/tabs.test.tsx` (new), `lib/auth/session-notice.test.ts` (new).

#### Deliverables

- [ ] The notice is one `localStorage` entry holding a short list: for each of the last 20 sessions ended, the SHA-256 of its token (`sha256Hex`, which exists) and whether it was logged out or found dead. A token is never in it. The list is added to inside the clearing step, under the lock, so one log-out does not hide another from a tab that was in the background.
- [ ] A tab takes it from the `storage` event's own value, and reads the entry on coming back to the front. It hashes the token it holds, and signs out locally only if that is in the list and it still holds that token.
- [ ] The listener is installed before the startup read, and `mayAdopt` asks the list before every adoption. A tab opened after a log-out, with that session still stored, does not sign in as it.
- [ ] In the list, "logged out" beats "found dead" for the same session, in either order of arrival.
- [ ] A guest is not revived for a session that any entry says was logged out. This is asked when the revival starts and again inside its step, before the save.
- [ ] It takes no number, leaves no notice of its own, sends no request, and never takes a session on. A guest found dead is then revived as when this tab finds it dead; a guest logged out is not.
- [ ] No Web Crypto (a plain-http page): no notice, and the other tab finds out at its next refresh.

#### Acceptance Criteria

- [ ] The spec's two-tab criteria, with the lock. Without it, the same cases pass in the order the test gives; what may fall between a look and a write in theory is not claimed.

#### Test Plan

`tabs.test.tsx`: two copies of the app's modules over one real `localStorage`, one lock and delivered `storage` events; the network is stood in.

- A holds X, B holds Y: a log-out, a refresh, a session found dead and a deletion in A leave what B holds and what is stored.
- Both hold X: a log-out in A signs B out, also when a third session is stored by then, and when B was in the background, also with another session logged out after it.
- A logs out of X and Y lands in A before the clearing: B, holding X, is signed out, and Y stays stored.
- Both hold guest X; B meets the 401 first and starts reviving, then A logs out: B's revival is dropped.
- A third tab opens after the log-out with X still stored (its clearing failed): it opens signed out, also for a question and for a guest.
- A signs in as Y while B holds X: B keeps X, and its refresh does not write over Y.
- B has a sign-in in flight when the notice arrives: that sign-in still lands.
- The read and the write of one tab do not interleave with the other's. With the lock taken away the same test shows them interleaving, which proves the test.

### Phase 4: A request belongs to its account

**Dependencies**: Phase 2

#### Objective

Nothing meant for one account is sent as another.

#### Files to Create / Modify

- `lib/auth/jwt-sub.ts`: `sameHolder(one, other)`: the identical token, or the same readable account.
- `lib/api/http.ts`, `lib/api/streaming.ts`: an optional `holder`; the token sent by value.
- `vendor/api-client-react/custom-fetch.ts`: an optional `token` for a request to the API's own address. Given, also as null, it takes the place of the automatic one.
- `lib/askGate.ts`: keeps, with its verdict, the holder it approved.
- `lib/api/terms.ts`, `hooks/useTermsStep.ts`, `components/TermsStep.tsx`: the holder for the status and the agreement, on the account's card and on the visitor's.
- `lib/api/hooks.ts`, `app/index.tsx`, `app/chat/[id].tsx`: the holder for a new conversation and for a question.
- Tests: `lib/api/http.test.ts` (new), `lib/api/streaming.test.ts`, `lib/api/terms.test.ts`, `components/TermsStep.test.tsx`, `components/SignedOut.test.tsx` (it mounts home and the thread).

#### Deliverables

- [ ] `apiFetch` reads the token once and passes it to `customFetch` by value. It goes only to the API's own base address, by `customFetch`'s own rule. With nobody signed in, null is passed, and no token is picked up later. With a `holder` that is not who is held, or with nobody signed in, it throws before sending.
- [ ] **Where the holder is taken: at the person's action,** never where the request is built. For a question it is who the gate approved, at the moment of its verdict. It is carried by value through the new conversation, the navigation (the gate's `openedFor` mark) and the first message; a follow-up carries its own approval. For an agreement it is the account whose card was pressed; for a visitor's card, the guest just made.
- [ ] The retry after a 401, in `apiFetch` **and in `streamChat`**, makes both checks: against the refreshed token and against the one held then. It carries the refreshed token it has checked. After a log-out nobody is held, so there is no retry.
- [ ] The holder is never put in a query key or in a mutation's variables as a token: a small object that can only compare is passed instead.

#### Acceptance Criteria

- [ ] The spec's criterion on requests, for the agreement, a new conversation and a question.

#### Test Plan

- `http.test.ts`: held B, meant for A: not sent. Two different unreadable tokens: not sent. The identical unreadable token: sent. Nobody signed in: not sent. The token changing after the call: the first is carried. A retry carries the token it checked, also when a newer JWT of the same account is held by then.
- Through the real `customFetch`: an absolute address elsewhere gets no bearer; a request made with nobody signed in carries none, even if someone signs in before it is sent.
- The same for the question stream and the agreement.
- The account changing between the gate's verdict and the send, between the conversation and the navigation, and before the first message: nothing is sent.
- `SignedOut.test.tsx`: a new conversation not sent gives the question back to the composer; a follow-up not sent is offered again in the thread.

### Phase 5: A deletion belongs to the account that confirmed it

**Dependencies**: Phases 2 and 4

#### Objective

Confirming for one account never deletes, or disconnects from Apple, another.

#### Files to Create / Modify

- `lib/auth/delete-account.ts`, `lib/auth/context.tsx`, `app/delete-account.tsx`.
- Tests: `components/DeleteAccountScreen.apple.test.tsx`, `lib/auth/delete-with-apple.sequence.test.tsx`, `lib/auth/context.test.tsx`.

#### Deliverables

- [ ] `deleteAccount`, `freshAccountToken` and `checkSession` take an optional session token: the one confirmed at the tap, which the page always passes. Without it they mean the session held at the call, as today.
- [ ] If another session is held when one is called, it ends as "session ended" and sends nothing. If the change comes while the JWT is being minted, it ends as "nothing was sent", as today. `checkSession` then does nothing.
- [ ] Two deletions share one request only for the same session.
- [ ] The page goes back to its first step when the account changes under an open confirmation. What a run started for one account ends in, Apple's disconnection included, is dropped once another account is held: it changes neither that account's step, nor its busy state, nor whether Apple is asked for it.
- [ ] The deletion carries the JWT just minted, by value.

#### Acceptance Criteria

- [ ] The spec's criterion on deletion.

#### Test Plan

The account changing at each wait: the Apple read, Apple's sheet, the mint, the revoke, before a retry. In each, nothing is disconnected or deleted for the new account. A's revoke answering after B has signed in: B is on the first step, and B's own deletion still disconnects Apple.

### Phase 6: The session layer knows no screen

**Dependencies**: Phases 2 and 4

#### Objective

The gate and home listen for a change of who is signed in; a conversation given up on is cancelled.

#### Files to Create / Modify

- `lib/api/auth-bridge.ts`, `lib/askGate.ts`, `lib/auth/context.tsx`, `lib/api/hooks.ts`, `app/index.tsx`.
- Tests: `lib/askGate.test.ts`, `components/SignedOut.test.tsx`, `tests/session-layer-imports.test.ts` (new).

#### Deliverables

- [ ] `onSignedInChange(listener)` in `auth-bridge`: `leaving` at a log-out, `changed` when the session held becomes another or none. A refresh is neither.
- [ ] The gate subscribes in place of the import from `context.tsx`.
- [ ] Home keeps `stillAsked` and its takeover listener (#530) as the one mechanism. It gains an `AbortController` for the conversation being made; the takeover listener aborts it, and so does a change of who is signed in. `stillAsked` also asks whether it was aborted, because the same account may be signed in again by then.

#### Acceptance Criteria

- [ ] The spec's criteria on cancelling and on imports.

#### Test Plan

- `SignedOut.test.tsx`: the conversation's request is aborted on a log-out, on a change of account and on a takeover, and the question is back in the composer with no failure notice.
- `askGate.test.ts`: `leaving` drops the waiting question; `changed` alone does not.
- `session-layer-imports.test.ts`: nothing under `lib/auth/` reaches the gate, directly or through another file.

### Phase 7: Two real tabs, and the documentation

**Dependencies**: Phases 1 to 6

#### Objective

The change seen working outside the test harness, and written down.

#### Files to Create / Modify

- `codev/resources/arch.md`, `codev/resources/lessons-learned.md`, and the hot files only if a fact there changes.
- `codev/state/aspir-535_thread.md`: what was run and seen.

#### Deliverables

- [ ] The web export (`pnpm build:web`), served on localhost, against `apps/auth` running locally from this branch with a database made for the trial. No double of the app, its storage, the lock or the sign-in service.
- [ ] In **Chrome**, two tabs: every case of the list below. In **Safari**, the log-out and the two-accounts cases.
- [ ] The documentation.

#### Acceptance Criteria

- [ ] Each case recorded with what was seen. What was not run is named.

#### Test Plan

1. Both tabs on one account: log out in one; the other signs out without being touched.
2. Two accounts in two tabs: log out, refresh and end a session in one; the other keeps its account, also after a reload where it is the one stored.
3. An email log-in with a slow answer, the sheet closed, a second log-in: the second stays after a reload.
4. The sign-in service stopped: a log-out signs out at the tap.
5. The sign-in service answering late, through a local proxy that holds the answer: signed out at the tap, the tab then closed, and the sign-out is seen to complete and the session to be gone (`keepalive`, with its CORS preflight).
6. Google and Apple need real ids and https, so they are tried on staging after the merge, with the list in the issue.

No emulator or device is used. If a check on a phone is wanted before the merge, I ask the architect first.

#### Checklist for the pull request

- [ ] An absent token (a session without a JWT) is the holder of nothing, and equals nothing, itself included.
- [ ] The record's `check` (are the parts one record?) and the notice's hash (which session has ended?) are kept apart in code and comments: another entry, another length, another purpose.
- [ ] Where no digest can be had, the lost tokens kept in memory are bounded at 20, never logged, and gone at a reload.
- [ ] The 60-second signal reaches the `/token` call of its own attempt, and never `refresh()`, whose mint is shared.
- [ ] Only a log-out takes a number: an ended session and a deletion take none, although all three share the local sign-out.
- [ ] A revival after a notice goes through `reviveGuest` and its once-a-minute guard.
- [ ] No request inside a step: said in `session-storage.ts`, and held by a test.
- [ ] Every promise not awaited has a `catch`: the revoke, the sign-out at the tap, `clearGoogleAccount`.
- [ ] A deletion checks the confirmed session immediately before it calls `refresh`, and after.
- [ ] The source scan covers the guest's credentials too.
- [ ] Tests of a restart between a give-up and its putting right, and of a sign-in beaten by a log-out in the same card.
- [ ] The rewritten log-out test is named as a deliberate change of behaviour.
- [ ] Tests assert exact session tokens and account ids at each point where they hold a call, and after a cold restart, not only that screen and storage agree. Two attempts for one account have different session tokens and the same account id, and the test reads the bearer of the sign-out request.
- [ ] The control of each test names the guard that was removed, in the thread.
- [ ] The body says what is owed before testers get a phone build: on a real phone or emulator, the app killed during a sign-in's save and during a refresh's save, then opened again.
- [ ] The body lists the `apiFetch` calls that carry no holder, and why each is safe.

## Criteria and their tests

| Spec criterion | Test |
|---|---|
| Each earlier against each later; a log-out between; the resumed guest; a log-out then a failed sign-in | `last-started.test.tsx` |
| Storage that never settles, late writes, mixed records, a read removes nothing | `session-storage.test.ts`, `store.test.ts` |
| Log-out at the tap, not aborted; a failed clear; the 60 seconds; the revoke | `last-started.test.tsx` |
| Two tabs; the notice; a revived guest and another's session | `tabs.test.tsx`, `session-notice.test.ts` |
| A late success from a closed card | `AuthSheet.test.tsx` |
| Requests, cancelling | `http.test.ts`, `streaming.test.ts`, `terms.test.ts`, `SignedOut.test.tsx` |
| No import of the gate | `session-layer-imports.test.ts` |
| A deletion and its account | `DeleteAccountScreen.apple.test.tsx`, `delete-with-apple.sequence.test.tsx` |
| Built app in two tabs | Phase 7 |

**Controls.** Each test of a fault is run against the code before this change and must fail there; the result goes in the thread by test name. Where the old code has no such interface (a new function), the control is the guard taken out of the new code. Cases that already held are marked in the test file.

**Existing tests.** #484's guest cases and #532's sheet cases are not edited. Three older cases in `context.test.tsx` change, because they contradict the spec:

- "concurrent 401s share ONE /token call" (#309) expects a save with nothing stored; its session is put in the test's storage instead.
- "a refresh in that time does not keep the account signed in" (a slow log-out of a real account) expects the account to be held during the wait, which is what now must not be. It becomes: a check in that time makes no request.
- "an expired stored JWT" (#306) calls the deletion request without the token, which it now has to be given.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| `context.tsx` changes in several phases | High | Hard to review | Each phase is one commit; the queue leaves the file first |
| A browser refuses `keepalive` with a preflight | Low | The sign-out is not sent | Tried in Chrome and Safari in Phase 7; without it the request is an ordinary one |
| The record's check is taken for a secret or a protection | Low | Misuse | Its comment says what it is: a check that parts belong together |
| Another change touches the same files | Low | A conflict | `develop` is taken in before the pull request; the architect is told of any shared file |

## Documentation Updates

`arch.md`: the session layer (counter, queue, table of writes, notice, limits), and the parts of the agreement step and Google and Apple that describe today's behaviour. `lessons-learned.md`: what this work taught.
