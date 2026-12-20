# Specification: Retain and clean up WhatsApp users and threads

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
Keep implementation phases, file paths, code, and "first we will… then we will…"
out of the spec — those belong in codev/plans/<id>-*.md.
-->

**Issue:** [iaser-ai/ansari#359](https://github.com/iaser-ai/ansari/issues/359) — "legacy/whatsapp: clean up WhatsApp users and threads that are no longer used"

**Title note.** The issue says `legacy/whatsapp`, but that service was deleted at the production cutover (2026-12-19). The live service is `apps/whatsapp`, and the data lives in `apps/api`'s database and `apps/auth`'s database. This spec treats the issue as **apps/whatsapp + apps/api + apps/auth: retention**, and the issue should be retitled to match.

## Problem Statement

Every WhatsApp user is a permanent row in two databases, and nothing ever removes one.

A WhatsApp user is one auth user with no credential, found by its `{ providerId: 'whatsapp', accountId: <BSUID> }` account row (`packages/auth/src/whatsapp.ts`). The BSUID is Meta's business-scoped user ID: an opaque string, stored raw in `account.account_id` and nowhere else. No phone number is stored anywhere.

Two things make these rows accumulate without bound:

1. **Meta regenerates a BSUID when a user changes phone number.** The same person then arrives as a brand-new BSUID, and the old identity is orphaned forever. Meta reports the change on the `messages` webhook as a `system` message carrying `system.user_id` (new) and `system.previous_user_id` (old) — but `apps/whatsapp` does not recognise `system` messages at all, so today it either refuses the payload or answers the user "Sorry, I can't process systems yet". The one signal that says "this identity is dead" is discarded.
2. **A user who never comes back keeps their last thread forever.** Threads expire by inactivity *per user preference* (`whatsapp.chat_retention_hours`, 0–24 h, default 3), but that expiry only runs when the user sends their **next** message: `apps/api` deletes the old thread and creates a new one in the same transaction. A user who stops messaging is never touched again, so their thread, its messages, its tool-call records and their preferences stay indefinitely.

The result is unbounded growth of personal data with no purpose: the thread's own purpose ends within 24 hours, and the only thing a returning user actually needs is their `/expiry` preference. That is a storage-limitation problem under both GDPR (Art. 5(1)(e)) and Saudi PDPL (Art. 18), and it is the kind of thing SDAIA audits ask to see evidence of — a documented retention period *and* proof that deletion actually happens.

Who is affected: the maintainers (cost, and a growing pile of personal data to answer erasure requests against), and users (their messages are kept long after the conversation is over).

## Current State

### How a WhatsApp user and their data are created

- `apps/whatsapp` receives a Meta webhook, extracts the sender's BSUID, and calls `apps/auth`'s `POST /api/whatsapp/session` with a service key. `apps/auth` resolves or creates the auth user and its `whatsapp` account row, then signs a 15-minute `{sub, sid}` JWT.
- `apps/whatsapp` calls `apps/api`'s `POST /api/v2/chat/complete` with that JWT. `apps/api`'s `resolveUser` creates the app row (`public.users`, same UUID) on first use from the auth profile, then `getOrCreateThreadWithUserMessage` selects the user's `source = 'whatsapp'` thread, replaces it if it has been idle longer than `expiryHours`, and stores the inbound message.

### What exists today, and what cascades

| Table | Database | Owner | Reaches the user via | On user delete |
|---|---|---|---|---|
| `auth.users` | auth | apps/auth | — | the row itself |
| `auth.account` (holds the BSUID) | auth | apps/auth | `user_id` | cascade |
| `auth.session` | auth | apps/auth | `user_id` | cascade |
| `public.users` (app row) | app | apps/api | — | the row itself |
| `threads` | app | apps/api | `user_id` | cascade |
| `messages` | app | apps/api | `thread_id` | cascade via `threads` |
| `tool_call_orphans` | app | apps/api | `thread_id` | cascade via `threads` |
| `shares` | app | apps/api | `thread_id` | cascade via `threads` |
| `feedback` | app | apps/api | `user_id`, `thread_id`, `message_id` | cascade |
| `preferences` (holds `whatsapp.chat_retention_hours`) | app | apps/api | `user_id` | cascade |
| `deleted_users` (tombstone: id + two timestamps) | app | apps/api | — | **not** cascaded; written on delete |

So deleting the auth user and the app row removes everything, by cascade, with no extra work. The tombstone is the exception: it is written deliberately, and it holds no personal data.

### The tombstone invariant

`apps/api`'s `resolveUser` reads the app row first and the tombstone only when there is no row. **Invariant: a tombstoned id never has an app row.** Every path that deletes an app row writes its tombstone in the same transaction (`DELETE /v2/users/me`, and the operator's orphan-row cleanup). A path that removes a row without a tombstone, or writes a tombstone and leaves the row, breaks `resolveUser`'s row-first order.

