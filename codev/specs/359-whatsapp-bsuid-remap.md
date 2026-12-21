# Specification: Remap a WhatsApp user's account when Meta changes their BSUID

## Problem Statement

WhatsApp identifies a person by a **business-scoped user ID (BSUID)** — an opaque string Meta issues per business portfolio. Meta regenerates it when the person changes their phone number, so the same human arrives at us under a new identifier.

`apps/auth` resolves a BSUID to a user and creates one when there is none (`resolveOrCreateWhatsappUser`). A changed BSUID therefore creates a **second account**. The old account, its thread, its messages and its `/expiry` preference stay in the database, unreachable: the only key to them was the old BSUID, and nothing else in the system records it.

The person loses their conversation history and settings for doing something ordinary. We accumulate rows nobody can reach. Neither is visible to us today.

Meta does tell us. It sends a `system` message on the existing `messages` webhook carrying `system.user_id` (the new BSUID) and `system.previous_user_id` (the old one). We discard it, twice over:

1. `parseWebhook` requires `from_user_id`, which system payloads do not carry, so the payload throws `UnexpectedMetaPayloadError` before any handler sees it.
2. When a payload does parse, `triage` returns `unsupported` and `dispatch` replies *"Sorry, I can't process systems yet. Please send me a text message."* — to a message Meta's own reference says must never be answered.

So the one signal that says "this identity is dead, that one is the same person" is thrown away, and we answer it with a canned apology.

## Current State

### How a WhatsApp user is created

`apps/whatsapp` receives a Meta webhook, extracts the sender's BSUID, and calls `apps/auth`'s `POST /api/whatsapp/session` with a service key. `apps/auth` resolves or creates the auth user and its `{ providerId: 'whatsapp', accountId: <BSUID> }` account row, then signs a 15-minute `{sub, sid}` JWT. `apps/api` creates the app row on first use and stores the message.

The BSUID is stored raw in `account.account_id` and nowhere else. No phone number is stored anywhere.

### What the schema already gives us

`account` carries two unique constraints:

- `unique(provider_id, account_id)` — one user per BSUID under concurrency.
- `unique(user_id, provider_id)` — a user has at most one WhatsApp account row.

Together these mean a remap is a **single-row update**: the user keeps their id, so their thread, messages, preferences, sessions and rate-limit keys all stay attached. Nothing moves.

### What Meta sends

Per Meta's [system messages reference](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/system) (updated 2026-08-11):

- The payload arrives on the same `messages` field, so no extra subscription.
- It carries **no `contacts` array**, and `from` is omitted when the user has a username.
- `system.type` is `user_changed_number` (new number shareable) or `user_changed_user_id` (BSUID only).
- `system.user_id` is the new BSUID; `system.previous_user_id` is the old one, **omitted when unavailable**.
- Meta reassigned the meaning of `user_changed_user_id` in August 2026 (it previously meant a phone-number change). Branching on `system.type` is therefore unsafe.

### What we do with it today

Nothing. The payload throws in the parser; if it parses, the person gets an apology. Verified in `apps/whatsapp/src/webhook/parseWebhook.ts` and `apps/whatsapp/src/conversationManager.ts`.

### Delivery is at-least-once and unordered

Meta makes no ordering guarantee and retries a failed delivery for up to 7 days with backoff, then drops it. Duplicates are normal. This is not a defect to fix; it is the delivery model the design must tolerate.

## Desired State

A rotation notice moves the existing account to the new BSUID, so the person keeps their conversation and settings. A notice that cannot be applied is recorded and answered successfully, never retried.

1. **A `system` message is recognised and never answered.** It is classified at the parser, before the required-field checks that throw, and it produces no reply to the person, no auth user, no app row and no session. Meta receives 200.
2. **A rotation notice remaps the account.** When the old BSUID has a user and the new BSUID has none, the account row's `account_id` is updated in place. The user id does not change, so the thread, messages, `/expiry` preference, sessions and rate-limit keys are untouched.
3. **A remap that cannot apply is a logged no-op.** If the new BSUID already has a user, or the old one has none, or `previous_user_id` is absent, nothing is changed, the outcome is logged, and Meta receives 200.
4. **The endpoint never returns a status that triggers a retry.** Every outcome — applied, skipped, collided — answers 200. A non-200 would make Meta redeliver for up to 7 days, and each redelivery would hit the same condition.
5. **The remap is one statement.** A single `UPDATE`, never delete-then-insert: a crash between a delete and an insert would leave the user with no account row at all, which is worse than the orphan being fixed.
6. **Outcomes are counted.** Every run logs how many remaps were applied and how many were orphaned. Without these there is no way to tell whether this works for 95% of rotations or 40%, and no evidence to revisit the decision later.
7. **No BSUID is logged.** The old **user id** is logged for an orphan; the BSUID is not, consistent with how the exchange already treats it.

