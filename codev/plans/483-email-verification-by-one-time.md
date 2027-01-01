# Plan: Email verification by one-time code, required to sign in

**Specification**: [codev/specs/483-email-verification-by-one-time.md](../specs/483-email-verification-by-one-time.md)

## Executive Summary

The spec's Approach 1: one switch on `apps/auth`, and better-auth's own setting and one-time-code plugin (1.7.29) behind it. No route, ticket or code store of ours. What we write is configuration, four callbacks, the limits, one migration, one operator script, the old layer's new answer, and the app's code step.

Nine phases, each one commit, all in **one pull request**. A second, small one follows after production's migration: it moves `AUTH_DEPLOYED_THROUGH` and adds the apply line. The new service can be deployed with the switch off once Phase 5's migration is applied, and nobody notices.

- Phases 1 to 4 are the service: marking guests and resets, the setting, the rule, the limits.
- Phase 5 is the data: the migration and the operator script.
- Phase 6 is the old clients' layer; 7 and 8 are the app.
- Phase 9 is the production-shaped run and the documents.

### Where this departs from the spec as first approved

Each is from a review or from the architect, and is part of what is being approved here. The spec's text was amended to match on 2026-12-26, with a dated note at each place; the first column is what the owner approved before that.

| The spec says | This plan does | Why |
|---|---|---|
| A verification ends the other sessions, in the callback after it | In the callback just before the mark | A failure leaves the account unverified, not proven with a stranger's session in it |
| The migration can be undone by a script | No undo command. The table of cleared ids stays, so a reversal can be written and reviewed by hand | After an undo, the rule turned on again would leave every restored mark standing for good. Going back is the switch alone |
| Old rows of `auth.rate_limit` are kept 30 days instead of one hour | Only the rows that count a longer window are kept that long | Otherwise every client IP address would be kept for a month |
| (nothing) | The service refuses to start with the rule on and the migration missing | Copied accounts would count as proven, and nobody would see it |

### What the pull request's description says first

These two points come before anything else in it, since `RELEASE.md` arrives only with the merge:

1. **Before the merge, on staging:** run the counts, apply `0003`, set `EMAIL_VERIFICATION_REQUIRED=false`. Without the variable the new service does not start, and staging deploys on merge.
2. **No commit below the tip may be deployed or cherry-picked.** Until Phase 5, the setting `true` has no limits or no check of the migration.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "guests_and_resets", "title": "Guests are marked at creation, and a reset proves the address"},
    {"id": "switch_setting", "title": "The setting, read and required but not yet used"},
    {"id": "rule_and_code", "title": "The rule, the emailed code and the verify route"},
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
| A used code and a wrong try at the same moment | A try writes a row back only if it took one | The used code does not come back |
| Two requests for a code | Our 60-second limit is one atomic upsert (`consumeWindow`); only the request that gets count 1 goes on | One code, one mail |
| Many tries at the bound of 100 | The try is counted by the same upsert **before** the code is checked | The 101st is refused, however they arrive |
| A wrong try and one that looks for the code while the row is away (*added 2027-01-01*) | A try that finds no live code is answered by our hook and never reaches the plugin's check | It gets `INVALID_OTP`, is not counted, uses nothing up, and the same code works on the next try |

**The barrier for the race tests** is a test helper, not a seam in the product: `apps/auth/tests/helpers/hold.ts` wraps the pglite client's `query` and holds the first statement that matches a pattern until the test releases it. It works because better-auth's drizzle adapter opens no transaction unless asked (`config.transaction ?? false`), so a held statement does not block the others. Each race test asserts that the statement was really held, so it cannot pass by never racing.

**One pglite connection puts requests in a row**, so the races that rest on the database's own atomicity (two requests for a code, the last place of an IP, tries at the bound of 100) run on a real Postgres with separate connections: `apps/auth/tests/verification.postgres.integration.test.ts`. It follows `apps/api`'s tests of that kind: a database of its own under `POSTGRES_TEST_URL`, skipped locally without it, and failing in CI without it. The `auth` job in `ci.yml` gets the Postgres service that the `api` job has, and `apps/auth/turbo.json` declares the variable and `CI`. I run it locally on a throwaway Postgres before each commit that touches it.

One more test asks for two codes at once and expects one row for the address, under the id better-auth 1.7.29 derives. A library update that changes how the id is made then fails.

### 2. Where the stop "in between" is put

With the same helper, at three places:

- **Reset:** hold `update "auth"."account"` (the new password), after the library has deleted the sessions. Sign in with the old password, release, and expect that session to be gone.
- **New code:** make the `insert into "auth"."verification"` fail, after the old row was deleted. Expect no code, today's answer, and a working code on the next request (from Phase 4 on, after the 60 seconds, so that test moves the clock).
- **Verification:** make our deletion of sessions fail. Expect no mark, as *Failures in our callbacks* says below.

A restart is a second `createServiceAuth` and `createApp` over the same database.

### 3. Codes in logs and Sentry

- The code exists in plain text in two places only: the request that types it, and the mail. It is stored as an HMAC.
- **Service, Sentry:** `scrubRequestEvent` already keeps only method, path and three headers, and `SERVICE_SENTRY_OPTIONS` keeps no breadcrumbs. Both are allow-lists, so there is no deny list to extend. The tests in `sentry-request-data.test.ts` gain the verify route, with the existing kind of negative control: the same event without the scrub does carry the code.
- **Service, logs:** our lines carry an error's name only. better-auth's lines go through `logBetterAuth`. One test captures every console method through a sign-up, a wrong code, a right code, a failed mail and a database error, and looks for the code, its HMAC and the address.
- **App:** `scrubEvent` rebuilds each event from named fields and drops breadcrumbs. Section 5.

### 4. The clock

