# Review: Ask for agreement to the terms in the new app, and record it (#484)

## Summary

The new app asks everyone to agree to the current terms, once, and `apps/api` keeps one row per account and version. A signed-in account is asked at once. A visitor or a guest is asked when they send a question, and the question waits. Opening the app no longer makes a guest account: "I agree" does. Agreement is recorded and not enforced: the old clients behave exactly as before.

It was built in eight phases, all commits in one PR. Phases 1 to 5 built the record and a card that came up at once for everyone. The user then changed the scope while the PR was open (Amendment 1 of the spec), and phases 6 to 8 are that change. The table is not applied to any environment yet, and must be before the PR merges.

## Spec Compliance

**Server**

- [x] Status, then one row with the server's version and time and the client id (Phase 2, `terms-acceptance-routes.test.ts`).
- [x] Another version is 409, a missing or malformed one 422, and neither writes a row (Phase 2, same file).
- [x] Repeated and concurrent POSTs leave one row with the first time (Phases 1 and 2, `terms-acceptances-db.test.ts`; on separate connections, `terms-acceptances.postgres.integration.test.ts`).
- [x] A changed constant asks again and leaves the first row unchanged (Phases 1 and 2).
- [x] 401 without a valid JWT; only the caller's own rows (Phase 2).
- [x] Deleting an account removes its rows; both race orders leave none, and deletion first answers 401 (Phases 1 and 2, the Postgres test, through the POST handler too).
- [x] The frozen `/v2/users` contract suite passes unedited, no other route reads the table, nothing under `legacy/` changes (Phase 2).
- [x] The migration comes from `drizzle-kit generate` and only adds the table, its foreign key and its unique constraint (Phase 1). The scratch generate was repeated before the PR: with the real schema it still gives exactly the contract PR's four drops.
- [x] The text, its date and the version cannot disagree, and the check is never cached (Phase 1, `apps/repo-scans/tests/terms-version.test.ts`).

**App**

- [x] The step appears after email sign-up, email sign-in, Google, Apple and a restored session, and not once agreed (Phase 4, `TermsStep.test.tsx`). Google and Apple are covered through the session start they share with email; no real provider sign-in was made.
- [x] Guests are asked when they send a question and not at launch; an account named "Welcome Guest"; shared and password-reset pages with no card and no guest made (Phases 4 and 7).
- [x] It does not return after a restart or on a second device (Phases 4 and 5).
- [x] The row holds the platform's client id, and no other `apps/api` request gains the header (Phases 3 and 5: rows seen for all three platforms).
- [x] Log out without agreeing writes no row, and the next sign-in asks again (Phases 4 and 5).
- [x] A signed-in account cannot dismiss it, and focus cannot reach the app behind it (Phases 4, 5 and 8).
- [x] A typed question survives (Phases 4 and 5).
- [x] The card's parts, order and links; the terms, the Privacy Policy and deletion reachable, with the card back afterwards (Phase 4).
- [x] Failure, retry, second failure, and the 10 second limit (Phases 3 and 5).
- [x] An expired JWT with a live session; an unreadable status, a 404 or another version; a late answer for a previous account (Phase 3).
- [x] Seen running on web at both widths, iOS and Android, in light and dark, and in Arabic (Phase 5). iOS was the Simulator and Android the emulator.

**Amendment 1** (the spec's added criteria; the plan's table names the test of each)

- [x] Launch with nothing stored: no request and no card, with the network down or `apps/auth` never answering too. Open and leave: the same number of rows before and after in both databases, on web, iOS and Android (Phases 6 and 8).
- [x] A visitor's first question: the card, then one guest, one acceptance row and one conversation, with the question first in it (Phases 7 and 8, rows read on all three platforms).
- [x] Every way of asking goes through one gate, and each ending of a waiting question has its test (Phase 7, `askGate.test.ts`, `SignedOut.test.tsx`).
- [x] "Not now", Escape and Android's back button keep the question and make nothing (Phases 7 and 8).
- [x] Logging in or signing up makes no guest. A home question then goes from that account; a follow-up does not, and is in the home composer (Phases 7 and 8).
- [x] Failures: a limit, a fault, no answer in ten seconds, storage that refuses, a recording that fails twice. Never a second guest, never the question twice (Phases 6 to 8).
- [x] A guest never replaces anyone, whatever arrives late (Phase 6, `context.test.tsx`).
- [x] A stored guest is resumed by sign-in only, reused after a log-out, and forgotten only when refused (Phases 6 and 8).
- [x] A guest whose session dies keeps the conversation on the page (Phases 6 and 8).
- [x] Two tabs (Phase 7; one guest seen in two real tabs in Phase 8).
- [x] A signed-in account's card is unchanged (Phase 7, its tests unedited; Phase 8).

