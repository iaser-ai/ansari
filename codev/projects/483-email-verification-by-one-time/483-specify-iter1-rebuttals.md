# Answers to the spec review, round 1

All three reviewers asked for changes. Nearly every point is taken.

## Raised by more than one reviewer

- **A live code after logging in again contradicted "a new code replaces the old one".** Fixed (section 4). A log-in keeps a live code and its wrong-attempt count; only a sign-up, an explicit resend, expiry or exhaustion leads to a new one. Criterion and scenario 3 extended past 60 seconds.
- **`expires_in` stood for two lifetimes; `code_sent: false` for several states.** Fixed (section 3). `ticket_expires_in`, `code_expires_in`, and `code` as `sent`, `already_sent` or `not_sent`. `resend_after` is the longest wait that applies. A resend does not extend the ticket.
- **The plugin guarantees less than stated.** Confirmed in the source. The plugin is dropped and a small module of our own takes its place. The guarantees are stated as outcomes of this work.
- **Copied guests and the migration criterion.** Fixed (section 5 and the criterion).
- **Alerts after the switch is removed.** Fixed (section 7): with the switch off, proofs are ignored silently.
- **Translation of the new answers in the layer.** Both are now named: the 403, and the 200 without a token.

## Codex

- **Reset against earlier tickets and concurrent confirms.** Taken. A ticket is bound to the password it was earned with, so it dies with the reset even if the clean-up fails. Reading the library showed that it ends sessions before writing the new password, so the race is named as something to build and test.
- **Deletion and re-registration, a ban after the ticket, resend against confirm.** Taken (section 3 rules, scenario 9).
- **"Reaches nobody else's data" too absolute.** Reworded.
- **JWTs after a reset.** The 15 minutes are stated.
- **When reviewers and administrators verify.** Stated under Assumptions: straight after the rule goes on.
- **Cuts.** The three code errors stay, since each leads to different advice. The volume alert stays: there is no cap, so it is the only sign of abuse. The rejected alternatives stay until D1 is decided.

## Gemini

- **Failed resend.** Taken: the old code works until the mail service has accepted the new one. A failed send counts towards the limits.
- **Mailing list.** Taken. A sign-up that is not exempt never subscribes. The new app offers no such choice, so nobody loses anything.
- **Deploy order against parallel deploys.** Taken: two pull requests, the rule in the second. This needs the architect's agreement.
- **Expired bans, code clean-up at reset, exact guest pattern, code format, no cookie.** Taken.
- **`LONGEST_WINDOW` for the daily limit.** Correct; carried to the plan.

## Claude

- **Ticket storage.** Stated: the existing `auth.verification` table, no schema change.
- **Wrong key shown as a wrong password; 60-second proofs.** Taken: five minutes, a truthful 403 from the layer, and a real old-client log-in as a release step.
- **`autoSignIn` must not be used; pin the 409.** Taken.
- **"Create no session row".** Now "leave no session row".
- **The agreement step.** One line in section 2.
- **Password sent again instead of a ticket.** Now weighed under Approach 1. The ticket stays.
- **Per-IP confirm limit.** Kept, as the reviewer allows.
