# Plan: Remap a WhatsApp user's account when Meta changes their BSUID

**Specification**: [codev/specs/359-whatsapp-bsuid-remap.md](../specs/359-whatsapp-bsuid-remap.md)

## Executive Summary

The spec's Approach 1, as the owner decided (2026-12-21): a dedicated
service-key route in `apps/auth` performs the remap, and `apps/whatsapp` calls
it when Meta sends a rotation notice.

The order is chosen so each step is readable and revertible on its own, and so
that nothing a person sees can move unnoticed:

1. Teach the parser that a `system` message is a `system` message. Today it
   throws before any handler sees it. The user-visible deltas are small and
   worth stating exactly: Meta gets 200 instead of 400, and no
   `unexpected_meta_payload` event reaches Sentry. No reply is sent today
   either (a system payload carries no `from_user_id` and no `contacts`, so
   `error.replyTo` is `undefined` and the production notice is skipped), so
   this phase removes no reply — it removes an error.
2. Build the remap in `apps/auth`, with no caller yet. It is the only place
   that may write the auth database.
3. Wire `apps/whatsapp` to it, and count the outcomes.
4. Ship the release procedure and the documentation, because the permission
   set changes and an existing key does not carry the new action.

**The one operational fact that shapes the release.** A key's permissions are
fixed when it is created (`apps/auth/scripts/service-keys.ts` writes
`SERVICES[service].permissions` into the row). Every live WhatsApp key holds
`{ whatsapp: ['mint'] }`. After phase 2 the remap route requires
`{ whatsapp: ['remap'] }`, which those keys do not have, so the remap answers
401 until the key is rotated. That is not a defect to design around: it is the
existing rotation procedure, and phase 4 makes it a named step. A 401 there is
harmless — `apps/whatsapp` answers Meta before it calls anything, so a failed
remap costs a log line, not a redelivery.

**A second fact that shapes phase 2.** `apps/auth/src/routes/whatsapp.ts`
derives its required permissions from the registry entry
(`REQUIRED_PERMISSIONS = { whatsapp: [...SERVICES.whatsapp.permissions.whatsapp] }`).
Adding `'remap'` to that entry would silently make the *exchange* require both
actions, refusing every existing key. The exchange must name `['mint']`
literally, and a test must pin that a mint-only key still exchanges.

Facts this plan rests on, each checked in the tree at `07bae814`:

- `parseMetaPayload` throws `UnexpectedMetaPayloadError` at the `from_user_id`
  check (`apps/whatsapp/src/webhook/parseWebhook.ts`), which is *before* the
  `type` check, so a `system` payload never reaches `triage`.
- `app.ts` answers `UnexpectedMetaPayloadError` with a 400 and, in production
  only, a notice to `error.replyTo` when that is known. A system payload has no
  `from_user_id` and no `contacts`, so `replyTo` is `undefined` today and the
  notice is not sent — the apology the spec describes comes from `triage`
  returning `unsupported` for a payload that *does* parse.
- `ParsedWebhook` is a tagged union with three kinds (`other_number`, `status`,
  `message`); `app.ts` branches on `other_number` and `status` before calling
  `triage`, which is the shape a fourth kind fits into.
- `account` carries `unique(provider_id, account_id)` and
  `unique(user_id, provider_id)`, so a remap is one `UPDATE` and a collision is
  a `23505` on `account_provider_id_account_id_unique`. `packages/auth/src/whatsapp.ts`
  already has `isUniqueViolation(err, constraint)` for exactly that.
- `verifyApiKey` authorizes with `role(stored).authorize(requested)` under an
  AND connector: every requested action must be in the stored list. A key
  holding `['mint']` is therefore refused for `['remap']`, and a key holding
  both is served for either.
- `apps/auth/tests/public-face.test.ts` pins the route inventory by the status
  an anonymous request gets; a new surface is added there on purpose.