**Not run before the merge**

- **VoiceOver, and a real iPhone.** The owner decided (main-15) that both are tried on staging after the merge and before the release.
- **Real Google and Apple sign-in.** They need the deployed ids, so they are also for staging.
- **Swiping through the card with TalkBack.** TalkBack was on and landed on the card's heading. The swipes could not be driven from a script. The accessibility tree holds only the card, in reading order.

## Deviations from Plan

- **Phase 1**: `repo-scans`' cached typecheck hashes the two files scan 9 imports; `ci.yml`'s comment names the scan; `apps/api`'s `CLAUDE.md` and `AGENTS.md` point `db:generate` at `RELEASE.md`.
- **Phase 2**: `apps/api/README.md` listed the preferences route as `GET/POST`. It is `GET/PUT`, and now says so.
- **Phase 3**: the hook takes `onGaveUp`, so the card can show the notice.
- **Phase 4**: the per-account key is in `TermsStepHost` (`components/TermsStep.tsx`), not in `_layout.tsx`, so the account tests run the real one. On narrow windows the footer is two lines without the dot.
- **Phase 5** changed two files that were not on the plan's list, each agreed with the architect first:
  - **`apps/api/lib/auth/resolve-user.ts`.** This fault is older than #484. Two first requests of a new account race to insert its row, and the loser could fail on the unique *email* of the account's own new row. It was then refused with a false alert. It is fixed here because the step makes every new guest send two first requests at once. After a unique violation, the row is looked up by id, on the pool, after the transaction has ended. `ON CONFLICT` is not widened, which would hide a real conflict.
  - **`apps/frontend/hooks/useOverlayFocus.ts`.** A new option, `{ land: 'box' }`, puts focus on the card itself instead of its first link. The default is unchanged. Tab and Shift-Tab from a focused box now work for every overlay that focuses its box. `Sheet`, `SourcePanel` and `SidebarDrawer` do not change for this option, and no existing test was edited for it.

- **Phase 6**: a log-in is put on screen inside its own step of the storage queue, so "saved but not yet on screen" cannot happen. A refresh saves only while its session is still the one held. `AuthError` carries the server's code, which the 409 rule needs.
- **Phase 7**: one "I agree" has ten seconds for the guest and the recording together. After two failed recordings an account is asked again at its next question too, not only a guest. A status whose read failed is read again for the question. While "I agree" is answered the card's links do not respond either. Security and the app architect agreed to all four. `mayAsk` has a third answer, `failed`, for the notice.
- **Phase 8** was planned as a check with little new code. The walk, and the merge of #319, found seven faults. All are fixed here, each with a test. Four are older than #484 (marked *old*):
  - *Old, web.* Every push and every return rebuilt the screen underneath, so "Not now" after reading the terms lost the question. The screen's root was a `<main>` only while focused, and React rebuilds an element whose type changes (`hooks/useScreenLandmark.ts`). The app architect asked for seven further checks of what now keeps its state; all hold.
  - *Web and phones.* A guest's conversation went blank while the guest was signed back in to. It stays drawn, for that same account only, and is forgotten once nobody is coming back (`app/chat/[id].tsx`).
  - *Old, web.* The composer did not grow for text put into it, and never shrank (`ChatInput.tsx`).
  - *Old, iOS.* The suggestions never came back after the keyboard had been up (`lib/shelf-collapse.ts`).
  - *Web.* After the card, the composer had the caret and not its focus outline (`UnderCover.tsx`).
  - *Old, Android with "Remove animations" on.* The menu button and every new message in a conversation were invisible (`hooks/useEntrance.ts`, and a scan that keeps every entrance going through it).
  - *With #319.* A system share panel waiting behind the closing share sheet would have opened over the card.

**Known and accepted**

