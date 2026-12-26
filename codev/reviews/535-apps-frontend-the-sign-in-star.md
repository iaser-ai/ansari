# Review: the sign-in started last wins

Fixes #535. Spec: `codev/specs/535-apps-frontend-the-sign-in-star.md`. Plan: `codev/plans/535-apps-frontend-the-sign-in-star.md`.

## Summary

Inside one tab, whichever way of signing in a person started last is the one they end up with, and what the app shows and what the device has stored are the same session. Between tabs neither is so, by design: storage keeps the session saved last, and a tab that holds another one goes on with it until it is reloaded. The change is in `apps/frontend` only; nothing `apps/auth` or `apps/api` accepts has changed.

- **A late answer to an earlier sign-in is not used.** Its session is ended at `apps/auth` instead. This holds for email, sign-up, Google and Apple, with a log-out between them too.
- **A log-out signs out at the tap.** It waits for neither the server nor the storage, and the request outlives a closed tab.
- **Posting a provider's token has 60 seconds**, the save included. What comes later is ended, not used.
- **Storage that never answers** is given up after 15 seconds a step. It begins no write after that, but for the notice to other tabs that a session ended. A write that a phone had begun may still land late and is not repaired; a restart then opens signed out or, rarely, as a session that was ended at `apps/auth` ("What is not covered").
- **Two tabs of one browser:** a log-out, a refresh or an ended session in one changes the other only if it holds the same session. Then the other signs out too.
- **A request belongs to the account it was made for.** A question, a new conversation, an agreement or a deletion is not sent once somebody else is signed in. A conversation still being made is cancelled.
- **The session layer no longer knows the question gate.** The gate listens to it.

## Spec compliance

| Criterion | Held by |
|---|---|
| Each earlier way of signing in against each later one; a log-out between; a guest being signed back in; a log-out, then a sign-in that fails | `lib/auth/last-started.test.tsx` |
| Storage that never settles, late writes, mixed or partial records, an interrupted refresh save | `lib/auth/session-storage.test.ts`, `store.test.ts` |
| Log-out at the tap, never aborted; a failed clear; the 60 seconds; ending a beaten session | `lib/auth/last-started.test.tsx` |
| Two tabs; the list of ended sessions; a revived guest | `lib/auth/tabs.test.tsx`, `session-notice.test.ts` |
| A late success from a closed card | `components/AuthSheet.test.tsx` |
| Nothing sent with another account's token; a conversation cancelled | `lib/api/http.test.ts`, `streaming.test.ts`, `terms.test.ts`, `components/SignedOut.test.tsx` |
| A deletion and its account | `components/DeleteAccountScreen.account.test.tsx` |
| No import of the gate; one writer of the stored session, which makes no request | `tests/session-layer-imports.test.ts`, `tests/session-writes.test.ts` |
| The built app in two real tabs | Chrome and Safari, below |

## Deliberate changes of behaviour

- A log-out used to keep the account on screen while the server answered. It now signs out first. The older test that expected the wait says the new thing.
- On a phone that has no digest, because `expo-crypto` does not load, a stored session is not loaded: nothing says whether its parts belong together, so the person signs in again after a restart. A browser writes its record in one turn and loads it.
- On a phone, a sign-in over another session ends that one at `apps/auth`. It used to stay alive there until it expired.
- A stored session with no name entry now reads as no session. Every version has written that entry, so only a damaged record has none.
- A deletion or a log-out in one tab signs out the other tabs that hold that session.

## Deviations from the plan

- A lost session is remembered by its token at once and by its hash as soon as that is worked out; the plan had the hash worked out before the save. In memory only, 20 at most.
- With nothing to compare, no hash is worked out, because hashing at every launch upset tests on a simulated clock.
- The deletion page is split: the page keeps how a deletion ended, and the steps are a part of it keyed by the session, so another account starts at the first step.
- The deletion's tests are in a new file; the three the plan names pass unedited.

- **The repair of a late write was taken out** on 2026-12-26, by decision of the owner's side: too much code for a phone whose storage stalls for over 15 seconds. It took back one step of the queue that rewrote storage up to three times, the same for the guest's credentials, and what told them apart. The spec and the plan say so. The tests that went with it, and the criterion each held:

| Test taken out | What it held |
|---|---|
| nobody adopts it between its completion and the putting right | a lost session is not taken up; held now by "one whose tokens land after that is not used in this run" |
| a save that completes / fails late does not undo a sign-in saved since; one entry failing at once does not end the wait for the other; a clear that completes late does not take a sign-in saved since | a late write does not change who a restart signs in as: now it may open signed out |
| a renewed JWT saved late: a restart signs in as who is held; a session put back late | the same |
| a log-out while the session is being put right (two moments) | no repair, so nothing to stop; the case of a renewed JWT stays |
| the old version's tokens, with its clear late | the same as a late clear; the late read stays |
| a step given up between its save and its undo is put right; putting right that is late too | the repair itself |
| a guest's credentials saved late do not replace the ones saved since | now a limit, named below |