One clock: `Date.now()`, read at each call. The library reads it for a code's 10 minutes and for its pruning. Ours reads it through the `now` that `createPerimeterHooks` already takes, which `createServiceAuth` gains and passes on; its default becomes `() => Date.now()`, since a reference taken at start would miss a clock faked later. Tests fake `Date`, as `limits.test.ts` does, and so move both together. The pruning test first shows that a row past 30 days **is** deleted, so it cannot pass because the pruning never ran.

### 5. The verify request's body

Kept out of Sentry on the service by the scrub above. In the app, the code lives in the sheet's state and in one request body; the `AuthError` it may cause carries a fixed text, a status and a code name such as `INVALID_OTP`, never the body. `scrub.test.ts` gets a marker code placed in a breadcrumb, a request body, an error's message and its cause, and expects none of them.

### 6. One guest predicate

`isGuestAddress(email)` in `packages/types/src/guest-address.ts`, exported as `@ansari/types/guest-address`. It lives there because `apps/api` needs it too and may not import `@ansari/auth`. `packages/auth/src/guest.ts` builds the SQL condition from the same pattern (`guestAddressSql(column)`). Every service reader uses one or the other: creation, the code callback, `grant-admin.ts`, the operator script, the old clients' layer. Three SQL files cannot import it: the migration, the counting query and the cutover's import. A test runs one table of addresses, near-misses included, through the function, the SQL condition and those three, and expects the same answer from all. The app's own `generateGuestCredentials()` is run through the predicate too, since it is the one maker of guests that can still change. The app cannot import the package, so its own check (Phase 7) sits beside that generator, and the same table is run through it.

### Failures in our callbacks

- **A verification ends the account's sessions first, then marks it**, in `beforeEmailVerification`: the library awaits it after it has taken the code and before it writes the mark.
  - Its first line: an account that is already verified is left alone. The library does not stop for one, so a person who reset their password and then typed a code that was still live would lose the session they had just made.
  - If the deletion fails, the request fails with the fixed 500 and the account stays unverified. The code is used by then, so the person has to ask for a new one.
  - Between the two, no sign-in and no sign-up gives an unverified password account a session while the rule is on. The WhatsApp exchange makes sessions too, but for accounts without a password, and a test shows that no path issues a code for such an account. Impersonation is refused over HTTP.
- **After a reset** (three steps, each on its own): mark the address, end the sessions again, clear the 100. A step that fails is logged by the error's name and sent to the service's one reporter, never answered: the reset stands. The next steps still run.
- **Sending a code:** better-auth swallows an error here and answers as usual. A limit that cannot be read therefore means no code, never an unlimited one.

## Phase Breakdown

### Phase 1: Guests are marked at creation, and a reset proves the address

**Dependencies**: None

#### Objective

The two marks that hold whether the rule is on or off, so that both are in place before anything reads them.

#### Files to Create / Modify

- `packages/types/src/guest-address.ts` (new) and that package's `exports`: the predicate. `A-Z` alone is lower-cased, then the exact pattern. `packages/auth/src/guest.ts` (new): its SQL form.
- `packages/auth/src/index.ts`: `user.create.before` returns `emailVerified: true` for a guest address; `emailAndPassword.onPasswordReset`; exports; two new extensions: `report`, so that a failed step reaches the service's reporter (today only the social part is given it), and `afterPasswordReset`, used in Phase 4.
- `apps/auth/src/app.ts`: passes the reporter.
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
- [ ] `emailVerified` or `email_verified` sent in a sign-up body changes nothing. No open route takes profile fields; the refused ones stay refused.
- [ ] If the mark cannot be written, the reset still answers 200 and the new password signs in (rule off).
- [ ] Sign-up and sign-in answers are otherwise unchanged; build and tests pass.

#### Test Plan

pglite through the packages' existing helpers. The reset race uses `hold.ts`.

### Phase 2: The setting, read and required but not yet used

**Dependencies**: None

#### Objective

The variable in every place that must know it, in a commit that changes no behaviour, so that the next one holds only the rule.

#### Files to Create / Modify

- `packages/auth/src/env.ts`: `EMAIL_VERIFICATION_REQUIRED`, `true` or `false`. Anything else is refused everywhere; missing is refused under `NODE_ENV=production` and means `false` elsewhere. The error names the variable, never its value.
- `apps/auth/src/index.ts`: one line at start with its state.
- `turbo.json` (`globalEnv`), `apps/auth/.env.example`, `apps/auth/.env.ci`.
- `packages/auth/tests/helpers/auth-db.ts`, `apps/auth/tests/helpers/service.ts`: `false` by default, an option to turn it on, and a restart over the same database.
- Tests: `environment.test.ts`, `env-templates.test.ts`, and those that set `NODE_ENV=production` (`server-errors-sentry.test.ts`, `service-keys-no-dsn.test.ts`). `apps/auth/scripts/probes/exchange-outage-probe.ts` and `environment-boot-probe.ts` set it too.

#### Deliverables

- [ ] The setting, and tests for it

#### Acceptance Criteria

- [ ] In production mode: `true` and `false` parse; missing, empty, `True`, `1` and `yes` are refused by name.
- [ ] Every other test passes unedited.

#### Test Plan

The schema directly, and `getEnv` as the service calls it. The real processes are in Phase 9.

### Phase 3: The rule, the emailed code and the verify route

**Dependencies**: Phases 1 and 2

#### Objective

With the switch on, no session for an unverified password account, and a code that proves the address. With it off, today's behaviour exactly.

#### Files to Create / Modify

