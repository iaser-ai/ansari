# spir-483: email verification by one-time code

- Specify. The owner's ruling of 2026-12-26 replaced the issue's title: an unverified password account cannot sign in, and the old clients are exempt until public launch. The spec is written from that.
- Found: no way of telling the legacy layer's calls apart closes the gap before launch, because `/v2/users` is itself open to any program. The spec says so first, and recommends a signed proof (a private key on apps/api, only the public key on apps/auth). That is the owner's decision (D1), since it changes what the ruling of 2026-10-17 described.
- Found: the new app's guests register at apps/auth directly as password accounts, so they need an exemption of their own, by the exact form of the address.
- Found: better-auth's one-time-code plugin (1.7.29) binds a code to an address only. With its own verify route, a stranger's code could confirm an account whose password an impostor chose. None of its routes opens. Two routes of our own replace them, behind a ticket that the right password earns.
- Review of the spec: Gemini, Codex and Claude all asked for changes, nearly all taken. The plugin is dropped altogether: its check puts a correct code back, and issuing a code destroys the old one before the mail is out. A log-in now keeps a live code. The rule ships in a second pull request, since the services deploy at the same time from one merge.
- Found while answering: at a password reset better-auth ends the sessions before it writes the new password, so a code confirmed in between could leave a session. The spec rules that out and it needs its own test.
- The architect asked for one more way to be weighed: one switch on apps/auth for a whole environment, on in production at public launch, with no proof and no secret. It is now the recommendation. The first draft had dismissed it in one line as against the ruling; but since anyone can skip the rule through `/v2/users` before launch, a signed proof adds no security until then. It would verify testers early and try the mails in production, at the price of a key, two pull requests and a way to refuse every old client by mistake.
- The migration goes on before the new apps/auth, not merely before the switch: a reset marks an address as proven even while the rule is off, and a later migration would clear that.
- Sessions: 30 days, renewed by use, so a used one never ends. The spec now recommends ending the sessions of unverified accounts once, after launch.
- From the architect's own two reviews, all taken into the spec. The ones that change the design: no session is made even for a moment (the library sets its cookie when it makes one); a first verification ends the account's other sessions; 30 wrong codes in 30 days leave only a password reset; the migration records what it cleared, can be undone and refuses a second run; administrators earn the mark by a reset before the switch goes on.
- The reason given for the ticket was wrong and is corrected: someone who registered a stranger's address holds a valid ticket. The ticket makes a code worthless on its own; the mailbox is what stops them.
- A per-IP limit on sign-up at apps/auth cannot be added while the layer exists, since every old client arrives from apps/api's one address. The spec says so and names what bounds sign-ups instead.
- For the plan: the construct that puts changes to one account's code in order and the barrier its race tests use; where a stop of the service is injected; what keeps codes and tickets out of logs and Sentry; the 30-day window against the pruning of old limit rows.
- Simplified by a direction given in the session on 2026-12-27: use what better-auth has. The tickets, our two routes and our code store are out. `requireEmailVerification` follows the switch, the one-time-code plugin does the rest, and two of its routes open. Verifying signs nobody in; the app then logs in with the password it still holds, so a code alone opens nothing. That was the ticket's real purpose, met without one.
- Given up knowingly: the plugin's plain SHA-256 for stored codes, a live code surviving a resend, telling the app that a mail failed, the bound of 30 wrong codes a month, and the last gap between a reset and a sign-in at the same moment.
- `requireEmailVerification` would refuse guests as well, so guests are marked verified when they are made, and the migration marks the ones that exist.
- The architect accepts the simpler design and asked for three things inside the library, all taken: the send route stays refused, codes are stored under the service's secret, and wrong codes are bounded at 100 in 30 days.
- Tried on the installed 1.7.29 with a throwaway test, since removed: with `sendOnSignUp` and `sendOnSignIn` the library mails a code after the right password only, while the send route answers 404. No cookie and no session row before the log-in that follows. Using the library's callback, and not the plugin's override option, lets a limit be checked before a code is issued, so the live code survives it.
- Found: the service counts every error answer of a sign-in as a failed one. `EMAIL_NOT_VERIFIED` must be left out of that, or asking for a few new codes locks the person out.
- Two reviews of the final text, through the architect: no way to a session without the password. Corrected: a verified mark does not prove that the account's holder controls the mailbox, since someone who registered a stranger's address and gets hold of one code signs in with the password they chose. So #475 must prove the address again and never rest on the mark.
- The bound of 100 counts every try before the code is checked, so tries at the same moment cannot pass it together; at the bound the verify route refuses too. It is kept in the existing rate-limit table.
- The app offers Forgot password from the first refused code: the library's "too many attempts" may go to the stranger who burned the code and never to the owner.
- For the plan, added: an injectable clock for the 30 days; the verify route's body kept out of Sentry and the app's breadcrumbs; one guest predicate used everywhere.
- The owner approved the spec, D1 to D5 as recommended, and confirmed that using what better-auth has was their own direction. The shared accounts of D5 are still to be named, before the switch goes on in production.
- Plan written, eight phases in one pull request: the service (1 to 3), the data (4), the old layer (5), the app (6, 7), a production-shaped run and the documents (8).
- Found while planning: the cutover's journal check refuses any statement it does not know, and the new migration updates rows. It has to learn that, or the check breaks for the whole journal.
- Found: if a code is accepted and the log-in after it fails, asking for the same code again would refuse it, since a code works once. The app has to know that only the log-in is left.
- The race tests hold one database statement from a test helper, so the product needs no seam for them. It works because better-auth's adapter opens no transaction by default.
- Review of the plan: Gemini and Codex asked for changes, Claude approved. Nearly all taken; the plan now has nine phases.
- The ones that change behaviour: the verify route gets an origin check (the plugin has none, so any web page could spend a stranger's tries), exact spelling, and no cookie or bearer; closing the step gives up a submitted code too; the service refuses to start with the rule on and the migration missing.
- Sessions of an account end just before its address is marked, not after as the spec words it: a failure then leaves the account unverified, not proven with a stranger's session in it.
- The architect's review of the plan, all ten points taken. The undo command is dropped: after an undo, turning the rule on again would leave every restored mark standing. Going back is the switch alone.
- The 30 days need no longer retention after all. Our own rows are stamped so that better-auth's one-hour pruning deletes them exactly when their window ends, so no client IP is kept longer than today.
- The guest predicate moves to `packages/types`, because the old clients' layer needs it and may not import the auth package. The layer logs in by itself only for a guest address.
- Races that rest on the database's atomicity run on a real Postgres in CI: one pglite connection puts requests in a row, so such a test would prove nothing.
- With the rule on, the start-up check refuses only when the table is definitely missing; without an answer it asks again and reports.
- The specification is amended to match the plan, with a dated note at each place: no undo, sessions ended before the mark, the long windows, the start-up check.
- For the pull request: the start-up refusal is shown in a production-shaped run, and its output goes there. By the record the host retries a failed start three times and then stops, so the refusal also goes to Sentry before the exit. The owner confirms the policy on the dashboard.
- Read on the host: the sign-in service has no health check and 10 restart retries, in staging and production. The repository records a check and 3. Without the check, a deployment that refuses to start may already have replaced the working one, so the status command before the switch matters more. The owner decides about the check.
- Does the host check a service only while it starts? No, also afterwards. Read on 2026-12-27 at https://docs.railway.com/deployments/healthchecks:
  > "Railway keeps running the healthcheck after the deployment is live."
  > "Railway keeps checking each replica after the deployment goes live. A replica that repeatedly fails is marked Unresponsive."
  > "An unresponsive replica is restarted according to your restart policy."

  And at https://docs.railway.com/deployments/restart-policy: "The restart policy also applies to replicas that stop responding to continuous healthchecks." The page does not say how many failures make "repeatedly", nor in so many words that these restarts count towards the 10. So the cost of a check on `/health`, which fails with the database, is real but its size is not known.
- The spec's section 7 is corrected: the host does not keep the previous deployment for a service without a health check.
- The owner ruled: a health check on today's /health in both environments, set by the owner. Read at 21:13 UTC, it was not set yet; the plan leaves its date open. The release section gains what to do when the service is found stopped after a database outage.
- `develop` merged in (17 pull requests), no conflicts. Nothing in `packages/auth` or `apps/auth/src` changed, so the service's phases stand. Types, all of `packages/auth`'s tests and four files of `apps/auth`'s pass.
- What changed in the plan, all in the app: the web app now has an end-to-end suite in real browsers, so the code step gets a flow there; every text has to be the app's own `Text`, or Arabic marks are cut off on phones; and a new guest now gives way to one saved by another tab, which our second request inside the sign-up fits.
- `develop` merged in again (21 pull requests), no conflicts, and the plan corrected to match. Another change took migration `0002` (a metadata column on `auth.account`), so ours is `0003`. That change also added a check at start; ours stays a function of its own beside it, because that one stops asking at the first check without a definite answer, which is when ours has to ask again.
- The owner set the health check on `/health` in both environments on 2026-12-31. I read it on the host as well.
- Nothing else moved in phases 1 to 6: better-auth is still 1.7.29, and its adapter still opens no transaction by default. All of `packages/auth`'s tests and seven files of `apps/auth`'s pass on the merged tree.
- `develop` merged in once more (4 pull requests), no conflicts; the plan needed no change. The old layer's contract and auth tests pass on the merged tree. `arch.md` now asks for races to be proven on a real Postgres, which is what the plan does.
- Phase 1 built: a guest's account is marked verified when it is made, and a completed password reset marks the address and ends the sessions a second time. Each of the three was taken out in turn, and the tests for it failed.
- The test helper that holds a statement replaces `query` on the test database's client directly, so `helpers/service.ts` needed no wrapper option. The plan had named one.
- Phase 2 built: the auth service reads `EMAIL_VERIFICATION_REQUIRED`, refuses to start in production mode without exactly `true` or `false`, and logs its state at start. Nothing acts on it yet. Six mutations each failed a test, and the built service was started in production mode: missing and misspelt are refused by name, `true` starts.
- A new test also checks that `turbo.json` declares every variable of the auth service's schema; before, only a comment asked for it.
- Phase 3 built: with the setting on, no session for an unproven password account, a six-digit code by mail, and one open route that checks it. With it off, nothing changes and that route is an empty 404. Every way a session can be made is now a list in a test, which fails when a new one appears.
- Found: within one process better-auth queues the tries for one address, so a race between two of them only exists between two instances. The race tests run the overtaking request on a second instance over the same database.
- Seventeen mutations each failed a test. The first run of them was worthless and was thrown away: vitest keeps transformed files on disk between runs, so one mutation was served to the next, and the run without any mutation failed too. Always run the unmutated control, and turn `fsModuleCache` off.
- Phase 4 built: the limits on codes and on tries. A code held back changes no answer and leaves the live code working. The 100 tries are counted before a code is checked, and only a completed reset clears them. The right password for an unproven address no longer counts as a failed sign-in.
- Four races run on a real Postgres with two instances. Each is made by holding the row the requests count on until at least two wait for it. In CI the file fails without its database; locally it is skipped.
- Found: with the new limit of one code a minute, two of phase 3's tests still passed but no longer got the second code they were about. They now let the minute pass and check that the code was sent.
- Twenty-three mutations each failed a test; the unmutated control passed. Three of them fail only, or almost only, on the real Postgres.
- Phase 5 built: migration `0003` takes the verified mark from accounts that never proved their address, records their ids, and marks the guests; `counts.sql` says beforehand how many; `email-verification.ts` has the operator's three commands. With the rule on, the service refuses to start without the migration, and asks again every 30 seconds when the database gives no answer.
- The cutover's import now marks guests only, so a later copy cannot bring unproven marks back. A copied administrator therefore gets the "not verified" warning in `grant-admin.ts`; the cutover runbook says so.
- `end-sessions` leaves alone any account with a second way to sign in, whatever its mark. `--limit` is only accepted together with `--confirm`, so that the count shown is always the whole number.
- Run on a real Postgres with `psql`: the counts before matched what the migration did, a second run failed and changed nothing, and the service (from source, not the production build) refused to start without the table when the rule was on and started when it was off.
- Thirty-eight mutations, the unmutated control passing. One survived at first: no test had a password account without a password. Added, and it fails now.
- Phase 6 built: while the rule is on, the old clients' log-in and registration answer an unconfirmed account with a 403 whose `detail` says to open the new Ansari app; the old website shows that text as it is. A guest registering through an old client is logged in by the layer and notices nothing. The frozen contract's three hashes did not move.
- A registration that gets no session writes no row in the app database. The row is made at the first log-in after confirming, with the names and the client it registered from.
- The contract harness can restart the auth service over the same database with the rule on or off. Its search for a reset mail now looks for the mail with the link, since a code may be mailed to the same address.
- Fifteen mutations. One survived at first, because the stub's refusals of a guest's log-in carried no session; they do now, and it fails. The unmutated control passes.
- Phase 7 built: the app's auth client knows the two answers without a session (`needsCode`), verifies a code, and logs a guest in by itself when the sign-up gave it no session. `confirmEmail` verifies and logs in as one sign-in: whatever is started later wins over it, and leaving it signs nobody in.
- Leaving does not cut a request short. A log-in whose answer is thrown away would leave a session nobody could end, so the answer is awaited and that session is ended.
- An address still to be proven has one fixed text from a sign-up and from a log-in, so no screen can show the service's own "Email not verified" before phase 8 gives it the step.
- Five new English texts; the other seven languages hold them as untranslated drafts, which no reader sees. Phase 8 drafts the translations together with the step's own.
- The client runs against the real service with the rule on, over both transports, and the shared table of guest addresses is run through the app's own check there.
- Thirty-one mutations, the unmutated control passing; twenty-nine failed a test. One of the other two changes nothing that can be seen; the other took out a clean-up that was not needed, and that line is gone.
- Phase 8 built: after a sign-up, or a log-in with an unproven address, the sign-in card asks for the code. It has one field, a new code after a minute, Forgot password from the start, and a way back to the form. Closing it gives up whatever is on its way, a log-in for a new code too, so nobody is signed in by a card that is gone.
- "We asked for a new code" is all the step can say: at a limit the service sends none and does not tell. A failed request for a new code does not start the minute again.
- On this step the title scrolls with the rest. Left above the scroller, as on the form, it used up a small or enlarged screen, and nothing of the step could be reached.
- All seven drafts hold the step's texts and phase 7's five, unreviewed.
- The end-to-end suite passes, 51 tests, with the flow in Chromium and the step at a phone's size in WebKit, in every language at 320 and at 160 points wide. Forty mutations; the six that survived led to three tests and to two needless lines going.
- Run against the real services with the rule on and a stand-in for the mail provider: guest, sign-up, wrong code, expired code, new code, reload, paste, second log-in, in Chromium and WebKit. No code is in the service's log.
- Found: a development bundle takes its addresses from the `.env` files whatever the shell says, as the README warns. My first run therefore asked a developer's own tunnel; the browser refused the calls. `.env.development.local` wins over `.env.local`, and the later runs blocked every other address.
- A test of phase 7, `code-sequence.test.tsx`, had been left out of its commit and is in now.
- On an Android emulator, in a development build against the same services: sign-up, log-in, a wrong code, the right one, Arabic, and the largest text with the keyboard up. Nothing is cut. Not seen anywhere yet: an iPhone or its simulator (the build at hand is too old for this code), a real phone, a real mailbox, autofill. They are still owed; the steps are in `codev/projects/483-email-verification-by-one-time/phone-check.md`.
- Phase 9 built: two probes on the built service in production mode, the release section, and the documents. The boot probe gained the switch's values and a start without migration `0003`; the new outage probe stops a real Postgres under the running service. Each was also run against a deliberately broken build, and failed at the right lines.
- The outage probe runs the built file as its own process, unlike the older one for the WhatsApp exchange, and reads the codes at a stand-in for the mail provider. It works with a plain Postgres directory, no container, and refuses when the address and the directory are not the same server.
- The release steps were rehearsed with the written commands: counts, `0003`, counts, `0003` again (refused, exit 3, nothing changed), then the operator's commands with the switch off and on.
- The host was read again on 2027-01-01 at 23:07 UTC: `/health`, 300 seconds, `ON_FAILURE`, 10 retries, for the sign-in service in staging and in production. `apps/auth/railway.toml` and `RELEASE.md` now say 10, and a test holds them together.
- Documents that still said otherwise, all corrected: `arch.md` in three places (no email verification exists; copied accounts are marked; one path has a per-IP rule), `arch-critical.md` in one (the one per-IP rule), `RELEASE.md` in two (3 retries). The same search now finds none; its two remaining hits are the corrected lines.

Boot probe:

```
PASS  ENVIRONMENT=(absent) → refused, exit 1 (names: ENVIRONMENT)
PASS  ENVIRONMENT=development → refused, exit 1 (names: ENVIRONMENT)
PASS  ENVIRONMENT=prod → refused, exit 1 (names: ENVIRONMENT)
PASS  ENVIRONMENT=staging → listened
PASS  ENVIRONMENT=production → listened
PASS  EMAIL_VERIFICATION_REQUIRED=(absent) → refused, exit 1 (names: EMAIL_VERIFICATION_REQUIRED)
PASS  EMAIL_VERIFICATION_REQUIRED=(empty) → refused, exit 1 (names: EMAIL_VERIFICATION_REQUIRED)
PASS  EMAIL_VERIFICATION_REQUIRED=ture → refused, exit 1 (names: EMAIL_VERIFICATION_REQUIRED)
PASS  EMAIL_VERIFICATION_REQUIRED=TRUE → refused, exit 1 (names: EMAIL_VERIFICATION_REQUIRED)
PASS  EMAIL_VERIFICATION_REQUIRED=false → listened, state logged, database unreachable
PASS  EMAIL_VERIFICATION_REQUIRED=true → listened, state logged, database unreachable
      Postgres 18.7 (Homebrew), auth schema built through 0002_account_metadata
PASS  true, without 0003 → refused, exit 1: "auth boot: email verification is on and its table is missing, refusing to start (apply migration 0003 first)"
PASS  false, without 0003 → listened
PASS  true, 0003 applied to the same database → listened
ALL PASS
```

Outage probe:

```
Postgres 18.7 (Homebrew); the built service, NODE_ENV=production, the rule on
PASS  1a sign-up: 200, no session, 77 ms
PASS  1b a code is mailed: 1 mailed
PASS  1c log-in, right password, unproven: 403 EMAIL_NOT_VERIFIED, no session, 60 ms
PASS  1d verify, wrong code: 400 INVALID_OTP, no session, 6 ms
      database stopped
PASS  2a log-in, right password: 500, empty, no session, 4 ms
PASS  2b verify, right code: 500, empty, no session, 2 ms
PASS  2c sign-up, another address: 500, empty, no session, 2 ms
PASS  2d /health: 503
PASS  2e the process goes on: running
      database started
PASS  3a /health recovers in the same process: 200
PASS  3b nothing was written during the outage: 0 sessions, 1 account, unproven
PASS  3c verify, the code from before the outage: 200, no session, 14 ms
PASS  3d the same code again: 400 INVALID_OTP, no session, 3 ms
PASS  3e log-in, now proven: 200, a session, 51 ms
PASS  3f one session row: 1
PASS  4  nothing private in its output: 0 found in 10 lines
ALL PASS
```

- Review phase. `develop` had not moved since the last merge. The review is written: 30 of the spec's 32 criteria are met, one in part (whether marketing mail uses the sender's address is a release step), and one not (real phones and a real mailbox). Eight lessons went to `lessons-learned.md`; no always-read lesson was added.
- Pull request #645 is open. CI was green at the first run, the auth job's first run on a real Postgres included, except for the secret scan: two made-up test passwords. The security architect ruled both false positives, and exactly those two are pinned.
- First review of the pull request: Gemini and Claude approve, Codex asks for changes. Its point that a code outlives a deleted account is true and kept: a code proves a mailbox, not an account, and signs nobody in. Dropping it would leave an account made again within the minute without any code. A test's title claimed otherwise; it is corrected, and a new test pins what happens.
- Second review: Gemini and Claude approve, Codex comments with nothing blocking. Nothing changed for it. What is left is a person's: the owner's decision on the pull request, and whether the merge waits for the check on real phones.
- The architect's review asked for one change: the 100 tries of an address count only on a code that was mailed and still lives. The form built here was agreed first, because of a race: a wrong try takes the code off the table for a moment and puts it back, so a try that looked just then and was passed on could be checked without being counted. Our hook now answers such a try itself, with the library's own bytes, and it goes no further.
- A test compares those two answers with the library alone, in status, headers and bytes, so a better-auth update that changes either is seen. Eight mutations each failed a test, and the unmutated control passed before and after. The 20 simultaneous tries ran on a real Postgres.
- `RELEASE.md` now gives the retries as read on the host, for the API and the sign-in service, and "not read" for the others.
- The outage probe was run again on a fresh build with this change: all pass, as above.
- That change had a review round of its own. All three reviewers found the code right. Two tests were not: one made the wrong statement fail, and one had lost its subject through this very change, which is the lesson written down a few hours earlier. Both are mended, and each was seen to fail with the guard it is about taken out.
- CI failed once on `0eb3af7c`, in the auth job: an older test in `packages/auth` timed out. It makes 101 log-ins in a row, each hashing a password, and had taken 14.5 to 26.8 s of its 30 s in 27 earlier runs, `develop`'s included. Not the new code, not a new test, not the Postgres service. The requests have an empty body now, as on the test's other paths: the router counts them all the same, and the test still fails when the path gets a limit.
