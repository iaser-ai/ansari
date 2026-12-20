# Specification: Retain and clean up WhatsApp users and threads

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
Keep implementation phases, file paths, code, and "first we will… then we will…"
out of the spec — those belong in codev/plans/<id>-*.md.
-->

**Issue:** [iaser-ai/ansari#359](https://github.com/iaser-ai/ansari/issues/359) — "legacy/whatsapp: clean up WhatsApp users and threads that are no longer used"

**Title note.** The issue says `legacy/whatsapp`, but that service was deleted at the production cutover (2026-12-19). The live service is `apps/whatsapp`, and the data lives in `apps/api`'s database and `apps/auth`'s database. This spec treats the issue as **apps/whatsapp + apps/api + apps/auth: retention**, and the issue should be retitled to match.

# Spec 359: WhatsApp user and thread retention

## Problem Statement

Every WhatsApp user is a permanent row in two databases, and nothing ever removes one.

A WhatsApp user is one auth user with no credential, found by its `{ providerId: 'whatsapp', accountId: <BSUID> }` account row (`packages/auth/src/whatsapp.ts`). The BSUID is Meta's business-scoped user ID: an opaque string, stored raw in `account.account_id` and nowhere else. No phone number is stored anywhere.

Two things make these rows accumulate without bound:

1. **Meta regenerates a BSUID when a user changes phone number.** The same person then arrives as a brand-new BSUID, and the old identity is orphaned forever. Meta reports the change on the `messages` webhook as a `system` message carrying `system.user_id` (new) and `system.previous_user_id` (old) — but `apps/whatsapp` does not recognise `system` messages, so today the person is answered "Sorry, I can't process systems yet" (or, on the more likely production payload shape, `UNEXPECTED_FORMAT_NOTICE`). The one signal that says "this identity is dead" is discarded, **and** an answer is sent to a message Meta's own reference says must never be answered.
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

1. **A WhatsApp user is identified by evidence it cannot forge.** The sweep must never be able to name a real web account. Two independent conditions must both hold on the app-database row:
   - **(a) The address is the derived WhatsApp address.** `users.email` must equal `whatsapp-<users.id>@noreply.askansari.ai` exactly — the same string `whatsappAddress(id)` builds in `packages/auth/src/reserved.ts`. This is unforgeable: `isReservedAddress` refuses the `@noreply.askansari.ai` domain at public registration, so no person and no client can create a row with such an address. Only the token exchange and the service-user script write one, and only the exchange writes a `whatsapp-` one.
   - **(b) `users.registered_via = 'whatsapp'`.** This is the value `WHATSAPP_REGISTERED_VIA` sets at creation. It is **not** sufficient on its own: `registered_via` is copied from the `X-Ansari-Client` header at `POST /api/v2/users/register`, so a web user registering with `X-Ansari-Client: whatsapp` would carry it (§Current State). It is a corroborating column, never the marker.
   - **(c) The auth side agrees.** The id is **not banned** (by `isBanned(user, now)`, so a ban whose `ban_expires` has passed does not count) and, for the identity delete, has a `whatsapp` account row.

   **The sweep runs three passes, and every deletion has exactly one owner.** A candidate is *chosen* by the app-side marker shape and then *classified* by the auth side, so no state is unreachable and no two passes claim the same row:

   | Pass | Selects (app side) | Asks `apps/auth` | Deletes |
   |---|---|---|---|
   | **A1 — stale, not banned** | marker shape, activity older than the window, **no tombstone** | state = `whatsapp`, not banned, `role = 'user'` | auth user, then app row + tombstone with **both** timestamps, in one transaction |
   | **A2 — stale, banned** | marker shape, activity older than the window, **no tombstone** | state = `whatsapp`, banned | app row + tombstone with **`content_deleted_at` set, `auth_deleted_at` NULL** — content only, one transaction |
   | **B — orphan content** | marker shape, older than the window, **no tombstone** | state = **`absent`** (the auth user is already gone) | app row + tombstone with **both** timestamps |
   | **C — banned identity completion** | `deleted_users` where `content_deleted_at IS NOT NULL AND auth_deleted_at IS NULL` | state = `whatsapp` and no longer banned → delete the auth user; state = `absent` → nothing left to delete | the auth user (if present), then set `auth_deleted_at` |
   | **D — pending auth half** | `deleted_users` where `auth_deleted_at IS NULL AND content_deleted_at IS NULL` (written by `DELETE /v2/users/me` and interrupted) | state = `whatsapp` → finish the delete; state = `absent` → nothing left | the auth user (if present), then set `auth_deleted_at` |

   **`content_deleted_at` means "the content-only delete happened", not "there is a tombstone".** The name is a shorthand for *content deleted first, identity deliberately preserved*; a full delete sets both columns. `DELETE /v2/users/me` is **unchanged** by this spec: it writes `(NULL, NULL)` and then sets `auth_deleted_at`, so it produces the exact shapes it already produces, and pass D is what finishes one that was interrupted.

   The banned-user state is written by **A2 and only A2**, and that is the shape pass C later completes. An earlier draft attributed the row to "pass A" while excluding banned ids from pass A, which made item 16's content delete unimplementable; splitting A into A1/A2 is what resolves it.

   **A1's write is one transaction, so the crash state cannot occur.** A1 sets both timestamps atomically, so a failure leaves either no tombstone or a complete one — never the banned signature. Pass C selects only `content_deleted_at IS NOT NULL`, so it can meet exactly two shapes: A2's (auth still present, ban lapsed) and a legacy row whose auth user another path removed. A pending auth half from `DELETE /v2/users/me` has `content_deleted_at` NULL and is **excluded by construction** ? it belongs to pass D, not pass C.

   Pass B is what makes the auth-first crash window self-heal: the orphaned app row has no `whatsapp` account row *because its auth user was deleted*, so pass A excludes it and pass B is exactly what collects it. Pass C is what lets an expired ban reach a complete delete; without it, item 6's "the identity is preserved" would have become "preserved forever".

   **Every pass applies the same window and the same re-check.** Pass B's extra condition is that the app row must itself be older than the window (an orphan app row is not urgent), and it re-reads before deleting exactly as A1 does: it is an irreversible path, so it gets the identical guard rather than a weaker one.

   **`banned` is `isBanned(user, now)`**, the same predicate the exchange uses — not a raw `banned` column — so a timed ban that has elapsed is not treated as in force, and a permanent one (no `ban_expires`) always is. A1, A2 and C all turn on this.

   **The legacy tombstone shape is enumerated, with no backfill.** Before `content_deleted_at` exists every tombstone has it NULL, so `(NULL, NULL)` is a pending auth half and `(NULL, set)` a completed delete — both already correct under the new column's default. **No backfill is needed or wanted**, and pass C's `content_deleted_at IS NOT NULL` filter excludes every legacy row by construction.

   - **Excluded unconditionally:** any row with `system_key IS NOT NULL` (the `ai-skill` and `client:<id>` accounts), and any row whose address is a `service-…@noreply.askansari.ai` service address.

   **Corroboration, not invention: the auth side already applies the same test.** `decideUnderLock` in `packages/auth/src/whatsapp.ts` refuses a user unless it has exactly one account row, that row is the `whatsapp` row for the BSUID, the address is `whatsappAddress(id)`, `registered_via` is `whatsapp`, and `role` is exactly `user`. Conditions (a) and (b) are the app-side restatement of checks the exchange already performs on every message, so the sweep and the exchange cannot disagree about who a WhatsApp user is.

   **Where the sweep's test is deliberately narrower, and why it is safe.** Item 9's lookup returns `whatsappAccount`, `banned` and `role`, so the sweep can and does require `role = 'user'`, matching `decideUnderLock`. It does **not** re-check "exactly one account row" or the address on the auth side: the address half is already conditions (a), and a user with a second account row cannot exist for a BSUID produced by the exchange (it inserts one row and the unique constraint is `(provider_id, account_id)`). The endpoint's delete **does** require exactly one `whatsapp` row, so the stricter test runs immediately before the irreversible step. The asymmetry is deliberate: cheap facts at selection, the expensive re-verification at deletion.

   **Scope of the "no `whatsapp` account row" test.** It applies to **selection only** — an id with a candidate-shaped app row but no `whatsapp` account row is not selected for deletion. It does **not** apply to the endpoint's contract, which must still accept the *absent* case: an app row whose auth user is already gone has no account row to check, and refusing it would make orphan healing (item 14) unsatisfiable. The three-state contract is stated in item 13 and in the Success Criteria.

   **A class this rule cannot see: auth-only orphans.** `apps/auth`'s exchange creates the auth user and its `whatsapp` account row (`resolveOrCreateWhatsappUser`) **before** the per-user budget is consumed and before `issueWhatsappToken` applies the ban and eligibility checks (`apps/auth/src/routes/whatsapp.ts`). A request refused at that stage — a 429, or a `banned`/`ineligible` refusal — therefore leaves an auth user with a BSUID and **no app row and no message**. An app-side sweep, whose only clock is `messages.created_at`, can never see this population. This spec does **not** cover it, deliberately: closing it needs a *new* decision (what is this user's age measured from — the auth row's `created_at`? — and who may list their ids), and an auth-local approximation ("no session row" ⇒ never issued) is **unsafe**, because a purge of expired sessions would make a real user with an app row look like one. Instead, item 10 requires it to be **measured**, and Open Question 7 carries the decision.
2. **One rule, one number.** A WhatsApp user is **stale** when their newest stored message is older than `RETENTION_IDLE_DAYS` (default **30**). The clock is the newest row in `messages` for the user's thread **of any role** — not the user's own inbound rows, and not `threads.updated_at`:

   `createMessage` sets `updated_at = now()` and inserts the message in the same call (`apps/api/lib/db/threads.ts`), so `threads.updated_at ≥ max(messages.created_at)` always. Measuring from `messages` is therefore the **more aggressive** clock, which is the right direction for a retention rule: it ages the data we actually hold, not a bookkeeping column. A failed turn cannot make a thread look younger, because the inbound user message is stored before the turn can fail.

   The fallback chain, in order — a user is judged by the first rung that exists:
   1. `max(messages.created_at)` over the user's threads, any role;
   2. if they have a thread with no messages, that thread's `created_at`;
   3. if they have no thread at all (the exchange succeeded but the chat call never did), the app row's `created_at`.

   No rung ever falls back to "now", which would make an unknown user immortal.
3. **A WhatsApp user has no separate thread problem.** A WhatsApp user has at most one thread: `apps/api` replaces it on the next message after the expiry window, and a WhatsApp user has no credential so they cannot use any other client. Deleting the user deletes the thread. (Unbounded thread history for *web* users is #400's problem, not this one.)
4. **The whole identity goes.** Deleting a stale user removes the auth user (which frees the BSUID), the app row, and — by cascade — the thread, its messages, its tool-call records, its shares, its feedback and the user's preferences. A tombstone is written so the id can never be resurrected.

   **Two id-keyed tables do not cascade and are enumerated deliberately.** `deleted_users` (the tombstone: kept indefinitely, see Open Questions) and `auth.rate_limit`, whose keys for a WhatsApp user are `sub:<user id>|/api/whatsapp/session` (`exchangeLimitKey`, `apps/auth/src/routes/whatsapp.ts` — not `accountLimitKey`, which a WhatsApp user never reaches). The rate-limit rows hold an id and a counter, no personal data; they expire on their own and are left to do so, but they are named here so the deletion set is not silently incomplete.
5. **A returning user is never refused, except while a ban is being observed.** The BSUID is freed by the auth-side delete, so the person's next message creates a fresh identity — `resolveOrCreateWhatsappUser` finds no `whatsapp` account row for the BSUID and mints a **new** user id (`randomUUID()`), so the new app row is a *new* row, not the old one. They lose their `/expiry` choice and start from the default; that is the accepted cost of not keeping an identity nobody uses.

   The one exception is a **previously banned** user: their identity was deliberately preserved (item 6), so they are refused while the ban is in force, and between the ban lapsing and the next pass-C run they are still refused. That window is bounded by the daily schedule and is the accepted price of not erasing moderation decisions; it is stated here rather than left for the wording "never refused" to overclaim.
6. **A banned user's identity is never swept, but their content is.** A ban is a moderation decision that outlives inactivity: a banned WhatsApp user is stale by definition (they cannot send anything), so an unconditional inactivity rule would erase permanent bans and let the same BSUID return clean. The **auth** side is therefore preserved — row, account, BSUID and ban — and the **app** side is still deleted on the ordinary window (item 16). Lifting a ban stays `apps/auth/scripts/ban-user.ts`'s job, and once a ban expires the ordinary identity window applies from the user's last activity.

   **This is a requirement on the new endpoint, not a property of the existing one.** `apps/auth`'s current `DELETE /api/account` performs **no ban check**; the refusal is new behaviour that the service-key delete must add, and it is stated here so the plan cannot mistake it for something already enforced.
7. **Staleness is re-checked immediately before the auth delete.** Selection and deletion are separate steps, and a user can send a message between them. The re-check therefore happens **before** anything is deleted — not inside the app-row transaction, which under item 14's auth-first order would run *after* the auth user was already gone and could not save them. The order within one candidate is: re-read activity → if active, skip → auth delete → app-row delete + tombstone. The per-run cap and the daily schedule both widen the selection window, so the re-check is required, not defensive.
8. **It runs on a schedule, with no operator action.** A daily run deletes what is stale, is bounded per run, and is idempotent: a run that fails halfway is completed by the next one.
   - **Failures alert.** An `apps/auth` outage, a refused candidate, or a failed app-row delete raises an alert.
   - **Silence alerts too.** A cron that never fires is the failure mode that most undermines this spec's compliance claim, and it produces no error to alert on. Every successful run therefore writes a heartbeat (its own timestamp and counts), and a **missing heartbeat past a threshold raises an alert**. A run that deletes zero is a success and still beats.
   - **A success logs counts only** — never a BSUID, a phone number, or message text. A **user id** may be logged, because the audit trail needs it: the tombstone, the endpoint's ids-only log and the run's per-id outcomes are keyed by it, and the id is not personal data once the address, the BSUID and the content are gone. The prohibition is on the identifiers a subject can be recognised by.
9. **The auth-side answers the sweep needs, and the app-side one, are one endpoint each.** Every condition in items 1, 6 and 10 crosses the two-database boundary, so the boundary is defined explicitly rather than left to the plan.

    **`apps/api` → `apps/auth`: `POST /api/service/retention/users`** (service key, retention permission). One batched endpoint, two modes:
    - **`{ ids: [...] }` → per-id facts:** `{ id, state, banned, role }`, where **`state` is one of three values** — `'absent'` (no auth user for this id), `'whatsapp'` (a `whatsapp` account row exists), or `'other'` (an auth user with no `whatsapp` row: a web or service account). The third state is not decoration: passes A, B and C require *opposite* behaviour for "the auth user is absent" (delete the app row) and "the auth user exists without a `whatsapp` row" (refuse), and a boolean could not tell them apart. `banned` is `isBanned(user, now)`; `role` lets selection require `role = 'user'`. No address, no BSUID, no name, no timestamps.
    - **`{ after: <cursor> }` → one page of ids:** the `whatsapp` account ids in id order, with a `next` cursor. This is what the auth-only orphan count consumes. It is **mandatory to the design**: an id list is the only way the app side can learn about an auth row that has no app row, because the app database has nothing to join against. It crosses in the clear only to the service that already writes tombstones for those very ids, over the same authenticated channel that carries every other auth call.

    **`apps/auth`: `POST /api/service/retention/delete-user`** (same service key). Deletes one id and answers 204, or refuses. It takes **no** app-side input and reaches **no** app database — it cannot, and the endpoint that claimed otherwise in an earlier draft was wrong: only the `apps/api` sweep knows whether an app row exists. Its 204 also covers the `absent` case, which is what lets pass B finish. It requires exactly one `whatsapp` account row of the id (the strict test, run immediately before the irreversible step) and refuses a banned id.

    **`apps/api` computes the orphan sets locally.** Pending auth halves and pass-C subjects are `deleted_users` rows — app-local reads by their two timestamps, no auth call needed for the selection. Auth-only orphans are the auth side's `whatsapp` ids paged minus the ids `public.users` holds.

10. **The auth-only orphan population is measured, not ignored.** The run reports the count of `whatsapp` auth users with no app row (item 9's paging), so the size of the class selection cannot see is known rather than assumed. It does not delete them (Open Question 7); it makes the number visible in every run's counts.
11. **There is a scale expectation, because the design depends on it.** The target population is bounded by the WhatsApp user base the service has actually seen — thousands, not millions — and the query shapes are chosen so the daily run costs a few indexed reads plus one page-walk. The candidate predicate embeds `users.id` in an expression, so it is **not index-usable** as written; the plan must either add a partial expression index on `(email)` for the `whatsapp-` prefix or drive selection from a cheaper indexed axis first. The orphan page-walk ships ids only, one page per run, capped. If the measured count (item 10) shows the population is materially larger, this item is the one that changes.
12. **The run leaves a record.** A new table `retention_runs` is written by every run, success or partial, with: `started_at`, `finished_at`, `deleted_identity` (A1 + C), `deleted_content_only` (A2), `deleted_orphan_rows` (B), `completed_pending` (D), `skipped_active` (the re-check), `auth_only_orphans`, `anomalies` (the all-rungs-NULL users of item 2), `failed`, `dry_run`, `environment`. A banned user is no longer *skipped* (the pre-split design skipped them), so there is no skipped-banned count: A2 handles them and `deleted_content_only` records it. Every count items 8, 10 and 12 require has a column; a run that reports them but does not record them is not evidence. No BSUID, no address, no message text. It carries a migration and a `DEPLOYED_THROUGH` bump (Constraints), and it is what the heartbeat evaluator reads.
13. **It is safe to run.** A dry run is the default until explicitly enabled, the target environment is named in every log line and alert from `process.env.ENVIRONMENT` (never a `RAILWAY_*` variable — see Constraints), and a per-run cap bounds the blast radius of a mistake.
14. **It is ordered so a returning user is never refused.** The order is **auth first, then app**:
    - *Auth deleted, app row still present.* The BSUID is free. A message from that bsuid now gets a **new** auth user (new id), and `resolveUser` creates a **new** app row for it — the person is answered normally. The old app row is orphaned, unreachable by that user (their id changed), and removed with its tombstone by the next run.
    - *App row deleted and tombstoned, auth delete still pending.* **Pass D** finishes the auth half from `deleted_users` where `auth_deleted_at IS NULL` — a set the app database can read by itself, which is why the healing requirement is reachable while a stale-pass selection (which reads app rows, and a tombstoned id has none) is not.
    - *Auth endpoint down.* No app row is touched. The run reports the failure (and the missing heartbeat, item 8) and the next run retries.

    **Why not app-first.** App-first also self-heals, through `resolveUser`'s tombstone read and `completePendingDelete`. But it heals by *refusing one message*: the auth user still exists, so the exchange succeeds and `resolveUser` answers `REFUSED` before completing the delete. Auth-first never refuses anybody, which is the stronger property, and it costs only a briefly orphaned app row that no user can reach. The residual on auth-first is that an already-minted 15-minute JWT still resolves the surviving app row; that is harmless (nothing new is written for an id being discarded) and is stated in the test scenarios rather than claimed away.
15. **The policy is written down, including backups — on the owner's instruction.** `arch.md` records the rule, the mechanism and the tombstone states. The privacy policy's retention section states the WhatsApp window, but `legal.ts` is edited **only on instruction**, with the wording pinned by a fixture and a test and an `EFFECTIVE_DATE` — so this spec proposes the wording and Open Question 4 carries the decision.
16. **A banned user keeps their ban and loses their content — on a separate column, not a false tombstone.** Item 6 preserves a banned user's *identity* so the ban outlives inactivity; that must not become unbounded retention of a thread. Separating the two is not free, because the tombstone machinery actively fights it:

    - **The trap.** `resolveUser` reads `deleted_users` when there is no app row and calls `completePendingDelete` if `auth_deleted_at IS NULL` — which **deletes the auth user**. So a content-only delete recorded as an ordinary pending tombstone would have the preserved auth row and its ban erased the moment the person's ban lifted and they messaged again. Writing `auth_deleted_at` instead would mark the tombstone as satisfied when the auth user still exists: false evidence, and it refuses the returning person forever.
    - **The resolution: a third state.** `deleted_users` gains a `content_deleted_at` column (`auth_deleted_at` keeps its exact meaning). A banned user's content delete writes the tombstone with **`content_deleted_at` set and `auth_deleted_at` NULL**, and `resolveUser`'s `completePendingDelete` is scoped to **`auth_deleted_at IS NULL AND content_deleted_at IS NULL`** — the genuine pending-delete signature. That single predicate closes all three leaks at once:

      | Tombstone | `content_deleted_at` | `auth_deleted_at` | Meaning | `resolveUser` does |
      |---|---|---|---|---|
      | none | — | — | never deleted | serve |
      | throttled user | NULL | NULL | pending auth half | complete the auth delete |
      | swept user | set | set | both halves done | refuse |
      | **banned user** | **set** | **NULL** | content gone, identity kept | **refuse, and touch no auth row** |

    - **Pass D inherits the same guard:** it selects `deleted_users` where `auth_deleted_at IS NULL AND content_deleted_at IS NULL`, so a banned user's tombstone is **not** a pending auth half and the orphan pass will never finish a delete that must not happen.
    - **The ban still binds.** `issueWhatsappToken` reads only the auth row, so a banned user with no app row still gets `{ kind: 'banned' }` — and `resolveUser` refuses before the ban ever lifts.
    - **Schema note.** `content_deleted_at` is a new nullable column, so this spec carries a migration and a `DEPLOYED_THROUGH` bump (Constraints).

17. **A BSUID rotation is recognised and never answered.** `apps/whatsapp` stops routing Meta's `system` message into user content, and it treats the rotation as the earliest possible signal that the old identity is dead. The immediate-deletion half is deliberately **out of scope for this spec** (see Open Questions).

    **What identifies a `system` payload, and where.** The predicate is: after the `statuses` and `other_number` checks (which must keep their precedence, exactly as today), the inbound message's **declared type key is `system`** ? i.e. `has(message, 'system')` ? regardless of what the `system` object contains. That key is what today's code already uses to derive `messageType`, so the classification reuses the existing probe rather than inventing a second one, and it must be taken **before** the required-field checks that would throw. The requirement is parser-level: `parseMetaPayload` returns `{ kind: 'system' }` before it demands any field it would otherwise throw on. A triage-level action is *not* equivalent — `triage` runs after `routeByPrefix` and `isMessageTooOld`, and in staging/dev `routeByPrefix` returns `answer: false` for a non-text message, so a `system` message there would take the `dev_filter` path instead. The parser is the only place that sees every `system` payload in every environment.

    **Both current paths are defects.** A `system` payload that keeps its declared type resolves to `messageType = 'system'`, gets `'unsupported'` from `triage`, and replies `"Sorry, I can't process systems yet. Please send me a text message."` (pinned in `apps/whatsapp/tests/fixtures/expectedOutputs.ts`). A payload missing `parseMetaPayload`'s required fields throws `UnexpectedMetaPayloadError`, and in production `app.ts` sends `UNEXPECTED_FORMAT_NOTICE` to a `replyTo` recovered from the payload's contacts ? **only when that `replyTo` exists**, since `app.ts` guards the notice on it. Meta's real system payloads generally carry `from` rather than `from_user_id`, so the throw path is the likely production one, though whether the notice goes out depends on the contacts array being present; silence must hold in both cases — which is why the test scenarios use a payload shaped as Meta actually sends it.

    **Why immediate deletion is not in scope.** Deleting the old identity the moment the rotation arrives would need a delete-by-BSUID path reachable from `apps/whatsapp`, which has no database access and no way to write a tombstone; routing it through `apps/api` would either add a third WhatsApp-naming route there (breaking the source-scan invariant's spirit) or require a new service key and a new privileged path — a second deletion mechanism alongside the sweep, built for a case the sweep already covers within one window. Rotation *volume* is recorded as nothing at all: a rotated-away identity is an ordinary A1 candidate, so it needs no separate measurement and no BSUID is logged to produce one. If the volume ever turns out to matter, immediate deletion becomes its own spec.

    What `system` messages **must not** do, and will be tested against: create a user, write a row, or reply to the person.

## Success Criteria

The issue's "Done when" bullets become these. Each is testable.

- [ ] **The candidate set is defined by three sources that agree.** The app-side shape is `users.email = 'whatsapp-' || users.id || '@noreply.askansari.ai'` **and** `users.registered_via = 'whatsapp'` **and** `users.system_key IS NULL`; **and** `apps/auth` reports the id's `state` and ban. A row with `registered_via = 'whatsapp'` but a web address (the `X-Ansari-Client` spoof) is **not** a candidate, nor is any `service-` address or `system_key` row, nor an id the auth side reports as `banned` or `role <> 'user'`.
- [ ] **Every deletion has exactly one owning pass.** A1 (`state = 'whatsapp'`, not banned, `role = 'user'`) deletes the identity then the content in one transaction; A2 (`state = 'whatsapp'`, banned) deletes the **content only**, writing `content_deleted_at` set and `auth_deleted_at` NULL; B (`state = 'absent'`) deletes the orphaned app row; C (`content_deleted_at` set, `auth_deleted_at` NULL, no longer banned) completes the identity delete. No row is claimed by two passes and none by zero. Asserted: an auth-first crash-window orphan is collected by pass B on the next run, and a banned user's preserved identity is swept by pass C once the ban expires.
- [ ] **The rule is stated and implemented.** A WhatsApp user is stale when the newest `messages.created_at` on their thread is older than `RETENTION_IDLE_DAYS` (default 30), falling back to the thread's `created_at`, then the app row's `created_at`. A rung whose value is `NULL` is skipped (Constraints), so no NULL column makes a user immortal. Measured from messages, not `threads.updated_at`, and from messages of any role. The value is one configuration entry, documented in the env surface.
- [ ] **The run is idempotent.** Running it twice in a row deletes nothing the second time and reports zero.
- [ ] **A failed auth delete touches nothing.** If the auth delete fails, no app row is deleted, the failure is reported, and the next run retries.
- [ ] **A stale user is deleted whole.** After a run, the auth user, its `whatsapp` account row (the BSUID), its sessions, the app row, the thread, its messages, its tool-call records, its shares, its feedback and its preferences are all gone, and a tombstone exists for the app-row id.
- [ ] **A fresh user is untouched.** A user whose newest message is inside the window keeps every row, including their `/expiry` preference.
- [ ] **A banned user keeps the ban and loses the content.** A stale banned user's auth row, account row and BSUID survive; their app row, thread, messages, tool-call records, shares, feedback and preferences are **deleted** with a tombstone. The user is still refused as banned afterwards (`{ kind: 'banned' }`, which `issueWhatsappToken` reads from the auth row alone), and never returns as a clean account.
- [ ] **A returning user is never refused.** The order is auth-first. After an auth delete succeeds and before the app row is removed, a message from the same BSUID creates a **new** auth user (the BSUID is free, and `resolveOrCreateWhatsappUser` mints a new id) with a **new** app row, and is answered normally; the old app row is orphaned, unreachable by that user, and removed with its tombstone by the next run. The requirement is "the person is answered", not "the old row is reused" — the id changed, so the old row cannot be reused.
- [ ] **Staleness is re-checked before anything is deleted.** A user who sends a message between selection and deletion is **not** deleted. The re-check runs before the auth call, not after it — under the auth-first order a re-check inside the app-row transaction would run too late to save the user. Tested by making a candidate active after selection and asserting **both** the auth user and the app row survive.
- [ ] **The endpoint's contract is explicit about all three states.** For a requested id: `state = 'absent'` → 204 and the app row is deleted with its tombstone (pass B, the half-finished-run heal); `state = 'whatsapp'`, not banned, `role = 'user'` → delete and 204; `state = 'other'`, or `whatsapp` while banned, or `role <> 'user'` → **refuse**, and the app row is left alone. The `absent` case is not a refusal: an orphan app row has no auth user by construction, so refusing it would make the healing criterion unsatisfiable.
- [ ] **The pending auth half is reachable.** The orphan-tombstone reads on the app side select `deleted_users` where `auth_deleted_at IS NULL AND content_deleted_at IS NULL` — app-local, so a tombstoned id with no app row is still finished. Asserted: a run that finds such an id completes the auth delete, and a banned user's tombstone (`content_deleted_at` set) is **not** selected by that pass but **is** by pass C once the ban expires.
- [ ] **It runs automatically and its silence is visible.** A scheduled run exists in production and staging with no operator action; counts on success, an alert on a **failed** run, and an alert on a **missing heartbeat**. The heartbeat is a `retention_runs` row; the evaluator is a **second, hourly** cron service reading that table and alerting when the newest row is older than the threshold. **In production the evaluator requires a recent row with `dry_run = false`**, so a sweep forgotten in dry run alerts instead of looking healthy while deleting nothing — the quietest possible failure of this whole spec. This is the only mechanism available in this repo (no Sentry cron check-in, no GitHub Actions schedule — Constraints). Tested against a stale table, an empty table, a fresh real row, and a fresh **dry-run-only** row in production.
- [ ] **It is safe by default.** A dry run deletes nothing and reports what it would delete; a per-run cap is enforced; `process.env.ENVIRONMENT` is named in every log line and alert.
- [ ] **Nothing personal is logged, and the audit trail exists.** Logs and alerts carry counts, statuses and **user ids** (the tombstone and the run's per-id outcomes are keyed by them) but never a BSUID, a phone number, an address, or message text. The two rules are reconciled deliberately: a user id is what the deletion evidence is made of, and no subject can be recognised from it once the address, the BSUID and the content are gone.
- [ ] **The auth-only orphan class is measured.** Every run reports the count of `whatsapp` auth users with no app row, so the population item 1 cannot see is a number in the report rather than an unexamined assumption.
- [ ] **The policy edit is proposed, not assumed.** `legal.ts`'s "change only on instruction" rule and its pinned wording/`EFFECTIVE_DATE` mean the privacy-policy text is **not** unilaterally edited by this change: the runbook proposes the exact wording naming `RETENTION_IDLE_DAYS`, and the owner instructs the edit (new `EFFECTIVE_DATE`, fixture and test updated together). `arch.md` records the rule, the mechanism, the tombstone states and the backups position.
- [ ] **A `system` message is never answered.** Classified **at the parser**, before the required-field checks: a `system` payload answers Meta with 200, replies to the person with **nothing**, creates no auth user and writes no row. Asserted for **both** current paths — the payload that survives parsing (the pinned `system` fixture) and the payload shaped as Meta actually sends (which throws `UnexpectedMetaPayloadError` today and produces `UNEXPECTED_FORMAT_NOTICE` in production) — and in **every environment**, including staging/dev, where `routeByPrefix` would otherwise divert it to `dev_filter`.

## Constraints

- **Two databases, one owner each.** Only `apps/auth` connects to the auth database; `apps/api` reaches it only over HTTP at its public origin. A cleanup that deletes auth users must go through `apps/auth`. A psql script holding both URLs would be a third connector and is out of bounds.
- **`apps/auth`'s account endpoints are bound to the caller's own JWT and a live session.** A stale user has neither, so a new service-key-authenticated path is required for the auth-side delete.
- **The tombstone invariant.** A tombstoned id never has an app row; every app-row delete writes its tombstone in the same transaction.
- **The activity columns are nullable, and a NULL rung is skipped.** `messages.created_at`, `threads.created_at` and `users.created_at` are all nullable in the schema, so the fallback chain must treat a NULL as "this rung does not exist" and fall to the next one. A `NULL` that ended the chain would make a user permanent, which is the one failure mode a retention rule cannot have. A user with **every** rung NULL is a schema anomaly: the run counts and reports them and deletes nothing.
- **A share link dies with its thread.** `shares.thread_id` cascades, so deleting a stale WhatsApp user's thread removes any snapshot share of it and a previously issued share URL starts returning 404. This is accepted and is not a change to the frozen contract (Constraints' next bullet): the share body is a snapshot, but the row is keyed to the thread, and retention deletes the thread. No WhatsApp user can issue a share today (they have no share UI), so this is a contract statement, not a user-visible regression.
- **`apps/api` carries WhatsApp code only in two sanctioned files** (`lib/ai/prompts/facilitator-whatsapp.ts` and `src/app/api/v2/chat/complete/route.ts`), enforced by a source scan over `apps/api/src/` and `apps/api/lib/`. A cleanup job that names WhatsApp must live outside those directories (the scan does not cover `apps/api/scripts/`) or be added to the allow-list with a spec justification.
- **The sweep's service key lives only in the cron service, and that is a deliberate, scoped exception.** Holding an `apps/auth` service key inside `apps/api` reverses the pinned "no shared credential" property: `config.authService` is asserted to carry exactly `jwtAudience`, `jwtIssuer`, `layerOrigin` and `url` (`apps/api/tests/config.test.ts`), and `AUTH_INTERNAL_SECRET` must be `undefined`. The key is therefore **not** part of `config.authService`, **not** read by the Next app, and **not** in the web service's environment: it is `RETENTION_SERVICE_KEY`, read only by `apps/api/scripts/`, present only on the cron service and the evaluator. `config.authService` keeps its four keys and its existing test keeps passing unchanged — stated here because "a key in the app" and "a key in a cron sidecar" are different properties, and only the second holds.
- **The scan covers the *name*, so the configuration variable and the code cannot say `whatsapp`.** `apps/api/lib/config.ts` is inside `apps/api/lib/`, so a `WHATSAPP_*` entry there — or a `state: 'whatsapp'` literal, or a `whatsapp-`-prefixed SQL fragment in any shared module — is a scan-5 failure. The variable is therefore **`RETENTION_IDLE_DAYS`**, and the sweep's code is self-contained under `apps/api/scripts/` (which the scan does not cover), importing only app-agnostic pieces from `apps/api` (the db client and schema). This is not cosmetic: it is the difference between the design compiling and not.
- **`apps/whatsapp` has no database access.** It talks to `apps/auth` and `apps/api` over HTTP only, so it cannot delete rows itself.
- **No code reads a `RAILWAY_*` variable (scan 6).** `apps/repo-scans` enforces this across every app's `src/` and `lib/`, every package, and **the api and auth scripts** — so the cleanup script is in scope. The target environment is therefore named from `process.env.ENVIRONMENT` (the same variable `apps/api`'s Sentry setup uses), never from `RAILWAY_ENVIRONMENT`. The cleanup script must add no `RAILWAY_*` read; scan 6 is a deliverable check, not an afterthought.
- **Railway deploy config is the dashboard, not `apps/*/railway.toml`.** A new scheduled service is a dashboard change, recorded in the toml and `RELEASE.md` in the same PR.
- **Railway cron runs a service's start command on a schedule and expects it to exit.** A cron service cannot be the existing `next start` process; it needs its own start command. Railway also runs the start command once at creation, before any schedule fires.
- **A standalone cron does not inherit Next's Sentry instrumentation.** `apps/api`'s error reporting is wired through Next's runtime (`lib/report/`); a script started by a cron service bypasses that, so it must initialise its own reporter (same DSN, same `process.env.ENVIRONMENT`) or its alerts go nowhere. This is a Constraints-level requirement, not a plan detail: "a failure alerts" is unimplementable without it, and `lib/report/` being the only place that makes `console`/Sentry calls still holds.
- **`tsx` is a devDependency of `apps/api`, and `apps/api/scripts/` holds only a bench.** A cron service running a TypeScript script therefore needs dev-dependencies installed in its image or a build step producing JS — a plan-level decision, recorded here so it is not discovered at deploy time.
- **No repository secrets in CI.** A GitHub Actions schedule is not an option: the workflows deliberately use no repository secrets, and the production database URL is one.
- **Backups: deleted rows may survive in a provider snapshot; this spec does not claim otherwise.** Neither database has point-in-time recovery, a retention-window setting, or a per-row purge mechanism reachable from this codebase; both are Railway-provisioned Postgres. The position is therefore stated, not implemented: deletion is immediate and irreversible **in the live databases**, the tombstone is the durable evidence of it, and any residual provider snapshot is outside our control and bounded only by Railway's own backup policy. This satisfies GDPR Art. 5(1)(e)'s "without undue delay" for the live system and is a **known gap** against SDAIA's stricter "backups are not destruction" reading. Closing it means either disabling provider snapshots for these databases or adding a nightly restore-and-purge job — both operator decisions, recorded in `RELEASE.md`, and out of scope here.
- **The frozen API contract.** No change to thread GET, share GET, or the mobile contract.
- **A new column needs a migration, and the deploy order is fixed.** `deleted_users.content_deleted_at` and `retention_runs` are schema changes: `drizzle-kit generate` → review SQL → a human applies it before deploy, and `DEPLOYED_THROUGH` in `apps/api/tests/migration/migration-schema-parity.test.ts` is bumped in the same PR (the bump is a human assertion that the migration will be applied first, not proof). `db:push` is never used.
- **Deleting rows changes the admin dashboard's counts.** Users, threads and messages per day will drop as stale users are removed.

## Assumptions

- A WhatsApp user has at most one thread at a time, because `apps/api` replaces it on the next message after the expiry window and a WhatsApp user has no credential to use another client. (Verified in `apps/api/lib/db/threads.ts`.)
- `createMessage` sets `threads.updated_at` and inserts the message in the same call, so `threads.updated_at ≥ max(messages.created_at)` always (verified in `apps/api/lib/db/threads.ts`). Activity is measured from `messages.created_at` (any role) because that is the data actually being retained and it is the more aggressive clock — **not** because `updated_at` might lag. The inbound user message is stored before a turn can fail, so a failed turn cannot make a thread look younger.
- **A returning user gets a new id, not the old one.** `resolveOrCreateWhatsappUser` mints `randomUUID()` when no `whatsapp` account row holds the BSUID, so after an auth delete the person's next message produces a new auth user and a new app row; any orphan app row from the interrupted run is unreachable by them and is cleaned by the next run.
- **The existing `DELETE /api/account` has no ban check.** The ban refusal in this spec is new behaviour on the new service-key endpoint, not a property being relied on today.
- **The derived address is unforgeable.** `isReservedAddress` refuses the `@noreply.askansari.ai` domain at public registration, so a row with a `whatsapp-<id>@noreply.askansari.ai` address can only have been written by the token exchange (or by the service-user script, which writes a `service-` prefix instead). Verified in `packages/auth/src/reserved.ts`.
- **`registered_via` is not trustworthy on its own.** It is copied from `X-Ansari-Client` at `POST /api/v2/users/register` (verified: `apps/api/src/app/api/v2/users/register/route.ts` uses `getClientId(request)`), so it corroborates but never identifies.
- **The exchange creates the auth user before it can refuse.** `apps/auth`'s exchange calls `resolveOrCreateWhatsappUser` and only then consumes the per-user budget and calls `issueWhatsappToken` (which applies the ban and eligibility checks), so a 429 or a `banned`/`ineligible` refusal leaves an auth user with a BSUID and no app row and no message (verified in `apps/auth/src/routes/whatsapp.ts`). This is the auth-only orphan class Desired State item 10 measures and Open Question 7 decides.
- **The auth database's rate-limit rows for a WhatsApp user are keyed by the exchange path** (`exchangeLimitKey` = `sub:<userId>|/api/whatsapp/session`), not by an account endpoint.
- **A `system` message reaches no user-creating path today.** `parseWebhook` keeps the declared type when the payload has that key, so a `system` message resolves to `messageType = 'system'`; `triage` finds no text and returns `'unsupported'`; `dispatch` handles that case *before* `#signInThen`, so no auth user and no app row is created. The defect is the reply the person receives. Verified in `apps/whatsapp/src/webhook/parseWebhook.ts` and `apps/whatsapp/src/conversationManager.ts`.
- **A `system` payload can also fail parsing, and that is the likelier path.** When required fields are missing, `parseMetaPayload` throws `UnexpectedMetaPayloadError` and production sends `UNEXPECTED_FORMAT_NOTICE` to a `replyTo` recovered from the payload's contacts. Meta's real system payloads carry `from` rather than `from_user_id`, so the throw path is the one to expect.
- Meta's `system` message is the only signal of a BSUID rotation, and it arrives on the existing `messages` subscription with no extra subscription.
- The 30-day default is a product decision the owner can change; the mechanism must not hard-code it.
- Deleting a user's `/expiry` preference is acceptable: the default applies on their return, and they can set it again.
- The auth database's `session` rows for a deleted user are removed by cascade; no separate session sweep is needed for correctness (a sweep for *expired* sessions of live users is a separate, optional concern).
- Bans are rare, so skipping banned users leaves the deletable population materially unchanged.

## Solution Approaches

### Approach 1: Scheduled sweep, decision in `apps/api`, deletion through a new `apps/auth` service endpoint

A daily job (a Railway cron service) runs a script in `apps/api` — the only service that can see activity. It selects candidates from the app database by the unforgeable marker (derived `whatsapp-` address **and** `registered_via = 'whatsapp'` **and** `system_key IS NULL`), judges staleness by the fallback chain, **skips banned users**, and for each remaining stale id: re-checks staleness in the deleting transaction (Desired State item 7), deletes the auth user through a new service-key-authenticated endpoint at `apps/auth` (**as re-verified by that endpoint**, including the ban), then deletes the app row and writes its tombstone in one transaction, then marks the tombstone's auth half done. The order is auth-then-app, stated once here and in Desired State item 14.

The endpoint is a small, reusable primitive: delete one user by id, refuse system and service accounts, refuse an id with no `whatsapp` account row, refuse a banned user, idempotent (204 for already-gone), ids-only logging. Its refusals re-derive the same conditions the sweep applied, so a caller that gets the marker wrong cannot delete a web account.

- **Pros.** The decision lives where the data is. One new endpoint, one new script, one new Railway service. Reuses the existing tombstone and pending-delete machinery. The endpoint is also what a future admin "delete this user" action needs. The script sits outside the source scan's scope, so it can name WhatsApp without weakening the invariant; and the endpoint's own refusals do not need to name WhatsApp at all (they check `provider`/`account` rows and the derived address), so the invariant is not weakened there either.
- **Cons.** **Two** new Railway services to configure in the dashboard (the sweep and the heartbeat evaluator — the evaluator is a deliberate second service, because nothing in this repo can detect a cron that never fires otherwise). A **new service plus its own key** — not merely "a new key": `SERVICES` in `packages/auth/src/service-users.ts` fixes permissions per service and the existing `whatsapp` entry is `{ whatsapp: ['mint'] }`, so a permission no other key can satisfy means a new registry entry (e.g. `retention: { retention: ['delete-user', 'read-users'] }`), a new service user created by the service-keys script, and per-environment key issuance. A new `retention_runs` table and a `deleted_users.content_deleted_at` column, so a migration. The auth-side delete is also a new privileged path that must be reviewed carefully (it can delete any user by id — though not any user that lacks a `whatsapp` row).
- **Risk/complexity.** Medium. The privileged endpoint is the main risk; it is bounded by its stacked refusals (system/service accounts, a missing `whatsapp` row, bans), by a dedicated permission set that no other key can satisfy, and by ids-only auditing.

### Approach 2: Scheduled sweep, decision in `apps/auth`, deletion local

`apps/auth` runs the schedule. It asks `apps/api` for a list of stale user ids through a new service-key endpoint, deletes each auth user locally, then tells `apps/api` to delete the app rows and write tombstones.

- **Pros.** The auth delete is local (no new privileged endpoint at `apps/auth`). The credential that can delete auth users never leaves `apps/auth`.
- **Cons.** Two new endpoints instead of one, and the *decision* (the complex part) moves to the service that cannot see the data — `apps/api` must expose a list of candidate ids before any of the staleness reasoning above can be applied, so the disclosure is of ids, not just counts. The two halves are also more tightly coupled: a partial failure leaves the list stale.
- **Correction to an earlier draft.** This approach's rejection does *not* rest on `apps/auth` lacking a privileged-delete concept: `apps/auth` already holds the service-key registry with per-service permissions, so the asymmetry between the two approaches is only *where the reason lives*. Approach 1 is preferred on that narrower ground.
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
   - **Sequencing consequence:** the mechanism must not hard-code it, so every phase before the first production run can proceed with 30 as a placeholder — but the **dry-run review cannot be signed off until the owner confirms the number**, since the dry run's counts are only meaningful against the real window. The plan must place that confirmation before the dry-run review, not before the code.
2. **Should the first production run be a dry run?** Recommended: yes, with the counts reviewed before the first real run. Confirm.
3. **Does the admin dashboard need to keep its historical counts?** Deleting users drops the user/thread/message counts. Accepting "active counts" is simplest; snapshotting a daily aggregate before deleting is a follow-up if the numbers matter.
4. **Who edits the privacy policy, and when?** The policy's text lives in `legal.ts`, whose own rule is "change only on instruction", and the wording is pinned by a fixture and a test with an `EFFECTIVE_DATE`. This spec therefore **cannot** simply require the edit: it needs the owner's instruction, a new `EFFECTIVE_DATE`, and the fixture and test updated in the same change. **Recommended:** the mechanism ships first and the policy edit follows as its own owner-driven change, with the window stated to match `RETENTION_IDLE_DAYS`. The success criterion is restated accordingly — the wording is proposed and ready, not unilaterally written.
5. ~~Should the tombstone table be pruned?~~ **Withdrawn — it contradicted the compliance argument.** An earlier draft proposed pruning tombstones after ~30 days, on the ground that they are only needed while a JWT for that id could still arrive (≤15 min). That reasoning covers the *functional* need and misses the *evidentiary* one: the tombstone is the only durable proof that a deletion happened, and PDPL/SDAIA treat a retention policy with no deletion evidence as no policy. Pruning it would delete the very artefact this spec cites as its compliance story. **Tombstones are kept indefinitely.** They hold an id and two timestamps, no personal data, and the correct follow-up (if the table ever grows enough to matter) is to aggregate them into a counted deletion log, never to drop the rows.
6. **Do the `auth.rate_limit` rows keyed `sub:<id>|/api/whatsapp/session` need cleaning?** They hold an id and a counter, no personal data, and expire on their own. Enumerated in Desired State item 4 so the deletion set is complete, but left to expire. Confirm that is acceptable to whoever reviews the policy.
7. **How should auth-only orphans be deleted?** `apps/auth`'s exchange creates the auth user and its `whatsapp` account row **before** the per-user budget and the ban/eligibility checks, so a request refused there (429, `banned`, `ineligible`) leaves an auth user with a BSUID and no app row and no message. An app-side sweep cannot see it. This spec measures it (Desired State item 10) but does not delete it, because:
   - the clock would have to be the auth row's `created_at` — a different rule from item 2, needing the owner's agreement;
   - an auth-local shortcut ("no session row ⇒ never issued") is **unsafe**: purging expired sessions would make a real user with an app row look like an auth-only orphan, and deleting on that basis would destroy a live conversation;
   - deleting inside `apps/auth` on a rule `apps/api` cannot validate is the approach this spec rejects (Approach 2).

   - The candidates: (a) let the new endpoint accept them, with `created_at` as the clock, decided by `apps/api` from the reported list; (b) a sweep requiring *both* auth age and the absence of any app row, which needs `apps/api` to answer; (c) accept a small permanent residue and keep measuring it. **Recommended: (a)**, as a follow-up spec once the measured count is known.

**Owner dependencies (not questions — things only the owner can do)**

- **A new `SERVICES` entry is an owner task, not just a code change.** Adding a `retention` service means: the registry entry in `packages/auth/src/service-users.ts`, new bounds in `limits.ts`, a new service user via the service-keys script, **new GitHub secret-scanning patterns registered by the owner** (`SECRET_SCANNING_PATTERNS` is derived but registration is a repo-settings action), and a runbook update. The spec's "a dedicated permission set" cannot be built without all five.
- **The two Railway cron services are dashboard changes**, recorded in the tomls and `RELEASE.md` in the same PR (Constraints).
- **The `dry_run = false` switch-on is a sequenced owner action, not a default flip.** The sweep ships dry-run by default (item 13) while the evaluator alerts unless it sees a recent **real** run in production — so between deploy and the owner's switch-on, the evaluator alerts. That is deliberate (it makes the switch-on impossible to forget), but it must be sequenced: deploy → owner reviews the dry-run counts → owner enables real runs → the alert clears. The plan states this order; the spec records that the alert *is* the reminder.

**Nice-to-know (optimization)**

8. **Should a returning user keep their `/expiry` preference?** Today they lose it. Keeping it would mean not deleting the preference, which means keeping a row keyed by a user id that no longer exists — a schema change. Not worth it.
9. **Should expired sessions of *live* users be swept?** They accumulate (30-day lifetime, refreshed daily) but are not personal data beyond the user id. A separate, optional sweep.
10. **Should the rotation *link* identities instead of deleting the old one?** That is the identity-joining feature (#475 territory), not retention.
11. **Should a rotation trigger immediate deletion of the old identity?** Out of scope here (see Desired State item 17). The sweep already covers the orphan within one window as an ordinary A1 candidate (a rotated-away identity keeps its app row and messages; it is not an orphan of any kind), so no separate measurement is needed and **no BSUID is logged**. If the volume ever warrants action it needs its own spec: a delete-by-BSUID path reachable from `apps/whatsapp`, which has no database access and cannot write a tombstone.

## Test Scenarios

**The rule**

- A user whose newest message is 31 days old is stale; one whose newest message is 29 days old is not.
- A user with no thread whose app row is 31 days old is stale; at 29 days, not.
- A user with a thread whose newest message is old but whose app row is new (a re-created identity) is judged by the message, not the row.
- **A thread with zero messages falls back to the thread's `created_at`**, not to "now" and not to the app row: a 31-day-old empty thread belongs to a stale user, a 1-day-old one does not.
- **An assistant-only thread is judged by the assistant rows.** A user whose only stored row is a 31-day-old assistant message is stale — "newest message of any role", not "newest inbound message".
- The window is read from configuration; changing it changes the verdict with no code change.

**The candidate set (the marker cannot be forged)**

- A row with `registered_via = 'whatsapp'` but a real web address (the `X-Ansari-Client: whatsapp` spoof) is **not** a candidate, even when stale.
- A real WhatsApp row (derived `whatsapp-<id>@noreply.askansari.ai` address **and** `registered_via = 'whatsapp'`) is a candidate.
- A row with `system_key` set (`ai-skill`, `client:<id>`) is never a candidate, whatever its address.
- A `service-…@noreply.askansari.ai` row is never a candidate.
- A candidate whose id has **no** `whatsapp` account row in the auth database is refused by the auth-side endpoint and left alone (the app row is not deleted on the strength of a guess).

**The deletion set**

- Deleting a stale user removes the auth user, its `whatsapp` account row, its sessions, the app row, the thread, its messages, its `tool_call_orphans`, its `shares`, its `feedback` and its `preferences` — asserted row by row on a real database (pglite), not by mocks.
- A tombstone exists for the deleted app-row id, with `auth_deleted_at` set.
- A fresh user's rows are all still there, including the `/expiry` preference.
- A user with a thread but no messages is handled by the fallback chain above (not by an error path).

**Bans and the tombstone states**

- A stale banned user's content IS deleted: app row gone, thread gone, `deleted_users` row present with `content_deleted_at` set and `auth_deleted_at` **NULL**; the auth user, its `whatsapp` account row and the BSUID are all still there.
- The banned user is still refused after their content is gone (`issueWhatsappToken` reads the auth row alone and answers `{ kind: 'banned' }`).
- **`completePendingDelete` does not fire for them:** when the ban expires and the person messages again, `resolveUser` refuses and **the auth row and its ban survive** — the regression this column exists to prevent.
- **Pass D does not touch them:** a tombstone with `content_deleted_at` set is not selected as a pending auth half, so the sweep never finishes a delete that must not happen.
- A genuine pending auth half (`auth_deleted_at` NULL **and** `content_deleted_at` NULL) **is** selected and completed.
- A dumped tombstone with both columns set is refused and nothing on the auth side is touched.

**The lookup endpoint's three states**

- `state = 'absent'` (no auth user): the caller deletes the app row (pass B) and the delete endpoint answers 204 for the same id.
- `state = 'whatsapp'` (a `whatsapp` account row): eligible, subject to ban and `role`.
- `state = 'other'` (auth user with no `whatsapp` row): **refused** — the app row is left alone. The wire value differs from `'absent'` precisely so this cannot be confused with the delete case.
- `banned` is `isBanned(user, now)`: a timed ban with `ban_expires` in the past reports `false`; a permanent ban reports `true`.
- The payload carries no address, BSUID, name or timestamp.
- The paging mode returns ids in id order with a usable cursor, and never more than the cap.

**The three passes**

- **Pass B collects a crash-window orphan:** an app row whose auth user was deleted (so it has no `whatsapp` account row) is **not** selected by pass A and **is** removed by pass B with a tombstone carrying both timestamps — the scenario the previous draft left unreachable.
- **Pass C completes an expired ban:** a banned user whose content was deleted has a tombstone with `content_deleted_at` set and `auth_deleted_at` NULL. While the ban is in force, pass C skips them. Once `ban_expires` passes, pass C deletes the auth user and sets `auth_deleted_at`.
- A content-deleted banned user with a **permanent** ban is never deleted by any pass.

**The tombstone is never stranded**

- **A1** writes both timestamps in one transaction: a simulated failure mid-delete leaves either no tombstone or a complete one, never the `content_deleted_at` set / `auth_deleted_at` NULL shape.
- **A2 is the only writer of that shape:** a banned stale user gets `content_deleted_at` set and `auth_deleted_at` NULL, their app row is gone, and their auth row and ban survive.
- A1 and A2 never both act on one id: a user banned between selection and delete is handled by A2 on the next run, not by both.
- Pass C handles `state = 'absent'`: a tombstone whose auth user is already gone is completed (no rows deleted, `auth_deleted_at` set) rather than skipped forever.
- Pass B applies the same inactivity window: a fresh orphan app row is **not** deleted; an old one is.
- Pass B re-checks before deleting, exactly as A1 does.

**The heartbeat**

- The evaluator's **own** silence is detected too: it writes its own heartbeat (a row or an emit), and because it is a Railway cron its absence is visible in Railway's own execution history ? stated explicitly because an unmonitored monitor is the classic hole. The spec accepts Railway's cron history as that backstop rather than building a third monitor.


- A run writes a `retention_runs` row on success and on partial failure, with `dry_run` and `environment` recorded.
- The evaluator alerts when the newest row is older than the threshold, when the table is **empty**, and not when it is fresh.
- A cron that never fires is therefore detected: the evaluator alerts on absence, which is the failure mode no error-based alert can see.

- A stale user whose ban has **expired** is swept normally (identity and content both go).
- A banned user's ban is never cleared by a run.

**The return path**

- After a stale user is deleted, a message from the same BSUID creates a new auth user, a new app row and a new thread, and is answered.
- A JWT minted for the deleted user before the delete is refused by `apps/auth` once the session is gone. **Note the honest boundary:** between the auth delete and the app-row delete the app row still exists, so an in-flight 15-minute JWT that `apps/api` validates locally would still resolve a user row for a few seconds. This is harmless (the id is being discarded, no new data is written for it, and the next run removes it), and the criterion above is deliberately scoped to `apps/auth`'s answer rather than to "the user is refused everywhere the instant the auth row goes".

**Failure and idempotence**

- An `apps/auth` outage during a run deletes **no** app rows, reports the failure, and the next run retries.
- **The re-check precedes the auth call:** a candidate that sends a message after selection but before its turn is skipped, and **both** its auth user and its app row survive. Asserted explicitly, because a re-check placed inside the app-row transaction would pass a naive test and still lose the user.
- **Auth-first crash window:** a run interrupted after the auth delete but before the app-row delete leaves an orphan app row. A message from that BSUID in the meantime is **answered**: the BSUID is free, `resolveOrCreateWhatsappUser` mints a **new** user id, and `resolveUser` creates a **new** app row for it. The old app row stays orphaned — the returning user's id has changed, so nothing can reach it — and the next run removes it with its tombstone.
- **Orphan healing:** a run that finds an app row whose auth user is already absent deletes the app row and writes its tombstone (the endpoint's absent case answers 204, not a refusal).
- **The pending auth half is reachable by pass D:** an id with a tombstone, an `auth_deleted_at` that is NULL and **no** app row is found by the orphan pass and its auth delete completes — the stale pass cannot see it, because it selects from app rows.
- **The lookup endpoint's answer is what selection uses:** an id whose app row looks like a WhatsApp user but which `apps/auth` reports as having no `whatsapp` account row, or as banned, is excluded from the identity deletion (and, when banned, from the content deletion too only for the auth half — the app half still goes).
- **A NULL activity rung is skipped:** a thread with `created_at` NULL and a message with `created_at` NULL falls through to the app row rather than becoming permanent; a user with every rung NULL is counted as an anomaly and not deleted.
- A second run immediately after a successful one deletes nothing and reports zero.
- A per-run cap is enforced: with more stale users than the cap, one run deletes the cap and the next run continues.
- **A dead cron is detected:** with no run inside the heartbeat threshold, the alert fires; a run that deletes zero still writes its heartbeat.

**Auth-only orphans**

- The run reports the count of `whatsapp` auth users with no app row (the class `apps/auth` creates before the budget/ban/eligibility checks). Those users are **not** deleted by this implementation.
- The report never prints their ids (count only), so the measurement is not a disclosure.

**Safety**

- A dry run deletes nothing and reports the same counts a real run would.
- The script refuses to run without the explicit enable flag, and names `process.env.ENVIRONMENT` in every log line and alert.
- Scan 6 still passes: no `RAILWAY_*` read is added anywhere, including the new script (asserted by the existing repo scan, which covers the api and auth scripts).
- Logs and alerts contain no BSUID, no phone number and no message text (asserted on captured output).

**The `system` message**

- A payload that survives parsing (the pinned `system` fixture) is classified `system` **at the parser**: 200 to Meta, no reply to the person, no auth user, no row.
- A payload shaped as Meta actually sends — carrying `from`, so `from_user_id` is absent and `parseMetaPayload` throws today — is also classified `system`: 200 to Meta and **no** `UNEXPECTED_FORMAT_NOTICE` to the person ? asserted **both** with a recoverable `contacts[0].user_id` (the case that notifies today) and without one. This is the likely production path, so it is the **primary** test; the fixture is secondary.
- Both cases are asserted in **every environment**, including staging/dev, where `routeByPrefix` returns `answer: false` for a non-text message and would divert a triage-level fix to `dev_filter`.
- The regression this fixes is pinned: today the fixture path replies **"Sorry, I can't process systems yet. Please send me a text message."** (`apps/whatsapp/tests/fixtures/expectedOutputs.ts`, the `system` entry — not the `errors` entry), and the fixture flips to "no reply".
- An ordinary unsupported type (a video note, a poll) still gets its existing "can't process this media type" notice — the `system` change must not silence real unsupported-media replies.

**The source scan**

- The cleanup code does not add a WhatsApp-naming line to `apps/api/src/` or `apps/api/lib/`; the scan still passes with its existing allow-list.
- **The configuration entry does not trip the scan:** it is `RETENTION_IDLE_DAYS` in `apps/api/lib/config.ts`, which is inside the scanned tree; a `WHATSAPP_*` name there would fail the build, so the name itself is a test.
- The WhatsApp-specific reasoning lives in `apps/api/scripts/`, which the scan does not cover.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A bug deletes active users | Low | High | Dry run by default; per-run cap; the candidate set requires a **derived, unforgeable** address (`whatsapp-<id>@noreply.askansari.ai`) *and* `registered_via`, so a web account cannot be named; activity measured from stored messages, not a timestamp a failed turn might skip; the first production run is a reviewed dry run |
| A web user is swept because it sent `X-Ansari-Client: whatsapp` | **Closed by design** | High | `registered_via` is treated as corroboration only; the derived address is the marker, and `isReservedAddress` makes it unforgeable at registration |
| The privileged delete endpoint is abused | Low | High | A **new** `SERVICES` registry entry with its own permission set, a new service user, per-environment keys; refuses system/service accounts, an id without a `whatsapp` account row, and a banned id; idempotent; ids-only audit log. Note: the endpoint does **not** and **cannot** check activity — `apps/auth` has no activity data, so the active-user re-check is the sweep's job (Desired State item 7), and the risk table says so rather than implying a second guard |
| A ban is silently erased by a sweep | **Closed by design** | High | The ban is never erased: the auth row (which holds it) survives, and only the app-side content is deleted (Desired State item 16). An expired ban returns the person to the ordinary window |
| A returning user is refused a message | **Closed by design** | Medium | The order is auth-first, so the BSUID is free before the app row goes; the person is answered against a **new** id and a **new** app row, and the orphan is swept. Chosen over app-first because app-first heals by refusing one message |
| A live conversation is erased by a stale selection | Medium | High | Staleness is re-checked **before the auth delete**; the per-run cap and daily schedule are what make the selection window real, so the re-check is required. Placed after the auth call it would be useless, which is why the ordering within one candidate is stated explicitly |
| The cron silently stops firing | Medium | High | A heartbeat per successful run, with an alert on its absence — a dead cron produces no error to alert on, and the compliance claim rests on deletion actually happening |
| Auth-only orphans (created before the exchange's checks) are never deleted | Certain | Low | Measured every run (Desired State item 10); deletion is Open Question 7, with a recommendation and the unsafe shortcut named |
| The auth delete fails and no cleanup happens that run | Medium | Low | No app row is touched on an auth failure (one ordering, stated once); bounded by the daily schedule; reported and detected by the missing heartbeat |
| The cron service is misconfigured (wrong database) | Low | High | Explicit enable flag; `process.env.ENVIRONMENT` in every log line and alert; a dry run is the default; the service is created with the flag off |
| Admin dashboard counts drop | Certain | Low | Accepted and documented; a daily aggregate snapshot is a follow-up if the numbers matter |
| The source scan fails on a WhatsApp-naming line | Medium | Low | The job lives outside the scanned directories; if it must move inside, the allow-list entry cites this spec |
| Scan 6 fails on a `RAILWAY_*` read | Medium | Low | The environment comes from `process.env.ENVIRONMENT`; the existing repo scan covers the api and auth scripts, so a mistake fails loudly |
| Deleted rows survive in a provider snapshot | Certain | Medium | **Known, accepted gap.** Stated in Constraints: no per-row purge exists, the tombstone is the durable evidence, and closing it is an operator decision (disable snapshots or add a restore-and-purge job) recorded in `RELEASE.md` |
| A BSUID rotation is answered with "can't process" | **Certain today** | Low | The `system` triage action: 200 to Meta, silence to the person, no row written |
| Rotation orphaning is widespread | Medium | Low | A rotated-away identity is an ordinary A1 candidate (it keeps its app row and messages, so its inactivity clock still runs) and the sweep removes it within one window. No BSUID is logged to count rotations; immediate deletion is a follow-up spec if it is ever justified |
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
