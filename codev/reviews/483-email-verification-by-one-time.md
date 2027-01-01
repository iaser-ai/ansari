# Review: Email verification by one-time code, required to sign in

Issue: #483. Spec: `codev/specs/483-email-verification-by-one-time.md`. Plan: `codev/plans/483-email-verification-by-one-time.md`.

## Summary

One switch on `apps/auth`, `EMAIL_VERIFICATION_REQUIRED`, now decides whether an email-and-password account must prove its address with a six-digit mailed code before it can sign in. It was built in nine phases on better-auth's own setting and one-time-code plugin, with a migration that takes the verified mark from accounts that never earned it, an operator script, an answer for the old clients, and a code step in the new app in eight languages. With the switch off, which is production's setting until public launch, every sign-up and sign-in answers as before. The check on real phones with a real mailbox has not been done.

## Spec Compliance

The spec has 33 criteria, one of them added at the review of the pull request: 31 are met, one is met in part, and one is not met. Related ones share a line here.

**The rule**

- [x] No token, cookie or session row for an unverified account, direct or through the layer, whatever headers are sent (Phases 3 and 6). A database trigger records every session insert, so "at no moment" is checked.
- [x] With the rule off, sign-up and sign-in answer as today, and the frozen contract's hashes are unmoved (Phases 3 and 6).
- [x] Every way a session is made is in a list that fails when a new one appears (Phase 3).
- [x] The layer's 403 on log-in and registration; a guest notices nothing (Phase 6).
- [x] No start in production mode without `true` or `false`, nor with `true` and the migration missing (Phases 2 and 5, and on the built service in Phase 9).
- [x] A wrong password gives the same bytes for an unverified, a verified and an unknown address (Phase 3).
- [x] Verifying gives no token and no cookie; turning on `autoSignInAfterVerification` fails a test (Phase 3).
- [x] A taken address still answers 409 (Phase 3).

**Codes and limits**

- [x] A code is sent at a sign-up and at a log-in with the right password, and in no other way; no mail holds a verification link (Phase 3).
- [x] The right code works once; wrong, expired, replaced and reused ones do not, nor the right one after three wrong. A code starting with 0 works (Phase 3).
- [x] At a limit nothing is issued and the live code works; each limit binds and releases; ten `EMAIL_NOT_VERIFIED` answers do not lock the address (Phase 4).
- [x] Tries with no live code count for nothing, and a code mailed later works (changed in the review phase).
- [x] 100 tries on live codes in 30 days, some at the same moment, also after a restart and on a second instance; only a completed reset clears them (Phase 4). The simultaneous case ran on a real Postgres.
- [x] A forged `X-Forwarded-For` or a second IP header changes no count (Phase 4).
- [x] A stored code cannot be matched without the secret; no code in captured logs or Sentry events, of the service or the app (Phases 3 and 7).
- [x] The route inventory and every spelling (Phase 3).

**Accounts, sessions and resets**

- [x] A first verification ends the other sessions before the mark; if that fails there is no mark; a verified account keeps its sessions; only two columns change; a pending reset link survives (Phase 3).
- [x] A reset sets the mark, rule on or off, direct or through the layer, and ends a session made in between (Phases 1 and 6).
- [x] The migration, its counts, its record, its refused second run, and marking guests again (Phase 5). Also rehearsed with `psql` on Postgres 18 (Phase 9).
- [x] D3: the script ends the sessions of unverified password accounts only, and only with the rule on (Phase 5).
- [x] Guests sign up and return with no code; near-misses are not marked (Phases 1, 3 and 7).
- [x] `grant-admin.ts` warns about a guest although it is marked (Phase 1).

**The app**

- [x] Forgot password is there after the first refused code, whatever the refusal says; in fact from the start (Phase 8).

**Open**

- [ ] **Met in part:** the mail carries the spec's text (Phase 3). That its sender, `feedback@askansari.ai`, is not also used by marketing mail has not been checked. It is a release step before the switch goes on in production.
- [ ] **Not met:** sign-up, log-in, resend, expiry and reload on web, an iPhone and an Android phone against a real mailbox. What was run instead: Chromium and WebKit against the real services with a stand-in for the mail provider, and an Android emulator. Not seen anywhere: an iPhone or its simulator, a real phone, a real mailbox, autofill. The steps are in `codev/projects/483-email-verification-by-one-time/phone-check.md`, and the check is with the owner.

### What else has not been run

- A refused start reaching Sentry: the tests use a stand-in for the flush.
- `exchange-outage-probe.ts`, which needs Docker, was given the new variable and its shared helper changed. Both are typechecked, not run.