`DELETE /v2/users/me` is the existing whole-account delete: one app-database transaction deletes the row and writes the tombstone, then it asks `apps/auth`'s `DELETE /api/account` **with the user's own JWT** and marks `auth_deleted_at`. If the auth half fails, the tombstone stays pending and the next request carrying that `sub`, a retry, or the operator script finishes it.

### Why the existing delete cannot be reused as-is

`apps/auth`'s `DELETE /api/account` is bound to the caller's own JWT and a **live session**. A stale WhatsApp user has neither: their session expired 30 days ago and no one holds a token for them. There is no service-key-authenticated way to delete an auth user by id, and `apps/api` cannot reach the auth database at all (two databases, one owner each; `apps/api` reaches `apps/auth` only over HTTP at its public origin).

### What comparable products and the law require

**Meta's own retention (the processor's clock, not ours).** On the Cloud API, Meta keeps message content for a **maximum of 30 days** (for retransmission), deletes user identifiers used to route messages **within 30 days of the message's last status update**, expires uploaded media after 30 days and inbound media IDs after 7, and keeps the portfolio Contact Book (phone number + BSUID) until the feature is disabled. Meta is a **processor**; the business is the controller and must set its own retention. Meta's Business Solution Terms require the business to delete user information it obtained through the platform on termination or breach. ([Meta BSUID docs](https://developers.facebook.com/docs/whatsapp/business-scoped-user-ids), [Meta Cloud API retention summary](https://usetenashi.com/blog/whatsapp-api-data-privacy), [WhatsApp Business Solution Terms](https://www.whatsapp.com/legal/business-solution-terms))

**BSUID rotation is a documented, first-class event.** Meta regenerates the BSUID on a phone-number change and reports it as a `system` message on the existing `messages` subscription: `system.type` is `user_changed_number` (the new number can be shared) or `user_changed_user_id` (only the BSUID change can be reported), with `system.user_id` the new BSUID and `system.previous_user_id` the old one. There is **no subscribable `user_id_update` field** — Meta corrected that documentation in August 2026. Every BSP's guidance is the same: treat it as an identity-reconciliation event, not user content, and never reply to it. ([Meta system-messages reference](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/system), [360dialog](https://360dialog.com/blog/whatsapp-bsuid-integration), [Kapso](https://docs.kapso.ai/docs/whatsapp/business-scoped-user-ids))

**WhatsApp itself deletes inactive accounts.** WhatsApp's own privacy policy says it checks for activity every 30 days and deletes an account whose phone has not been online for **120 days**. That is a useful upper bound for "how long is it reasonable to keep an identity nobody uses". ([WhatsApp privacy policy](https://www.whatsapp.com/legal/privacy-policy-uk))

**LLM chat products.** Gemini auto-deletes activity after **18 months** by default (configurable to 3 or 36 months, or never); ChatGPT and Claude keep conversations until the user deletes them, then remove them from back-end systems **within 30 days**. None of them deletes an *account* for inactivity on a consumer plan — but none of them creates an account per anonymous identifier either. ([Gemini/ChatGPT/Claude retention comparison](https://hardshell.ai/ai-data-retention-periods), [llmnesia](https://www.llmnesia.com/blog/ai-conversation-history-limits-compared))

**WhatsApp BSPs and WhatsApp AI assistants** set explicit, short, category-based schedules:

| Product | Retention |
|---|---|
| Twilio Conversations | Indefinite by default; configurable message-log access **7–400 days** |
| 360dialog | Messages deleted after delivery, at the latest **7 days** |
| DHL's WhatsApp assistant ("Viva") | Conversation history and metadata up to **18 months**; technical logs **30 days** |
| Waaru (WhatsApp CRM) | Conversation data **30 days** after WABA disconnect; media **7 days** |
| WusoolGrowth | Contact/conversation data **24 months** from last interaction; AI assistant data **180 days** |
| Binx AI | Deletion within **30 days**; backups up to **90 days** |
| sea-distribution (Qualimero + 360dialog) | Conversation history **90 days**; 360dialog **7 days**; Meta **30 days** |

([Twilio data controls](https://www.twilio.com/en-us/blog/new-data-controls-twilio-messaging), [DHL Viva notice](https://www.dhl.com/content/dam/dhl/global/dhl-freight/documents/pdf/glo-freight-privacy-notice-virtual-assistant-chatbot-viva.pdf), [Waaru](https://www.waaru.app/privacy), [WusoolGrowth](https://www.wusoolgrowth.com/en/privacy), [Binx](https://www.usebinx.com/privacy), [sea-distribution](https://www.sea-distribution.com/en/privacy))

**The law sets principles, not numbers.** GDPR Art. 5(1)(e) requires data to be kept "no longer than is necessary", with a documented period or objective criterion per category, and deletion or **irreversible** anonymisation at the end; pseudonymisation is not anonymisation, and backups follow the same schedule. Saudi PDPL Art. 18 requires destruction once the purpose is served; SDAIA's destruction guideline adds that destruction must be permanent and irretrievable, that **archiving or backing up is not destruction**, and that a retention policy which is not operationalised — no automated deletion, no deletion log — provides no compliance protection. ([GDPR storage limitation](https://www.gdprregulation.eu/data-retention-requirements), [PDPL Art. 18 / SDAIA guideline](https://dsecuretech.com/blog/pdpl-sa-compliance), [SDAIA audit expectations](https://waqi.ai/blog/pdpl-data-retention-deletion-policy-saudi-business-sdaia-violation))

**What that means for us.** The thread's purpose ends within 24 hours (its own maximum expiry). The user's purpose is weaker still: keeping the `/expiry` preference and avoiding a new identity per message. A window measured in **days, not months**, is defensible; 30 days is generous and matches Meta's own content clock; 7 days is also defensible; 90 days is the outer bound before the schedule starts to look like "we keep everything".

## Desired State

A WhatsApp user and everything they own is deleted automatically once they have been silent long enough, and the deletion is complete, idempotent, observable, and documented.

1. **One rule, one number.** A WhatsApp user is **stale** when they have sent no message for `WHATSAPP_USER_RETENTION_DAYS` (default **30**). Activity is measured from the newest stored message, not from a thread timestamp that a failed turn might not have bumped. A user with no thread at all (the exchange succeeded but the chat call never did) is measured from their app row's creation.
2. **A stale thread is a stale user.** A WhatsApp user has at most one thread: `apps/api` replaces it on the next message after the expiry window, and a WhatsApp user has no credential so they cannot use any other client. There is therefore no separate "old threads" problem for WhatsApp — deleting the user deletes the thread. (Unbounded thread history for *web* users is #400's problem, not this one.)
3. **The whole identity goes.** Deleting a stale user removes the auth user (which frees the BSUID), the app row, and — by cascade — the thread, its messages, its tool-call records, its shares, its feedback and the user's preferences. A tombstone is written so the id can never be resurrected.
4. **A returning user is never locked out.** The auth-side delete frees the BSUID, so the person's next message creates a fresh user with a fresh thread. They lose their `/expiry` choice and start from the default; that is the accepted cost of not keeping an identity nobody uses.
5. **It runs on a schedule, with no operator action.** A daily run deletes what is stale, is bounded per run, and is idempotent: a run that fails halfway is completed by the next one. A failure alerts; a success logs counts only — never a BSUID, a user id, or message text.
6. **It is safe to run.** A dry-run mode is the default until explicitly enabled, the target environment is logged, and a per-run cap bounds the blast radius of a mistake.
7. **The policy is written down.** The privacy policy's retention section states the WhatsApp window, and `arch.md` records the rule and the mechanism.
8. **A BSUID rotation is recognised, not answered.** `apps/whatsapp` stops treating Meta's `system` message as user content: it never replies to it, and it uses the rotation as the earliest possible signal that the old identity is dead (deleting it at once, or at minimum not waiting for the inactivity window).

## Success Criteria

The issue's "Done when" bullets become these. Each is testable.

- [ ] **The rule is stated and implemented.** A WhatsApp user is stale when their newest message is older than `WHATSAPP_USER_RETENTION_DAYS` (default 30); a user with no thread is stale when their app row is older than the same window. The value is one configuration entry, documented in the env surface.
- [ ] **A stale user is deleted whole.** After a run, the auth user, its `whatsapp` account row (the BSUID), its sessions, the app row, the thread, its messages, its tool-call records, its shares, its feedback and its preferences are all gone, and a tombstone exists for the app-row id.
- [ ] **A fresh user is untouched.** A user whose newest message is inside the window keeps every row, including their `/expiry` preference.
- [ ] **A returning user gets a new identity.** After a stale user is deleted, a message from the same BSUID creates a new auth user, a new app row and a new thread, and is answered normally.
- [ ] **The run is idempotent.** Running it twice in a row deletes nothing the second time and reports zero.
- [ ] **A half-finished run heals.** If the auth-side delete fails for a user, the run reports it, the user is refused in the meantime, and the next run completes the delete.
- [ ] **It runs automatically.** A scheduled run exists in production and staging, with no operator action, and its outcome is visible (counts on success, an alert on failure).
- [ ] **It is safe by default.** A dry run deletes nothing and reports what it would delete; a per-run cap is enforced; the target environment is logged.
- [ ] **Nothing personal is logged.** Logs and alerts carry counts, ids and statuses only — never a BSUID, a phone number, or message text.
- [ ] **The policy is documented.** The privacy policy's retention section names the WhatsApp window, and `arch.md` records the rule, the mechanism and the tombstone interaction.
- [ ] **A `system` message is never answered.** A Meta `system` message (BSUID or phone-number change) produces no reply to the user, and the old identity is deleted at once rather than waiting out the window.

## Constraints

- **Two databases, one owner each.** Only `apps/auth` connects to the auth database; `apps/api` reaches it only over HTTP at its public origin. A cleanup that deletes auth users must go through `apps/auth`. A psql script holding both URLs would be a third connector and is out of bounds.
- **`apps/auth`'s account endpoints are bound to the caller's own JWT and a live session.** A stale user has neither, so a new service-key-authenticated path is required for the auth-side delete.
- **The tombstone invariant.** A tombstoned id never has an app row; every app-row delete writes its tombstone in the same transaction.
- **`apps/api` carries WhatsApp code only in two sanctioned files** (`lib/ai/prompts/facilitator-whatsapp.ts` and `src/app/api/v2/chat/complete/route.ts`), enforced by a source scan over `apps/api/src/` and `apps/api/lib/`. A cleanup job that names WhatsApp must live outside those directories (the scan does not cover `apps/api/scripts/`) or be added to the allow-list with a spec justification.
- **`apps/whatsapp` has no database access.** It talks to `apps/auth` and `apps/api` over HTTP only, so it cannot delete rows itself.
- **Railway deploy config is the dashboard, not `apps/*/railway.toml`.** A new scheduled service is a dashboard change, recorded in the toml and `RELEASE.md` in the same PR.
- **Railway cron runs a service's start command on a schedule and expects it to exit.** A cron service cannot be the existing `next start` process; it needs its own start command. Railway also runs the start command once at creation, before any schedule fires.
- **No repository secrets in CI.** A GitHub Actions schedule is not an option: the workflows deliberately use no repository secrets, and the production database URL is one.
- **The frozen API contract.** No change to thread GET, share GET, or the mobile contract.
- **Deleting rows changes the admin dashboard's counts.** Users, threads and messages per day will drop as stale users are removed.

## Assumptions

- A WhatsApp user has at most one thread at a time, because `apps/api` replaces it on the next message after the expiry window and a WhatsApp user has no credential to use another client. (Verified in `apps/api/lib/db/threads.ts`.)
- `threads.updated_at` is bumped by every stored message, but a failed turn may write only a `tool_call_orphans` row and deliberately not bump it. Activity is therefore measured from `messages.created_at`, with the app row's `created_at` as the fallback for a user with no thread.
- Meta's `system` message is the only signal of a BSUID rotation, and it arrives on the existing `messages` subscription with no extra subscription.
- The 30-day default is a product decision the owner can change; the mechanism must not hard-code it.
- Deleting a user's `/expiry` preference is acceptable: the default applies on their return, and they can set it again.
- The auth database's `session` rows for a deleted user are removed by cascade; no separate session sweep is needed for correctness (a sweep for *expired* sessions of live users is a separate, optional concern).

## Solution Approaches

### Approach 1: Scheduled sweep, decision in `apps/api`, deletion through a new `apps/auth` service endpoint

A daily job (a Railway cron service) runs a script in `apps/api` — the only service that can see activity. It selects stale WhatsApp users from the app database, and for each one: deletes the auth user through a new service-key-authenticated endpoint at `apps/auth`, then deletes the app row and writes its tombstone in one transaction, then marks the tombstone's auth half done. The endpoint is a small, reusable primitive: delete one user by id, refuse system and service accounts, idempotent (204 for already-gone), ids-only logging.

- **Pros.** The decision lives where the data is. One new endpoint, one new script, one new Railway service. Reuses the existing tombstone and pending-delete machinery. The endpoint is also what a future admin "delete this user" action needs. The script sits outside the source scan's scope, so it can name WhatsApp without weakening the invariant.
- **Cons.** A new Railway service to configure in the dashboard. A new service key to issue and rotate. The auth-side delete is a new privileged path that must be reviewed carefully (it can delete any user by id).
- **Risk/complexity.** Medium. The privileged endpoint is the main risk; it is bounded by refusing system/service accounts, by a dedicated permission set that no other key can satisfy, and by ids-only auditing.

### Approach 2: Scheduled sweep, decision in `apps/auth`, deletion local

`apps/auth` runs the schedule. It asks `apps/api` for a list of stale user ids through a new service-key endpoint, deletes each auth user locally, then tells `apps/api` to delete the app rows and write tombstones.

- **Pros.** The auth delete is local (no new privileged endpoint at `apps/auth`). The credential that can delete auth users never leaves `apps/auth`.
- **Cons.** Two new endpoints instead of one, and the *decision* (the complex part) moves to the service that cannot see the data. `apps/api` must expose a list of user ids to a caller, which is a new disclosure surface. The two halves are more tightly coupled: a partial failure leaves the list stale.
- **Risk/complexity.** Medium-high. More moving parts, and the decision is in the wrong place.

### Approach 3: Sweep on write (piggyback on the next message)

When a WhatsApp user sends a message, clean up their own stale rows first — or, in `apps/auth`'s exchange, delete and recreate a user whose last activity is older than the window.

- **Pros.** No new service, no new endpoint, no schedule. Cheap.
- **Cons.** It only cleans up users who come back, which is exactly the population that does not need cleaning. The never-returning user — the whole problem — is never touched. `apps/auth` also cannot see activity, so it would have to ask `apps/api` on every exchange, adding a call to the hot path.
- **Risk/complexity.** Low to build, but it does not solve the problem. Rejected as the primary mechanism; it is a useful *complement* (a returning user's own old rows are cleaned immediately).

### Approach 4: Manual operator script

An operator runs a script (or a documented psql procedure) periodically.

- **Pros.** Smallest build. No new service, no new endpoint if the script runs inside `apps/auth`'s image and calls `apps/api` for the app half.
- **Cons.** The issue asks for automatic removal. PDPL/SDAIA treat a retention policy that is not operationalised as no policy at all, and a manual cycle has no evidence trail unless someone keeps one. It also depends on a human remembering.
- **Risk/complexity.** Low to build, high to sustain. Rejected as the primary mechanism; the same script should still be runnable by hand (dry-run and one-off modes), which is how the first production run should be done.

### Approach 5: Anonymise instead of delete

Keep the rows, null or replace the identifying columns.

- **Pros.** Analytics survive. No cascade to reason about.
- **Cons.** `threads.user_id` is `NOT NULL` and cascades, so "anonymising" means either a schema change or a synthetic user per deleted person — which is just deletion with extra steps and a new row to keep. The message text itself is the personal data; anonymising the link does not anonymise the content. GDPR and PDPL both require *irreversible* anonymisation, and a thread of religious questions tied to a stable pseudonym is not that.
- **Risk/complexity.** High, for no compliance benefit. Rejected.

### Recommended: Approach 1, with Approach 3 as a complement and Approach 4's script as the manual entry point

Approach 1 puts the decision where the data is, adds exactly one privileged primitive, and reuses the tombstone machinery that already exists for `DELETE /v2/users/me`. Approach 3 is a cheap complement — a returning user's own stale rows are cleaned on their next message — but it cannot be the mechanism. Approach 4's script is the same code with a dry-run and a one-off mode, which is how the first production run should be executed and how an operator answers an ad-hoc erasure request.

The BSUID-rotation piece is small and belongs in the same spec: `apps/whatsapp` must stop answering `system` messages (today it either refuses the payload or replies "I can't process systems yet"), and the rotation is the earliest signal that an identity is dead. Deleting the old identity at once is the simplest correct use of that signal; *linking* the old identity to the new one (so the person keeps their thread and preference) is a larger feature and belongs to the identity-joining work, not here.

## Open Questions

**Critical (blocks progress)**

- None. The mechanism, the window and the deletion set are decided above; the plan can proceed.

**Important (shapes design)**

1. **Is 30 days the right default?** The spec recommends 30 (Meta's own content clock, and generous against a thread whose purpose ends in 24 h). 7 is defensible; 90 is the outer bound. The owner should confirm the number, because it is a product and privacy statement, not a technical one.
2. **Should the first production run be a dry run?** Recommended: yes, with the counts reviewed before the first real run. Confirm.
3. **Does the admin dashboard need to keep its historical counts?** Deleting users drops the user/thread/message counts. Accepting "active counts" is simplest; snapshotting a daily aggregate before deleting is a follow-up if the numbers matter.
4. **Should the tombstone table be pruned?** Tombstones hold an id and two timestamps, no personal data, and are only needed while a JWT for that id could still arrive (≤15 min) or a first-use insert could race. Pruning them after, say, 30 days is safe but optional.

**Nice-to-know (optimization)**

5. **Should a returning user keep their `/expiry` preference?** Today they lose it. Keeping it would mean not deleting the preference, which means keeping a row keyed by a user id that no longer exists — a schema change. Not worth it.
6. **Should expired sessions of *live* users be swept?** They accumulate (30-day lifetime, refreshed daily) but are not personal data beyond the user id. A separate, optional sweep.
7. **Should the rotation *link* identities instead of deleting the old one?** That is the identity-joining feature (#475 territory), not retention.

## Test Scenarios

**The rule**

- A user whose newest message is 31 days old is stale; one whose newest message is 29 days old is not.
- A user with no thread whose app row is 31 days old is stale; at 29 days, not.
- A user with a thread whose newest message is old but whose app row is new (a re-created identity) is judged by the message, not the row.
- The window is read from configuration; changing it changes the verdict with no code change.

**The deletion set**

- Deleting a stale user removes the auth user, its `whatsapp` account row, its sessions, the app row, the thread, its messages, its `tool_call_orphans`, its `shares`, its `feedback` and its `preferences` — asserted row by row on a real database (pglite), not by mocks.
- A tombstone exists for the deleted app-row id, with `auth_deleted_at` set.
- A fresh user's rows are all still there, including the `/expiry` preference.
- A user with a thread but no messages (impossible by construction, but asserted) is handled without error.

**The return path**

- After a stale user is deleted, a message from the same BSUID creates a new auth user, a new app row and a new thread, and is answered.
- A JWT minted for the deleted user before the delete is refused (the session is gone).

**Failure and idempotence**

- An `apps/auth` outage during a run leaves the tombstone pending, reports the failure, and the next run completes the delete.
- A second run immediately after a successful one deletes nothing and reports zero.
- A run interrupted after the auth delete but before the app-row delete leaves an orphan app row that the next run removes (and the person's next message still works, because the BSUID was freed).
- A per-run cap is enforced: with more stale users than the cap, one run deletes the cap and the next run continues.

**Safety**

- A dry run deletes nothing and reports the same counts a real run would.
- The script refuses to run without the explicit enable flag, and logs the target environment.
- Logs and alerts contain no BSUID, no phone number and no message text (asserted on captured output).

**The `system` message**

- A `user_changed_user_id` payload produces no reply to the user and no 4xx to Meta.
- A `user_changed_number` payload is handled the same way.
- The old BSUID's identity is deleted (or, if the rotation is deferred, is left to the inactivity sweep) and the new BSUID's first message creates a new user.

**The source scan**

- The cleanup code does not add a WhatsApp-naming line to `apps/api/src/` or `apps/api/lib/`; the scan still passes with its existing allow-list.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A bug deletes active users | Low | High | Dry run by default; per-run cap; activity measured from stored messages, not a timestamp a failed turn might skip; the first production run is a reviewed dry run |
| The privileged delete endpoint is abused | Low | High | A dedicated service key with its own permission set (no other key can satisfy it); refuses system and service accounts; idempotent; ids-only audit log; the same review bar as the exchange |
| A returning user is locked out | Low | Medium | The auth-side delete frees the BSUID; the app-row delete and tombstone happen after it; a pending tombstone is retried by the next run |
| The auth delete fails and the user is refused until the next run | Medium | Low | Bounded by the daily schedule; reported; the user's next message after the retry creates a fresh identity |
| The cron service is misconfigured (wrong database) | Low | High | Explicit enable flag; the target environment is logged; a dry run is the default; the service is created with the flag off |
| Admin dashboard counts drop | Certain | Low | Accepted and documented; a daily aggregate snapshot is a follow-up if the numbers matter |
| The source scan fails on a WhatsApp-naming line | Medium | Low | The job lives outside the scanned directories; if it must move inside, the allow-list entry cites this spec |
| A BSUID rotation is missed (no `system` handling) | Certain today | Low | The inactivity sweep catches the orphan anyway; handling `system` messages makes it immediate |
| The retention window is set too aggressively | Low | Medium | One configuration value, documented; the owner confirms the default before the first real run |

## References

- Issue: [iaser-ai/ansari#359](https://github.com/iaser-ai/ansari/issues/359)
- Spec 321 — WhatsApp support in the monorepo (decision 3 deferred retention to this issue)
- Spec 329 — apps/auth service API keys and the WhatsApp exchange (the BSUID identity, the service-key pattern)
- Spec 300 — Better Auth migration (the tombstone, `DELETE /v2/users/me`, the orphan-row procedure)
- Spec 360 — the non-streaming WhatsApp answer endpoint (thread lifecycle moved into `apps/api`)
- Issue #400 — unbounded thread history for web users (a different problem)
- Issue #475 — joining a provider identity to an existing account (the identity-linking counterpart to BSUID rotation)
- `codev/resources/arch.md` — Authentication & Authorization (the tombstone invariant, the two-database rule, the service-key registry)
- `docs/cutover/better-auth-cutover.md` — "Orphan app rows" (the existing cleanup procedure and its SQL)
- Meta: [Business-scoped user IDs](https://developers.facebook.com/docs/whatsapp/business-scoped-user-ids) · [System messages webhook reference](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/system) · [WhatsApp Business Solution Terms](https://www.whatsapp.com/legal/business-solution-terms) · [WhatsApp privacy policy (inactivity deletion)](https://www.whatsapp.com/legal/privacy-policy-uk)
- Meta Cloud API retention (30 days for content and routing identifiers): [usetenashi](https://usetenashi.com/blog/whatsapp-api-data-privacy) · [Qiscus](https://www.qiscus.com/en/blog/whatsapp-business-api-compliance-data-privacy) · [InfiQ](https://www.infiq.in/glossary/data-retention)
- BSUID rotation handling: [360dialog](https://360dialog.com/blog/whatsapp-bsuid-integration) · [Kapso](https://docs.kapso.ai/docs/whatsapp/business-scoped-user-ids) · [Dualhook](https://dualhook.com/docs/contacts-bsuid-webhooks) · [Clickatell](https://www.clickatell.com/blog/what-whatsapps-bsuid-means-for-your-business)
- GDPR storage limitation: [gdprregulation.eu](https://www.gdprregulation.eu/data-retention-requirements) · [secureprivacy.ai](https://secureprivacy.ai/blog/eu-data-retention-rules-gdpr)
- Saudi PDPL Art. 18 and SDAIA destruction guideline: [dsecuretech](https://dsecuretech.com/blog/pdpl-sa-compliance) · [waqi.ai (audit expectations)](https://waqi.ai/blog/pdpl-data-retention-deletion-policy-saudi-business-sdaia-violation) · [saudiprivacylaw.com](https://saudiprivacylaw.com/blog/pdpl-data-retention-requirements-legal-holding-periods-safe-deletion)
- LLM chat retention: [hardshell.ai](https://hardshell.ai/ai-data-retention-periods) · [llmnesia](https://www.llmnesia.com/blog/ai-conversation-history-limits-compared)
- WhatsApp BSP / assistant retention schedules: [Twilio](https://www.twilio.com/en-us/blog/new-data-controls-twilio-messaging) · [DHL Viva](https://www.dhl.com/content/dam/dhl/global/dhl-freight/documents/pdf/glo-freight-privacy-notice-virtual-assistant-chatbot-viva.pdf) · [Waaru](https://www.waaru.app/privacy) · [WusoolGrowth](https://www.wusoolgrowth.com/en/privacy) · [Binx](https://www.usebinx.com/privacy) · [sea-distribution](https://www.sea-distribution.com/en/privacy)
- Railway cron jobs: [docs.railway.com/cron-jobs](https://docs.railway.com/cron-jobs)
