# Specification: Email verification by one-time code, required to sign in

The owner's ruling of 26 December 2026 replaces the issue's title and three of its open decisions:

> "I want every new signup to go through email verification and existing ones should also go through email verification before they are allowed to signin"
>
> "existing clients go through auth proxy which can exempt them until public launch"

"Must", below, is what this work builds. Five points are the owner's to decide (D1 to D5, under Open Questions), and D1 comes first.

## Problem Statement

Ansari has never confirmed an email address. Anyone can register somebody else's, sign in at once and use the account. `email_verified` means nothing for a password account: it is false on accounts made since the Better Auth cutover, and true on the copied ones by decision, not by proof. Work that needs a proven address (#475, the warning in `grant-admin.ts`) has nothing to rest on.

From this work on, a password account signs in only once its owner has typed a six-digit code sent to its address. The old clients cannot show a code screen, so they are exempt until public launch.

**The hard question** is how the sign-in service (`apps/auth`) tells a call made for an old client from any other call. It is answered under Solution Approaches, together with what the answer cannot do.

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

The library's `requireEmailVerification` applies to a whole instance, so it would also refuse the old clients. Its `autoSignIn: false` has the same reach, and also hides that an address is taken (D4). Neither is used.

## Desired State

### 1. The rule, at the sign-in service

`apps/auth` must give no session to an unverified password account, whoever calls, with two exceptions:

1. **The legacy layer, until public launch**, recognised as D1 decides.
2. **Guest addresses**: exactly `guest_`, ten of `a-z0-9`, then `@ansari.chat` or `@askansari.ai`, after lower-casing. Anyone can claim this one, and it is harmless: the claimant gets a guest account, which anyone can have already, and never an account under a person's address. No code is ever sent to these addresses.

Google, Apple and WhatsApp sign-in do not change. A person already signed in stays so until that session ends; `/token` asks nothing new.

### 2. What a person sees in the new app