## Deviations from Plan

- **Phase 1:** `hold.ts` replaces `query` on the test database's client directly, so `helpers/service.ts` got no wrapper option.
- **Phase 3:** `isUnverifiedRefusal` and a check for a malformed address before the count of tries were added to `packages/auth`. The plan asked for both behaviours and named neither.
- **Phase 4:** the forged-header criterion is tested in `verification-limits.test.ts`, not in `client-ip.test.ts`.
- **Phase 4, changed in the review phase:** tries count only on a live code, and a try that finds none is answered by our hook. See the architect's review below.
- **Phase 7:** the sequence tests are in a new file, `code-sequence.test.tsx`. It was left out of the phase's commit and followed in the next.
- **Phase 8:** the check with a real mailbox and two phones is still owed, as above.

Where the plan departs from the spec as first approved (sessions ended before the mark, no undo, longer windows by a different stamp, the start-up check), the spec was amended with dated notes before the plan was approved.

## Consultation Feedback

### Specify Phase (Round 1)

All three asked for changes. Much of what they found concerned a design of our own, with tickets and a code store, that was later dropped for better-auth's own.

#### Gemini
- **Concern**: one `expires_in` for two lifetimes, and `code_sent: false` for several states. → **Addressed**, then **N/A**: those fields went with the tickets.
- **Concern**: what a failed resend does to a live code. → **Addressed**, then given up knowingly with the library's behaviour: a new code cancels the old one even if its mail fails.
- **Concern**: the newsletter for an address nobody proved. → **Addressed**: a sign-up without a session never subscribes.
- **Concern**: the deploy order against services that deploy in parallel. → **Addressed**: with one switch, any order works.

#### Codex
- **Concern**: a reset must invalidate earlier attempts. → **Addressed**: reading the library for this showed that it ends sessions before it writes the new password, so they are ended again afterwards.
- **Concern**: keeping a live code contradicts "a new code replaces the old one". → **Addressed**: a new code replaces it.
- **Concern**: the plugin guarantees less than stated. → **Addressed**: the guarantees are stated as outcomes, each with a race test.
- **Suggestion**: cut the three code errors and the volume alert. → **Rebutted**: each error leads to other advice, and without a cap the alert is the only sign of abuse.

#### Claude
- **Concern**: the same contradiction about live codes, and the same unclear fields. → **Addressed**, as above.
- **Concern**: the migration and its criterion disagree about guests. → **Addressed**: guests are marked, never cleared.
- **Concern**: pin the 409 and that verifying signs nobody in. → **Addressed**.
- **Suggestion**: send the password again in place of a ticket. → **Rebutted** at the time, and then adopted with the simpler design.

The architect's reviews of the spec added the one-switch answer (now the recommendation), the bound of 100 tries, the HMAC for stored codes, and that only the verify route opens.

### Plan Phase (Round 1)

Gemini and Codex asked for changes; Claude approved.

#### Gemini
- **Concern**: the verify route has no origin check and takes other spellings. → **Addressed**.
- **Concern**: a second copy of better-auth turns its errors into a 500. → **Addressed**: `tooManyAttempts()` is built in `packages/auth`.
- **Concern**: a check at start that the migration was applied. → **Addressed**, only with the rule on.
- **Concern**: plugin options that send past our checks; smaller points. → **Addressed**.

#### Codex
- **Concern**: the verify route can set cookies. → **Addressed**: `Cookie` and `Authorization` are dropped before the library sees the request.
- **Concern**: closing the step contradicts the spec. → **Addressed**: closing gives up whatever is on its way.
- **Concern**: the cutover's import makes unproven marks. → **Addressed**: it marks guests only.
- **Concern**: sessions left after a failed deletion. → **Addressed**: they end before the mark.
- **Concern**: the limiter's accounting; D3 in the release steps; a race test before its limiter. → **Addressed**.
- **Concern**: a planned measurement is called optional. → **Rebutted** in the answers of that round. It is not in the approved plan.

#### Claude
- **Concern**: Phase 2 is too large. → **Addressed**: split in two and not in three, because the rule without its mail would refuse people and send them nothing.
- **Concern**: the library's default lifetime is 5 minutes, not 10. → **Addressed**: every option is written out and pinned.
- **Concern**: what the loser of two simultaneous sign-ups is told. → **Addressed**: named, tested and accepted.
- **Concern**: the clock, the two-column test, the app's guest generator, who moves `AUTH_DEPLOYED_THROUGH`. → **Addressed**.

The architect's ten points on the plan were all taken. Among them: the undo script dropped, client IPs kept no longer than today, and the races moved to a real Postgres.

