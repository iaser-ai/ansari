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

The `emailOTP` plugin has eleven endpoints. Two are server-only. The other nine are HTTP routes. **None of them opens**, and since nothing else in the plugin is needed either (below), it is not installed and the nine paths answer 404:

| Route | Why it does not open |
|---|---|
| `/email-otp/send-verification-otp` | Anyone can have a code sent to any address, of any type, sign-in codes included |
| `/email-otp/check-verification-otp` | Lets a caller test codes for any address |
| `/email-otp/verify-email` | Asks for address and code only, not for the account's password |
| `/sign-in/email-otp` | Sign-in by code: out of scope |
| `/email-otp/request-password-reset`, `/forget-password/email-otp`, `/email-otp/reset-password` | A second way to reset a password |
| `/email-otp/request-email-change`, `/email-otp/change-email` | Email change: out of scope |

Its code handling, called in process, was considered too. It fits badly:

- Codes are stored in plain text by default. The built-in "hashed" option is a bare SHA-256, against which a million possible codes can be tried in moments.
- The call that checks a code puts a correct one back instead of using it up. The call that uses it up also writes to the user, whom it finds by address and not by account.
- After the last wrong attempt it reports "too many attempts" once, then "invalid" again.
- Issuing a code destroys the previous one before the mail has gone out.

A small module of our own is simpler than working around these.

The library's `requireEmailVerification` applies to a whole instance, guests included, and `autoSignIn: false` has the same reach. Both also change the answer for a taken address (D4). However the rule is built, guests must still get a session and a taken address its 409.

## Desired State

### 1. The rule, at the sign-in service

One setting on `apps/auth` turns the rule on or off for its whole environment (section 7).

- **Off:** `apps/auth` answers every sign-up and sign-in as today.
- **On:** it gives no session to an unverified password account, whoever calls. There is one exception, **guest addresses**: exactly `guest_`, ten of `a-z0-9`, then `@ansari.chat` or `@askansari.ai`, after lower-casing `A-Z` only; any other character is no match. It is judged on the address stored on the account that the password check found, or on the address about to be stored at sign-up, never on what the request says elsewhere. Anyone can claim this one, and it is harmless: the claimant gets a guest account, which anyone can have already, and never an account under a person's address. No code is ever sent to these addresses. When a guest signs up today, a new account is made and the guest's own address never changes, so the new account is asked like any other. If a later feature gives a guest's account a person's address, the exemption ends with that change, because it follows the stored address.

Google, Apple and WhatsApp sign-in do not change. A person already signed in stays so until that session ends (but see D3); `/token` asks nothing new.

### 2. What a person sees in the new app, with the rule on