- If the winner of the first-request race commits, the account is deleted, and only then the loser looks itself up, the loser raises a false alert. No code was added for this.
- Log out can hang if `apps/auth` never answers, as it does today. That belongs to #535.
- `client` in a row is what the caller's `X-Ansari-Client` header claims. It does not prove which app showed the terms.
- One "I agree" has one limit of 10 seconds for making the guest and recording the agreement. A slow sign-up uses up the recording's time, so that try counts as a failed recording, and after two the question goes unrecorded. If unrecorded agreements show up later, the recording gets its own few seconds.
- Leaving with the browser's Back while "I agree" is being answered drops the question, but the guest sign-up already sent still lands and is put in place, without an agreement. The next question asks.
- Between a new session being applied and the old account's card unmounting there is an instant in which the card still belongs to the old account. Security accepted it; #535 is to make it exact.

## Consultation Feedback

Every round ran all three reviewers, with no `CONSULT_ERROR`. The implement phases have no consultation by default.

### Specify Phase (Round 1)

#### Gemini (REQUEST_CHANGES)
- **Concern**: the app never sends `X-Ansari-Client` to `apps/api`. → **Addressed**: sent on the acceptance POST only.
- **Concern**: the deletion race is not specified. → **Addressed**: both orders are stated.
- **Concern**: timeout, 401 and 409 on POST are not specified. → **Addressed**.
- **Concern**: 422 or 400, stacking, token refresh against account change, duplicate title. → **Addressed**.
- **Concern**: the version test could pass from a cache. → **Addressed**: it is in `apps/repo-scans`.
- **Concern**: Safari's viewport and right-to-left in a web modal. → **Addressed** in the plan: the cover is not a `Modal`.
- **Concern**: cut the check on return to the front (optional). → **Rebutted**: it is how the step recovers from an outage without a restart.

#### Codex (REQUEST_CHANGES)
- **Concern**: client attribution and the deletion race. → **Addressed**, as above.
- **Concern**: `getClientId` also reads `?src=`; record D1 to D7 first; "old clients: no route" is wrong; "Welcome Guest" is an assumption. → **Addressed**.

#### Claude (REQUEST_CHANGES)
- **Concern**: a failed POST traps the person. → **Addressed**: a second failure closes the step.
- **Concern**: client header, deletion race, cached version test. → **Addressed**, as above.
- **Concern**: shared effective date, real Postgres for concurrency, no way to read the record except SQL. → **Addressed**: all stated.
- **Concern**: the version check in D5 could be cut. → **Rebutted**: kept, and the owner accepted it.
- **Concern**: native focus containment, and reusing the document body only. → **N/A**: the first was left to the plan; the second went away with the short card.

### Plan Phase (Round 1)

#### Gemini (COMMENT)
- **Concern**: react-query refetches by default. → **Addressed**: switched off for this read, and tested.
- **Concern**: the focus trap under the sign-in sheet, `inert` before focus returns, the body's own `try`, the abort checked before the refresh, host component and `zIndex`. → **Addressed**.

#### Codex (REQUEST_CHANGES)
- **Concern**: a refresh that hangs defeats the 10 second limit. → **Addressed**: each try is raced against the limit.
- **Concern**: the order with #524 is incomplete. → **Addressed**: this PR first, then #524 renumbers.
- **Concern**: Phase 5 weakens the Android criterion. → **Addressed**: only the owner could waive it. It was run.
- **Concern**: is the limit per try or per read? → **Addressed**: per try.

#### Claude (COMMENT)
- **Concern**: leave `DEPLOYED_THROUGH` where it is. → **Rebutted**: moving it with the migration is this repository's practice, and the architect approved it.
- **Concern**: the #524 collision is `idx` and the snapshot. → **Addressed** for `idx`. #524 has no snapshot.
- **Concern**: scan 9 should read text, not import. → **Rebutted**: the date is given through another constant, so reading text would be fragile. The missing-file check, near miss and printed output were added.
- **Concern**: two scenarios without a test; `apiFetch` reaches every caller; `ROUTE_FILES`. → **Addressed**.
- **Concern**: cut `terms-step-layout.test.ts` (optional). → **Rebutted**: it is cheap and holds the mount order.

### Review Phase (Round 1)

#### Gemini (APPROVE)
- No concerns raised.

#### Codex (APPROVE)
- No concerns raised.

#### Claude (APPROVE)
- **Concern**: the migration must be on staging before the merge. → **Addressed**: stated in the PR and `RELEASE.md`.
- **Concern** (optional): the effective date shared by the terms and the Privacy Policy has no note beside it. → **N/A**: #468 gives the policy its own date; scan 9 catches a change meanwhile.
- **Concern** (minor): a new `exhaustive-deps` exception in `Sheet.tsx`, and a dense line in `TermsStep`. → **Rebutted**: the exception follows the file's existing ones, and the comment above the line explains it.