### Implement Phases

No consultation: this project has none per plan phase.

### Review Phase (Round 1)

Gemini and Claude approved. Codex asked for changes.

#### Gemini
- **Concern**: a listener for leaving the code step is not removed. → **Rebutted**: its signal goes with the sheet, and it does nothing once the sign-in is settled.

#### Codex
- **Concern**: a code outlives a deleted account and can prove a new one at the same address. → **Rebutted**: a code proves a mailbox, and it is the same mailbox. It signs nobody in. Dropping it would leave an account made within the minute without a code. A test's title said otherwise and is corrected, and a new test pins the behaviour.
- **Concern**: the check on real phones is open. → **N/A** for the code: it needs the owner's phones and mail key, and whether the merge waits for it is the owner's decision.

#### Claude
- **Concern**: a comment on the limits and one in `.env.example` say too little. → **Addressed**.
- **Concern**: two tests pin wording. → **Rebutted**: each holds a statement that a person relies on.
- **Concern**: the wait for a new code starts even if no mail was sent. → **N/A**: the service does not tell the app, by design.

### Review Phase (Round 2)

Gemini and Claude approved; Codex commented, with nothing blocking, and accepts the answer about a deleted account. Nothing was changed.

#### Gemini
- No concerns raised.

#### Codex
- **Concern**: keep the phone check and the sender's check in sight at the owner's approval. → **Addressed**: both are in the pull request and above.

#### Claude
- **Concern**: a test finds the start-up line in the source and does not run it. → **Rebutted**: the boot probe runs it on the built service, but only by hand; the test keeps it from being removed in between.
- **Concern**: the listener could remove itself. → **Rebutted**: a signal is aborted once, and its life ends with the sheet.

### Integration review by the architect (at `fb996d28`)

- **Concern**: the 100 tries of an address should count only where there is a code to try. → **Addressed**: they count only on a code that was mailed and still lives. The architect asked to hear of any race first. There is one: a wrong try takes the code off the table for a moment, so a try passed on then could be checked without being counted. Such a try is therefore answered by our own hook, with the library's own bytes, and goes no further. The architect approved that form.
- **Question**: which per-IP rule applies to the verify route, the plugin's 3 a minute or our 10? → Ours: the router lets our rules override a plugin's. `verification-limits.test.ts` sends the requests and gets the 429 on the eleventh.
- **Concern** (from the main architect): `RELEASE.md` gave retries that were not read on the host, and did not say that a local database gets `0003` by itself. → **Addressed**.
- **Suggestion**: the script's counts say "password" where they mean "password-only". → **Addressed**.

### Review of that change (a round of its own, outside porch's count)

Claude approved, Codex commented, Gemini asked for changes in two tests. All three found that no try can be checked without having been counted.

#### Gemini
- **Concern**: the test for a failing read of the tries stopped the router's own read, which comes first. → **Addressed**, and a case for a failing look for the code was added.
- **Concern**: the test that a 429 counts as no try used an address without a code, for which nothing counts any more. → **Addressed**: it has a live code now, and the next try is seen to count.

#### Codex
- **Concern**: the title of the twenty simultaneous tries says "checked" where it shows "let through". → **Addressed**.
- **Concern**: the test of `RELEASE.md`'s retries would pass with other numbers. → **Addressed**: it pins the whole sentence.
- **Concern**: another line of `RELEASE.md` still gave 3 retries for the API. → **Addressed**. Claude and Gemini saw it too.

#### Claude
- **Concern**: at the bound, the refusal's text offers a new code that will not come. → **N/A**: the service gives one answer for both cases, and the same text names Forgot password.
- **Concern**: a title oversells two tries on an expired code. → **Addressed**.

## Lessons Learned

### What Went Well

- **Running the library before designing around it.** A throwaway test against the installed version showed that its own setting already gave every answer needed. Two routes, a ticket and a code store went.
- **Asking what each exemption is worth.** The main question of the spec, how to recognise an old client's call, turned out not to matter before launch, since the old clients' routes are open to anyone. That replaced a key and two pull requests with one switch.
- **Taking guards out one at a time.** About 170 mutations over the phases. Those that survived led to new tests, or showed that a line was not needed.
- **Probes on the built service, run against broken builds too**, so each is known to be able to fail.

### Challenges Encountered

- **Races that did not race.** better-auth queues the tries for one address within a process, and pglite puts requests in a row. Resolved with a second instance, statements held by a test helper, and a real Postgres where the database decides.
- **A mutation run that meant nothing.** vitest's module cache on disk served one mutation to the next. It showed because the unmutated control failed.
- **Tests that lost their subject.** When the limit of one code a minute arrived, two earlier tests still passed but no longer got the second code they were about.
- **The step on a small screen.** With the title held above the scroller, as on the form, the largest text left no room for the step. The title scrolls with it now.