## Existing tests that changed

- No guest case of #484 and no sheet case of #532 was edited; cases were added.
- In `context.test.tsx`: "concurrent 401s share ONE /token call" has its session in storage; the slow log-out is the change of behaviour above. The plan expected a third, "an expired stored JWT", to change; it did not have to.
- `social-sequence.test.tsx`: the save is now called with a second argument, which one assertion had to allow.
- Set-up only: `context.test.tsx`, `useTermsStep.test.tsx` and `delete-with-apple.sequence.test.tsx` clear `localStorage` before each case, and the double in `streaming.test.ts` has `accessTokenNow` in place of the getter it no longer uses. In `terms.test.ts` and `askGate.test.ts` only an import line changed beside the added cases.
- Every frontend test now gets a SHA-256 that answers at once (`tests/setup/digest.ts`).

## The security checklist

- **An absent token is the holder of nothing** and equals nothing, itself included (`lib/auth/jwt-sub.ts`).
- **The record's check and the list's hash are kept apart**: another place, another length, another purpose, said in both files.
- **Without a digest**, the lost tokens kept in memory are at most 20, never logged, and gone at a reload.
- **The 60-second signal** reaches the `/token` call of its own attempt and never the shared refresh.
- **Only a log-out takes a number**; an ended session and a deletion take none.
- **A revival after a notice** goes through `reviveGuest` and its once-a-minute guard.
- **No request inside a step**: said in `session-storage.ts`, held by `tests/session-writes.test.ts`, which covers the guest's credentials too.
- **Every promise not awaited has a `catch`**: ending a session at the server, the sign-out at the tap, `clearGoogleAccount`.
- **A deletion checks the confirmed session** just before it asks for a JWT and after.
- **Tests** of a restart after a step was given up, and of a sign-in beaten by a log-out, are there: the race in `last-started.test.tsx`, and what the card does with it in `AuthSheet.test.tsx`. They compare exact tokens and account ids where they hold a call and after a restart, and read the bearer of the sign-out.
- **Each guard was taken out in turn**; the thread names each and the test that then fails, and the few that survive with the reason they are kept.

### `apiFetch` calls that name no holder

| Call | Why an account that changes on the way does not matter |
|---|---|
| The list of conversations | A read with the first account's token. The cache is emptied when who is signed in changes, which drops the answer still on its way |
| One conversation and its documents | The same, and the server gives a conversation only to its owner |
| Deleting a conversation | It names one conversation, which the server deletes only for its owner. Its answer only has the list read again, as whoever is held then |
| Creating a share link | It names one conversation, and the server refuses all but its owner. The link is a public copy that the first account asked for; it is shown only in the sheet it was asked from, if that is still open |
| Reading whether the terms are agreed to, only while a session has lost its JWT | The account cannot be named until that read has a JWT minted. It records nothing, and is cancelled with its card, which belongs to one session. The agreement itself names its account |
| The health check | About no account |

All of them carry the token read when they began, and a retry goes only to the same account. `SignedOut.test.tsx` holds the first two at their answer while another account signs in.

### When a person signs in over another session in the same tab

- **In a browser** the replaced session is **not ended** at `apps/auth`: it is left to expire, 30 days at most. Another tab may be using it, and signing in here says nothing about that tab.
- **On a phone**, which has no other tab, it **is ended**, the one held and the one found stored, each with its own token, after the storage step and without waiting for it. A guest's is ended as a log-out ends it, and the guest's credentials stay on the device. Late writes can then not bring it back for long ("What is not covered").
- This tab forgets the replaced one and does not take it up again.
- Another tab that holds it goes on as that account, its refreshes included, **until it is reloaded**; then it opens as the one stored. That is the intended rule: no tab changes account because of what another tab did.

## What is not covered