## Success Criteria

- [ ] A `system` payload is classified at the parser, before the required-field checks, and produces no reply to the person — asserted for both a payload that parses today and one shaped as Meta actually sends (which throws today).
- [ ] A `system` payload creates no auth user, no app row and no session.
- [ ] A rotation notice with a known old BSUID and a free new BSUID updates the account row; the user's thread, messages and `/expiry` preference are unchanged, and the user id is the same before and after.
- [ ] The remap is a single `UPDATE`; no delete-then-insert path exists in the code.
- [ ] A unique violation on the new BSUID is caught, logged as orphaned, and answered 200.
- [ ] A duplicate delivery is a no-op and answers 200.
- [ ] The endpoint answers 200 for every outcome, including every skip.
- [ ] No BSUID appears in any log line; the old user id does.
- [ ] `remapped` and `orphaned` counts are logged.
- [ ] An ordinary unsupported message (a video note, a poll) still receives its existing notice — the `system` change must not silence real unsupported-media replies.

## Constraints

- **Two databases, one owner each.** Only `apps/auth` connects to the auth database; `apps/api` reaches it over HTTP. The remap touches only the auth database, so it belongs in `apps/auth`.
- **`apps/whatsapp` has no database access.** It talks to `apps/auth` and `apps/api` over HTTP only, so it cannot perform the remap itself.
- **The webhook signature is already verified.** `apps/whatsapp` checks `X-Hub-Signature-256` against `META_ANSARI_APP_SECRET` before parsing, so a rotation notice cannot be spoofed.
- **`apps/api` carries WhatsApp code only in two sanctioned files**, enforced by a source scan over `apps/api/src/` and `apps/api/lib/`. This change touches neither, so the scan is unaffected — but any shared module it adds must stay outside those directories.
- **No schema change and no migration.** `account` already has the constraints a remap needs.
- **The frozen API contract.** No change to thread GET, share GET, or the mobile contract.
- **Meta's delivery model.** No ordering guarantee, at-least-once, 7-day retry window. The handler must be idempotent and order-independent.

## Assumptions