The race test was replaced after these reviews ran.

### The architect's integration review, at be93fe84

Three lanes (`consult --type integration`): Codex APPROVE, Gemini APPROVE, Claude COMMENT. Security and the app
architect read their parts: no blocker. Each finding below was checked against the code by the main architect.

#### To do in this PR, with the merge of develop

1. **Journal idx check (Claude lane; holds).** `migration-schema-parity.test.ts` compares tags only. Nothing fails on a
   duplicate or skipped `idx`, and #524 renumbers by hand after this merge. Add to "migration files":
   the journal's `idx` values are 0..n-1 in order. See it fail on a duplicated idx, then restore.
2. **What deploying before the table costs (Claude lane; holds in substance).** RELEASE.md says the app "asks nobody and
   works as before". True for people, but each status read then answers 500, reported to Sentry, and the query retries.
   Say in RELEASE.md's #484 section and the PR's "Before merging" how many reports one visit makes (count it from the
   retry rule in `app/_layout.tsx`, do not take the lane's "three" on trust), so the order is not read as optional.
3. **`apiFetch` comment (Claude lane; holds).** The new guard also means a 401 on an aborted request no longer leads to
   the sign-out path. Harmless today (only `terms.ts` passes a signal). One sentence in the doc comment.
4. **`constants/legal.ts` header (Claude and Gemini lanes; holds).** `apps/repo-scans` imports it and hashes only that
   file for typecheck: say "keep this file import-free" there, as `version.ts` already does.
5. **`0012` is skipped for good** once #524 takes 0014. One line in RELEASE.md's migration paragraph.

#### Answered, no change here

- **`lib/termsCover.ts` is one boolean, and `Sheet.tsx` imports a #484-named module (Claude lane).** True as code. But
  the spec (line 301) puts #483's screen BEFORE this step, not over it, so no second cover exists or is planned. Changing
  the store now would reopen the walks on four platforms. Whoever adds a second cover makes it a set of layers and gives
  it a neutral name; noted for #483.
- **`let mounts` instead of `useId()`, and the `holding` expression (Claude lane).** Style; the builder's choice.
- **`DEPLOYED_THROUGH` moves with the migration, so the two parity cases are the same until the next migration.** Known
  and agreed at plan review (arch-critical: an assertion, not proof).
- **No signal for a terms-version skew across a deploy; `limited()` could move into `http.ts`.** Follow-ups, not now.

#### Not confirmable before the merge (owner's ruling main-15)

VoiceOver and a real iPhone, real Google and Apple sign-in, TalkBack by swipe: on staging, before the release.

#### What was done

1. **Addressed**: the parity test holds `idx` to 0..n-1. It was seen to fail on a repeated and on a skipped `idx`, and passes restored.
2. **Addressed**: a visit makes three failing requests and three error lines, and three more on each return to the front. Sentry gets fewer: `apps/api` sends at most one event a minute per route from each instance. `RELEASE.md` and the PR give these figures.
3. **Addressed**: the doc comment says so.
4. **Addressed** with the later round: the header of `constants/legal.ts` says to keep the file import-free. This line said so before it was true; the second integration review found it.
5. **Addressed**: `RELEASE.md` says `0005` and `0012` are skipped for good.

### Review Phase (Round 2), after Amendment 1

#### Gemini (COMMENT)
- **Concern**: `constants/legal.ts` has no "import-free" note, though this document said it had. → **Addressed**.
- **Concern**: a comment in `TermsStep.tsx` still says a log-out returns to the guest, and the plan says Amendment 1 awaits approval. → **Addressed**.
- **Concern**: the PR is a draft with a "HELD" line. → **N/A**: the architect lifts both once the reviews are done.

#### Codex (APPROVE)
- No concerns raised.

#### Claude (APPROVE)
- **Concern**: the "HELD" line. → **N/A**, as above.
- **Concern**: the diff is large, with fixes older than #484 in it. → **Rebutted**: each was met on this change's own path, is small, and is its own commit with a test.
- **Concern**: `DEPLOYED_THROUGH` proves nothing. → **N/A**: known (#176). `RELEASE.md` and the PR say what the wrong order costs.
- **Concern**: the API README's row leaves out the 422. → **Addressed**.

### The architect's integration review, at fc4d0d78

1. **A question in a conversation's address did not pass the gate (security).** A guest who had not agreed could open such an address by hand, on an empty conversation of its own, and the question was sent with no card. → **Addressed**: home leaves a one-shot mark for the conversation it made, the question and the account. Without it the question goes through the gate, and nothing is drawn of it until it may go. Seen in Chrome too, also from home, where the hand-off is as before.
2. **"Log in to see this conversation" broke in two on a wide window (app).** → **Addressed**: the phone's gutter was applied at every width.
3. **An inviting placeholder under a conversation nobody can see (app).** → **Addressed**: none while signed out. Typed text is kept.
4. **Leaving with Back while "I agree" is being answered (app).** → **Addressed**: stated in the README and above.
5. **The missing note in `constants/legal.ts` (Gemini lane).** → **Addressed**.
6. **The list of sheets held to the cover rule left out `ShareSheet` (Gemini lane).** → **Addressed**: the sheets are found, not listed, and the scan is tried on planted tags.
7. **Wording from before Amendment 1 (Gemini lane).** → **Addressed**.
8. **A second wait for a status left the first one's timer running (Claude lane).** Not reachable today, but its end would have sent the question from an account whose status is not known. → **Addressed**.
9. **An account's "I agree" could take twenty seconds (Claude lane).** A 409 and the read after it each had their own ten. → **Addressed**: `recordAgreement` is over in ten for both, for every card.
10. **`askGate.test.ts` reset the store through a list of account names (Claude lane).** → **Addressed**: one test-only reset, used by all four suites.
11. **Two comments (Claude lane):** that `openAuthSheet` does nothing while "I agree" is being answered, and why the status query is not keyed on the account. → **Addressed**.
12. **`Token not found or expired` was written in three places (Claude lane).** → **Addressed**: one constant in `require-user.ts`.
13. **`useEffectEvent` is new to this codebase (Claude lane).** → **Addressed**: named in `arch.md`.

`lib/auth/context.tsx` importing `lib/askGate.ts` goes to #535, and a guard on `db:generate` until the contract PR to the architect.

## Lessons Learned

### What Went Well

- Trying `drizzle-kit generate` in a scratch copy during planning showed that a plain generate would have touched the legacy tables, before any file was written.
- Reading the transport while planning found that a 401 retry could record agreement for the *next* account.
- Breaking the code on purpose in phases 3 and 4 found two cases no test covered.

### Challenges Encountered

- **The scope changed with the PR open.** The card at launch was approved and built as specified, and was wrong the first time the user opened the site. The cause was older than the card: the app had always made a guest at launch. No review of the text had asked what a visitor sees in the first second.
- **Ten faults showed only in the platform walks,** with every unit test passing: in phase 5 the first-request race, the focus ring, clipped Arabic on iOS and a wrapped button label; in phase 8 the six listed above, besides the share panel. All are fixed.
- **Two of my own browser checks passed without checking anything.** One compared two empty readings. Looking at the picture showed it.
- **The first test of the first-request race was itself flaky.** It raced new accounts until the email failure had happened five times in 500. How often it happens depends on the machine: 186 of 500 in the first measurement, but only three or four of 500 on a quiet machine, where the test then failed with the fix in place. Rerunning it for the PR review showed this. The replacement forces the failure: the email is held under another id until the insert has failed on it, and that row then becomes the account's own.
- **The replacement was seen to fail without the fix.** With the three new lines of `resolve-user.ts` removed, the forced test failed in all three runs. With them back it passed in every run. The first version had also been seen to fail without them.

- **CI's `api` job failed with every test passing.** Both new Postgres test files dropped their database `WITH (FORCE)` right after `pool.end()`, which returns before its connections have closed. On a slow runner Postgres then killed those connections, and each was an uncaught error. A plain `DROP DATABASE` waits up to five seconds for them. It did not show in 15 local runs; with the close delayed on purpose, `FORCE` gave the same error on all four connections and the plain drop gave none.

### What Would Be Done Differently

- Repeat a race test on a quiet machine before trusting it, and force the interleaving rather than count on chance.
- Run the app in a real browser at the end of the card's phase, not one phase later. The focus ring would have shown at once.
- Put a running first screen in front of the user before building the rest. One look settled what the spec's gates had not.

### Methodology Improvements

- None for the protocol.

## Architecture Updates

- Routed: cold — `arch.md`, frontend section — "The agreement step": the record, the version rule, the cover, that agreement is recorded and not enforced, who is asked when, and that no account is made before a question.
- Routed: cold — `arch.md`, *Identity on `apps/api`* — the own-row lookup after a unique violation, and why the conflict clause is not widened.
- Routed: hot — `arch-critical.md` — the schema-change fact now says a plain `drizzle-kit generate` in `apps/api` is wrong until the contract PR. The map's frontend line names the agreement step. Both are edits to existing lines, so nothing was demoted.

## Lessons Learned Updates

All are in a new section of `lessons-learned.md`, "Agreement to the terms (issue #484)". The hot file's map points to it from an existing line; no hot lesson was added.

- Routed: cold — transport — [From 484] A retry carries the token of whoever is signed in when it is sent.
  - Applies when: a request writes something for one account; does not apply when: the token is bound to the request.
  - Came from: something that went right
- Routed: cold — database — [From 484] `ON CONFLICT (id)` does not cover the row's other unique indexes.
  - Applies when: concurrent inserts of the same row carry a second unique value; does not apply when: the id is the only unique column.
  - Came from: something that went wrong
- Routed: cold — migrations — [From 484] Try the generator in a scratch copy while planning.
  - Applies when: the last snapshot and the schema may differ; does not apply when: they are known to match.
  - Came from: something that went right
- Routed: cold — frontend focus — [From 484] `inert` and focus return depend on order.
  - Applies when: making a mounted app unreachable on the web; does not apply when: the content is unmounted.
  - Came from: something that went wrong
- Routed: cold — frontend text — [From 484] iOS clips Arabic marks above a tight first line.
  - Applies when: Arabic text has a fixed line height on iOS; does not apply when: the line height is the font's own.
  - Came from: something that went wrong
- Routed: cold — phone automation — [From 484] An empty accessibility tree may be a system prompt, and a failed `uiautomator` dump leaves the old file.
  - Applies when: driving a phone from a script; does not apply when: testing by hand.
  - Came from: something that went wrong
- Routed: cold — test databases — [From 484] `pool.end()` in `pg` returns before its connections have closed.
  - Applies when: a test makes and drops its own database; does not apply when: it uses a shared one.
  - Came from: something that went wrong
- Routed: cold — race tests — [From 484] A race test that waits for chance is a flaky test.
  - Applies when: the interleaving has no lock to hold; does not apply when: a held transaction already orders it.
  - Came from: something that went wrong

- Routed: cold — frontend screens — [From 484] A role that changes with focus rebuilds the screen on the web.
  - Applies when: a prop decides which element react-native-web draws; does not apply when: only attributes change.
  - Came from: something that went wrong
- Routed: cold — frontend animation — [From 484] On native an animated style keeps the last value of a key that leaves it, and a collapsing box measures its content as collapsed.
  - Applies when: animating a height that is also measured; does not apply when: the content is laid out absolutely.
  - Came from: something that went wrong
- Routed: cold — frontend animation — [From 484] Try each phone once with animations off.
  - Applies when: a view has an entrance; does not apply when: the view is only animated after it is drawn.
  - Came from: something that went wrong
- Routed: cold — frontend focus — [From 484] React hears no focus event during its own commit.
  - Applies when: giving focus back from an effect's cleanup; does not apply when: doing it from an event or a passive effect.
  - Came from: something that went wrong

## Flaky Tests

- `apps/auth/tests/client-ip.test.ts`, "a client-built x-real-ip list that no edge overwrote": failed once on 2026-12-24 with `fetch failed: other side closed` on the test's own local server, and passed eight times out of eight alone. This branch changes nothing in `apps/auth`. Left running; the architect knows.

The Postgres integration tests skip on a machine without a test database and fail in CI without one. They were run here against a real Postgres.

## Follow-up Items

**Before the merge**: a human applies `0013_terms_acceptances.sql` to staging, as `RELEASE.md` describes.

**After the merge, on staging, before the release**

- One real Google and one real Apple sign-in, each reaching the card and leaving one row.
- VoiceOver, and the walk on a real iPhone.
- TalkBack, stepping through the card by swipe.

**Elsewhere**

- Done in the merge of develop with #532: `AuthSheet`'s two entrances go through `useEntrance`, and the scan has no exceptions.
- #530's gate, which unmounts the app, has to drop a waiting question. Whoever merges second adds that line.
- Other headings with a tight line height probably clip Arabic on iOS too. Passed to the architect.
- Log out has no time limit of its own (#535).
- Two tabs share one storage with no lock: `refresh()`, a dead session and a log-out still write to it without looking (#535). A guest no longer does.
- #524 takes a migration number and journal `idx` after this one.
