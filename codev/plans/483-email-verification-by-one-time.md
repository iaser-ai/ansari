# Plan: Email verification by one-time code, required to sign in

**Specification**: [codev/specs/483-email-verification-by-one-time.md](../specs/483-email-verification-by-one-time.md)

## Executive Summary

The spec's Approach 1: one switch on `apps/auth`, and better-auth's own setting and one-time-code plugin (1.7.29) behind it. No route, ticket or code store of ours. What we write is configuration, four callbacks, the limits, one migration, one operator script, the old layer's new answer, and the app's code step.

Eight phases, each one commit, all in **one pull request**. The new service can be deployed with the switch off at any point after Phase 4's migration, and nobody notices.

- Phases 1 to 3 are the service: marking guests and resets, the rule, the limits.
- Phase 4 is the data: the migration and the operator script.
- Phase 5 is the old clients' layer; 6 and 7 are the app.
- Phase 8 is the production-shaped run and the documents.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "guests_and_resets", "title": "Guests are marked at creation, and a reset proves the address"},
    {"id": "rule_and_code", "title": "The switch, the emailed code and the verify route"},
    {"id": "code_limits", "title": "Limits on codes and tries"},
    {"id": "existing_accounts", "title": "Migration of existing accounts and the operator script"},
    {"id": "legacy_layer", "title": "The old clients' answer while the rule is on"},
    {"id": "app_client", "title": "The app's auth client, session and guests"},
    {"id": "app_code_step", "title": "The code step in the sign-in sheet"},
    {"id": "production_and_docs", "title": "Production-shaped run, release steps and documents"}
  ]
}
```

## Rules the phases share

These answer the six points the architect said they would look for.

### 1. What puts changes to one account's code in order

There is one live code per address: one row in `auth.verification`, whose id better-auth derives from the address (`db/verification.mjs`), so the primary key allows no second. Nothing of ours locks it.

| Two things at once | What decides | Result |
|---|---|---|
| Two tries with the right code | The plugin takes the row with one `DELETE … RETURNING` (`atomicVerifyOTP`, `consumeOne`) | One succeeds, the other gets `INVALID_OTP` |
| A wrong try and the right one | The same | Either the right one succeeds, or it finds no row for a moment and gets `INVALID_OTP`. The account is never marked by a wrong code |
| A wrong try and a new code | The wrong try writes its row back only if no newer one is there | The new code survives |
| Two requests for a code | Our 60-second limit is one atomic upsert (`consumeWindow`); only the request that gets count 1 goes on | One code, one mail |
| Many tries at the bound of 100 | The try is counted by the same upsert **before** the code is checked | The 101st is refused, however they arrive |

**The barrier for the race tests** is a test helper, not a seam in the product: `apps/auth/tests/helpers/hold.ts` wraps the pglite client's `query` and holds the first statement that matches a pattern until the test releases it. It works because better-auth's drizzle adapter opens no transaction unless asked (`config.transaction ?? false`), so a held statement does not block the others. Each race test asserts that the statement was really held, so it cannot pass by never racing.

### 2. Where the stop "in between" is put

With the same helper, at three places:

- **Reset:** hold `update "auth"."account"` (the new password), after the library has deleted the sessions. Sign in with the old password, release, and expect that session to be gone.
- **New code:** make the `insert into "auth"."verification"` fail, after the old row was deleted. Expect no code, today's answer, and a working code on the next request.
- **Verification:** make our deletion of sessions fail after the mark is written. Expect the outcome in *Failures in our callbacks* below.

A restart is a second `createServiceAuth` and `createApp` over the same database.

### 3. Codes in logs and Sentry

- The code exists in plain text in two places only: the request that types it, and the mail. It is stored as an HMAC.
- **Service, Sentry:** `scrubRequestEvent` already keeps only method, path and three headers, and `SERVICE_SENTRY_OPTIONS` keeps no breadcrumbs. Both are allow-lists, so there is no deny list to extend. The tests in `sentry-request-data.test.ts` gain the verify route, with the existing kind of negative control: the same event without the scrub does carry the code.
- **Service, logs:** our lines carry an error's name only. better-auth's lines go through `logBetterAuth`. One test captures every console method through a sign-up, a wrong code, a right code, a failed mail and a database error, and looks for the code, its HMAC and the address.
- **App:** `scrubEvent` rebuilds each event from named fields and drops breadcrumbs. Section 5.

### 4. The clock

`createPerimeterHooks` already takes `now`; `createServiceAuth` does not pass one. It gains `now`, and the test service with it. The 30-day tests move that clock. Tests that need the plugin's own clock too (a code's 10 minutes) fake `Date`, as `limits.test.ts` does.

### 5. The verify request's body

Kept out of Sentry on the service by the scrub above. In the app, the code lives in the sheet's state and in one request body; the `AuthError` it may cause carries a fixed text, a status and a code name such as `INVALID_OTP`, never the body. `scrub.test.ts` gets a marker code placed in a breadcrumb, a request body, an error's message and its cause, and expects none of them.

### 6. One guest predicate

`isGuestAddress(email)` in `packages/auth/src/guest.ts`, exported from `@ansari/auth`. The same file builds the SQL condition from the same pattern (`guestAddressSql(column)`), and every TypeScript reader uses one or the other: creation, the code callback, `grant-admin.ts`, the operator script. Two files cannot import it, the migration and the counting query. A test runs one table of addresses, near-misses included, through the function, the SQL condition, the migration and the counting query, and expects the same answer from all four.

### Failures in our callbacks

- **After a verification** (end the account's sessions): if it fails, the request fails with the service's fixed 500 and is reported. The mark is already written, so the person's next log-in works, but an older session may live on. The callback therefore tries the deletion twice before it gives up.
- **After a reset** (three steps, each on its own): mark the address, end the sessions again, clear the 100. A step that fails is logged by the error's name and reported, never answered: the reset stands. The next steps still run.
- **Sending a code:** better-auth swallows an error here and answers as usual. A limit that cannot be read therefore means no code, never an unlimited one.

## Phase Breakdown

### Phase 1: Guests are marked at creation, and a reset proves the address

**Dependencies**: None

#### Objective

The two marks that hold whether the rule is on or off, so that both are in place before anything reads them.

#### Files to Create / Modify

- `packages/auth/src/guest.ts` (new): the predicate and its SQL form. `A-Z` alone is lower-cased, then the exact pattern.
- `packages/auth/src/index.ts`: `user.create.before` returns `emailVerified: true` for a guest address; `emailAndPassword.onPasswordReset`; exports; a new extension `afterPasswordReset`, used in Phase 3.
- `packages/auth/src/users.ts`: `markEmailVerified(db, userId)` and `deleteSessions(db, userId)`.
- `apps/auth/scripts/grant-admin.ts`: a guest address is warned about although marked; its comments on verification.
- `apps/auth/tests/helpers/hold.ts` (new), `apps/auth/tests/helpers/service.ts`: an optional wrapper around the database client.
- Tests: `packages/auth/tests/unit/guest.test.ts` (new), `packages/auth/tests/config/sign-up.test.ts`, `apps/auth/tests/reset.test.ts`, `apps/auth/tests/grant-admin.test.ts`.

#### Deliverables

- [ ] A guest's row is marked at creation; nobody else's is
- [ ] A completed reset marks the address and ends the sessions a second time
- [ ] `grant-admin.ts` warns about guests
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Nine characters, eleven, another domain, a suffix, a sub-address, and a look-alike letter are not marked. A look-alike that the address check refuses first is tested on the predicate directly.
- [ ] A session made between the library's clean-up and the new password is gone after the reset.
- [ ] If the mark cannot be written, the reset still answers 200 and the new password signs in (rule off).
- [ ] Sign-up and sign-in answers are otherwise unchanged; build and tests pass.

#### Test Plan

pglite through the packages' existing helpers. The reset race uses `hold.ts`.

### Phase 2: The switch, the emailed code and the verify route

**Dependencies**: Phase 1

#### Objective

With the switch on, no session for an unverified password account, and a code that proves the address. With it off, today's behaviour exactly.

#### Files to Create / Modify

- `packages/auth/src/env.ts`: `EMAIL_VERIFICATION_REQUIRED`, `true` or `false`. Anything else is refused everywhere; missing is refused under `NODE_ENV=production` and means `false` elsewhere. The error names the variable, never its value.
- `packages/auth/src/verification.ts` (new): the plugin's options (6 digits, 10 minutes, 3 tries, no sign-up through it), the HMAC with a label of its own under `BETTER_AUTH_SECRET`, and the callback that sends.
- `packages/auth/src/code-email.ts` (new): sender, subject and text, as section 4 of the spec has them. `packages/auth/src/reset-email.ts`: the shared layout and escaping move to where both can use them.
- `packages/auth/src/index.ts`:
  - `requireEmailVerification`, `sendOnSignUp` and `sendOnSignIn` follow the switch; `autoSignInAfterVerification: false` is written out.
  - `sendVerificationEmail` ignores the link it is handed. It stops for a verified, guest or reserved address, asks the new extension `mayIssueCode(email, request)`, and then calls the plugin's own send function in process. The mail is not awaited, as with resets.
  - `afterEmailVerification` ends the account's sessions.
  - The plugin's paths are read from the plugin, as the admin and api-key paths are. All are refused but `/email-otp/verify-email`, which is refused too while the rule is off. A route a later version adds is refused by default.
  - The refused list becomes a function of the switch; the comments that say no address is ever verified are corrected.
- `apps/auth/src/middleware/blocked-paths.ts`, `apps/auth/src/app.ts`: the middleware is built from that list. `apps/auth/src/index.ts`: one line at start with the switch's state.
- `turbo.json` (`globalEnv`), `apps/auth/.env.example`, `apps/auth/.env.ci`: the variable.
- `packages/auth/tests/helpers/auth-db.ts`, `apps/auth/tests/helpers/service.ts`: `false` by default, an option to turn it on, and a restart over the same database.
- Tests, new: `packages/auth/tests/config/verification.test.ts`, `packages/auth/tests/config/session-sources.test.ts`, `packages/auth/tests/unit/code-email.test.ts`, `apps/auth/tests/email-verification.test.ts`, `apps/auth/tests/verification-races.test.ts`.
- Tests, changed: `routes.test.ts` (53 routes become 62; the plugin's two server-only functions), `options.test.ts`, `sign-up.test.ts`, `blocked-paths.test.ts`, `environment.test.ts`, `env-templates.test.ts`, `secrets.test.ts`, `sentry-request-data.test.ts`, and every test that sets `NODE_ENV=production` (`server-errors-sentry.test.ts`, `service-keys-no-dsn.test.ts`).

#### Deliverables

- [ ] The switch, the plugin, the mail, the one open route
- [ ] The list of every way a session is made, each with its rule
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Rule on: sign-up answers 200 with `token: null`; the right password on an unverified account answers 403 `EMAIL_NOT_VERIFIED`; neither has a `Set-Cookie`. A trigger on `auth.session` in the test database records every insert, so "at no moment" is checked and not only the end state.
- [ ] Rule off: the same requests answer as before this work, and the verify route is an empty 404 in every spelling.
- [ ] A wrong password gives the same bytes for an unverified, a verified and an unknown address.
- [ ] Verify answers `token: null` with no cookie; the log-in that follows gives the session. Turning `autoSignInAfterVerification` on fails a test.
- [ ] The right code works once. Wrong, expired, replaced and reused codes do not, nor the right one after 3 wrong. A code starting with 0 works (a row is stored for it with the real HMAC).
- [ ] Hashing all million codes without the secret matches no stored value.
- [ ] No mail contains a link to verify; a code is mailed for no wrong password, unknown address or guest, and for no Google or Apple sign-up.
- [ ] Verifying changes only `email_verified` and `updated_at`, ends the other sessions, and leaves a pending reset link working.
- [ ] With the rule on, a taken address still answers 409.

#### Test Plan

- **Session sources:** the test scans the installed better-auth and its two plugin packages for calls that make a session, and our own source for the same and for writes to `auth.session`. It compares the files found with a written list that gives each its route and its rule, or says that the plugin is not installed. Today that is sign-in, sign-up, Google and Apple, change-password, verification by link, admin impersonation and the code plugin in the library, and the WhatsApp exchange in ours. A planted call in a sample must be reported.
- **Races:** the first four rows of the table above. Two devices; a banned account; an account deleted while the step is open.
- **Spellings:** `pathVariants` for all nine plugin routes. While the verify route is open, a variant either answers 404 or is the route itself and is counted as such.

### Phase 3: Limits on codes and tries

**Dependencies**: Phase 2

#### Objective

The table in section 4 of the spec, and the two ways out of it.

#### Files to Create / Modify

- `packages/auth/src/limits.ts`: codes per address (60 s, hour, day), codes per IP, the alert, tries per address (100 in 30 days) and verify attempts per IP. All go into `LONGEST_WINDOW`; the verify route joins `ROUTER_RULES` with 10 a minute.
- `packages/auth/src/rate-limit-store.ts`: `clearWindow(db, key)`.
- `apps/auth/src/limits/code-limiter.ts` (new): `mayIssueCode`, the count of tries, and the clearing after a reset.
- `apps/auth/src/limits/email-limiter.ts`: `EMAIL_NOT_VERIFIED` is not a failed sign-in; the verify route's count is called from `before`.
- `apps/auth/src/app.ts`: passes the limiter, the alert and `now`. `apps/auth/src/alerts.ts`: the volume alert, counts only.
- Tests: `apps/auth/tests/verification-limits.test.ts` (new), `limits.test.ts`, `client-ip.test.ts`, `public-face.test.ts`, `packages/auth/tests/config/rate-limit.test.ts`, `rate-limit-store.test.ts` (which pins the longest window at one hour).

#### How a code is allowed

1. Look, without counting, at the 100, the day, the hour and the IP. At any limit: stop.
2. Count the 60-second window. Only the request that gets 1 goes on. This is what keeps two requests from both passing.
3. Count the hour, the day and the IP, and check each again. The IP can be passed by two addresses at once, so it is the one that this second look is for.
4. Count towards the alert, and send.

A refused request therefore spends nothing of the hour or the day, so logging in often does not use up a person's codes.

#### Deliverables

- [ ] Every limit in the table, and its release
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Each limit binds at its number and releases after its window. At a limit the answer is unchanged, nothing is issued and the live code still works.
- [ ] 100 tries, twenty of them sent together, then: no code is sent, and the right code gets 403 `TOO_MANY_ATTEMPTS`, also after a restart and on a second instance over the same database. A reset request changes nothing; a completed reset clears it.
- [ ] A row 29 days old survives better-auth's pruning; one past 30 days no longer counts.
- [ ] Ten log-ins that answer `EMAIL_NOT_VERIFIED` leave the address unlocked and raise no failed-sign-in alert. Five wrong passwords still lock it.
- [ ] A forged `X-Forwarded-For` or a doubled `X-Real-IP` changes no per-IP count.
- [ ] No path the old layer calls has gained a per-IP rule.

#### Test Plan

The injected clock for windows, `Promise.all` for tries at the same moment. **Measurement:** rows in `auth.rate_limit` are now kept 30 days, not an hour. I fill the table with 200,000 rows and time a count, the pruning and the list-walk query before and after, and record the numbers in the thread. If a sign-in gets noticeably slower, I stop and tell the architect.

### Phase 4: Migration of existing accounts and the operator script

**Dependencies**: Phase 1 (the predicate)

#### Objective

Existing accounts stop claiming a proof nobody gave, in a way that can be counted first, undone, and not run twice.

#### Files to Create / Modify

- `packages/auth/src/schema.ts`: `email_verification_cleared`: `user_id` (primary key, deleted with the account) and `cleared_at`. Nothing else.
- `packages/auth/drizzle/0002_email_verification.sql`, its snapshot and the journal: generated by `drizzle-kit generate` for the table, then two reviewed data statements added by hand:
  1. in one statement, clear the mark on accounts that have it, have no Google or Apple identity and are not guests, and write their ids to the table;
  2. set the mark on every guest address.
- `apps/auth/scripts/email-verification/counts.sql` (new): the four counts, read-only, run with `psql` before the migration, when the deployed service does not have our script yet.
- `apps/auth/scripts/email-verification.ts` (new), run in the service's shell like `grant-admin.ts`:

| Command | Does | Refuses |
|---|---|---|
| `mark-guests` | false to true on guest addresses; any number of times | never |
| `undo` | shows the number; with `--confirm`, restores recorded accounts that are still unverified | unless the setting is literally `false` |
| `end-sessions` | shows how many unverified password accounts have a live session, and how many sessions; with `--confirm`, ends them. `--limit <n>` takes that many accounts, for batches | `--confirm` unless the setting is literally `true` |

  The number `end-sessions` shows is also the one the release needs for the mail service's daily limit.
- `apps/auth/scripts/cutover/auth-journal.mjs`: it refuses any statement it does not know, and this migration has two. It learns `UPDATE` and `WITH … UPDATE`, and only in a migration that also creates something it can check.
- `apps/auth/scripts/cutover/README.md`: a copy made after `0002` writes marks without proof, so it must be followed by clearing them.
- Tests: `packages/auth/tests/migration/email-verification.test.ts` (new), `apps/auth/tests/email-verification-script.test.ts` (new), `auth-journal-parity.test.ts`, `auth-schema.test.ts`, `cutover/auth-journal.test.ts`, `cutover/copy.test.ts`.

`AUTH_DEPLOYED_THROUGH` stays at `0001`: it says what a person has applied in production. The service reads nothing from the new table, so its test on the deployed journal goes on passing.

#### What is atomic, and what survives

The migration is applied with `--single-transaction`, so all of it happens or none. A second run fails at `CREATE TABLE`, before it touches a row. Each script command is one statement, so a stop leaves it done or not done, and it can be run again.

#### Acceptance Criteria

- [ ] On pglite, built through `0001` and filled with every kind of account (copied, administrator, guest of both forms, Google, Apple, password with Google, WhatsApp, service, new unverified, verified without a password): the right ones are cleared and recorded, guests are marked, the rest and every other column and session are untouched.
- [ ] The counts before match what the migration then does.
- [ ] A second run fails and changes nothing.
- [ ] `undo` refuses with the setting `true`, missing or misspelt; restores exactly the recorded accounts still unverified; leaves guests marked.
- [ ] `end-sessions` ends no session of a guest, verified, Google, Apple or WhatsApp account.

#### Test Plan

Every statement on pglite, which is a real Postgres engine. The refusals are tested on the exact setting and on near-misses such as `False` and an empty value.

### Phase 5: The old clients' answer while the rule is on

**Dependencies**: Phase 2

#### Objective

An old client's unverified user is told what to do, and an old client's guest notices nothing.

#### Files to Create / Modify

- `apps/api/lib/auth-service/legacy.ts`: `signUp` reads a 200 without a token. Not verified: a new result, `unverified`. Verified, which is a guest: it logs in with the same address and password and returns that session. `signIn` turns a 403 `EMAIL_NOT_VERIFIED` into `unverified`; every other 4xx stays the generic refusal.
- `apps/api/src/app/api/v2/users/{login,register}/route.ts`: `unverified` is a 403 with a `detail` that says to open the new Ansari app and confirm the email. No app row is written for a registration that got no session; it is made on first use, as for any account.
- `apps/api/tests/contract/harness.ts` (not pinned): an option for the rule, and turning it on and off over the same database.
- Tests: `apps/api/tests/contract/verification-rule.test.ts` (new), `apps/api/tests/auth/auth-service-client.test.ts`.

#### Acceptance Criteria

- [ ] The three frozen hashes in `contract-frozen.test.ts` are unmoved, and the contract suite passes unedited.
- [ ] Rule on, log-in and registration: an unverified account gets the 403, a verified one signs in, a guest registers and returns as today. No session row is written for the first.
- [ ] One run: an unverified user logs in, the rule goes on, their refresh works, their next log-in is refused, the rule goes off, they log in.
- [ ] A 200 without a token and without a readable `emailVerified` is an outage (503), as an unreadable answer is today.

#### Test Plan

The real `apps/auth` behind the real routes, as the contract suite does; a stub only for answers the real service never gives.

### Phase 6: The app's auth client, session and guests

**Dependencies**: Phase 2

#### Objective

Everything below the screen: the two new answers, the verify call, and guests that go on working against the old service and the new.

#### Files to Create / Modify

- `apps/frontend/lib/api/wire-schemas.ts`: the sign-up answer (token or null, `emailVerified`) and the verify answer.
- `apps/frontend/lib/auth/api.ts`:
  - `signUp`: with a token, as today. Without one and verified (a guest), it logs in at once. Without one and unverified, it fails with an `AuthError` that carries `EMAIL_NOT_VERIFIED`, the same code a refused log-in carries, so one function, `needsCode(error)`, recognises both.
  - `verifyEmail(email, code)`. Its texts are fixed and chosen from the code and status, as for Google and Apple: the server's "Invalid OTP" is never shown.
- `apps/frontend/lib/auth/context.tsx`: `confirmEmail(email, password, code)` verifies and then logs in, inside **one** attempt. So a sign-in started after the tap wins, by the rule that is there already.
- `apps/frontend/lib/auth/error-text.ts` and the English catalogue: the new texts.
- Tests: `lib/auth/api.test.ts`, `context.test.tsx`, `last-started.test.tsx`, `copy-keys.test.ts`, `lib/sentry/scrub.test.ts`, and `apps/auth/tests/frontend-client.test.ts`, which runs this client against the real service.

`useGuestSession.ts` does not change: the second request is inside `signUp`, and its retry already covers a sign-up whose log-in failed. A test shows that.

#### Acceptance Criteria

- [ ] Against the real service with the rule on, over both transports: sign-up needs a code, a wrong one is refused, the right one signs in; a guest signs up and returns with none.
- [ ] Against the service with the rule off: as today, with no extra request.
- [ ] If the code was accepted and the log-in after it failed, the error says so (its endpoint is the log-in), so the screen need not ask for a used code again.
- [ ] A guest stays the session until the new account's is in place, and when the person gives up.
- [ ] No report contains the code.

#### Test Plan

As listed. No test touches a hosted environment.

### Phase 7: The code step in the sign-in sheet

**Dependencies**: Phase 6

#### Objective

The step of section 2 of the spec, on web and phones, in eight languages.

#### Files to Create / Modify

- `apps/frontend/components/AuthCodeStep.tsx` (new): the address, one code field, the confirm button, "Send a new code" with its wait, Forgot password, and the way back.
- `apps/frontend/components/AuthSheet.tsx`: shows the step when `needsCode` says so, from sign-up or log-in, with the line for each. It keeps the address and password it holds already. Google and Apple are not shown on the step.
- `apps/frontend/lib/auth/code-digits.ts` (new): what is typed or pasted becomes at most six digits. Spaces and dashes go, and Arabic and Persian digits become 0-9, since those keyboards type them.
- `apps/frontend/locales/*/auth.json`, `_provenance.json` (new keys as `draft`) and `locales/review/*.md`, regenerated by the existing script.
- Tests: `components/AuthSheet.code.test.tsx` (new), `components/AuthSheet.native.test.tsx`, `lib/auth/code-digits.test.ts` (new), and the existing catalogue, literal and direction scans.

#### How the step behaves

- **Forgot password is always shown on the step.** The spec asks for it from the first refused code at the latest, and the line about no code arriving names it from the start.
- **"Send a new code" is the log-in made again.** It waits 60 seconds from the last request. If the log-in succeeds, because another device verified meanwhile or an answer was lost, the person is simply signed in.
- **Code accepted, log-in failed:** the step says so and its button only logs in.
- **Nothing is sent by itself at the sixth digit.** With three tries, a slip should not cost one.
- **Closing** ends the step, and the next opening starts at the form. A code already submitted is treated like any submitted log-in today: if it succeeds, the person is signed in.
- The field is one field, left to right in every language, with the platform's one-time-code autofill.

#### Acceptance Criteria

- [ ] Sign-up and log-in reach the step; the right code closes the sheet signed in; the agreement step follows as today.
- [ ] Forgot password is there after a refused code, whatever the refusal says: `INVALID_OTP`, `OTP_EXPIRED`, `TOO_MANY_ATTEMPTS`, a 429.
- [ ] Closing and reloading sign nobody in; logging in again brings the step back.
- [ ] The app against a service with the rule off never shows the step.
- [ ] Every string is in the eight catalogues, and the scans pass.

#### Test Plan

- jsdom for behaviour, with fake timers for the wait.
- By hand, against a local service with the rule on and a real mailbox: sign-up, log-in, resend, expiry, reload, paste, autofill, right to left, and the largest font setting, on web, an iPhone and an Android phone. Simulators first, for layout and input. **This needs a mail key for a test sender and two real phones.** If I have neither by then, I say so and ask the architect; I do not tick the criterion from a simulator.

### Phase 8: Production-shaped run, release steps and documents

**Dependencies**: Phases 1 to 7

#### Objective

Show it in the shape it will run in, and write down what a person does and when.

#### Files to Create / Modify

- `apps/auth/scripts/probes/environment-boot-probe.ts`: the setting `true`, `false`, missing, empty and misspelt, each as a real process with `NODE_ENV=production`. `exchange-outage-probe.ts`: the variable.
- `apps/auth/scripts/probes/verification-outage-probe.ts` (new), on the pattern of the exchange's: the rule on, a real Postgres, stopped under the running service. Sign-in and verify give the fixed error, never a session, and work again when it is back.
- `RELEASE.md`: *The email verification release (#483)*, below.
- `docs/self-hosting.md`, `packages/auth/README.md` (the table, `0002`, the 30-day rows), `docs/cutover/service-keys-runbook.md` where it lists the journal, if it does.
- `codev/resources/arch.md` and `arch-critical.md`: the switch; that before launch signed in does not mean verified; that the mark is never proof for #475 or for an administrator; the second per-IP rule on `apps/auth`. The always-read file is full, so existing facts are edited, not added to.
- Pinned text in `apps/api/tests/self-hosting-docs.test.ts`, if the documents move it.

#### The release section, in order

For each environment:

1. Run `counts.sql`. If any account to be cleared has no password, stop and decide.
2. Apply `0002` to the **auth** database with both flags, and record it.
3. Set `EMAIL_VERIFICATION_REQUIRED=false` on `apps/auth`, then deploy the services in any order. **On staging this comes before the pull request merges**, since staging deploys on merge.
4. On staging, once all three are up: `mark-guests`, set `true`, and make the three checks.

Before the switch goes on in production, on launch day:

5. The owner names the shared accounts (D5), or says there are none. Each of those and each administrator resets its password; `grant-admin.ts <email>` shows the mark.
6. Check that marketing mail does not use the address codes come from. If it does, change the constant first.
7. Compare the number `end-sessions` shows with the mail service's daily limit: the limit must be at least twice that. Send a test mail.
8. `mark-guests`, set `true`, and the three checks: an old client is refused with the right text, a new sign-up gets its code, an administrator logs in.
9. `end-sessions --confirm`, at once or in batches over some days (D3).

Going back: set `false`. `undo` only if the marks must return as well.

#### Acceptance Criteria

- [ ] Both probes pass, and their output is in the thread.
- [ ] `porch`'s build and test checks pass on the whole repository.
- [ ] No document still says that Ansari verifies no address. Found by a search, with the hits listed.

#### Test Plan

The probes on a local, throwaway Postgres. The migration once more on that same database with `psql` and both flags, twice, to see the second run refused.

## Where each success criterion is tested

| Criterion in the spec | Test |
|---|---|
| No token, cookie or session row with the rule on, direct | `apps/auth/tests/email-verification.test.ts` |
| The same through the layer; legacy 403; guests through the layer | `apps/api/tests/contract/verification-rule.test.ts` |
| Rule off: as today, direct and through the layer | `email-verification.test.ts`; the unedited contract suite |
| Every way to make a session is listed | `packages/auth/tests/config/session-sources.test.ts` |
| Frozen hashes unmoved | `contract-frozen.test.ts` |
| Production needs the setting | `environment.test.ts`; the boot probe |
| Same bytes for a wrong password | `email-verification.test.ts` |
| Verify gives no token or cookie; auto sign-in stays off | `packages/auth/tests/config/verification.test.ts` |
| Codes only at a sign-up or a right password | `email-verification.test.ts` |
| Limits bind and release; the live code survives; ten log-ins do not lock; the 100 | `verification-limits.test.ts` |
| Forgot password after the first refused code | `AuthSheet.code.test.tsx` |
| No link in any mail; the mail's text and sender | `code-email.test.ts`, `email-verification.test.ts`; the sender's use by marketing is release step 6 |
| `grant-admin.ts` warns about a guest | `grant-admin.test.ts` |
| A code starting with 0; works once; wrong, expired, replaced, reused | `verification.test.ts` |
| Two at once; a new code during a try | `verification-races.test.ts` |
| Verification ends other sessions; changes two columns; a reset link survives | `email-verification.test.ts` |
| The session made during a reset; a reset marks, rule on and off | `reset.test.ts`; through the layer in `verification-rule.test.ts` |
| Forged or doubled IP headers | `client-ip.test.ts` |
| D3: which sessions end | `email-verification-script.test.ts` |
| Taken address answers 409 | `email-verification.test.ts` |
| Codes are not in the database, logs or Sentry | `verification.test.ts`, `secrets.test.ts`, `sentry-request-data.test.ts`, the app's `scrub.test.ts` |
| Route inventory and spellings | `routes.test.ts`, `blocked-paths.test.ts` |
| Migration, counts, undo, marking again | `packages/auth/tests/migration/email-verification.test.ts`, `email-verification-script.test.ts` |
| Guests in the app, near-misses | `frontend-client.test.ts`, `guest.test.ts` |
| Real devices and a real mailbox | Phase 7, by hand, written in the thread |

The spec's 19 scenarios are in the same files. Scenario 18 (database stopped) is the outage probe, 19 (restart) is in `verification-limits.test.ts`.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A better-auth update changes the order of its steps, and a session or a mail appears where it should not | Medium | High | The version is pinned; the session list, the route list and the insert trigger fail loudly |
| The switch is turned on where the migration was never applied: copied accounts still count as verified and are never asked | Low | High | The release section applies it before the deploy. The service does not check it at start, to add no new reason for it not to start; the architect may prefer that it does |
| 30 days of rows slow `auth.rate_limit` | Low | Medium | Measured in Phase 3 |
| A callback fails silently, since the library swallows errors there | Medium | Medium | No code rather than an unlimited one; the alert on volume does not show a drop, so the three checks after the switch do |
| The code step breaks a sheet that also holds Google and Apple | Medium | Medium | The step is a file of its own; the existing sheet tests stay unedited |
| Phones or a mail key are not at hand | Medium | Medium | Asked for at the start of Phase 7, not at its end |

## Documentation Updates

`RELEASE.md`, `docs/self-hosting.md`, `packages/auth/README.md`, the cutover script's README, `codev/resources/arch.md`, `arch-critical.md`. Lessons go in with the review.