- **On a phone, a write that lands after its step was given up** (15 seconds) is not repaired. What a restart then opens with, each held by a test in `session-storage.test.ts`:
  - **Somebody whose own sign-in worked can be signed out by it.** When a write of the account before lands over theirs, they stay signed in while the app runs, and find themselves signed out once it was closed and opened again. A refresh in between does not mend it. It takes a phone whose storage stalled for over 15 seconds and then answered, with a sign-in in between; it has not been seen on a device. Their session is left alive at `apps/auth` with no device holding it, until it expires, 30 days at most. A log-out before the app is closed still ends it.
  - *A renewed JWT of one account, after another signed in:* signed out, as above. If only the JWT lands, the account that signed in stays and has a new one minted.
  - *A renewed JWT, after its account or the next one was logged out:* signed out.
  - *Two late writes of the account before, one of its tokens and one of its name entry:* that account, though another signed in since. It takes two stalls of over 15 seconds in one run of the app, on different entries, both landing after the sign-in. Its session was ended at `apps/auth` by that sign-in, so it is refused at its next refresh, 15 minutes at most, and at once when its JWT does not match. The request that ends it can fail to arrive; it then lasts until it expires. A guest that is refused so is signed back in from the device's credentials.
  - *Half a save or a clear, after somebody signed in:* signed out.
  - *The tokens of a sign-in that was given up, with nothing saved since:* that sign-in, though the person was told it failed. Its session is ended at `apps/auth`, so it lasts until the next refresh, 15 minutes at most; if that request never arrived, until the session expires. A guest's is not ended there: it is the device's own guest.
- **The guest's credentials saved or deleted late, on a phone,** can replace the ones stored since. The device then uses the other guest, or makes a new one, and the earlier guest's conversations are out of its reach.
- **A session held without a JWT while `/token` cannot be reached:** a question ends as failed though somebody is signed in. It could not have been sent anyway.
- **"Log in" tapped while the first read of storage is still slow:** the stored account is shown until the sign-in lands, which then wins.
- **Two tabs of a first-time visitor that make a guest at the same moment:** one guest may be in use while the other's credentials are stored. It was so before this work: issue 567.

## What a log-out does not reach

- A JWT already minted works until it expires, at most 15 minutes.
- If the request never arrives, that session stays alive at `apps/auth` until it expires. On a phone whose storage also could not be cleared, a restart signs the person in again.
- On a phone whose storage could not be cleared, a restart brings the stored JWT back even when `apps/auth` did end the session. It works for up to 15 minutes, and the next refresh signs the person out.
- Other tabs hear of a log-out when its step has its turn at the storage, and not at the tap: at once as a rule, up to 5 seconds later if another tab holds the lock, and longer behind a slow step of the same tab.
- After a log-out in one tab, a question asked there uses the account another tab has stored since, as #484 decided.
- On a plain-http page there is no digest, so no notice: another tab finds out at its next refresh.

A guest account made on the server and then dropped, because a person signed in meanwhile, keeps its credentials on the device, which uses that guest the next time it needs one.

## Tried

**Chrome 159, two real tabs**, the web export against `apps/auth` run from this branch, with a stand-in for `apps/api` only: every case passed, and again on a build of `78aa424f`, after the review's corrections. The same script on the code before this work fails 14 checks.

1. One account in two tabs, logged out in one: the other signs out untouched, also after a reload.
2. Two accounts in two tabs: a refresh, a log-out and an ended session in one leave the other as it was, also after a reload.
3. A log-in held at its answer, the sheet closed, a second log-in: the second stays, and the first one's session is ended.
4. The sign-in service stopped: signed out about 40 ms after the tap.
5. The sign-out held, the tab closed, then let go: it completes. The same with its preflight held.

**Safari 27.3.1, two real tabs**, driven by a script, with the build and the services of the Chrome run: every case passed.

1. One account in two tabs, logged out in one: the other signs out untouched, also after a reload.
2. Two accounts in two tabs: a refresh, a log-out and an ended session in the first leave the second as it was, also after a reload.
3. The sign-out held, the tab closed, then let go: it completes. The same with its preflight held.

The script's first attempt failed at the log-in, before any of these: it typed while the sheet was still opening. Only the script was changed.

### Owed

- **On staging, after the merge:** email log-in, log-out, a returning guest, Google and Apple, and two tabs.
- **Before testers get a phone build**, on a real phone or an emulator: the app killed during a sign-in's save and during a refresh's save, then opened again. Phones are covered by tests only.

## Architecture Updates

- **Cold:** `arch.md`, "Frontend chat display": a new paragraph on the session in the app; the paragraphs on the agreement step, Google and Apple, and deletion brought up to date.
- **Hot:** only the map line in `arch-critical.md` that leads there.

## Lessons Learned

### What Went Well

- Each race test compares exact session tokens, after the race and after a simulated restart. On the code before this work 81 of the first 99 cases failed.
- Taking each guard out in turn found several that no test missed, and one test that never reached the race it was named after.
- The browser trial was run on the old build too, which showed that the script can fail.

### Challenges Encountered

- A digest is worked out on another thread, so older tests on a simulated clock failed now and then. Every frontend test now gets one that answers at once.
- Node's own `navigator.locks` outlives a simulated restart, so tests put their own in its place.

### What Would Be Done Differently