- **Sign-up:** after the form, the sheet asks for the six-digit code sent to the address. The right code signs them in.
- **Log-in, address not yet proven:** with the right password, the same step, with a line saying that Ansari now confirms addresses. With a wrong password, today's answer.
- **On the step:** the address, the code field, "Send a new code" with its wait, and a way back to use another address. Pasting and the phone's one-time-code autofill work.
- **Closing or reloading** ends the step and signs nobody in. Logging in again brings it back, and a code that is still live still works.
- **A guest** who starts a sign-up stays a guest until the code is accepted.
- **The agreement step (#484)** follows the code step, as it follows any sign-in today.
- Every string is in the eight catalogues, new ones as drafts, and the step works right to left. The email is in English, like the reset email.

### 3. The contract at `apps/auth`

A correct password on an unverified account earns a **ticket**: a random 256-bit value, stored only as a hash, valid for 30 minutes and bound to that account and to the password it was earned with. It is not a session and opens nothing but the two routes below. **Its purpose is to make a code worthless on its own:** a code works only together with a ticket, and a ticket is given only for the account's password. It does not stop an impostor who registered a stranger's address, since they know the password they chose and hold a valid ticket. What stops them is that the code goes to the stranger's mailbox. That leaves one way in, talking the stranger into passing the code on, and the mail warns against it (section 4).

| Call | Answer |
|---|---|
| `POST /api/auth/sign-up/email`, rule on, not a guest | 200 `{token: null, user, verification}`; no session |
| `POST /api/auth/sign-in/email`, rule on, right password, unverified, not a guest | 403 `{code: "EMAIL_NOT_VERIFIED", message, verification}`; no session |
| `POST /api/email-verification/confirm` `{ticket, code}` | 200 `{token, user}`, the shape sign-in gives |
| `POST /api/email-verification/resend` `{ticket}` | 200 `{verification}` with the same ticket |

`verification` is:

| Field | Meaning |
|---|---|
| `ticket` | The ticket |
| `ticket_expires_in` | Seconds left on it. A resend does not extend it |
| `code` | `"sent"`: a new code went out. `"already_sent"`: an earlier code is still live and nothing new went out. `"not_sent"`: there is no live code, because the mail failed or a limit was reached |
| `reason` | Only with `"not_sent"`: `"mail_failed"`, `"wait"` (a short limit), `"daily_limit"` or `"reset_required"`; otherwise null |
| `code_expires_in` | Seconds left on the live code, or null |
| `resend_after` | Seconds until a resend can succeed: the longest wait of any limit that applies, 0 if none |

The app reads `code` and `reason` to choose its message ("We sent a code", "Use the code we sent you earlier", "We could not send a code", "Too many codes today", "Choose Forgot password to confirm this address") and `resend_after` for when to offer another.

The two new routes refuse with:

| Status and code | When |
|---|---|
| 400 `INVALID_REQUEST` | Any other body, or a code that is not a JSON string of six digits `0-9` (the app strips spaces from a pasted one) |
| 400 `CODE_INVALID` | Wrong, replaced or already used |
| 400 `CODE_EXPIRED` | Past its time |
| 400 `CODE_SPENT` | The fifth wrong attempt, and every attempt after it until a new code is sent |
| 401 `TICKET_INVALID` | Unknown or expired ticket, account gone, password changed since, or already verified; the app says to log in again |
| 403 `BANNED_USER` | As sign-in answers; nothing is verified |
| 403 `RESET_REQUIRED` | Too many wrong codes on this account over a month (section 4); the app offers Forgot password |
| 429 with `X-Retry-After` | A limit below. `DAILY_LIMIT` for the day's codes, `TOO_MANY_REQUESTS` for any other |
| 503 `SERVICE_UNAVAILABLE` | Resend only: the mail service refused or did not answer. An earlier live code still works |

Rules:

- The two routes answer one exact spelling, take JSON of at most 1 KB, and follow the CORS and client-IP rules of the routes around them.
- **A wrong password** on an unverified account gets today's answer, byte for byte. Nothing about the account, its mark or a ban, is answered before the password check has passed. Otherwise the 403 would tell a stranger which addresses are registered and unproven.
- **No session, not even for a moment.** The two answers without a session carry no `Set-Cookie`, and no session row is written, not created and then deleted. The library sets a session cookie as a side effect of making a session, so hiding the token in the answer would leave a working session behind.
- After the right password, a ban in force is answered before anything about verification, and no code is sent. It is checked again at confirm. A ban that has expired does not count, as at sign-in.
- `EMAIL_NOT_VERIFIED` is not a failed sign-in: it does not count towards the lock or the failed-sign-in alert.
- A right code sets `email_verified` (and the row's `updated_at`), removes the account's code and tickets, ends every other session of the account, and creates a new one. The answer sets no cookie. If the service stops in between, the address is verified and the next log-in works.
- **Why the other sessions end:** whoever registered the address first may still hold one, and it would live on inside an account that now counts as proven. A JWT already issued from such a session works for up to 15 minutes more. The cost is that a person verifying in the new app is signed out of their old client once, and logs in there again as a verified account.
- Changes to one account's code take effect one after another. Of two right codes at once, one succeeds. A resend during a confirm cannot bring back an old code or its attempt count. If an answer is lost, logging in again works.
- Codes and tickets belong to an account id, not an address. If an account is deleted and the address registered again, nothing issued for the first opens the second.
- Codes and tickets are kept in the existing `auth.verification` table, under `email-code:<account id>` and `email-ticket:<hash of the ticket>` (whose value names the account). Every delete names one of these two forms. A pending password-reset link (`reset-password:<token>`) in the same table survives a confirm, a resend and a ticket's expiry.
- A sign-up that gets no session never subscribes the address to the mailing list, since the address is unproven. The new app offers no such choice today. With the rule off nothing changes.

### 4. Codes and limits

A code has six digits, lasts 10 minutes and allows 5 wrong attempts.

- It is drawn from the cryptographic random source, each of the million values equally likely (no modulo bias), and independently each time. It is text everywhere, so a leading 0 is kept.
- It is stored under a keyed hash and compared in constant time. An attempt is counted **before** the comparison, so a crash in between gives back no free try.
- Neither a code nor a ticket appears in a log line or a Sentry event.
- It is sent through the mailer used for password resets, from an address that marketing mail does not use. Whether today's `feedback@askansari.ai` is such an address is to be checked before release; if not, codes get one of their own.
- The mail says: this code gives access to an Ansari account; never share it with anyone; if you did not ask for it, ignore it, and Forgot password takes the address back.

**When a new code is made.** A sign-up makes one. A log-in makes one only if the account has no live code: a live code is kept, with the wrong attempts already counted. "Send a new code" always makes one. A new code replaces the old one once the mail service has accepted it, so a failed resend leaves the old one working. A failed send counts towards the 60-second and hourly limits, so an outage cannot be used to send without end. It does not count towards the day's ten, so an outage locks nobody out until tomorrow.

| Limit | Value | At the limit |
|---|---|---|
| Codes per account (which is also per address) | 1 per 60 s, 5 per hour, 10 per day | Resend: 429. Sign-up and sign-in: answer as usual and send nothing (`already_sent` or `not_sent`) |
| Wrong codes per account | 30 in 30 days, across all codes | No code is issued or accepted; only a password reset proves the address, and it clears the count |
| Codes per client IP | 60 per hour | As for codes per account |
| Confirm attempts per client IP | 60 per minute | 429 |
| Codes sent by the whole service | Alert at 30 per minute | Alert only: a cap would let one attacker stop everybody's sign-in |

The bound of 30 is for someone who registered a stranger's address and so knows the password. Five guesses a code and ten codes a day would be fifty guesses every day; with the bound, their chance is 30 in a million a month.

**Limits that exist already and matter here:**

- *Password resets*, which now also verify: 3 requests an hour per address and 30 a minute for the whole service; the layer adds 5 per 15 minutes per client IP.
- *Sign-ups at `apps/auth`:* 3 a minute per address and 30 a minute for the whole service. **There is no per-IP limit on them, and this work cannot add one:** the service sees every old client at `apps/api`'s one address, so the limit would refuse them together, and `arch.md` forbids it for that reason. Registering other people's addresses in bulk is therefore bounded only by those 30 a minute. The mails it causes are bounded per IP by the limit above. A per-IP limit becomes possible when the layer goes (#318).

The client IP is the one the host's edge stamps (`X-Real-IP`), never a forwarded header. Neither per-IP limit in the table ever refuses a sign-up or a sign-in. Codes caused by calls through the layer all count against `apps/api`'s one address, so some of those mails may be held back. The numbers live with the service's other limits. The IP figures allow for many phones behind one carrier address and are to be revisited with real traffic.

### 5. Accounts that exist already

A migration of the auth database sets `email_verified = false` on every account that has it true, has a password, and has no Google or Apple identity. An account without a password could not earn the mark back. That is the copied accounts, administrators and copied guests included. A copied guest still signs in, by the form of its address. It changes no other column of the account and no session. It is generated as a custom migration, reviewed, and applied by a person by RELEASE.md's method.

- **Before it runs,** the person sees two counts: the accounts it will clear, and the accounts that have both a password and a Google or Apple identity, which it leaves alone.
- **It can be undone.** It writes the ids it cleared to a table of its own in the auth database, ids and time only. Deleting an account deletes its row there. The table goes when the layer goes (#318).
- **A second run is refused loudly** and changes nothing, because that table exists.

**When:** in each environment, before the new `apps/auth` is deployed there. Sign-in does not read the mark while the rule is off, so nobody notices. It could be applied at any time up to the switch, but the new service marks an address as proven at a password reset even while the rule is off, and a later migration would clear those marks too. The only reader before the switch is `grant-admin.ts`, whose warning then also appears for copied accounts, correctly.

### 6. Password reset

A completed reset sets `email_verified`, whichever client asked for it and whether the rule is on or off, and removes the account's code and tickets. It is also the way back for someone whose address was registered by somebody else: it replaces the password and ends every session. A JWT already issued still works for up to 15 minutes, as after any reset.

- If the reset succeeds and the mark cannot be written, the reset stands and the person is asked for a code.
- A ticket from before the reset is dead in every case, because it is bound to the old password.
- Nothing started on the old password leaves a working session after the reset: not a confirm, not an ordinary sign-in, with the rule on or off. The library ends the sessions before it writes the new password, so a sign-in in between could leave one today. This has to be built and tested, not assumed.

### 7. The switch, and public launch

**The event (to confirm, D2).** Public launch is the day on which all three hold in production:

1. `askansari.ai` serves the new app in place of legacy web.
2. The new phone app is released to everyone in both stores, as the update of the 3.x app.
3. The existing version check (`/v2/app-check`) tells 3.x phones that they must update.

**The switch.** `EMAIL_VERIFICATION_REQUIRED` on `apps/auth`, `true` or `false`. In production mode the service refuses to start without one of the two, so the rule is never off by oversight; the host then keeps the previous deployment running. The service logs the state at start. Changing it needs a restart and no code change, and setting it back to `false` is the rollback.

- **Staging:** `true` as soon as the work is deployed there.
- **Production:** `false` until public launch. On that day the owner sets it to `true`, or has an operator do so.

**Once it is on**, for an unverified account:

- Legacy log-in and registration get no session either. The layer turns the service's two new answers (the 403, and the 200 without a token) into a 403 with a `detail` telling the person to open the new Ansari app and confirm their email. This answer cannot occur while the rule is off, so the frozen contract stands.
- A legacy registration creates the account and a code is mailed. The mail says to log in to the new Ansari app, which takes that code, or sends another if it has expired.
- Verified accounts and legacy guests are unaffected. Refresh works while a session lives.

The switch goes when the layer goes (#318), so that the rule can then no longer be turned off.

Removing the layer itself stays with #318.

## Success Criteria

- [ ] With the rule on, sign-up and sign-in for an unverified account return no token and no `Set-Cookie`, and write no session row at any moment, called directly or through the layer, whatever headers the call carries.
- [ ] With the rule off, sign-up and sign-in answer exactly as today, called directly or through the layer.
- [ ] Every way `apps/auth` creates a session is listed in a test, which fails when a new one appears without a stated verification rule.
- [ ] With the rule off, the frozen fixtures and assertions pass with their hashes unmoved.
- [ ] With the rule on, the layer answers the 403 above for an unverified account, on log-in and on registration.
- [ ] In production mode the service does not start when the setting is missing or is anything but `true` or `false`.
- [ ] A wrong password on an unverified account gives the same bytes as on a verified one and on an unknown address, with the rule on.
- [ ] Codes come from the cryptographic source and cover the whole range evenly; one starting with 0 works; a code sent as a number is refused.
- [ ] Stopping the service between counting an attempt and comparing it leaves the attempt counted.
- [ ] The thirtieth wrong code within 30 days ends codes for the account, also for a live one. A reset proves the address and clears the count.
- [ ] A first verification ends the account's other sessions, and the new one works.
- [ ] A sign-in on the old password, run at the same moment as a reset, leaves no working session, with the rule on and off.
- [ ] A pending reset link still works after a confirm, a resend and a ticket's expiry.
- [ ] A day of failed sends does not use up the day's codes, and "too many codes today" reaches the app as its own reason.
- [ ] A forged `X-Forwarded-For` or a second IP header changes no per-IP count.
- [ ] The mail carries the three sentences of section 4 and comes from an address marketing mail does not use.
- [ ] D3: if the sessions are to end, the script ends those of unverified password accounts and no guest's, verified, Google, Apple or WhatsApp account's. If they are to stay, a session from before the switch still refreshes after it.
- [ ] The right code signs in once. Wrong, expired, replaced, reused and spent codes do not, and a correct code after 5 wrong ones is refused.
- [ ] Logging in again at 61 seconds, from another device, or after four wrong guesses keeps the live code and its attempt count.
- [ ] A failed resend leaves the earlier code working.
- [ ] A ticket from before a reset yields no session: after the reset, during it, and when the mark could not be written.
- [ ] A direct sign-up for a taken address still answers today's 409 (unless D4 changes it).
- [ ] A code without a valid ticket for the same account verifies nothing.
- [ ] Verifying changes only `email_verified` and `updated_at` on the user row.
- [ ] Each new limit is shown to bind, and to release after its window.
- [ ] The stored value of a code cannot be matched by hashing all million codes without the service's key. No code or ticket appears in captured logs or Sentry events, from the service or the app.
- [ ] The nine plugin paths answer 404, and the route inventory test is unchanged.
- [ ] The migration, run on a real Postgres engine, clears copied accounts, copied guests included, and leaves accounts with a Google or Apple identity, and accounts without a password, as they were. It shows its two counts, its record restores exactly what it cleared, and a second run fails and changes nothing. New, WhatsApp and service accounts were false and stay so.
- [ ] A reset sets the mark, by the direct route and through the layer, with the rule on and off.
- [ ] Guests sign up and return in the new app with no code. Near-miss addresses (nine characters, another domain, a suffix, a look-alike letter from another alphabet) are not exempt, nor is a guest's account whose stored address was changed to a person's.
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
- **Rollback:** set the switch to `false`. Everyone signs in as before. The cleared marks stay cleared, and earned ones stay earned.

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

### Approach 1 (recommended): S, with our own two routes and code handling

As sections 1 to 7 describe. *Risk: low before launch. On launch day the whole rule starts at once, so the mail service's limit and the switch back matter most.*

**If the owner chooses A instead,** the routes, codes, limits and screens stay the same, and this changes:

- `apps/api` signs each legacy sign-up and sign-in: the action, a hash of the exact body, the service it is meant for, and an expiry five minutes ahead. Each environment has its own key pair.
- The switch becomes the public key on `apps/auth`: present, a call with a valid proof is exempt; absent or malformed, nobody is. Every other call is under the rule from the first day.
- While the key is present, a wrong proof counts as none and raises an alert.
- The work ships as two pull requests: the proof and the app's code step, then the rule.

*Instead of a ticket,* the app could send the password again with the code. That stores nothing, but the app would have to hold the password through the step, and wrong codes would mix with the lock on wrong passwords. The ticket is cleaner.

### Approach 2: open the plugin's own routes

Less code, but anyone could have codes mailed to any address, and a code would confirm an account whose password belongs to someone else. Not recommended.

### Approach 3: enforce it in the app's screens only

No question of telling callers apart, but anyone calling the service directly skips it. The ruling excludes it.

## Open Questions

### Critical

- **D1. One switch for everybody (S), or a signed proof that exempts only the old clients until launch (A)?** Recommended: S. It needs no secret, and before launch A would add no security. Its price is that sign-ups in the new app against production are not asked until launch. Building waits for this.

### Important

- **D2. Is public launch the three conditions in section 7, and does the owner turn the switch?** Recommended: yes to both.
- **D3. When the rule goes on, what of unverified people who are already signed in?** A session lasts 30 days, and using it renews it for another 30, at most once a day. So a session used at least once in 30 days never ends. **"Leave them" therefore means that some existing accounts are never asked, which is not what the ruling says.** That includes anyone who signed up unverified before launch.
  - *Whom it concerns:* people who go on using an old client, and people already signed in to the new app. Someone who moves from an old client to the new app logs in afresh and is asked, because the new app does not read an old client's stored session (seen in its code, not tried on a phone).
  - *Leave them:* nobody is signed out.
  - *End those sessions once,* on launch day or some days later to spread the mail: a person runs a script that ends the sessions of unverified password accounts, guests excepted. Everyone concerned is signed out within 15 minutes and is asked at the next log-in.
  - Recommended: end them once, since only that makes "existing ones too" true.
- **D4. Should sign-up go on saying that an address already has an account?** The issue asks for the same answer either way. The two new routes meet that, because they take no address. Sign-up itself says so today, in the new app and through the layer. Recommended: keep it until launch, since hiding it at one door while the other tells gains nothing and confuses people who forgot they had an account.
- **D5. Which shared accounts must keep working,** such as one given to the app stores' reviewers? Each needs a mailbox somebody can read, and earns the mark by a password reset before the switch goes on in production.

### Nice-to-know

- Should the email come in the person's language? Not in this work.

## Test Scenarios

**Functional**

1. New sign-up, right code: signed in, mark set.
2. Copied account after the migration: log-in asks for a code, once only; the second log-in asks nothing.
3. Closing or reloading at the step, then logging in again after 10 seconds and after 2 minutes: the earlier code still works, and no second mail goes out.
4. A code from before a resend is refused; the new one works.
5. Two devices at the step for one account: one verifies, the other is told to log in and can.
6. Two confirms at once with the right code: one session.
7. An address registered by somebody else who is still signed in: its owner resets the password, is verified, and the first person's password, sessions and ticket no longer work (a JWT already issued lasts up to 15 minutes).
8. A banned, unverified account: the ban is answered and no mail is sent.
9. An account deleted while the step is open: `TICKET_INVALID`, also after the address is registered again. Banned while it is open: `BANNED_USER`.
10. A guest signs up: still a guest until the code is accepted, also when they give up.
11. A log-in started after the step, in the same tab: the last one started wins, as today.
12. The new app against the old service: sign-up and log-in work without the step.

**The switch**

13. Rule on: legacy log-in and registration with an unverified account, a verified one and a guest.
14. The setting `true`, `false`, missing and misspelt.
15. One run in which an unverified legacy user logs in, the rule goes on, their refresh still works, and their next log-in is refused; then the rule goes off and they log in again.

**Failure**

16. Mail refused or slow at sign-up, sign-in and resend.
17. The auth database stopped under a service running in production mode: the fixed error, never a session.
18. The service restarted while a step is open: ticket and code still work.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The rule is taken to hold in production before launch | Medium | Medium | Stated here and in `arch.md`; nothing may rely on "signed in" meaning "verified" before launch |
| The rule is never turned on in production | Medium | High | A named event, one switch, a step in the launch checklist, a test of the refusal |
| Everybody is asked on one day, and the code mails overrun the mail service | Medium | High | The count against its limit, and a test mail, before the switch; D3's sessions ended some days later; the alert on volume; the switch back |
| Mail fails or is delayed, so unverified people cannot log in | Medium | High | `code: "not_sent"` tells the app; 10-minute codes; alert on volume; the switch back |
| Someone no longer has the mailbox of an old account | Medium | Medium | No self-service way: a reset needs the same mailbox. Support decides case by case |
| Codes sent to strangers by registering their address | Medium | Low | 10 a day per address, the per-IP limit on codes, and the mail's own text |
| A stranger is talked into passing on a code | Low | High | The mail's warning; Forgot password takes the address back and ends the impostor's sessions |
| An administrator is locked out at a bad moment | Low | Medium | Each earns the mark by a password reset before the switch goes on |

## References

- Issues #483, #466 (Google and Apple), #467 (route classes), #475 (connecting them), #305 (web cutover), #318 (removing the layer), #530 (required update)
- `codev/resources/arch.md`, Authentication & Authorization; `RELEASE.md`, Migration release
- better-auth 1.7.29: `dist/plugins/email-otp`, `dist/api/routes/{sign-in,sign-up,password}.mjs`
