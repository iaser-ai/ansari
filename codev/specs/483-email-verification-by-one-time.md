# Specification: Email verification by one-time code, required to sign in

The owner's ruling of 26 December 2026 replaces the issue's title and three of its open decisions:

> "I want every new signup to go through email verification and existing ones should also go through email verification before they are allowed to signin"
>
> "existing clients go through auth proxy which can exempt them until public launch"

"Must", below, is what this work builds. Five points are the owner's to decide (D1 to D5, under Open Questions), and D1 comes first.

## Problem Statement

Ansari has never confirmed an email address. Anyone can register somebody else's, sign in at once and use the account. `email_verified` means nothing for a password account: it is false on accounts made since the Better Auth cutover, and true on the copied ones by decision, not by proof. Work that needs a proven address (#475, the warning in `grant-admin.ts`) has nothing to rest on.

Under this work's rule, a password account signs in only once its owner has typed a six-digit code sent to its address. The old clients cannot show a code screen, so they are exempt until public launch.

**The hard question** is how the sign-in service (`apps/auth`) tells a call made for an old client from any other call. The answer, under Solution Approaches, is that before launch telling them apart protects almost nothing. So the recommendation is not to: one switch turns the rule on for a whole environment, and in production that day is public launch. Sections 1 to 7 are written for that answer. What would differ under the main alternative is stated with it.

## Current State

- **Sign-up and sign-in.** `POST /api/auth/sign-up/email` creates the account and a session. `POST /api/auth/sign-in/email` gives a session for the right password. Neither looks at `email_verified`. No verification mail exists.
- **Two kinds of caller.** The new app (`apps/frontend`) calls `apps/auth` directly. Legacy web and the released 3.x phone app call `apps/api`'s `/v2/users` routes, which call the same two `apps/auth` routes over its public origin. By the owner's ruling of 17 October 2026 there is no shared secret and no internal listener, so those calls are anonymous. Their fixed `Origin` is a header that any program can send.
- **`/v2/users` is open to everyone.** It serves clients that hold no credential. Its own protection is a limit per client IP: 5 logins and 3 registrations a minute.
- **Refresh** goes through `GET /api/auth/token`, which asks only for a live session.
- **Guests are password accounts too.** The new app registers a guest directly at `apps/auth`, as `guest_<10 letters or digits>@ansari.chat`. Legacy web uses the same form; the 3.x app uses `guest_<10>@askansari.ai`. Nobody reads mail at these addresses.
- **Already verified for good reason:** Google and Apple accounts, whose provider vouched for the address. WhatsApp and service accounts have no password.
- **A password reset** proves control of the mailbox, but better-auth 1.7.29 does not set `email_verified` on one.

### What the installed better-auth offers (1.7.29, read in `dist/plugins/email-otp`)

Everything this work needs is there, and it is used as it is, by a direction given to the builder on 27 December 2026 ("stick to what's available in better-auth"):

- **`requireEmailVerification`** refuses a sign-in to an unverified account, after the password check, and makes a sign-up answer without a session. It applies to every caller at once, which is what one switch wants.
- **The library sends by itself** at a sign-up (`sendOnSignUp`) and at a sign-in with the right password (`sendOnSignIn`), through one callback, which has the plugin issue and mail the code.
- **The `emailOTP` plugin** makes, stores, replaces, counts and checks codes. Its options set the length, lifetime, attempts and storage. By default codes are stored in plain text in `auth.verification`; its option for a hash function is used instead.

This was run against the installed 1.7.29 on 26 December 2026, with an in-memory database: the answers in section 3, no cookie and no session row before the log-in that follows, a code mailed while the send route itself answers 404, and a guest marked at creation.

The plugin has eleven endpoints. Two are server-only; nine are HTTP routes:

| Route | Decision |
|---|---|
| `/email-otp/send-verification-otp` | Refused: with it, anyone could mail an address at will, cancel its live code and use up its codes, with no password. The plugin's function behind it is called inside the service only |
| `/email-otp/verify-email` | **Opens**, the only one |
| `/email-otp/check-verification-otp` | Refused: nothing needs it |
| `/sign-in/email-otp` | Refused: sign-in by code is out of scope |
| `/email-otp/request-password-reset`, `/forget-password/email-otp`, `/email-otp/reset-password` | Refused: a second way to reset a password |
| `/email-otp/request-email-change`, `/email-otp/change-email` | Refused: email change is out of scope |

