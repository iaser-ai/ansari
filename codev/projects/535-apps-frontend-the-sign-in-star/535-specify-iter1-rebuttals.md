# Spec 535: answers to the first review

The spec was revised while the reviews ran, so some points were already answered. Section numbers are the current ones.

## Gemini
- **A. A log-out beaten by a sign-in that fails:** agreed, 1.8 and a criterion.
- **B. Unreadable tokens:** agreed. A token that cannot be read matches only the identical token; nobody signed in matches nothing; the 401 retry keeps its strict rule (section 6).
- **C. A session known but not applied:** agreed, revoked in every such case (section 8).
- **D. A failed clear and the guest:** agreed, 2.4.
- **E. Launch reads and late rejection:** agreed, section 3. An undo after a failed save now covers every way of signing in (1.3).
- Minor: a deletion takes no number, because the issue fixes the list and it is held to its own session (1.10). No limit for email, said in section 4. The abort on `leaving` is for the plan. Criteria added. The keys of the upgrade path are named (5.5).

## Codex
- **1. Unreadable tokens:** as B.
- **2. Partial writes:** agreed. A mixed record reads as no session (2.5), and the promise after a failed repair is narrowed (section 3).
- **3. Deadlines:** agreed. The first to pass decides, and the log-out's change on screen does not wait for the queue (2.3, section 4).
- **4. Deletion:** agreed, bound to the account that confirmed it through Apple's part (6.5).
- **5. Order across tabs:** agreed. By start inside a tab, by last save across tabs (1.9).
- Log-out precedence, the cleanup table, the narrower pre-change failure and the trial before the merge: all taken.

## Claude
- **1. Aborting the sign-out:** agreed. The app stops waiting and the request goes on.
- **2 and 3. Undo after the limit, and a put-right that loops:** agreed, section 3.
- **4. A read that fails before a write:** a sign-in fails closed, a log-out clears anyway (section 3).
- Smaller points: `changed` is used by home (section 7); 2.2 reworded; keys named; failures named per caller (6.6); 1.10 added; the trial is both before the merge and on staging; the 30 days are stated. The launch limit stays at 15 seconds: today it is endless, and a second number would need its own reason.
- Section 7 stays: the issue asks for it, and home uses the notice.