- `apps/whatsapp/tests/fixtures/expectedOutputs.ts` records the Python
  manager's notices, including `["system", ["Sorry, I can't process systems
  yet. …"]]` in `UNSUPPORTED_NOTICE_CASES`, and
  `conversationManager.test.ts` iterates every non-empty type in that list.
- `apps/api`'s WhatsApp source scan covers `apps/api/src/` and `apps/api/lib/`
  only. This work touches neither, so the scan is unaffected.
- No new environment variable is needed, so `turbo.json` `globalEnv`,
  `apps/whatsapp/.env.example` and `tests/repoWiring.test.ts` are untouched.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Parser recognises a system message"},
    {"id": "phase_2", "title": "apps/auth remaps a BSUID"},
    {"id": "phase_3", "title": "apps/whatsapp applies a rotation notice"},
    {"id": "phase_4", "title": "Release procedure and documentation"}
  ]
}
```

## Phase Breakdown

### Phase 1: Parser recognises a system message

**Dependencies**: None

#### Objective

A `system` payload becomes a fourth `ParsedWebhook` kind instead of an error,
and it produces no reply to the person. Nothing is remapped yet; this phase
only stops the service from treating Meta's own notice as a malformed message
from a user.

#### Files to Create / Modify

- `apps/whatsapp/src/webhook/parseWebhook.ts` — add the `system` kind to
  `ParsedWebhook`; classify it before the `from_user_id` check.
- `apps/whatsapp/src/app.ts` — a branch for `kind: 'system'`, beside
  `other_number` and `status`, answering Meta 200 and starting no background
  work in this phase.
- `apps/whatsapp/tests/parseWebhook.test.ts` — the new cases, hand-written in
  this file's own block.
- `apps/whatsapp/tests/app.test.ts` — a system payload answers 200, sends
  nothing, creates nothing, and reports nothing.
- `apps/whatsapp/tests/conversationManager.test.ts` — filter `system` out of
  the `UNSUPPORTED_NOTICE_CASES` iteration.

**Not touched: `apps/whatsapp/tests/fixtures/expectedOutputs.ts`.** Its header
says it is a record of what the Python service actually produced, edited by
hand with a stated reason. The `system` row in `UNSUPPORTED_NOTICE_CASES` is a
true record of Python's behaviour, and `PARSER_CASES` is consumed by a test
named "agrees with Python". A new TypeScript-only behaviour belongs in the
hand-written tests, not in that file. The `system` row is filtered at the
iteration instead, with a comment saying why.

#### Deliverables

- [ ] `ParsedWebhook` gains
      `{ kind: 'system'; newBsuid: string | null; previousBsuid: string | null; systemType: string | null }`.
- [ ] The classification happens on `message.type === 'system'`, before the
      `from_user_id` check, so a payload shaped as Meta documents it (carrying
      `from`, no `from_user_id`, no `contacts`) does not throw.
- [ ] `system.user_id` and `system.previous_user_id` are read only when they
      are non-empty strings; anything else is `null`.
- [ ] `system.type` is read and carried, and nothing branches on its value.
- [ ] The existing precedence is unchanged: `statuses` and `other_number` are
      still decided before `messages`, and an ordinary unsupported type (a
      video note, a poll) still reaches `triage` as `unsupported`.
- [ ] No BSUID reaches a log line: the existing `redactForLogging` masks the
      `system` object's values, and the new log line names the kind only.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] A system payload answers 200 and sends no message to anyone.
- [ ] A system payload creates no auth user, no app row and no session — the
      test asserts the auth client was never called.
- [ ] A system payload reports nothing: `t.reports` is empty, so no
      `unexpected_meta_payload` event reaches Sentry.
- [ ] A video note still receives its existing notice (the regression guard for
      the filtered fixture row).
- [ ] `pnpm --filter ansari-whatsapp test` and the repo build pass.

#### Test Plan

Unit: `parseMetaPayload` over a system payload as Meta documents it, one with
`previous_user_id` absent, one with `system.user_id` absent, and one whose
declared type is `system` but whose `system` key is missing (still an error).
Integration: `startApp` posts each and asserts status, replies, `reports` and
that the auth client saw no call. Regression: the existing
`UNSUPPORTED_NOTICE_CASES` iteration still passes for every remaining type.

---

### Phase 2: apps/auth remaps a BSUID

**Dependencies**: Phase 1

#### Objective

`apps/auth` can move a WhatsApp account row from one BSUID to another in one
statement, and answers every outcome with 200. No caller yet.

#### Files to Create / Modify

- `packages/auth/src/whatsapp.ts` — `remapWhatsappUser(db, { fromBsuid, toBsuid })`.
- `packages/auth/src/service-users.ts` — `whatsapp: { permissions: { whatsapp: ['mint', 'remap'] } }`.
- `apps/auth/src/routes/whatsapp.ts` — pin `REQUIRED_PERMISSIONS` to the
  literal `{ whatsapp: ['mint'] }` so the exchange does not start requiring
  `remap`; export `authenticate` and `BSUID` for the sibling route.
- `apps/auth/src/routes/whatsapp-remap.ts` — the new route.
- `apps/auth/src/app.ts` — mount it beside the exchange.
- `apps/auth/tests/public-face.test.ts` — the route inventory.
- `apps/auth/tests/whatsapp-remap.test.ts` — the route's tests.
- `apps/auth/tests/whatsapp-session.test.ts` — add the both-actions case.
- `apps/auth/tests/service-keys.test.ts` — the created key's permissions.
- `packages/auth/tests/whatsapp.test.ts` — the decision's tests.

**Shared code, not duplicated.** `authenticate` and the `BSUID` regex move out
of `routes/whatsapp.ts` into a module both routes import (a new
`apps/auth/src/routes/service-key-auth.ts`, or an export from
`routes/whatsapp.ts` — the implementer picks, but the two routes must not carry
two copies of a key check). The remap route gets its own `alerts` instance with
its own thresholds, so a pre-rotation 401 there does not fire the exchange's
`unauthorized-volume` alert.

**`whatsapp-session.test.ts` is already the mint-only case.** Its `WHATSAPP`
constant is the literal `{ whatsapp: ['mint'] }`, so the regression the plan
needs is already covered there; what is missing is the opposite — a key holding
both actions still exchanging. Add that one case.

#### Deliverables

- [ ] `remapWhatsappUser` returns
      `{ kind: 'remapped'; userId } | { kind: 'orphaned'; userId: string | null } | { kind: 'no-user' }`.
- [ ] The mutation is one statement:
      `UPDATE account SET account_id = <to> WHERE provider_id = 'whatsapp' AND account_id = <from> RETURNING user_id`.
      No delete, no insert, no transaction.
- [ ] One returned row is `remapped` with that user id; zero rows is `no-user`.
- [ ] A `23505` on `account_provider_id_account_id_unique` is `orphaned`; the
      old user id is then read with one `SELECT` so the log can name it, and a
      missing row leaves it `null`.
- [ ] No eligibility check runs: the remap does not read the role, the address
      or `registered_via`, and does not touch the ban. A banned user's rotation
      remaps and stays banned.
- [ ] `POST /api/whatsapp/remap` takes `{ from_bsuid, to_bsuid }` under the same
      key authentication as the exchange, with `{ whatsapp: ['remap'] }`.
- [ ] Every outcome answers 200. 401 is a key refusal, 400 a malformed body,
      500 an outage — none of them an outcome.
- [ ] The route logs the outcome kind and, for `orphaned`, the old user id.
      No BSUID reaches a response, a log line or a Sentry event.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Old BSUID has a user, new BSUID is free → the account row's `account_id`
      is the new BSUID, the user id is unchanged, and the user's thread,
      messages and `/expiry` preference are all still readable.
- [ ] New BSUID already has a user → 200, no change, logged as orphaned.
- [ ] Old BSUID has no user → 200, no change.
- [ ] A duplicate delivery of the same notice → the second is `no-user`, 200.
- [ ] A key holding only `['mint']` still exchanges and is refused at the remap
      route; a key holding both is served at both.
- [ ] `pnpm --filter ansari-auth test` and the repo build pass.

#### Test Plan

Unit (`packages/auth/tests/whatsapp.test.ts`, pglite): the four outcomes and
the ban surviving a remap. Two more, restated because the single-`UPDATE`
shape makes the spec's original wording unwritable:

- **The orphaned path's follow-up `SELECT` fails** → the row is unchanged and
  the outcome is `orphaned` with `userId: null`. (There is no statement to
  inject a failure *between*; the only second statement is that read.)
- **No delete path exists** → a source assertion over the remap function's
  text, in the style of `apps/api/tests/source-scan/`, refusing `.delete(` and
  `DELETE FROM account`. A Drizzle spy would pass on a delete the spy does not
  see; a code-review-only check is not a test.

Route (`apps/auth/tests/whatsapp-remap.test.ts`, over HTTP through
`startService`): the key refusals, the body bounds, the 200 for every outcome,
the route inventory entry, and a leak scan over every response and log line for
the BSUIDs. Regression: the exchange still serves a mint-only key, and now also
a both-actions key.

---

### Phase 3: apps/whatsapp applies a rotation notice

**Dependencies**: Phase 1, Phase 2

#### Objective

A rotation notice reaches `apps/auth` and the outcome is counted. This is the
phase where the person keeps their conversation.

#### Files to Create / Modify

- `apps/whatsapp/src/services/authClient.ts` — `remap(fromBsuid, toBsuid)` on
  the interface, the real client and the mock.
- `apps/whatsapp/src/conversationManager.ts` — `handleSystem`, and the two
  counters.
- `apps/whatsapp/src/app.ts` — the `system` branch now starts
  `manager.handleSystem` in the background, and `buildApp`'s
  `manager: Pick<ConversationManager, 'triage' | 'dispatch' | 'notify'>` gains
  `'handleSystem'`.
- `apps/whatsapp/tests/authClient.test.ts` — the new call's statuses.
- `apps/whatsapp/tests/conversationManager.test.ts` — the outcomes.
- `apps/whatsapp/tests/app.test.ts` — end to end through the mock.

#### Deliverables

- [ ] `AuthClient.remap` posts `{ from_bsuid, to_bsuid }` to
      `/api/whatsapp/remap` with the service key, and returns the outcome kind.
      `AuthClientMock` returns `remapped` without a network call.
- [ ] `handleSystem` acts only when both BSUIDs are present; a notice missing
      either is logged as unmappable and nothing is called.
- [ ] `handleSystem` never throws: a network fault, a 401 or a 500 is logged
      and counted as neither remapped nor orphaned.
- [ ] `remapped` and `orphaned` are counted for the process's lifetime, and
      every outcome logs both running totals, so the rate is readable from the
      logs without a timer.
- [ ] No BSUID is logged; the old user id is, for an orphan.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] A rotation notice with both BSUIDs calls the remap once and logs
      `remapped`.
- [ ] A notice with `previous_user_id` absent calls nothing and logs
      unmappable.
- [ ] A remap that answers 401 or 500 is logged and does not fail the request;
      Meta still received 200.
- [ ] The counters appear in the log line of every outcome.
- [ ] `pnpm --filter ansari-whatsapp test` and the repo build pass.

#### Test Plan

Unit: `AuthClientReal` against a stub `fetch` for 200, 401, 500 and a network
fault. Integration: `startApp` with a scripted auth client, asserting the call
arguments, the log lines and the counters. Manual: the local end-to-end flow
through Meta's test app, sending a `system` payload by hand.

---

### Phase 4: Release procedure and documentation

**Dependencies**: Phase 2, Phase 3

#### Objective

An operator can deploy this without a silent 401, and the next reader finds the
new surface where the architecture is described.

#### Files to Create / Modify

- `docs/cutover/service-keys-runbook.md` — the rotation step.
- `codev/resources/arch.md` — the exchange section and the WhatsApp service
  section.
- `codev/resources/lessons-learned.md` — the lesson this work teaches.
- `codev/resources/arch-critical.md` / `lessons-critical.md` — only if a hot
  fact is displaced; the caps are policed by the `update-arch-docs` skill.

#### Deliverables

- [ ] The runbook names the step: after `apps/auth` deploys, rotate the
      WhatsApp key so it carries `remap`, then update
      `AUTH_WHATSAPP_API_KEY` and redeploy `apps/whatsapp`. It states what a
      missed step looks like (remaps answer 401, logged, nothing else breaks).
- [ ] The runbook gains one sentence on the benign `ineligible: 'accounts'`
      alert: a remap landing mid-exchange can produce it, it is not
      corruption, and the person's next message exchanges normally.
- [ ] The runbook notes that remap calls spend the same key budget as the
      exchange (`WHATSAPP_KEY_BOUNDS`), so at rotation volumes the remap can in
      principle be refused by the exchange's own limit.
- [ ] `arch.md` records the remap route, the `remap` action, the one-statement
      rule and the accepted orphan rate, in the exchange section and the
      WhatsApp service section.
- [ ] `lessons-learned.md` records the lesson: a permission derived from a
      registry entry is a permission every route of that service now requires.
- [ ] No new environment variable is documented, because there is none.

#### Acceptance Criteria

- [ ] The runbook's rotation step is present and names the permission.
- [ ] `arch.md` and `lessons-learned.md` describe the shipped behaviour, not
      the plan.
- [ ] The docs tests that read the runbook still pass.

#### Test Plan

Documentation only; the runbook's existing tests are the check. Read the
runbook's rotation section against `service-keys.ts rotate` and confirm the
flags it names exist.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Adding `remap` to the registry makes the exchange require it, refusing every live key | High if unguarded | High | `REQUIRED_PERMISSIONS` in `routes/whatsapp.ts` is pinned to the literal `['mint']`, and a test asserts a mint-only key still exchanges |
| A live key does not carry `remap`, so every remap answers 401 | Certain until rotated | Low | Phase 4 makes the rotation a named step; a 401 costs a log line, because Meta was already answered |
| The parser change silences real unsupported-media replies | Low | Medium | The fixture row is removed for `system` only, and a video note is asserted to still get its notice |
| A delete-then-insert implementation loses the account row on a crash | Low | High | The design mandates one `UPDATE`; a test asserts no delete path exists |
| A unique violation escapes as a 500 | Low | Medium | It is caught with the existing `isUniqueViolation` helper and answered 200; a test asserts the 200 |
| Branching on `system.type` breaks after Meta's August 2026 reassignment | Medium | Medium | Both types are handled identically; the value is carried and never branched on |
| The orphan rate is far higher than assumed | Low | Medium | `orphaned` is counted on every outcome; the decision is revisited on evidence |
| A remap commits between `resolveOrCreateWhatsappUser` and the lock in a concurrent exchange, so `decideUnderLock` sees `only.accountId !== bsuid` and answers `ineligible: 'accounts'` — a 500 plus an `ineligible-user` alert for a benign state | Low | Low | Accepted and documented: the window is milliseconds, the person's next message exchanges normally, and phase 4 adds a sentence to the runbook so an operator does not go looking for corruption. This work is the first thing in the system that can mutate `account_id` under a live exchange |
| The remap route's 401s fire the exchange's `unauthorized-volume` alert before the key is rotated | Medium | Low | The remap route gets its own alerts instance with its own thresholds, so the two never share a tally |

## Documentation Updates

- `docs/cutover/service-keys-runbook.md` — the rotation step (phase 4).
- `codev/resources/arch.md` — the remap route and the `remap` action (phase 4).
- `codev/resources/lessons-learned.md` — the derived-permission lesson
  (phase 4).
- `apps/whatsapp/.env.example` — unchanged: no new variable.
- `apps/auth/src/routes/whatsapp.ts`'s header comment — the exchange's
  permission is now named literally, and the remap route is its sibling
  (phase 2).