The library also has two routes of its own for verification by link, `/send-verification-email` and `/verify-email`. They are refused today (#467) and stay so. The callback is handed such a link and must not use it: no link is ever mailed.

## Desired State

### 1. The rule, at the sign-in service

One setting on `apps/auth` turns the rule on or off for its whole environment (section 7).

- **Off:** `apps/auth` answers every sign-up and sign-in as today.
- **On:** it gives no session to an unverified password account, whoever calls.

**Guests** are password accounts with made-up addresses, so they are marked verified when they are created, whether the rule is on or off. A guest address is exactly `guest_`, ten of `a-z0-9`, then `@ansari.chat` or `@askansari.ai`, after lower-casing `A-Z` only, judged on the address being stored. Anyone can claim one, and it is harmless: they get a guest account, which anyone can have already, and never an account under a person's address. No code is ever sent to these addresses. The mark on a guest proves nothing, so the mark of a guest address is never proof: not for #475, and not for `grant-admin.ts`, which must go on warning about such an account. For anybody else's account a stored mark is weaker proof than it looks (section 3). So #475 must never join a Google or Apple sign-in to an account on the mark alone: the address is proved again at that moment. Both are written into `arch.md`'s always-read facts together with the code. A guest who signs up gets a new account today, which is asked like any other.

Google, Apple and WhatsApp sign-in do not change. A person already signed in stays so until that session ends (but see D3); `/token` asks nothing new.

### 2. What a person sees in the new app, with the rule on

- **Sign-up:** after the form, the sheet asks for the six-digit code sent to the address. The right code signs them in.
- **Log-in, address not yet proven:** with the right password, the same step, with a line saying that Ansari now confirms addresses. With a wrong password, today's answer.
- **On the step:** the address, the code field, "Send a new code" with its wait, and a way back to use another address. Pasting and the phone's one-time-code autofill work.
- **Closing or reloading** ends the step and signs nobody in. Logging in again brings it back and sends a new code.
- **A guest** who starts a sign-up stays a guest until the code is accepted.
- **The agreement step (#484)** follows the code step, as it follows any sign-in today.
- Every string is in the eight catalogues, new ones as drafts, and the step works right to left. The email is in English, like the reset email.

### 3. The contract at `apps/auth`

All of these are better-auth's own routes and answers.

| Call, with the rule on | Answer |
|---|---|
| `POST /api/auth/sign-up/email` | 200 `{token: null, user}`, and a code is mailed. A taken address: 409, as today |
| `POST /api/auth/sign-in/email`, right password, unverified | 403 `EMAIL_NOT_VERIFIED`, and a code is mailed |
| `POST /api/auth/email-otp/verify-email` `{email, otp}` | 200 `{status: true, token: null, user}`; 400 `INVALID_OTP` or `OTP_EXPIRED`; 403 `TOO_MANY_ATTEMPTS` |

**The app's sequence** is the same after a sign-up and after a refused log-in: send the code typed, then log in with the address and password still held in the sheet. "Send a new code" is that log-in made again. So only somebody who knows the password can cause a code to be sent.

Rules:

- **Verifying signs nobody in** (`autoSignInAfterVerification` stays off, pinned by a test, because everything here rests on it). A session still needs the password, so a code alone opens nothing.
- **What the code step does not prove.** It stops whoever has no code. It does not prove that the person holding the account controls the mailbox. Someone who registers a stranger's address knows its password. If they also get one code, by guessing or, more likely, by asking the stranger for the one that just arrived, the address is marked and they sign in under it. The mail's warning and the bound on guesses (section 4) are there against that, and Forgot password takes the address back.
- With the rule off, the verify route answers 404 and sign-up and sign-in answer as today.
- A wrong password on an unverified account gets today's answer, byte for byte.
- The two answers without a session carry no `Set-Cookie`, and no session row is written at any moment. The library decides before it makes one.
- **A taken address still gets the 409.** With verification required the library would hide it, but the service's own check on sign-up runs before the library's and answers first, as today. D4 therefore stays a free choice.
- `EMAIL_NOT_VERIFIED` is not a failed sign-in: it does not count towards the lock on an address or the failed-sign-in alert. Otherwise asking for a few new codes would lock the person out.
- A guest's sign-up also answers without a session while the rule is on. The guest is already verified, so the app logs it in straight away.
- **A first verification ends the account's other sessions,** just before the address is marked: the code is accepted, the sessions end, the mark is written. If they cannot be ended, the address stays unproven and the person asks for a new code. An account that is already verified loses no session. Otherwise a session of whoever registered the address first would live on inside a proven account. A JWT already issued works for up to 15 minutes more. A person verifying in the new app is signed out of their old client once. *Changed at the plan, 2026-12-26:* the sessions ended after the mark, so a failure could leave one inside a proven account.
- A sign-up that gets no session never subscribes the address to the mailing list. The new app offers no such choice today.
- The verify route follows the one-spelling, CORS and client-IP rules of the routes around them.

### 4. Codes and limits

A code has six digits, lasts 10 minutes and allows 3 wrong attempts, the library's default. A new code replaces the old one. It is stored as an HMAC under the service's own secret, through the plugin's option for a hash function, so the database alone does not give a code away. It appears in no log line and no Sentry event.

It is sent through the mailer used for password resets, from an address that marketing mail does not use. Whether today's `feedback@askansari.ai` is such an address is to be checked before release. The mail says: this code confirms an address for an Ansari account; never share it; if you did not ask for it, ignore it, and Forgot password takes the address back. A failed mail is logged by name only and does not change the answer, as with resets, so the app offers "Send a new code" after a minute, and Forgot password beside it.

| Limit | Value |
|---|---|
| Codes per address | 1 per 60 s, 5 per hour, 10 per day |
| Tries at the verify route per address | 100 in 30 days (below) |
| Codes caused per client IP | 60 per hour |
| Verify attempts per client IP | 10 per minute |
| Codes sent by the whole service | Alert at 30 per minute, no refusal |

At a limit on codes, the sign-up or sign-in answers as usual, nothing is issued, and a live code goes on working. The limit is checked before a code is made, and after the password. The app is not told, so its text covers it: "If no code arrives, wait a minute and send a new one, or choose Forgot password."

The limit on verify attempts is better-auth's own route limit with our number; the layer never calls that route. Codes caused through the layer count against `apps/api`'s one address, so some of those mails may be held back, but nobody is refused. The client IP is the one the host's edge stamps (`X-Real-IP`), never a forwarded header; the auth configuration already pins it to that one header.

**The bound of 100 on tries.** Somebody who registered a stranger's address could otherwise guess every day for ever, and a hit signs them in under it (section 3). Ten codes a day at three tries each would be 900 a month, so 100 is the bound that binds. It leaves them about 1 chance in 10,000 a month.

- *What counts:* every try on a code that was mailed and still lives, right or wrong, counted before the code is checked, so that tries sent at the same moment cannot pass the bound together. A try that finds no live code is answered as before, `INVALID_OTP` or `OTP_EXPIRED`, and is neither counted nor checked. *Changed at the review of the pull request, 2027-01-01, by the security architect:* before, tries with no live code counted too.
- *At 100:* no code is sent, and the verify route answers 403 `TOO_MANY_ATTEMPTS` to every try, the right code included, until the 30 days are over.
- *What clears it earlier:* only a completed password reset, never a request for one.
- *The cost:* wrong tries on mailed codes count whoever makes them, at most four a code and ten codes a day. At the bound the owner is left with Forgot password.

**Where the counts are kept.** All limits per address, and the per-IP ones, are kept in the existing `auth.rate_limit` table, like the service's other limits. They survive a restart and hold across instances, and no table or column is added for them. Only the rows that count a window longer than an hour are kept longer, until that window ends; they are keyed by the address's hash. *Changed at the plan, 2026-12-26:* every old row would have been kept for 30 days, client IP addresses included.

Limits that exist already: resets, 3 an hour per address and 30 a minute overall; sign-ups, 3 a minute per address and 30 a minute overall. Sign-ups have no per-IP limit, and cannot while the layer shares one address (`arch.md`); one becomes possible with #318.

**What is accepted by keeping to the library:**

- A new code cancels the earlier one, even if the new mail fails.
- **Anybody who knows an address can spend the three tries of its live code** at the verify route, and so kill each code as it arrives. Those tries count towards the 100; with no live code none do. The way out is Forgot password: its link cannot be guessed, and it proves the address too. **The app offers it from the first refused code,** beside "Send a new code". The way out is bounded by the limits on reset requests, 3 an hour per address and 30 a minute overall. Someone can use up the 3 on purpose, but each of those requests mails the owner a working link, valid for an hour.
- The app must not wait for `TOO_MANY_ATTEMPTS` to do so. Below the bound of 100 the library gives that answer once, to whoever makes the try after the third wrong one, which may be the stranger. Every later try, the owner's right code included, gets `INVALID_OTP`.

### 5. Accounts that exist already

A migration of the auth database sets `email_verified = false` on every account that has it true and has no Google or Apple identity. That is the copied accounts, administrators included. It then sets the mark to true on every guest address, copied or made since. It changes no other column of the account and no session. It is generated as a custom migration, reviewed, and applied by a person by RELEASE.md's method.

- **Before it runs,** the person sees four counts: the accounts it will clear, how many of those have no password (expected to be zero in production; if it is not, the person decides before anything is changed), the guests it will mark, and the accounts that have both a password and a Google or Apple identity, which it leaves alone.
- **It keeps a record and has no undo.** It writes the ids it cleared to a table of its own in the auth database, ids and time only, so that a reversal can be written and reviewed by hand if one is ever needed. Going back is the switch alone. Deleting an account deletes its row there. The table goes when the layer goes (#318). *Changed at the plan, 2026-12-26:* there was an undo script. It is out, because the rule turned on again after an undo would leave every restored mark standing for good.
- **A second run is refused loudly** and changes nothing, because that table exists.
- **Marking guests again is a separate script,** not a second run of the migration. The old service does not mark guests made between the migration and the deploy, so the script is run once more just before the switch goes on. It only turns false to true on guest addresses, may be run any number of times, and records nothing.

**When:** in each environment, before the new `apps/auth` is deployed there. Sign-in does not read the mark while the rule is off, so nobody notices. It could be applied at any time up to the switch, but the new service marks an address as proven at a password reset even while the rule is off, and a later migration would clear those marks too. The only reader before the switch is `grant-admin.ts`, whose warning then also appears for copied accounts, correctly.

### 6. Password reset

A completed reset sets `email_verified`, whichever client asked for it and whether the rule is on or off, through the library's callback after a reset. It is also the way back for someone whose address was registered by somebody else: it replaces the password and ends every session. A JWT already issued still works for up to 15 minutes, as after any reset.

- If the reset succeeds and the mark cannot be written, the reset stands and the person is asked for a code.
- The library ends the sessions just before it writes the new password, so a sign-in on the old password in between could leave a session today. The callback ends the sessions once more, after the new password is in place. A sign-in that checked the old password before that and writes its session after it can still slip through; closing that last gap is not part of this work.

### 7. The switch, and public launch

**The event (to confirm, D2).** Public launch is the day on which all three hold in production:

1. `askansari.ai` serves the new app in place of legacy web.
2. The new phone app is released to everyone in both stores, as the update of the 3.x app.
3. The existing version check (`/v2/app-check`) tells 3.x phones that they must update.

**The switch.** `EMAIL_VERIFICATION_REQUIRED` on `apps/auth`, `true` or `false`. In production mode the service refuses to start without one of the two, so the rule is never off by oversight. *Corrected at the plan, 2026-12-27:* this said that the host then keeps the previous deployment running. It does so only for a service with a health check, and the sign-in service had none on the host. The owner set one on 2026-12-31, on `/health`, in both environments. The setting and the migration are checked before the switch all the same (the plan, phase 9). The service logs the state at start. With `true`, it also refuses to start when the database says that the migration's table is missing, since copied accounts would then count as proven. (*Added at the plan, 2026-12-26.*) Changing it needs a new deployment and no code change, and setting it back to `false` is the rollback.

- **Staging:** `true` as soon as the work is deployed there.
- **Production:** `false` until public launch. On that day the owner sets it to `true`, or has an operator do so.

**Once it is on**, for an unverified account:

- Legacy log-in and registration get no session either. The layer turns the service's two new answers (the 403, and the 200 without a token for an account that is not verified) into a 403 with a `detail` telling the person to open the new Ansari app and confirm their email. This answer cannot occur while the rule is off, so the frozen contract stands.
- A legacy registration or log-in with the right password also mails a code. The mail says to open the new Ansari app and log in there; that sends a new code, or within the same minute leaves the first one working.
- Verified accounts and existing legacy guests are unaffected. Refresh works while a session lives.
- **A guest registering through an old client** also gets the service's answer without a session, but the answer says that the account is verified. The layer then logs the guest in itself and answers as today, so an old phone is never told to confirm an address nobody can read.

The switch goes when the layer goes (#318), so that the rule can then no longer be turned off.

Removing the layer itself stays with #318.

## Success Criteria

- [ ] With the rule on, sign-up and sign-in for an unverified account return no token and no `Set-Cookie`, and write no session row at any moment, called directly or through the layer, whatever headers the call carries.
- [ ] With the rule off, sign-up and sign-in answer exactly as today, called directly or through the layer.
- [ ] Every way `apps/auth` creates a session is listed in a test, which fails when a new one appears without a stated verification rule.
- [ ] With the rule off, the frozen fixtures and assertions pass with their hashes unmoved.
- [ ] With the rule on, the layer answers the 403 above for an unverified account, on log-in and on registration. A guest registers and logs in through it as today.
- [ ] In production mode the service does not start when the setting is missing or is anything but `true` or `false`, nor when it is `true` and the migration's table is missing (*the second added at the plan, 2026-12-26*).
- [ ] A wrong password on an unverified account gives the same bytes as on a verified one and on an unknown address, with the rule on.
- [ ] The verify route returns no token and sets no cookie, and a test fails if `autoSignInAfterVerification` is turned on. The log-in that follows gives the session.
- [ ] A code is sent at a sign-up and at a sign-in with the right password, and in no other way: not for a wrong password, an unknown address or a guest.
- [ ] At a limit on codes nothing is issued and the live code still works.
- [ ] Ten log-ins that answer `EMAIL_NOT_VERIFIED` do not lock the address.
- [ ] Tries with no live code count for nothing, and a code mailed later works. (*Added at the review of the pull request, 2027-01-01.*)
- [ ] After 100 tries on live codes in 30 days, some sent at the same moment, no code is sent and the right code is refused, also after a restart and on a second instance. A reset request changes nothing; a completed reset proves the address and clears the count.
- [ ] The app shows Forgot password after the first refused code, whatever the refusal says.
- [ ] No mail contains a verification link.
- [ ] `grant-admin.ts` warns about a guest address although it is marked verified.
- [ ] A code starting with 0 works.
- [ ] A first verification ends the account's other sessions before the address is marked; if that fails, the address is not marked. An account already verified keeps its sessions. (*Changed at the plan, 2026-12-26.*)
- [ ] After a reset, a session made between the library's clean-up and the new password is gone.
- [ ] A pending reset link still works after a verification and a resend.
- [ ] A forged `X-Forwarded-For` or a second IP header changes no per-IP count.
- [ ] The mail carries the text of section 4 and comes from an address marketing mail does not use.
- [ ] D3: if the sessions are to end, the script ends those of unverified password accounts after the switch is on, and no guest's, verified, Google, Apple or WhatsApp account's. If they are to stay, a session from before the switch still refreshes after it.
- [ ] The right code works once. Wrong, expired, replaced and reused codes do not, nor does a right code after 3 wrong ones.
- [ ] A sign-up for a taken address answers today's 409 with the rule on (unless D4 changes it).
- [ ] Verifying changes only `email_verified` and `updated_at` on the user row.
- [ ] Each new limit is shown to bind, and to release after its window.
- [ ] A stored code cannot be matched by hashing all million codes without the service's secret. No code appears in captured logs or Sentry events, from the service or the app.
- [ ] The route inventory test covers every route the instance mounts, the plugin's nine and the library's own two for links included. All of these but the verify route answer 404 in every spelling, and so does the verify route while the rule is off. No public route but a sign-up and a sign-in with the right password causes a code.
- [ ] The migration, run on a real Postgres engine, clears copied accounts, marks every guest, and leaves accounts with a Google or Apple identity as they were. It shows its four counts, the one of accounts without a password included, and a second run fails and changes nothing. It records the accounts it cleared. Marking guests again works any number of times. New, WhatsApp and service accounts were false and stay so. (*Changed at the plan, 2026-12-26: the undo and its criterion are out.*)
- [ ] A reset sets the mark, by the direct route and through the layer, with the rule on and off.
- [ ] Guests sign up and return in the new app with no code, with the rule on and off. Near-miss addresses (nine characters, another domain, a suffix, a look-alike letter from another alphabet) are not marked.
- [ ] Sign-up, log-in, resend, expiry and reload have been run on web, an iPhone and an Android phone against a real mailbox.

## Constraints

- The issue has no Baked Decisions section. The owner's ruling above is fixed.
- The owner's ruling of 17 October 2026 (no shared secret, no internal listener) stands. The recommended answer to D1 does not touch it.
- Nothing changes under `legacy/`, nor in the `/v2/users` contract while the rule is off.
- An exemption never rests on a header, path or IP address that a caller can set.
- Schema changes are applied by a person, never by `db:push`.
- **Out of scope:** connecting Google or Apple (#475), sign-in by code, changing an address, removing the layer (#318), deleting accounts that were never verified.

## Assumptions

- **Launch day's mail, a release step with a number.** Before the switch goes on in production, a person counts the unverified password accounts, guests excepted, that have a live session. A session lives 30 days, so this is everyone who used Ansari in the last month and could come back on day one. The mail service's daily limit must be at least twice that number. If it is not, the limit is raised first, or the sessions of D3 are ended in batches.
- Nobody receives mail at the two guest forms.
- Before launch, nobody but testers uses the new app against production: the web site is still legacy web and the phone app is 3.x.
- **Order in each environment:** the migration and the setting first, then the deploy. With the setting `false` the three services can deploy in any order: the app works with the old service and the new, and the layer's new answer is never needed. One pull request is enough. On staging the setting becomes `true` once all three are up.
- **Straight after the rule goes on,** in staging and then in production, a person checks three things: a log-in through a real old client is refused with the right text, a new sign-up gets its code, and an administrator logs in.
- **Before the switch goes on in production,** each administrator and each shared account (D5) resets its password. With the new service deployed and the rule still off, that earns the mark. `grant-admin.ts <email>` shows whether an account has it.
- Test builds of the new app from before this work have no code step. Once the rule is on, their unverified users cannot log in until they update.
- **Rollback:** set the switch to `false` (and see D3 before turning it on again). Everyone signs in as before. The cleared marks stay cleared, and earned ones stay earned.

## Solution Approaches

### First, what no approach can do

**Until public launch, anyone who wants to skip verification can.** They call `/v2/users/register` or `/login` as an old client would. `apps/api` cannot tell a real old client from a script, because old clients hold nothing a script could not copy. The session they get works everywhere, the new app's API included.

So telling the two services apart protects the direct door, not the side door. The rule covers everybody only when the old clients' exemption ends.

**What the skipper gains is small:** the use of an account whose address they never proved, as anyone has today. The account stays marked unverified, so nothing that relies on the mark is fooled. It gives them no way into anyone else's account or data, and no role: an administrator's account still needs its own password.

### The alternatives for D1

**S, one switch**, does not tell the callers apart at all. A to E do. The third column is what an attacker gains by imitating the layer, beyond what the open side door already gives.

| Way | Can a caller fake it? | Gain from imitating the layer | Cost |
|---|---|---|---|
| **S. One switch (recommended).** The rule is off or on for a whole environment, and goes on in production at public launch | Nothing to fake | None: before launch there is no rule to skip, after it no exemption to claim | Before launch, sign-ups in the new app against production are not asked |
| **A. A signed proof.** `apps/api` signs each legacy sign-up and sign-in with a private key; `apps/auth` holds only the public key | Not without the private key | None without the key. With a stolen key: the side door without its per-IP limits | A secret on `apps/api`; see below |
| **B. A shared secret or a service key** | Not without the secret | The same as A | Reverses the October ruling outright |
| **C. A call back.** `apps/auth` asks `apps/api`, at its public address, whether it made this request | No: only `apps/api` can say yes | None | No secret, but one more request and one more stored record per legacy sign-in, and each service needs the other |
| **D. A marker** (header, path, `Origin`) | Yes, by anyone | The side door without its per-IP limits; the rule is void at the direct door too | It is no rule |
| **E. `apps/api`'s outgoing IP address** | Not by setting a header, since the edge stamps it | Whatever else sends from that address is exempt. Whether ours is shared with other customers of the host has not been checked | Breaks silently when the address changes |

### S and A compared

| | **S. One switch** | **A. A signed proof** |
|---|---|---|
| New sign-ups in the new app, production, before launch | Not asked | Asked |
| Someone who wants to skip before launch | Can | Can, through `/v2/users` |
| From launch on | The rule covers everybody | The same |
| Old clients on staging | Verified accounts and guests only, once the rule is on | Work as today |
| Secret | None; the October ruling is untouched | A private key on `apps/api` in each environment. Not shared, but it changes what that ruling described |
| Delivery | One pull request, services in any order | Two pull requests in a fixed order |
| What can go wrong before launch | Nothing changes for anyone in production | A wrong key or clock refuses every unverified old client |
| First real use in production | Launch day, for everybody at once | Testers first, then everybody on launch day |

**What A buys before launch** comes to three things:

1. Testers of the new app against production are verified early.
2. Code mails run in production with a few people before the big day.
3. It follows the words "every new signup" from its first day in production, not from launch.

It buys no security, because of the side door. The second point is worth having, and S gets most of it from staging and from a test mail through production's mail service before launch.

**S departs from the ruling's words in one respect, which the owner should accept knowingly:** until launch, a new sign-up in the new app against production is not asked. Those accounts are asked at their first log-in after launch.

### Approach 1 (recommended): S, with better-auth's own setting and plugin

As sections 1 to 7 describe. *Risk: low before launch. On launch day the whole rule starts at once, so the mail service's limit and the switch back matter most.*

**If the owner chooses A instead,** the codes and screens stay the same, but the library's setting applies to every caller, so the old clients would need a second, exempt instance beside it. On top of that come the signing in `apps/api`, a key pair for each environment, an alert for wrong proofs, and two pull requests.

### Approach 2: our own routes, tickets and code store

An earlier draft tied each code to a ticket that the right password earned, with a code store of our own. It kept a live code through a resend and told the app when a mail had failed. But its main purpose, that a code alone must open nothing, is met more simply by not signing anyone in at verification. Dropped.

### Approach 3: enforce it in the app's screens only

No question of telling callers apart, but anyone calling the service directly skips it. The ruling excludes it.

## Open Questions

**Decided.** The owner approved this specification on 26 December 2026, with D1 to D5 as recommended below: one switch (D1), public launch as section 7 describes it (D2), the sessions of unverified accounts ended once after the switch is on (D3), the taken-address answer kept until launch (D4). For D5 the owner has named no shared accounts yet. They name them, or say there are none, before the switch goes on in production; this is a release step.

### Critical

- **D1. One switch for everybody (S), or a signed proof that exempts only the old clients until launch (A)?** Recommended: S. It needs no secret, and before launch A would add no security. Its price is that sign-ups in the new app against production are not asked until launch. Building waits for this.

### Important

- **D2. Is public launch the three conditions in section 7, and does the owner turn the switch?** Recommended: yes to both.
- **D3. When the rule goes on, what of unverified people who are already signed in?** A session lasts 30 days, and using it renews it for another 30, at most once a day. So a session used at least once in 30 days never ends. **"Leave them" therefore means that some existing accounts are never asked, which is not what the ruling says.** That includes anyone who signed up unverified before launch.
  - *Whom it concerns:* people who go on using an old client, and people already signed in to the new app. Someone who moves from an old client to the new app logs in afresh and is asked, because the new app does not read an old client's stored session (seen in its code, not tried on a phone).
  - *Leave them:* nobody is signed out.
  - *End those sessions once,* on launch day or some days later to spread the mail: a person runs a script, after the switch is on in that environment, that ends the sessions of unverified password accounts, guests excepted. It has to come after: while the rule is off, new sessions of this kind are made all the time. If the rule is ever turned off and on again, it is run again. Everyone concerned is signed out within 15 minutes and is asked at the next log-in.
  - Recommended: end them once, since only that makes "existing ones too" true.
- **D4. Should sign-up go on saying that an address already has an account?** The issue asks for the same answer either way. No route sends a code for an address alone, so the code routes meet that. Sign-up itself says so today, in the new app and through the layer. Recommended: keep it until launch, since hiding it at one door while the other tells gains nothing and confuses people who forgot they had an account.
- **D5. Which shared accounts must keep working,** such as one given to the app stores' reviewers? Each needs a mailbox somebody can read, and earns the mark by a password reset before the switch goes on in production.

### Nice-to-know

- Should the email come in the person's language? Not in this work.

## Test Scenarios

**Functional**

1. New sign-up, right code: signed in, mark set.
2. Copied account after the migration: log-in asks for a code, once only; the second log-in asks nothing.
3. Closing or reloading at the step, then logging in again: a new code is sent and works.
4. A code from before a resend is refused; the new one works.
5. Two devices at the step for one account: one verifies, the other logs in again and is not asked.
6. Two verifications at once with the right code: one succeeds, and the account ends verified.
7. An address registered by somebody else who is still signed in: its owner resets the password, is verified, and the first person's password and sessions no longer work (a JWT already issued lasts up to 15 minutes).
8. A banned, unverified account gets no session, before or after verifying.
9. An account deleted while the step is open: the code is refused or the log-in fails; no session.
10. A guest signs up: still a guest until the new account is signed in, also when they give up.
11. A log-in started after the step, in the same tab: the last one started wins, as today.
12. The new app against the old service: sign-up and log-in work without the step.
13. A stranger spends the three tries of a live code, and gets the one `TOO_MANY_ATTEMPTS`. The owner's right code is refused as invalid; the app already offers Forgot password, and the owner gets in that way.

**The switch**

14. Rule on: legacy log-in and registration with an unverified account, a verified one and a guest.
15. The setting `true`, `false`, missing and misspelt.
16. One run in which an unverified legacy user logs in, the rule goes on, their refresh still works, and their next log-in is refused; then the rule goes off and they log in again.

**Failure**

17. Mail refused or slow: the answer does not change, and "Send a new code" works later.
18. The auth database stopped under a service running in production mode: the fixed error, never a session.
19. The service restarted while a step is open: the code still works.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The rule is taken to hold in production before launch | Medium | Medium | Stated here and in `arch.md`; nothing may rely on "signed in" meaning "verified" before launch |
| The rule is never turned on in production | Medium | High | A named event, one switch, a step in the launch checklist, a test of the refusal |
| Everybody is asked on one day, and the code mails overrun the mail service | Medium | High | The count against its limit, and a test mail, before the switch; D3's sessions ended some days later; the alert on volume; the switch back |
| Mail fails or is delayed, so unverified people cannot log in | Medium | High | "Send a new code"; 10-minute codes; alert on volume; the switch back |
| Someone no longer has the mailbox of an old account | Medium | Medium | No self-service way: a reset needs the same mailbox. Support decides case by case |
| Codes sent to strangers by registering their address | Medium | Low | 10 a day per address, the per-IP limit on codes, and the mail's own text |
| A stranger is talked into passing on a code | Low | High | The mail's warning; Forgot password takes the address back and ends the impostor's sessions |
| An administrator is locked out at a bad moment | Low | Medium | Each earns the mark by a password reset before the switch goes on |

## References

- Issues #483, #466 (Google and Apple), #467 (route classes), #475 (connecting them), #305 (web cutover), #318 (removing the layer), #530 (required update)
- `codev/resources/arch.md`, Authentication & Authorization; `RELEASE.md`, Migration release
- better-auth 1.7.29: `dist/plugins/email-otp`, `dist/api/routes/{sign-in,sign-up,password}.mjs`