- `packages/auth/src/verification.ts` (new): the plugin's options, each written out and pinned by a test, since the library's own lifetime is 5 minutes and not 10: 6 digits, `expiresIn: 600`, `allowedAttempts: 3`, no sign-up through it, and `overrideDefaultEmailVerification` and `sendVerificationOnSignUp` off, as either would send codes past our checks, the HMAC with a label of its own under `BETTER_AUTH_SECRET`, and the callback that sends.
- `packages/auth/src/code-email.ts` (new): sender, subject and text, as section 4 of the spec has them, and section 7's sentence for people on an old client: if you started in an older Ansari app or on the old website, open the new Ansari app and log in there. Every code mail carries it, since the service cannot tell who asked. `packages/auth/src/reset-email.ts`: the shared layout and escaping move to where both can use them.
- `packages/auth/src/index.ts`:
  - `requireEmailVerification`, `sendOnSignUp` and `sendOnSignIn` follow the switch; `autoSignInAfterVerification: false` is written out.
  - `sendVerificationEmail` is not set at all while the rule is off. On, it ignores the link it is handed. It stops for a verified, guest or reserved address, asks the new extension `mayIssueCode(email, request)`, and then calls the plugin's own send function in process. The mail is not awaited, as with resets.
  - `beforeEmailVerification` returns at once for a verified account, and otherwise ends its sessions.
  - The verify route gets the origin check that sign-in has. The plugin puts none on it, so any web page could spend a stranger's tries from its visitors' browsers. It runs first, so a refused origin counts nothing. The app on a phone sends no origin and passes, as at sign-in.
  - The plugin's paths are read from the plugin, as the admin and api-key paths are. All are refused but `/email-otp/verify-email`, which is refused too while the rule is off. A route a later version adds is refused by default.
  - The refused list becomes a function of the switch; the comments that say no address is ever verified are corrected.