- Ask for Safari's remote automation at the start, not at the last phase.
- Question the size of the storage part earlier. Each review round made a rare failure a little rarer, and none asked whether it was worth its code; the owner's side did.
- Not edit the tree while a check reads it: one long check failed on half of the next phase.

### Methodology Improvements

None.

## Lessons Learned Updates

- **Cold:** `lessons-learned.md`, a new section for #535 with eight lessons: exact tokens in race tests, taking guards out one by one, digests under a simulated clock, Node's own `navigator.locks`, `vi.mock` across `resetModules`, running the trial on the old build, not editing a tree a check is reading, and weighing a failure before handling it.
- **Hot:** only the map line in `lessons-critical.md` that leads there.

## Flaky Tests

None left. One rail case of `SignedOut.test.tsx` failed once during this work; the cause was this change (a digest on another thread under a simulated clock) and is fixed.

## Consultation Feedback

### Specify Phase (Round 1)

Gemini, Codex and Claude each asked for changes. All are in the spec.

- **Gemini:** a log-out beaten by a sign-in that then fails; tokens that cannot be read; a session known but not applied; a failed clear and the guest; reads at launch → **Addressed**, each with a rule. A deletion taking a number → **Rebutted**: the issue fixes that list, and a deletion is held to its own session.
- **Codex:** partial writes, which deadline decides, a deletion bound to its account, order across tabs → **Addressed**.
- **Claude:** the sign-out must not be aborted; undoing after the limit; a repair that repeats itself; a read that fails before a write → **Addressed**. A shorter limit at launch → **Rebutted**: before this it was endless, and a second number would need its own reason.

### Plan Phase (Round 1)

Gemini, Codex and Claude each asked for changes.

- **Gemini:** the text for a provider sign-in whose save fails; applying after a step was given up → **Addressed**. A third deletion test → **Addressed**: it stays unedited.
- **Codex:** records saved by an older version; answering only when all writes have settled; one ended session hiding another → **Addressed**. The Safari trial could be optional → kept in the plan, because the lock and `keepalive` are the browser's own.
- **Claude:** tokens with no name entry, the test doubles, a refresh whose save fails → **Addressed**. A phase that was too large → **Addressed**, split into three.

### Implement Phases

No consultation: this protocol runs none per plan phase.

### Review Phase

The project's own round and the architect's review of the same commit, taken together.

- **Codex (changes requested):**
  - A renewed JWT saved after its limit could leave the previous account stored under a newer one → **Addressed**, by the two rules below.
  - The removal of the old version's tokens could take a newer sign-in with it → **Addressed**: it is made as any other write.
  - A deletion that ends after its tab has moved on did not tell the other tabs → **Addressed**.
- **Gemini (approved):** the same point about the deletion → **Addressed**. Google's account is forgotten though somebody else has signed in → **Rebutted**: only the next account chooser changes. A clear is tried once more without looking when the read fails → **Addressed** later: only on a phone, which has no other tab. In a browser the record is left, since it may be another tab's.
- **Claude (approved):** the limit of a step ran on until the lock was handed back → **Addressed**: it ends with the step. What the scan for requests does not see, setting state while rendering, a long README line → **Addressed** in the comments and the README.
- **The architect:** the first two of Codex's points; a deletion's ending shown after somebody else had come and gone → **Addressed**; the question stream looks at who is held in the turn it is asked in, as the other requests do → **Addressed**.

- **A second reading, after those corrections,** found that a late write could still come back after a log-out, and that a step that was given up still began its second round of writes → **Addressed** by two rules. A step that was given up begins no write. And a session that a sign-in in this tab replaced is remembered here as one never to take up again. The other way was to have the repair overwrite whatever a late write had saved; it was dropped, because it could clear a session another tab had stored. The memory is this tab's alone, so a tab that still holds the session is not touched, and there is no case in which this one must take it up again.
- **Small points** → **Addressed**: a request not sent for somebody else is an error of its own name; a question refused that way is offered again in the thread, and a test holds that no toast says it failed; the test fixtures check themselves; comments on the listeners and on `logout`.
- **The security review** → **Addressed**: a record that cannot be checked is refused on a phone; the headline says what holds inside one tab and what between tabs; the JWT that a restart brings back is named; one test is named for what it shows. A log-out in the short wait before a renewed JWT is saved no longer lets that save begin.

- **After the trim** the first of those two rules and the record's check keep one late write from bringing the account before back on a phone. Two can, so a sign-in there now ends the session it takes the place of. In a browser without a digest, a save that finds the storage full half way leaves no session, where it could leave a mixture that loads. The points above that speak of a repair describe what was there then.

Each fault that was corrected has a test that failed before it.

## Follow-up Items

- Two tabs that each make a guest at the same moment (see "What is not covered"): issue 567.
- What is listed under "Owed".