### What Would Be Done Differently

- Ask for the phones and the mail key when the plan is approved. Asked for in the phase that needed them, they were not at hand, and a criterion is still open.
- Read the library's own feature before the first draft, not after its review. The reviews' largest findings were about a design that was then dropped.

### Methodology Improvements

- A plan could mark the criteria that need a person, a device or a key, so that those are asked for at its approval.
- Where staging deploys on merge, the steps that must come before the merge belong at the top of the pull request: the release document arrives only with it. This plan did so, and a template could ask for it.

## Architecture Updates

Written with the code in Phase 9; nothing further was found in this review.

- Routed: hot — `arch-critical.md`: what the switch means, that before launch signed in does not mean verified, and that `email_verified` is never proof. Merged into the existing fact about social sign-in, so no fact was added and none demoted. Two more facts corrected (the second per-IP rule; the warning about guests), and the map's line for authentication now names verification by code.
- Routed: cold — `arch.md`: "Proving an address by code" and "The code step in the sign-in sheet" (new), and three statements that had become wrong.

## Lessons Learned Updates

A new section in `lessons-learned.md`, "Email verification by code (issue #483)", and its name in the map of `lessons-critical.md`. No hot lesson was added, so none was demoted.

- Routed: cold — design — [From 483] Ask what an exemption protects before building a way to prove it.
  - Applies when: one door of several is to be closed; does not apply when: every door can be
  - Came from: something that went right
- Routed: cold — design — [From 483] Run the library's own feature in a throwaway test before designing your own.
  - Applies when: an installed dependency covers the area; does not apply when: it has already been ruled out by a run
  - Came from: something that went wrong
- Routed: cold — design — [From 483] Do the protective step before the mark that relies on it.
  - Applies when: two writes cannot share a transaction; does not apply when: they can
  - Came from: something that went wrong, found in review
- Routed: cold — testing — [From 483] Run the unmutated control in every mutation run.
  - Applies when: a script edits source and runs vitest; does not apply when: each run starts from a clean cache
  - Came from: something that went wrong
- Routed: cold — testing — [From 483] A new limit can empty an older test without failing it.
  - Applies when: adding a limit, a cache or a guard in front of tested behaviour; does not apply when: the tests assert their own preconditions
  - Came from: something that went wrong
- Routed: cold — testing — [From 483] Find what puts requests in a row before writing a race test.
  - Applies when: the race is in a library or on pglite; does not apply when: the order is forced by a held lock
  - Came from: something that went wrong
- Routed: cold — frontend — [From 483] After a one-time code is accepted, a retry must not send it again.
  - Applies when: a single-use proof is followed by another request; does not apply when: one request does both
  - Came from: something that went right
- Routed: cold — frontend — [From 483] A development bundle takes its addresses from the `.env` files, whatever the shell says.
  - Applies when: running the app locally against services of your own; does not apply when: making an export with a built environment
  - Came from: something that went wrong

- Routed: cold — security — [From 483] Count towards a bound only what could have succeeded.
  - Applies when: wrong tries are counted for an address; does not apply when: the count is of requests as such
  - Came from: something that went wrong, found in review

## Flaky Tests

- `packages/auth/tests/config/rate-limit.test.ts`, "/sign-in/email: 101 requests from one X-Real-IP, none refused by the router". It was there before this work. It timed out once in CI, at 30 s on a slow machine; 27 earlier runs that passed took 14.5 to 26.8 s. Each request hashed a password. Mended here: the request has an empty body now, like the test's other paths, and takes milliseconds. It was seen to fail with a per-IP limit on the path.

Once in Phase 9, `apps/api`'s typecheck failed while a build ran beside it; its output was not kept, and two later runs passed. The cause is not known. Skipped locally without `POSTGRES_TEST_URL`, as designed: `verification.postgres.integration.test.ts` and `apps/api`'s tests of that kind.

## Follow-up Items

- The check on two phones with a real mailbox.
- After `0003` is applied in production: a small pull request with the `auth-journal-applied` line and `AUTH_DEPLOYED_THROUGH`.
- Before the switch goes on in production: the owner names the shared accounts (D5), and the sender is checked against marketing mail.
- #475 must prove an address again at the moment of joining, and not rest on `email_verified`.
- The switch, and the table of cleared ids, go with the old clients' layer (#318).
- The seven translations are unreviewed drafts.