- A rotation notice is the only signal of a BSUID change, and it arrives on the existing `messages` subscription with no extra subscription. (Verified in Meta's reference.)
- `system.previous_user_id` is present in the common case. Meta documents it as omitted when unavailable, which is handled as a skip.
- A person who changes their phone number does not usually message us within seconds of doing so, so the notice normally arrives before their next message. This is the assumption the scope rests on; it is not guaranteed, and the failure is accepted (see Open Questions).
- The remap does not need to move anything: the user id is unchanged, so every row keyed by it stays valid.
- A ban lives on the auth user row, which the remap does not touch, so a banned user stays banned across a rotation.

## Solution Approaches

### Approach 1: A dedicated remap endpoint in `apps/auth`

`apps/whatsapp` calls a new service-key-authenticated route that performs the single `UPDATE` and answers 200 for every outcome.

- **Pros.** The remap is an identity correction, not an authentication, so it is not subject to the gates that exist to protect token minting. It creates no session for a message nobody sent. It cannot return 403/429/500 for a condition unrelated to the remap, so it cannot cause a retry storm. Small and single-purpose.
- **Cons.** One new route and one new permission on the existing `whatsapp` service entry.
- **Risk/complexity.** Low.

### Approach 2: Extend the existing exchange with an optional `previous_bsuid`

`POST /api/whatsapp/session` already takes `{bsuid}` and resolves-or-creates. An optional `previous_bsuid` would let it remap inline.

- **Pros.** No new route; the WhatsApp service already calls it.
- **Cons.** The exchange applies a per-user rate limit, a ban check and eligibility checks, all of which exist to protect token minting. A remap that succeeds and is then refused by a later gate returns 403/429/500, and Meta retries for 7 days. Branching early on `previous_bsuid` avoids that, but leaves one URL with two different semantics. It also mints a session for a message nobody sent.
- **Risk/complexity.** Medium — the risk is not the code but the coupling of two unrelated concerns behind one status code.

### Approach 3: Delete the old account and let the new BSUID create a fresh one

- **Pros.** No remap logic at all.
- **Cons.** The person loses their thread and settings for changing their phone number. It also needs a privileged delete path, which is more work than the remap, not less.
- **Risk/complexity.** Low to build, wrong outcome. Rejected.

### Recommended: Approach 1

The remap is an identity correction. It should not be gated by, or able to fail because of, anything that exists to protect token minting. A dedicated route makes that structural rather than a matter of careful branching.

## Open Questions

**Critical (blocks progress)**

- None. The mechanism and the accepted limitation are decided.

**Important (shapes design)**

1. **Is the accepted orphan rate acceptable?** Some users will be permanently orphaned: the notice can arrive after they have already messaged under the new BSUID, `previous_user_id` can be omitted, and Meta drops undelivered webhooks after 7 days. Nothing cleans these up. The owner has accepted this, on the grounds that the repo has no retention policy for any user type and adding one for this case alone is out of proportion. The counters exist so the rate is measurable rather than assumed. **Decided: accepted.**
2. **Where does the permission live?** The existing `whatsapp` service entry in `packages/auth/src/service-users.ts` is `{ whatsapp: ['mint'] }`. Adding `'remap'` reuses the same caller and key, so no new service, no new key to issue, no new secret-scanning pattern. The alternative — a separate service entry — is more ceremony for the same caller. **Decided: `whatsapp: ['mint', 'remap']` on the existing service entry.**

**Nice-to-know (optimization)**

3. **Should the orphan log carry the new BSUID's user id too?** It would let an operator see both sides of a failed remap. It is also more identifiers in logs for no operational need today.
4. **Should a rotation be retried later?** A skipped remap could be re-attempted on the person's next message. That is a second mechanism for a case the counters will show is rare; not worth it unless the numbers say otherwise.

## Test Scenarios

**The parser**

- A payload whose declared type is `system` is classified as `system` before the required-field checks, and does not throw.
- A payload shaped as Meta actually sends (carrying `from`, no `from_user_id`, no `contacts`) is classified as `system` and does not throw.
- The existing `statuses` and `other_number` checks keep their precedence.
- An ordinary unsupported type (a video note, a poll) is unaffected and still gets its notice.

**No side effects**

- A `system` payload creates no auth user, no app row and no session.
- The person receives no reply.
- Meta receives 200.

**The remap**

- Old BSUID has a user, new BSUID has none → the account row's `account_id` becomes the new BSUID; the user id is unchanged; the thread, its messages and the `/expiry` preference are all still there.
- The remap is one `UPDATE`: asserted by the absence of a delete path, and by a failure injected between statements leaving the row intact.
- A banned user's rotation remaps successfully and the ban still applies afterwards.

**The skips**

- New BSUID already has a user → no change, logged as orphaned with the old user id, 200.
- Old BSUID has no user → no change, 200.
- `previous_user_id` absent → no change, logged as unmappable, 200.
- Duplicate delivery of the same notice → the second is a no-op, 200.

**The collision**

- A unique violation on `account_provider_id_account_id_unique` is caught, logged as orphaned, and answered 200 — never propagated as a 500.

**Logging**

- `remapped` and `orphaned` counts appear in the run's output.
- No BSUID appears in any log line; the old user id does.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A remap is skipped because the notice arrived late | Medium | Low | Accepted. Logged as orphaned with the old user id; the counters make the rate visible. Revisited when retention is addressed repo-wide |
| A unique violation escapes as a 500 and Meta retries for 7 days | Low | High | The violation is caught explicitly and answered 200; a test asserts the 200 |
| A delete-then-insert implementation loses the account row on a crash | Low | High | The design mandates one `UPDATE`; a test asserts no delete path exists |
| Branching on `system.type` breaks after Meta's August 2026 reassignment | Medium | Medium | Both types are handled identically; no branch on the value |
| The parser fix silences real unsupported-media replies | Low | Medium | A test asserts an ordinary unsupported type still gets its notice |
| A rotation notice is answered with an apology (today's behaviour) | **Certain today** | Low | The `system` classification removes the reply; a test pins the fixture flip |
| The orphan rate is far higher than assumed | Low | Medium | `orphaned` is counted every run; the decision is revisited on evidence, not assumption |

## References

- Issue: [iaser-ai/ansari#359](https://github.com/iaser-ai/ansari/issues/359)
- Meta: [System messages webhook reference](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/system) · [Business-scoped user IDs](https://developers.facebook.com/docs/whatsapp/business-scoped-user-ids)
- RFC #321, decision 3 — data retention for stale WhatsApp users, deferred
- `packages/auth/src/whatsapp.ts` — `resolveOrCreateWhatsappUser`, `decideUnderLock`, the eligibility checks
- `packages/auth/src/service-users.ts` — the `SERVICES` registry and its per-service permissions
- `apps/whatsapp/src/webhook/parseWebhook.ts` — the required-field checks that throw today
- `apps/whatsapp/src/conversationManager.ts` — `triage` and `dispatch`, and the `unsupported` notice
- `apps/whatsapp/src/app.ts` — signature verification and the `UnexpectedMetaPayloadError` path
- `apps/api/tests/source-scan/scan.ts` — the WhatsApp source scan and its allow-list