- `apps/auth/src/middleware/blocked-paths.ts`, `apps/auth/src/app.ts`: the middleware is built from that list.
- `apps/auth/src/routes/verify-email.ts` (new): a small guard before the library's handler. Any spelling but the exact one is an empty 404, as for the social route. It drops the request's `Cookie` and `Authorization`: the library reads the caller's session here even with auto sign-in off, and can then set or clear a cookie. The route needs neither.
- Tests, new: `packages/auth/tests/config/verification.test.ts`, `packages/auth/tests/config/session-sources.test.ts`, `packages/auth/tests/unit/code-email.test.ts`, `apps/auth/tests/email-verification.test.ts`, `apps/auth/tests/verification-races.test.ts`.
- Tests, changed: `routes.test.ts` (53 routes become 62; the plugin's two server-only functions), `options.test.ts`, `sign-up.test.ts`, `blocked-paths.test.ts`, `environment.test.ts`, `env-templates.test.ts`, `secrets.test.ts`, `sentry-request-data.test.ts`.

#### Deliverables

- [ ] The rule, the plugin, the mail, the one open route
- [ ] The list of every way a session is made, each with its rule
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Rule on: sign-up answers 200 with `token: null`; the right password on an unverified account answers 403 `EMAIL_NOT_VERIFIED`; neither has a `Set-Cookie`. A trigger on `auth.session` in the test database records every insert, so "at no moment" is checked and not only the end state.
- [ ] Rule off: the same requests answer as before this work, and the verify route is an empty 404 in every spelling.
- [ ] A wrong password gives the same bytes for an unverified, a verified and an unknown address.
- [ ] Verify answers `token: null` with no `Set-Cookie`, also when the request carries a live, an expired or somebody else's session, as a cookie or a bearer; the log-in that follows gives the session. Turning `autoSignInAfterVerification` on fails a test.
- [ ] The right code works once. Wrong, expired, replaced and reused codes do not, nor the right one after 3 wrong. A code starting with 0 works (a row is stored for it with the real HMAC).
- [ ] Hashing all million codes without the secret matches no stored value.
- [ ] No mail contains a link to verify; a code is mailed for no wrong password, unknown address or guest, and for no Google or Apple sign-up.
- [ ] A person resets their password, signs in, and then types a code that is still live: the new session lives on.
- [ ] No path issues a code for an account without a password (WhatsApp, service, Google, Apple).
- [ ] The mail has the sentence for old clients.
- [ ] A foreign origin is refused by the verify route.
- [ ] A sign-up without a session asks for no newsletter subscription.
- [ ] Verifying changes only `email_verified` and `updated_at`, also when the request spells the address in capitals (the library writes the address too), ends the other sessions, and leaves a pending reset link working.
- [ ] With the rule on, a taken address still answers 409. One case differs: of two sign-ups for one new address at the same moment, the loser passes our check and gets the library's answer for a taken address, a 200 that looks like a new unverified account. No code is sent for it, only the winner's. Usually that is one person who tapped twice, and the code step is then right (an old client gets its 403, also right). If the passwords differ, the log-in after the code is refused, and nothing is given away beyond what the 409 says. Accepted, and tested.

#### Test Plan

- **Session sources:** the test scans the installed better-auth and its two plugin packages for calls that make a session, and our own source for the same and for writes to `auth.session`. It compares the files found with a written list that gives each its route and its rule, or says that the plugin is not installed. Today that is sign-in, sign-up, Google and Apple, change-password, verification by link, admin impersonation and the code plugin in the library, and the WhatsApp exchange in ours. A planted call in a sample must be reported.
- **Races:** the first four rows of the table above; the other two need Phase 4's limits and are tested there. Two devices; a banned account; an account deleted while the step is open.
- **Spellings:** `pathVariants` for all nine plugin routes: all 404, but the exact spelling of the verify route while the rule is on.

### Phase 4: Limits on codes and tries

**Dependencies**: Phases 1 and 3

#### Objective

The table in section 4 of the spec, and the two ways out of it.

#### Files to Create / Modify

- `packages/auth/src/limits.ts`: codes per address (60 s, hour, day), codes per IP, the alert, tries per address (100 in 30 days) and verify attempts per IP. The verify route joins `ROUTER_RULES` with 10 a minute.
- `packages/auth/src/rate-limit-store.ts`: `clearWindow(db, key)`, and windows longer than the table's retention (below).
- `packages/auth/src/index.ts`: `tooManyAttempts()`, beside `tooManyRequests()` and for the same reason: `apps/auth` has a second copy of better-auth, whose errors the router would answer with a 500.
- `apps/auth/src/limits/code-limiter.ts` (new): `mayIssueCode`, the count of tries, and the clearing after a reset.
- `apps/auth/src/limits/email-limiter.ts`: `EMAIL_NOT_VERIFIED` is not a failed sign-in; the verify route's count is called from `before`.
- `apps/auth/src/app.ts`: passes the limiter, the alert and `now`. `apps/auth/src/alerts.ts`: the volume alert, counts only.
- `.github/workflows/ci.yml`, `apps/auth/turbo.json`: the Postgres for the race tests.
- Tests: `apps/auth/tests/verification-limits.test.ts` and `verification.postgres.integration.test.ts` (new), `limits.test.ts`, `client-ip.test.ts`, `public-face.test.ts`, `packages/auth/tests/config/rate-limit.test.ts`, `rate-limit-store.test.ts`.

#### How 30 days are kept without keeping every row

The library deletes rows whose `last_request` is more than one hour old, and that hour stays (`LONGEST_WINDOW`). It knows no other rule, and its own keys hold the IP address as it is, so raising the hour would keep every visitor's address for a month.

Our own rows need no longer retention, only a different stamp. In a window longer than an hour, `consumeWindow` writes `last_request` as *one hour before the window ends*, instead of when it began. The library's rule then deletes the row exactly when its window is over. For windows of up to an hour nothing changes. This applies to the 100 tries and the 10 codes a day, both keyed by the address's hash. No row with an IP address is kept longer than today.

#### How a code is allowed

1. Look, without counting, at the 100, the day, the hour and the IP. At any limit: stop.
2. Count the 60-second window. Only the request that gets 1 goes on. This is what keeps two requests from both passing.
3. Count the IP and check it again, since two addresses can both have seen its last place free. The one that loses stops here, with its hour and day unspent and its live code intact; it has to wait out the 60 seconds.
4. Count the hour and the day. Step 2 lets only one request per address come this far, so neither can be passed.
5. Count towards the alert, and send.

A refused request therefore spends nothing of the hour or the day, so logging in often does not use up a person's codes.

#### How a try is counted

*Changed at the review of the pull request, 2027-01-01, by the security architect. Before, every try was counted, for any address.* Tries count only on a code that was mailed and still lives:

1. Look at the count, without counting. At 100: 403 `TOO_MANY_ATTEMPTS`, with a live code or without.
2. Look for the code, with the library's own function. None: 400 `INVALID_OTP`. Past its time: 400 `OTP_EXPIRED`. Both are the library's own error objects. Nothing is counted, and the try goes no further, so a try that is checked was always counted.
3. Live: count by the atomic upsert, refuse above 100, and otherwise let the library check it.

#### Deliverables

- [ ] Every limit in the table, and its release
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Each limit binds at its number and releases after its window. At a limit the answer is unchanged, nothing is issued and the live code still works.
- [ ] With no live code, 150 tries leave the count at nothing, and a code mailed later arrives and works. An expired code is not counted. (*Added 2027-01-01, as the next one.*)
- [ ] The two answers we give ourselves are the library's own in status, headers and bytes, compared with the library alone.
- [ ] 100 tries on live codes, twenty of them sent together (on the real Postgres), then: no code is sent, and the right code gets 403 `TOO_MANY_ATTEMPTS`, also after a restart and on a second instance over the same database. A reset request changes nothing; a completed reset clears it.
- [ ] After 29 days the tries still count, with the library's pruning having run and deleted another row in the same step. Past 30 days the row is deleted by it and counts for nothing.
- [ ] An IP row is deleted after an hour, as today, and `LONGEST_WINDOW` is still one hour.
- [ ] A limit that cannot be read gives no code: with each read and each count made to fail in turn, the answer is unchanged and no code or mail exists.
- [ ] The alert fires at 30 codes in a minute, once, and not at 29.
- [ ] Two addresses that take the last place of one IP at the same moment (on the real Postgres): one code, and the other address's hour and day are unspent.
- [ ] A try with a malformed address, one with a space before it included, is refused before it is counted, so it spends nobody's 100.
- [ ] Ten log-ins that answer `EMAIL_NOT_VERIFIED` leave the address unlocked and raise no failed-sign-in alert. Five wrong passwords still lock it.
- [ ] A forged `X-Forwarded-For` or a doubled `X-Real-IP` changes no per-IP count.
- [ ] No path the old layer calls has gained a per-IP rule.

#### Test Plan

The faked `Date` for windows. pglite for everything but two rows of the race table (two requests for a code, many tries at the bound) and the IP race, which run on the real Postgres.

### Phase 5: Migration of existing accounts and the operator script

**Dependencies**: Phases 1 (the predicate) and 2 (the setting)

#### Objective

Existing accounts stop claiming a proof nobody gave, in a way that can be counted first and not run twice.

#### Files to Create / Modify

- `packages/auth/src/schema.ts`: `email_verification_cleared`: `user_id` (primary key, deleted with the account) and `cleared_at`. Nothing else.
- `packages/auth/drizzle/0003_email_verification.sql`, its snapshot and the journal: generated by `drizzle-kit generate` for the table, on top of #637's `0002_account_metadata`, then two reviewed data statements added by hand:
  1. in one statement, clear the mark on accounts that have it, have no Google or Apple identity and are not guests, and write their ids to the table;
  2. set the mark on every guest address.
- `apps/auth/scripts/email-verification/counts.sql` (new): the four counts, read-only, run with `psql` before the migration, when the deployed service does not have our script yet.
- `apps/auth/scripts/email-verification.ts` (new), run in the service's shell like `grant-admin.ts`:

| Command | Does | Refuses |
|---|---|---|
| `mark-guests` | false to true on guest addresses; any number of times | never |
| `status` | read-only: says that the table of `0003` is there and how many rows it holds. Exits with an error when it is missing | never |
| `end-sessions` | shows how many unverified password accounts have a live session (not expired), and how many sessions; with `--confirm`, ends them. `--limit <n>` takes that many accounts, for batches | `--confirm` unless the setting is literally `true` |

  The number `end-sessions` shows is also the one the release needs for the mail service's daily limit.
- `apps/auth/src/boot.ts`, `apps/auth/src/index.ts`: a check of its own, `assertVerificationTable`, beside `assertSchema`, **only with the setting `true`**, that the new table is there:

| The database answers | At start | Later |
|---|---|---|
| The table can be read, empty or not | Starts | No more checks |
| `42P01`, undefined table | **Refuses to start**: logged, sent to Sentry and flushed before the process exits, so that it is seen even if the host stops trying | Reported through the service's reporter, and logged. The service goes on, since stopping would take all sign-in down |
| `42501`, permission denied | Starts; logged and reported. The table is not missing, and the service never reads it | No more checks |
| Anything else, or no answer | Starts, as today. The check is made again every 30 seconds until one of the rows above is the answer | |

  With `false` nothing is checked. `assertSchema` is unchanged: it checks `0001`'s table and constraint and, since #637, `0002`'s column (`42703`), one after the other, and lets the service start at the first check that gets no definite answer. Ours is a function of its own for that reason: inside, it would be skipped in exactly the case in which it has to ask again. A refusal by either stops the service, and each names its own migration.
- `apps/auth/scripts/cutover/auth-journal.mjs`: it refuses any statement it does not know, and this migration has two. It learns exactly these two shapes, `WITH … AS (UPDATE …) INSERT` and `UPDATE`, and only in a migration that also creates something it can check. Anything else stays refused.
- `apps/auth/scripts/cutover/02-import-auth.sql`: it writes `email_verified = true` for every copied account. A copy made after `0003` would bring back marks without proof, which nothing would clear. It writes the mark for guests only. Production's copy is done, so this is for whoever makes the next one. The comment and scenario 9i in `copy.test.ts` change with it.
- Tests: `packages/auth/tests/migration/email-verification.test.ts` (new), `apps/auth/tests/email-verification-script.test.ts` (new), `auth-journal-parity.test.ts`, `auth-schema.test.ts`, `cutover/auth-journal.test.ts`, `cutover/copy.test.ts`, `boot.test.ts` (#637's cases stay as they are), and `packages/auth/tests/social/sign-in.integration.test.ts`, which runs the import's own statements.

`AUTH_DEPLOYED_THROUGH` stays at `0002`, where #637 left it: it says what a person has applied in production. The `auth-journal-applied` line (in `docs/cutover/release-record.md`, where #637 put its own) and the constant move together, in a small commit after the owner has applied `0003` there; the release section says so. With the setting `false` the service never looks at the new table, so its test on the deployed journal goes on passing.

#### What is atomic, and what survives

The migration is applied with `--single-transaction`, so all of it happens or none. A second run fails at `CREATE TABLE`, before it touches a row. Each script command is one statement, so a stop leaves it done or not done, and it can be run again.

#### Acceptance Criteria

- [ ] On pglite, built through `0002` and filled with every kind of account (copied, administrator, guest of both forms, Google, Apple, password with Google, WhatsApp, service, new unverified, verified without a password): the right ones are cleared and recorded, guests are marked, the rest and every other column and session are untouched.
- [ ] The counts before match what the migration then does.
- [ ] A second run fails and changes nothing.
- [ ] The start-up check, one test for each row of its table, by SQLSTATE. One more: the database is down at start, comes back without the table, and exactly one report is sent. With `false` it starts without the table.
- [ ] `status` tells a missing table from an empty one, and changes nothing.
- [ ] `mark-guests` run twice changes nothing the second time.
- [ ] `end-sessions` ends no session of a guest, verified, Google, Apple or WhatsApp account.

#### Test Plan

Every statement on pglite, which is a real Postgres engine. The refusal of `end-sessions` is tested on the exact setting and on near-misses such as `False` and an empty value.

### Phase 6: The old clients' answer while the rule is on

**Dependencies**: Phase 3

#### Objective

An old client's unverified user is told what to do, and an old client's guest notices nothing.

#### Files to Create / Modify

- `apps/api/lib/auth-service/legacy.ts`: `signUp` reads a 200 without a token. Not verified: a new result, `unverified`. Verified **and a guest address**, by the shared predicate: it logs in with the same address and password and returns that session; any refusal of that log-in is an outage (503), never the person's mistake. Verified and not a guest is an answer the service never gives: 503, and no log-in is tried, so a registration can never spend a wrong-password try against somebody's real account. `signIn` turns a 403 `EMAIL_NOT_VERIFIED` into `unverified`; every other 4xx stays the generic refusal.
- `apps/api/src/app/api/v2/users/{login,register}/route.ts`: `unverified` is a 403 with a `detail` that says to open the new Ansari app and confirm the email. No app row is written for a registration that got no session; it is made on first use, as for any account.
- `apps/api/tests/contract/harness.ts` (not pinned): an option for the rule, and turning it on and off over the same database.
- Tests: `apps/api/tests/contract/verification-rule.test.ts` (new), `apps/api/tests/auth/auth-service-client.test.ts`.

#### Acceptance Criteria

- [ ] The three frozen hashes in `contract-frozen.test.ts` are unmoved, and the contract suite passes unedited.
- [ ] Rule on, log-in and registration: an unverified account gets the 403, a verified one signs in, a guest registers and returns as today. No session row is written for the first.
- [ ] One run: an unverified user logs in, the rule goes on, their refresh works, their next log-in is refused, the rule goes off, they log in.
- [ ] A 200 without a token is an outage (503) when `emailVerified` cannot be read, and when it is true for an address that is not a guest's. In both cases the stub sees no log-in.

#### Test Plan

The real `apps/auth` behind the real routes, as the contract suite does; a stub only for answers the real service never gives.

### Phase 7: The app's auth client, session and guests

**Dependencies**: Phase 3

#### Objective

Everything below the screen: the two new answers, the verify call, and guests that go on working against the old service and the new.

#### Files to Create / Modify

- `apps/frontend/lib/api/wire-schemas.ts`: the sign-up answer (token or null, `emailVerified`) and the verify answer.
- `apps/frontend/lib/auth/api.ts`:
  - `signUp`: with a token, as today. Without one, verified and a guest address, it logs in at once; verified and not a guest is an unreadable answer, as in Phase 6. Without one and unverified, it fails with an `AuthError` that carries `EMAIL_NOT_VERIFIED`, the same code a refused log-in carries, so one function, `needsCode(error)`, recognises both. Both happen outside `signUp`'s own `catch`, which would turn them into "couldn't reach Ansari".
  - `verifyEmail(email, code)`. Its texts are fixed and chosen from the code and status, as for Google and Apple: the server's "Invalid OTP" is never shown.
- `apps/frontend/lib/auth/guest.ts`: that check, beside the generator.
- `apps/frontend/lib/auth/context.tsx`: `confirmEmail(email, password, code)` verifies and then logs in, inside **one** attempt. So a sign-in started after the tap wins, by the rule that is there already. It takes a signal, and giving it up counts as being beaten: no log-in is sent if there is still time, and a session that comes anyway is not applied and is ended at the service.
- `apps/frontend/lib/auth/error-text.ts` and the English catalogue: the new texts.
- Tests: `lib/auth/api.test.ts`, `context.test.tsx`, `last-started.test.tsx`, `copy-keys.test.ts`, `lib/sentry/scrub.test.ts`, and `apps/auth/tests/frontend-client.test.ts`, which runs this client against the real service.

`useGuestSession.ts` does not change: the second request is inside `signUp`, and its retry already covers a sign-up whose log-in failed. Checked again after #567, which made a new guest give way to one that another tab has saved: it ends the session that `signUp` answers with, which is then the log-in's. A test shows both, with the rule on.

A sign-up answer **with** a token is read as today, whether or not it says `emailVerified`: the old service and the end-to-end suite's stand-in do not send it.

#### Acceptance Criteria

- [ ] Against the real service with the rule on, over both transports: sign-up needs a code, a wrong one is refused, the right one signs in; a guest signs up and returns with none.
- [ ] Against the service with the rule off: as today, with no extra request.
- [ ] If the code was accepted and the log-in after it failed, the error says so (its endpoint is the log-in), so the screen need not ask for a used code again.
- [ ] A guest stays the session until the new account's is in place, and when the person gives up.
- [ ] Given up while the verification is pending, and while the log-in is: nobody is signed in, a guest stays, and the late session is ended.
- [ ] No report contains the code.

#### Test Plan

As listed. No test touches a hosted environment.

### Phase 8: The code step in the sign-in sheet

**Dependencies**: Phase 7

#### Objective

The step of section 2 of the spec, on web and phones, in eight languages.

#### Files to Create / Modify

- `apps/frontend/components/AuthCodeStep.tsx` (new): the address, one code field, the confirm button, "Send a new code" with its wait, Forgot password, and the way back. Its texts are the app's own `Text` (`components/Text.tsx`), and an animated one takes `useArabicRoom`, or Arabic marks are cut off on phones (#576, #590); `tests/arabic-room.test.ts` holds every file to it.
- `apps/frontend/components/AuthSheet.tsx`: shows the step when `needsCode` says so, from sign-up or log-in, with the line for each. It keeps the address and password it holds already. Google and Apple are not shown on the step.
- `apps/frontend/lib/auth/code-digits.ts` (new): what is typed or pasted becomes at most six digits. Spaces and dashes go, and Arabic and Persian digits become 0-9, since those keyboards type them.
- `apps/frontend/locales/*/auth.json`, `_provenance.json` (new keys as `draft`) and `locales/review/*.md`, regenerated by the existing script.
- The web app's end-to-end suite (#263), which runs the real export in Chromium and in WebKit at an iPhone's size:
  - `e2e/servers/backend.ts`: a switch for the rule, off by default, so that the flows there are unedited. On, it answers sign-up and log-in without a session, takes one code, and serves the verify route. It is a stand-in; `frontend-client.test.ts` is what holds the client to the real service.
  - `e2e/flows/code-step.ts` and `e2e/code-step.spec.ts` (new): sign up as a guest who has asked a question, a refused code, Forgot password there, the right code, the account named; closing and reloading at the step sign nobody in. With one fault, as each flow there has: a step that never comes is seen.
  - `e2e/phone.spec.ts`: the step at an iPhone's size.
- Tests: `components/AuthSheet.code.test.tsx` (new), `components/AuthSheet.native.test.tsx`, `lib/auth/code-digits.test.ts` (new), and the existing catalogue, literal and direction scans.

#### How the step behaves

- **Forgot password is always shown on the step.** The spec asks for it from the first refused code at the latest, and the line about no code arriving names it from the start.
- **"Send a new code" is the log-in made again.** It waits 60 seconds from the last request. If the log-in succeeds, because another device verified meanwhile or an answer was lost, the person is simply signed in.
- **Code accepted, log-in failed:** the step says so and its button only logs in.
- **Nothing is sent by itself at the sixth digit.** With three tries, a slip should not cost one.
- **Closing** ends the step and signs nobody in, also with a submitted code on its way: the attempt is given up. If the code was already accepted, the address stays proven and the next log-in asks for none. The next opening starts at the form.
- The field is one field, left to right in every language, with the platform's one-time-code autofill.

#### Acceptance Criteria

- [ ] Sign-up and log-in reach the step; the right code closes the sheet signed in; the agreement step follows as today.
- [ ] Forgot password is there after a refused code, whatever the refusal says: `INVALID_OTP`, `OTP_EXPIRED`, `TOO_MANY_ATTEMPTS`, a 429.
- [ ] Closing, also after the tap on confirm, and reloading sign nobody in; logging in again brings the step back.
- [ ] The app against a service with the rule off never shows the step. The end-to-end flows that exist pass unedited.
- [ ] At the phone's largest text size the whole step can be reached, and nothing in it is cut.
- [ ] Every string is in the eight catalogues, and the scans pass.

#### Test Plan

- jsdom for behaviour, with fake timers for the wait; the end-to-end suite for the flow in real browsers (`pnpm exec turbo run test:e2e --filter ansari-frontend...`). In CI that suite is not a required check, so I read its result myself before the pull request is offered.
- By hand, against a local service with the rule on and a real mailbox: sign-up, log-in, resend, expiry, reload, paste, autofill, right to left, and the largest font setting, on web, an iPhone and an Android phone. Simulators first, for layout and input. **This needs a mail key for a test sender and two real phones.** If I have neither by then, I say so and ask the architect; I do not tick the criterion from a simulator.

### Phase 9: Production-shaped run, release steps and documents

**Dependencies**: Phases 1 to 8

#### Objective

Show it in the shape it will run in, and write down what a person does and when.

#### Files to Create / Modify

- `apps/auth/scripts/probes/environment-boot-probe.ts`: the setting `true`, `false`, missing, empty and misspelt, each as a real process with `NODE_ENV=production`; and `true` without `0003`, which must refuse with its log line and a failing exit code, then `true` with `0003` applied to the same database, which must start. The database for the refusal is built through `0002`, so that it is our check that refuses and not #637's. The build it runs is made with turbo's cache off (`--force`). **Its output goes into the pull request**, with the outage probe's.
- `apps/auth/scripts/probes/verification-outage-probe.ts` (new), on the pattern of the exchange's: the rule on, a real Postgres, stopped under the running service. Sign-in and verify give the fixed error, never a session, and work again when it is back.
- `RELEASE.md`: a section of its own, *The email verification release (#483)*, below. The hub reads that file at the pull request.
- `docs/self-hosting.md`, `packages/auth/README.md` (the table, `0003`, how long windows are stamped), `docs/cutover/service-keys-runbook.md` where it lists the journal, if it does.
- `codev/resources/arch.md` and `arch-critical.md`: the switch; that before launch signed in does not mean verified; that the mark is never proof for #475 or for an administrator; the second per-IP rule on `apps/auth`. The always-read file is full, so existing facts are edited, not added to.
- Pinned text in `apps/api/tests/self-hosting-docs.test.ts`, if the documents move it.

#### What the host does with a refusal

**Ruled by the owner on 2026-12-26, set by the owner on 2026-12-31:** the sign-in service has a health check on today's `/health`, in both environments, knowing that a database outage can then restart the service. No new route.

| | Record (`apps/auth/railway.toml`, `RELEASE.md`) | Host: `auth` in staging, `auth-prod` in production |
|---|---|---|
| Restart policy | `ON_FAILURE`, 3 retries | `ON_FAILURE`, **10** retries, in both |
| Health check | `/health`, 300 seconds | **`/health`, 300 seconds, in both.** Read on the host by main at 09:01 UTC on 2026-12-31, and again for this plan at 21:32 UTC. To be read again on launch day |

- A changed variable makes a new deployment. With the check, the previous one gives way only once the new one answers on `/health`, so a deployment that refuses to start leaves the old one serving. `RELEASE.md`'s step 0 of the #637 release says how to read what a deployment carries.
- The check goes on running on the live service, and `/health` fails whenever the auth database does. A long outage can use up the restarts; the release section says what to do then.
- The record changes in this phase: `restartPolicyMaxRetries` to 10 in `apps/auth/railway.toml`, where #637 left the 3 and a comment that the host has 10, and 10 for `auth` in `RELEASE.md`'s deploy settings. That line gives one number for every service, so it names `auth` apart; the others were not part of this. The path and the 300 seconds are right as they are. `apps/api/railway.toml` is left alone.

#### The release section, in order

For each environment, steps 1 to 3 (they are in the pull request's description too):

1. Run `counts.sql`. If any account to be cleared has no password, stop and decide.
2. Apply `0003` to the **auth** database with both flags. Run the counts again. Both sets of numbers go in the release record: afterwards, accounts to clear is 0, and guests to mark is 0 or the few made since (the old service does not mark them).
3. Set `EMAIL_VERIFICATION_REQUIRED=false` on `apps/auth`, then deploy the services in any order. **On staging this comes before the pull request merges**, since staging deploys on merge.
4. On staging, once all three are up: `mark-guests`, `status`, set `true`, make the three checks, and `end-sessions --confirm`.

Before the switch goes on in production, on launch day:

5. The owner names the shared accounts (D5), or says there are none. Each of those and each administrator resets its password; `grant-admin.ts <email>` shows the mark.
6. Check that marketing mail does not use the address codes come from. If it does, change the constant first.
7. Compare the number `end-sessions` shows with the mail service's daily limit: the limit must be at least twice that. **What the number is:** unverified password accounts with a live session. An account whose session has already run out also gets a code at its next log-in, on any later day, and is not in it. The factor of two is the room for those. Send a test mail.
8. `mark-guests`. Then **`status`, in the service's own shell, before the variable is touched**: it must say that the table is there, and its row count must be the number cleared, less accounts deleted since. If not, stop. Changing the variable makes a new deployment (above); one that then refuses to start is held back by the health check. This step stays all the same: the check does not tell why a deployment failed, and it is not what we rely on. Read the health check and the restart policy on the host again here, before going on.
9. Set `true`, and the three checks: an old client is refused with the right text, a new sign-up gets its code, an administrator logs in.
10. `end-sessions --confirm`, at once or in batches over some days (D3), until it shows none.

After step 2 in production, the second small pull request: the `auth-journal-applied: 0003_email_verification` line in `docs/cutover/release-record.md`, and `AUTH_DEPLOYED_THROUGH`. #637 did this inside its own pull request, because its code cannot run without its column; ours, with the setting `false`, never looks at the table.

**If the sign-in service is found stopped after a database outage** (its own heading in the release section):

- *How it shows:* the host marks the deployment `Crashed`, and `/health` does not answer at all. While the database is down but the service runs, `/health` answers 503 instead.
- *What to do:* wait until the auth database answers, then start the same deployment again (Restart, or Redeploy of that same one). Nothing else: no other commit, no changed variable. Then `/health` answers 200, and a log-in works.
- Doing it before the database answers only uses up the restarts again.

Going back: set `false`, and nothing else. Marks stay cleared, earned ones stay earned. **Turning it on again** repeats `mark-guests`, `status`, the three checks and `end-sessions`, because sessions of unverified accounts were made while it was off.

#### Acceptance Criteria

- [ ] Both probes pass, and their output is in the pull request and the thread.
- [ ] The release section, `apps/auth/railway.toml` and `RELEASE.md`'s deploy settings name the restart policy and the health check as they are on the host, read again on that day.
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
| Limits bind and release; the live code survives; ten log-ins do not lock; the 100; the alert; a limit that cannot be read | `verification-limits.test.ts`; at the same moment: `verification.postgres.integration.test.ts` |
| Forgot password after the first refused code | `AuthSheet.code.test.tsx` |
| No link in any mail; the mail's text and sender | `code-email.test.ts`, `email-verification.test.ts`; the sender's use by marketing is release step 6 |
| `grant-admin.ts` warns about a guest | `grant-admin.test.ts` |
| A code starting with 0; works once; wrong, expired, replaced, reused | `verification.test.ts` |
| Two tries at once; a new code during a try; a used code stays used | `verification-races.test.ts` |
| Two requests for a code at once: one row, one mail | `verification.postgres.integration.test.ts` |
| A verified account keeps its sessions; no code without a password | `email-verification.test.ts` |
| The start-up check | `boot.test.ts`; the boot probe |
| Closing or reloading at the step signs nobody in | `context.test.tsx`, `AuthSheet.code.test.tsx`, `e2e/code-step.spec.ts` |
| A foreign origin; no newsletter without a session | `email-verification.test.ts` |
| Verification ends other sessions; changes two columns; a reset link survives | `email-verification.test.ts` |
| The session made during a reset; a reset marks, rule on and off | `reset.test.ts`; through the layer in `verification-rule.test.ts` |
| Forged or doubled IP headers | `client-ip.test.ts` |
| D3: which sessions end | `email-verification-script.test.ts` |
| Taken address answers 409 | `email-verification.test.ts` |
| Codes are not in the database, logs or Sentry | `verification.test.ts`, `secrets.test.ts`, `sentry-request-data.test.ts`, the app's `scrub.test.ts` |
| Route inventory and spellings | `routes.test.ts`, `blocked-paths.test.ts` |
| Migration, counts, `status`, marking again (the undo is dropped, see above) | `packages/auth/tests/migration/email-verification.test.ts`, `email-verification-script.test.ts` |
| Guests in the app, near-misses | `frontend-client.test.ts`, `guest.test.ts` |
| Real devices and a real mailbox | Phase 8, by hand, written in the thread |

The spec's 19 scenarios are in the same files. Scenario 18 (database stopped) is the outage probe, 19 (restart) is in `verification-limits.test.ts`.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A better-auth update changes the order of its steps, and a session or a mail appears where it should not | Medium | High | The version is pinned; the session list, the route list and the insert trigger fail loudly |
| The switch is turned on where the migration was never applied: copied accounts still count as verified and are never asked | Low | High | The release section applies it before the deploy, and the service refuses to start in exactly that case |
| The longer stamp on `last_request` is misread by a later version of the library | Low | Medium | It reads only its own keys, apart from the pruning, and a test runs that pruning on our rows |
| Someone deploys a commit from the middle of the pull request | Low | High | The first lines of its description |
| A callback fails silently, since the library swallows errors there | Medium | Medium | No code rather than an unlimited one; the alert on volume does not show a drop, so the three checks after the switch do |
| The code step breaks a sheet that also holds Google and Apple | Medium | Medium | The step is a file of its own; the existing sheet tests stay unedited |
| Phones or a mail key are not at hand | Medium | Medium | Asked for at the start of Phase 8, not at its end |

## Documentation Updates

`RELEASE.md`, `docs/self-hosting.md`, `packages/auth/README.md`, the cutover script's README, `codev/resources/arch.md`, `arch-critical.md`. Lessons go in with the review.