- **Sign-up:** after the form, the sheet asks for the six-digit code sent to the address. The right code signs them in.
- **Log-in, address not yet proven:** with the right password, the same step, with a line saying that Ansari now confirms addresses. With a wrong password, today's answer.
- **On the step:** the address, the code field, "Send a new code" with its wait, and a way back to use another address. Pasting and the phone's one-time-code autofill work.
- **Closing or reloading** ends the step and signs nobody in. Logging in again brings it back, and a code that is still live still works.
- **A guest** who starts a sign-up stays a guest until the code is accepted.
- **The agreement step (#484)** follows the code step, as it follows any sign-in today.
- Every string is in the eight catalogues, new ones as drafts, and the step works right to left. The email is in English, like the reset email.

### 3. The contract at `apps/auth`

A correct password on an unverified account earns a **ticket**: a random 256-bit value, stored only as a hash, valid for 30 minutes and bound to that account and to the password it was earned with. It is not a session and opens nothing but the two routes below. It binds the code to somebody who knows the password. Without it, an impostor could register a stranger's address with a password of their own and have the stranger's code confirm it.

| Call | Answer |
|---|---|
| `POST /api/auth/sign-up/email`, not exempt | 200 `{token: null, user, verification}`; no session |
| `POST /api/auth/sign-in/email`, right password, unverified, not exempt | 403 `{code: "EMAIL_NOT_VERIFIED", message, verification}`; no session |
| `POST /api/email-verification/confirm` `{ticket, code}` | 200 `{token, user}`, the shape sign-in gives |
| `POST /api/email-verification/resend` `{ticket}` | 200 `{verification}` with the same ticket |

`verification` is:

| Field | Meaning |
|---|---|
| `ticket` | The ticket |
| `ticket_expires_in` | Seconds left on it. A resend does not extend it |
| `code` | `"sent"`: a new code went out. `"already_sent"`: an earlier code is still live and nothing new went out. `"not_sent"`: there is no live code, because the mail failed or a limit was reached |
| `code_expires_in` | Seconds left on the live code, or null |
| `resend_after` | Seconds until a resend can succeed: the longest wait of any limit that applies, 0 if none |

The app reads `code` to choose its message ("We sent a code", "Use the code we sent you earlier", "We could not send a code") and `resend_after` for when to offer another.

The two new routes refuse with:

| Status and code | When |
|---|---|
| 400 `INVALID_REQUEST` | Any other body, or a code that is not six digits `0-9` (the app strips spaces from a pasted one) |
| 400 `CODE_INVALID` | Wrong, replaced or already used |
| 400 `CODE_EXPIRED` | Past its time |
| 400 `CODE_SPENT` | The fifth wrong attempt, and every attempt after it until a new code is sent |
| 401 `TICKET_INVALID` | Unknown or expired ticket, account gone, password changed since, or already verified; the app says to log in again |
| 403 `BANNED_USER` | As sign-in answers; nothing is verified |
| 429 with `X-Retry-After` | A limit below |
| 503 `SERVICE_UNAVAILABLE` | Resend only: the mail service refused or did not answer. An earlier live code still works |

Rules:

- The two routes answer one exact spelling, take JSON of at most 1 KB, and follow the CORS and client-IP rules of the routes around them.
- A ban in force is answered before anything about verification, and no code is sent. It is checked again at confirm. A ban that has expired does not count, as at sign-in.
- `EMAIL_NOT_VERIFIED` is not a failed sign-in: it does not count towards the lock or the failed-sign-in alert.
- A right code sets `email_verified` (and the row's `updated_at`), removes the account's code and tickets, and creates a session. The answer sets no cookie. If the service stops in between, the address is verified and the next log-in works.
- Changes to one account's code take effect one after another. Of two right codes at once, one succeeds. A resend during a confirm cannot bring back an old code or its attempt count. If an answer is lost, logging in again works.
- Codes and tickets belong to an account id, not an address. If an account is deleted and the address registered again, nothing issued for the first opens the second.
- Codes and tickets are kept in the existing `auth.verification` table, so no table or column is added.
- A sign-up that is not exempt never subscribes the address to the mailing list, since the address is unproven. The new app offers no such choice today. Through the layer nothing changes.

### 4. Codes and limits

A code has six digits, lasts 10 minutes and allows 5 wrong attempts. It is stored under a keyed hash, sent through the mailer used for password resets, and appears in no log line and no Sentry event; neither does a ticket.

**When a new code is made.** A sign-up makes one. A log-in makes one only if the account has no live code: a live code is kept, with the wrong attempts already counted. "Send a new code" always makes one. A new code replaces the old one once the mail service has accepted it, so a failed resend leaves the old one working. A failed send counts towards the limits like any other, so an outage cannot be used to send without end.

| Limit | Value | At the limit |
|---|---|---|
| Codes per account (which is also per address) | 1 per 60 s, 5 per hour, 10 per day | Resend: 429. Sign-up and sign-in: answer as usual and send nothing (`already_sent` or `not_sent`) |
| Codes per client IP | 60 per hour | The same |
| Confirm attempts per client IP | 60 per minute | 429 |
| Codes sent by the whole service | Alert at 30 per minute | Alert only: a cap would let one attacker stop everybody's sign-in |

The per-IP limits count only what is not exempt, so before launch they see people's own addresses and never `apps/api`'s. Neither ever refuses a sign-up or a sign-in. The numbers live with the service's other limits. The IP figures allow for many phones behind one carrier address and are to be revisited with real traffic.

### 5. Accounts that exist already

A migration of the auth database sets `email_verified = false` on every account that has it true and has no Google or Apple identity. That is the copied accounts, administrators and copied guests included. A copied guest still signs in, by the form of its address. It touches no other column and no session. It is generated as a custom migration, reviewed, and applied by a person at deploy by RELEASE.md's method, before the new `apps/auth` is deployed. It is applied once: run again later, it would clear marks people had earned, and they would be asked once more.

### 6. Password reset

A completed reset sets `email_verified`, whichever client asked for it, and removes the account's code and tickets. It is also the way back for someone whose address was registered by somebody else: it replaces the password and ends every session. A JWT already issued still works for up to 15 minutes, as after any reset.

- If the reset succeeds and the mark cannot be written, the reset stands and the person is asked for a code.
- A ticket from before the reset is dead in every case, because it is bound to the old password.
- A confirm that runs at the same moment as a reset leaves no working session from the old ticket. The library ends the sessions before it writes the new password, so this has to be built and tested, not assumed.

### 7. Public launch, and the end of the exemption

**The event (to confirm, D2).** Public launch is the day on which all three hold in production:

1. `askansari.ai` serves the new app in place of legacy web.
2. The new phone app is released to everyone in both stores, as the update of the 3.x app.
3. The existing version check (`/v2/app-check`) tells 3.x phones that they must update.

**The switch.** One setting on `apps/auth`: present, the exemption is on; absent, off. Under the recommended answer to D1 it is the public key itself. The owner removes it in production, or has an operator do so, and `apps/auth` restarts. No code changes. At start the service logs which state it is in. A missing or malformed value means off, so a mistake refuses old clients rather than opening the rule.

**Afterwards**, for an unverified account:

- Legacy log-in and registration get no session. The layer turns both of the service's new answers (the 403, and the 200 without a token) into a 403 with a `detail` telling the person to open the new Ansari app and confirm their email. This is a new answer that cannot occur before the switch, so the frozen contract stands.
- To the service these are now ordinary direct calls. A registration creates the account and a code is mailed. The mail says to log in to the new Ansari app, which takes that code, or sends another if it has expired. They share `apps/api`'s address, so the per-IP limit may hold back some of those mails, but it refuses nobody.
- `apps/api` goes on signing until #318. With the switch off its proofs are ignored silently, with no alert.
- Verified accounts and legacy guests are unaffected. Refresh works while a session lives.

Removing the layer itself stays with #318.

## Success Criteria

- [ ] Called directly, sign-up and sign-in for an unverified account return no token and leave no session row.
- [ ] A direct call dressed as the layer (its `Origin`, its headers, a forged, expired or altered proof, or a proof made for another request) is treated as a direct call.
- [ ] Every way `apps/auth` creates a session is listed in a test, which fails when a new one appears without a stated verification rule.
- [ ] With the exemption on, legacy sign-up, sign-in and refresh answer as today for an unverified account. The frozen fixtures and assertions pass with their hashes unmoved.
- [ ] With the switch removed, the same layer calls for an unverified account give the 403 above and leave no session row, and raise no alert.
- [ ] The right code signs in once. Wrong, expired, replaced, reused and spent codes do not, and a correct code after 5 wrong ones is refused.
- [ ] Logging in again at 61 seconds, from another device, or after four wrong guesses keeps the live code and its attempt count.
- [ ] A failed resend leaves the earlier code working.
- [ ] A ticket from before a reset yields no session: after the reset, during it, and when the mark could not be written.
- [ ] A direct sign-up for a taken address still answers today's 409 (unless D4 changes it).
- [ ] A code without a valid ticket for the same account verifies nothing.
- [ ] Verifying changes only `email_verified` and `updated_at` on the user row.
- [ ] Each limit is shown to bind, and to release after its window.
- [ ] The stored value of a code cannot be matched by hashing all million codes without the service's key. No code or ticket appears in captured logs or Sentry events, from the service or the app.
- [ ] The nine plugin paths answer 404, and the route inventory test is unchanged.
- [ ] The migration, run on a real Postgres engine, clears copied accounts, copied guests included, and leaves Google and Apple accounts true. New, WhatsApp and service accounts were false and stay so.
- [ ] A reset sets the mark, by the direct route and through the layer.
- [ ] Guests sign up and return in the new app with no code. Near-miss addresses (nine characters, another domain, a suffix) are not exempt.
- [ ] Sign-up, log-in, resend, expiry and reload have been run on web, an iPhone and an Android phone against a real mailbox.

## Constraints

- The issue has no Baked Decisions section. The owner's ruling above is fixed.
- The owner's ruling of 17 October 2026 (no shared secret, no internal listener) stands unless the owner changes it. D1 asks.
- Nothing changes under `legacy/`, nor in the `/v2/users` contract while the exemption is on.
- An exemption never rests on a header, path or IP address that a caller can set.
- Schema changes are applied by a person, never by `db:push`.
- **Out of scope:** connecting Google or Apple (#475), sign-in by code, changing an address, removing the layer (#318), deleting accounts that were never verified.

## Assumptions

- The mail service can carry a code for every returning person. Its sending limit must be checked before production.
- Nobody receives mail at the two guest forms.
- `apps/api` and `apps/auth` clocks agree to within a minute, well inside the proof's five.
- **Order in each environment:** the services deploy at the same time from one merge, so one merge could switch the rule on before the old clients are exempt. The work therefore ships as **two pull requests**. The first carries the proof in `apps/api`, which the old service ignores, and the code step in the app, which must work with the old service and the new. Then come the migration and the switch. The second carries the rule in `apps/auth`.
- **Straight after the rule goes on,** in staging and then in production, a person logs in through a real old client with an unverified account. Then administrators and the shared accounts of D5 verify in the new app; they cannot do it earlier.
- Test builds of the new app from before the first pull request have no code step, so their unverified users cannot log in until they update.
- **Rollback:** redeploy the previous `apps/auth`. It does not read the mark, so everyone signs in as before. The cleared marks stay cleared.

## Solution Approaches

### First, what no approach can do

**Until public launch, anyone who wants to skip verification can.** They call `/v2/users/register` or `/login` as an old client would. `apps/api` cannot tell a real old client from a script, because old clients hold nothing a script could not copy. The session they get works everywhere, the new app's API included.

So telling the two services apart protects the direct door, not the side door. The rule covers everybody only when the switch is removed.

**What the skipper gains is small:** the use of an account whose address they never proved, as anyone has today. The account stays marked unverified, so nothing that relies on the mark is fooled. It gives them no way into anyone else's account or data, and no role: an administrator's account still needs its own password.

### The alternatives for D1

The third column is what an attacker gains by imitating the layer, beyond what the open side door already gives.

| Way of telling them apart | Can a caller fake it? | Gain from imitating it | Cost |
|---|---|---|---|
| **A. A signed proof (recommended).** `apps/api` signs each legacy sign-up and sign-in with a private key; `apps/auth` holds only the public key | Not without the private key | None without the key. With a stolen key: the side door without its per-IP limits | A secret on `apps/api`. Not shared, but the first credential between the two services |
| **B. A shared secret or a service key** | Not without the secret | The same as A | Reverses the October ruling outright. A service key would also spend a budget and write a row on every legacy sign-in |
| **C. A call back.** `apps/auth` asks `apps/api`, at its public address, whether it made this request | No: only `apps/api` can say yes | None | No secret anywhere. But one more request and one more stored record per legacy sign-in, and a circle in which each service needs the other |
| **D. A marker** (header, path, `Origin`) | Yes, by anyone | The side door without its per-IP limits, and the rule is void at the direct door too | None, but it is no rule |
| **E. `apps/api`'s outgoing IP address** | Not by setting a header, since the edge stamps it | Whatever else sends from that address is exempt. Whether ours is shared with other customers of the host has not been checked | Breaks silently when the address changes |
| **F. No exemption: start the rule at public launch** | Nothing to fake | None | Until then new sign-ups are not verified, against the ruling |

### Approach 1 (recommended): A, with our own two routes and code handling

For each legacy sign-up and sign-in, `apps/api` sends a signature made for that one request: the action, a hash of the exact body, the service it is meant for, and an expiry five minutes ahead. A captured proof could only repeat the same sign-in within that time. Each environment has its own key pair. While the switch is on, a proof that is present but wrong counts as no proof and raises an alert, because it means old clients are being refused. They then see the 403 of section 7, not "Invalid email or password".

**Said plainly: A needs a secret.** It keeps the letter of the October ruling, since nothing is shared and `apps/auth` holds only a public key. It does change what that ruling described: `apps/api` would no longer be a caller like any other. What it buys is that the direct door is truly closed, the exemption sits in one place, and one switch ends it. Losing the key costs little, since the side door is open anyway.

If the owner wants no secret of any kind, **C** meets that at the price of more moving parts. **D** should not be chosen.

*Risk: medium. The signing is small; the care goes into the switch and the deploy order.*

*Instead of a ticket,* the app could send the password again with the code. That stores nothing, but the app would have to hold the password through the step, and wrong codes would mix with the lock on wrong passwords. The ticket is cleaner.

### Approach 2: open the plugin's own routes

Less code, but anyone could have codes mailed to any address, and a code would confirm an account whose password belongs to someone else. Not recommended.

### Approach 3: enforce it in the app's screens only

No question of telling callers apart, but anyone calling the service directly skips it. The ruling excludes it.

## Open Questions

### Critical

- **D1. May `apps/api` hold a private key to prove its legacy calls (A)?** Recommended: yes. The alternatives are C (no secret, more parts) and F (no rule until launch). Building waits for this.

### Important

- **D2. Is public launch the three conditions in section 7, and does the owner turn the switch?** Recommended: yes to both.
- **D3. At launch, what of unverified people still signed in through an old client?** An active session renews itself and may never end, and that includes anyone who used the side door. Recommended: leave them, as the ruling on sessions says. The alternative is to end those sessions once, on that day, so everyone verifies.
- **D4. Should sign-up go on saying that an address already has an account?** The issue asks for the same answer either way. The two new routes meet that, because they take no address. Sign-up itself says so today, in the new app and through the layer. Recommended: keep it until launch, since hiding it at one door while the other tells gains nothing and confuses people who forgot they had an account.
- **D5. Which shared accounts must keep working,** such as one given to the app stores' reviewers? Each needs a mailbox somebody can read, and must be verified once before the rule reaches production.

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
7. An address registered by somebody else: its owner resets the password, is verified, and the first person's password, sessions and ticket no longer work (a JWT already issued lasts up to 15 minutes).
8. A banned, unverified account: the ban is answered and no mail is sent.
9. An account deleted while the step is open: `TICKET_INVALID`, also after the address is registered again. Banned while it is open: `BANNED_USER`.
10. A guest signs up: still a guest until the code is accepted, also when they give up.
11. A log-in started after the step, in the same tab: the last one started wins, as today.
12. The new app against the old service: sign-up and log-in work without the step.

**The exemption**

13. Each row of "dressed as the layer" in the criteria, on both sign-up and sign-in.
14. The switch present, absent and malformed.
15. One run in which an unverified legacy user logs in, the switch is removed, their refresh still works, and their next log-in is refused.

**Failure**

16. Mail refused or slow at sign-up, sign-in and resend.
17. The auth database stopped under a service running in production mode: the fixed error, never a session.
18. The service restarted while a step is open: ticket and code still work.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The rule is taken to be complete while the side door is open | Medium | Medium | Stated here and in `arch.md`; nothing may rely on "signed in" meaning "verified" before launch |
| The exemption never ends | Medium | High | A named event, one switch, a test of the refusal, a release step |
| Old clients refused by a wrong key or clock | Low | High | A real old-client log-in on staging and again in production, a start-up log line, an alert on a bad proof, a truthful message, rollback by redeploy |
| Mail fails or is delayed, so unverified people cannot log in | Medium | High | `code: "not_sent"` tells the app; 10-minute codes; alert on volume; sending limit checked first; rollback |
| Someone no longer has the mailbox of an old account | Medium | Medium | No self-service way: a reset needs the same mailbox. Support decides case by case |
| Codes sent to strangers by registering their address | Medium | Low | 10 a day per address, the per-IP limit, and a line in the mail saying to ignore it if unasked for |
| An administrator is locked out at a bad moment | Low | Medium | Administrators verify on staging and first in production |

## References

- Issues #483, #466 (Google and Apple), #467 (route classes), #475 (connecting them), #305 (web cutover), #318 (removing the layer), #530 (required update)
- `codev/resources/arch.md`, Authentication & Authorization; `RELEASE.md`, Migration release
- better-auth 1.7.29: `dist/plugins/email-otp`, `dist/api/routes/{sign-in,sign-up,password}.mjs`
