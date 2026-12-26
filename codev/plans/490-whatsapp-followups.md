# PIR Plan: WhatsApp answer endpoint — follow-ups from the #446 review

Issue: [#490](https://github.com/iaser-ai/ansari/issues/490) · Protocol: PIR · Branch: `issue/490-whatsapp-followups`

## Understanding

#446 (spec 360) added `POST /api/v2/chat/complete`, the non-streaming endpoint the TypeScript
WhatsApp service calls. Its fourth review, at `db74bc77`, left nine points unfixed. This plan
covers eight of them; **point 3 is deliberately deferred** (see *Deferred* below) because it is a
product decision that overlaps #448.

The code has moved since `db74bc77`, so each point was re-verified against `develop @ 0ae5db39`
before planning. Two findings change the work:

- **Point 2 is already fixed** by spec 479, which replaced `logError`/`Sentry.captureMessage` with
  the shared reporting module. The route now reports `engineFailure(event.failure)` — the real
  error or condition name — and `tests/report/engine-failure.test.ts:89` already covers this
  route. This point is **verify-and-close**, not work. It was solved differently from Amr's
  suggestion (we report the failure, not `event.data`); the PR must say so, or it reads as ignored.
- **Point 4's "no tests at all" is stale.** `apps/whatsapp/tests/whatsappMessageSplitter.test.ts`
  exists (added in `65840baa`, after the review). It covers no-lost-text, the 10-message cap, blank
  messages and the middle-omission notice — but **not** boundary choice, Arabic, emoji, or the
  fallback. The bug is real; only the "no tests" half of the point is out of date.
- **Point 7's `pythonOracle.ts` / `generate_python_oracle.py` are already deleted** (PIR 449/515).
  Nothing to do there.

### Root causes, verified

**Point 4 — the splitter never prefers a paragraph or sentence boundary.**
`boundaryBeforeLimit` (`apps/whatsapp/src/utils/whatsappMessageSplitter.ts:15-31`) pushes
paragraph, sentence and whitespace boundaries into **one** list, then takes the largest at or past
half the limit. Every paragraph break and every sentence end is also a whitespace match, so the
whitespace entries always win the "largest" comparison. The paragraph and sentence loops are dead
code. Reproduced: with a paragraph break at character 2,402 and a space at 3,897, the function
returns 3,897.

**Point 5 — the prompt-tail test cannot fail.**
`apps/api/tests/facilitator-prompt.test.ts:157-173` claims to pin the replaced tail verbatim. Its
first assertion is `shared.startsWith(heading)` where `shared` was *built* by slicing from
`heading` — a tautology. The rest checks only the final sentence. A new section appended after the
citation heading leaves the test green.

**Point 8a — a non-JSON body answers 500.**
`apps/api/src/app/api/v2/chat/complete/route.ts:61` calls `request.json()` unguarded. A parse
failure falls to the outer `catch` (line 271), which answers 500 with the generic failure text. The
caller's mistake is reported as a server fault.

**Point 8b — `/expiry` presents the environment default as the user's setting.**
`#expiryHours` (`apps/whatsapp/src/conversationManager.ts:490-503`) returns the env default when
the preference read fails, indistinguishable from "the user never chose". `#sendExpiryList`
(line 549) then says `Your current setting: 3 hours` — a claim about the user's own choice that we
did not read.

## Proposed Change

Eight points, grouped into five commits. Order is cheapest-and-safest first.

### Commit 1 — docs (points 1 and 6)

- `codev/resources/arch.md:64` — the orphan-reason list becomes
  `reason ∈ error | empty_final | invalid_json`, and the sentence naming the persist sites gains
  the invalid-JSON case (the two parse/validation failures in the chat-complete route).
- `codev/reviews/360-whatsapp-non-streaming-answer-endpoint.md:43` — replace the "CI has not yet
  run … pending" line with the recorded result: all seven jobs green on PR #446 (api, auth,
  whatsapp service, eval, repo scans, frontend, gitleaks). **Append** a dated note rather than
  rewriting the section: a review is a record of a moment, and rewriting it loses what was true
  then.
- `codev/plans/360-whatsapp-non-streaming-answer-endpoint.md:145` — the unchecked "re-run the
  prompt against a real model with tool use" box. It was never done. Tick it only if it has since
  been done; otherwise leave it unchecked and add one line saying it remains open and is tracked
  where. **Decision needed at the gate** — see *Open questions*.
- `apps/whatsapp/src/conversationManager.ts:12` — the header says "nothing is reformatted or split
  here". Splitting happens in `metaApiService`. Reword to say the answer arrives as WhatsApp-ready
  messages and that the Meta client applies the length limit and the 10-message cap.
- `apps/whatsapp/README.md:100-108` — the file map lost its `src/formatting/` row when that folder
  was deleted. Add `src/utils/` naming the splitter (`prepareWhatsAppMessages`) and the Python-repr
  helper.

### Commit 2 — leftovers (point 7)

- Delete `apps/whatsapp/src/utils/language.ts` and `apps/whatsapp/tests/language.test.ts`. The only
  importer of the helper is its own test; nothing in the service calls it.
- Delete `DIRECTION_CASES` and `EMPTY_TEXT` from `apps/whatsapp/tests/fixtures/expectedOutputs.ts`
  (lines 22 and 1465). They exist only for the deleted test. The file is a hand-maintained
  regression contract, so the commit message must say why the cases go.
- `apps/api/lib/db/threads.ts:259` — `source: NewToolCallOrphan['source']` back to `source: string`.
  Every caller passes a literal (`'whatsapp'`, `'web'`, `'ai-skill'`); the widening came from
  `da766582` and buys nothing.

### Commit 3 — the prompt-tail test (point 5)

`apps/api/tests/facilitator-prompt.test.ts:157-173` — pin the tail as a literal string. The
assertion becomes: the main prompt's text from `CITATION FORMAT (VERY IMPORTANT):` to the end
equals a verbatim constant. Any appended section fails the test, which is the point. Drop the
tautological `startsWith` and keep the "formatting instructions stay at the end" note as a comment.

Cost: a legitimate prompt change now requires updating the constant. That is the intended trade —
the test exists to force a deliberate decision about WhatsApp.

### Commit 4 — two small refusals (point 8)

- **8a.** `apps/api/src/app/api/v2/chat/complete/route.ts:61` — wrap `request.json()` in a
  `try`/`catch` and answer **400** with a fixed message ("The request body is not valid JSON.").
  Do not report it: a malformed body is not a server fault, and reporting it would pollute the
  error dashboard. Scope is this route only — the other routes' unguarded `request.json()` calls
  are pre-existing and out of scope for #490.
- **8b.** `#expiryHours` returns `{ hours: number; readFailed: boolean }` instead of `number`.
  `#handleText` keeps using `.hours` (falling back to the default is correct there — the user still
  gets an answer). `#sendExpiryList` checks `.readFailed` and, when true, says
  `We couldn't read your current setting. Pick a new one below.` instead of naming a setting we
  never read.

### Commit 5 — the splitter (point 4)

`apps/whatsapp/src/utils/whatsappMessageSplitter.ts:15-31` — replace the single merged list with a
tiered search. For each tier, take the largest boundary at or past half the limit; fall through to
the next tier when the tier has none:

1. paragraph break (`\n\n+`)
2. sentence end (`[.!?؟。！？][ \t]+`)
3. whitespace (`\s+`)
4. hard cut at the limit (unchanged fallback)

Then extend `apps/whatsapp/tests/whatsappMessageSplitter.test.ts` with the four cases the issue
names: no text lost, the right boundary chosen (a paragraph break beats a later space), Arabic and
emoji survive a split, and the hard-cut fallback when no boundary lies past half.

## Files to Change

- `codev/resources/arch.md:64` — orphan reasons gain `invalid_json`; persist-site list updated
- `codev/reviews/360-whatsapp-non-streaming-answer-endpoint.md:43` — dated note: CI green
- `codev/plans/360-whatsapp-non-streaming-answer-endpoint.md:145` — the open tool-use box
- `apps/whatsapp/src/conversationManager.ts:12` — header: splitting happens in the Meta client
- `apps/whatsapp/src/conversationManager.ts:490-503, 549-560` — `#expiryHours` result shape; honest `/expiry` text
- `apps/whatsapp/README.md:100-108` — file map gains `src/utils/`
- `apps/whatsapp/src/utils/language.ts` — **deleted**
- `apps/whatsapp/tests/language.test.ts` — **deleted**
- `apps/whatsapp/tests/fixtures/expectedOutputs.ts:22, 1465` — `DIRECTION_CASES`, `EMPTY_TEXT` removed
- `apps/api/lib/db/threads.ts:259` — `source` back to `string`
- `apps/api/tests/facilitator-prompt.test.ts:157-173` — tail pinned verbatim
- `apps/api/src/app/api/v2/chat/complete/route.ts:61` — non-JSON body answers 400
- `apps/whatsapp/src/utils/whatsappMessageSplitter.ts:15-31` — tiered boundary search
- `apps/whatsapp/tests/whatsappMessageSplitter.test.ts` — boundary, Arabic, emoji, fallback cases
- `apps/api/tests/whatsapp-chat-complete.test.ts` — non-JSON body case
- `apps/whatsapp/tests/conversationManager.test.ts` — `/expiry` when the read fails

## Risks & Alternatives Considered

- **Risk: pinning the prompt tail makes a legitimate prompt edit fail.** Mitigation: that is the
  design. The failure names the constant to update, and the reviewer decides whether WhatsApp needs
  the new section.
- **Risk: the tiered splitter changes where existing answers are cut.** Mitigation: the existing
  tests assert no text is lost and the cap holds, which is unchanged. Only the cut *position*
  moves, and it moves to a better place. The `metaApiService` tests that assert ≤ 4,096 code points
  still hold.
- **Risk: `#expiryHours`'s new return shape ripples.** Mitigation: it has two callers, both in the
  same file. Typecheck catches any third.
- **Risk: deleting fixture cases weakens the regression contract.** Mitigation: the cases have no
  consumer — they test a helper nothing calls. The commit message records the reason, as the file's
  header requires.
- **Alternative (point 8a): a shared body-parse helper for every route.** Rejected: it touches
  sixteen routes, none of them in this issue's scope, and each has different empty-body semantics
  (`threads/route.ts` deliberately treats an empty body as `{}`).
- **Alternative (point 4): keep one list but tag each boundary with its tier.** Rejected: a tiered
  search is shorter and reads as the rule it implements.
- **Noted, not fixed:** `boundaryBeforeLimit` recomputes code-point offsets with
  `[...text.slice(0, index)]` per match, which is O(n²) in the slice length. Pre-existing, bounded
  by 4,096 characters, and out of scope. Worth a follow-up issue if a split ever shows up in a
  latency profile.

## Deferred — point 3 (the block notice)

Not in this pass. The agreed design is recorded here so the follow-up chat starts from it:

- WhatsApp gets its own notice naming `/expiry` → "New session each message"; the web app keeps the
  current wording.
- A blocked turn stores the notice but **not** the question, and does not bump `updatedAt`, so the
  thread goes stale on the user's normal schedule.
- The size check must move **before** the write, inside the existing per-user transaction/lock,
  because `createMessage` bumps `updatedAt` as part of the insert.
- Touches `history-limit.ts`, `threads.ts`, the chat-complete route and both thread routes.
- Overlaps #448; the wording must be settled together or the two ship contradictory guidance.

## Test Plan

Run from the repo root unless noted. On this Windows machine the API suite needs `.env.ci` loaded
(`Get-Content apps/api/.env.ci | … | Set-Item env:`), because `lib/config.ts` validates on first
access.

- **Unit — splitter** (`apps/whatsapp`): `pnpm test`. New cases: a paragraph break at 60% beats a
  space at 95%; a sentence end beats a later space; Arabic text and emoji survive a split with no
  lost code points; with no boundary past half, the cut is at the limit.
- **Unit — prompt tail** (`apps/api`): `pnpm vitest run tests/facilitator-prompt.test.ts`. Prove it
  can fail: append a line to the main prompt, watch it go red, revert, confirm byte-identical.
- **Unit — non-JSON body** (`apps/api`): `pnpm vitest run tests/whatsapp-chat-complete.test.ts`.
  A body of `not json` answers 400, not 500, and reports nothing.
- **Unit — `/expiry`** (`apps/whatsapp`): `pnpm vitest run tests/conversationManager.test.ts`. With
  the preference read failing, the list does not claim a current setting; with it succeeding, it
  does.
- **Unit — orphan source** (`apps/api`): typecheck is the test; `pnpm typecheck`.
- **Regression** (`apps/api`): `pnpm vitest run tests/history-limit*.test.ts tests/report/engine-failure.test.ts`
  — the block/warn paths and the engine-failure reporting must be unchanged.
- **Manual:** none required. Nothing here is visual or timing-sensitive; the splitter's effect is
  fully asserted by the unit tests.
- **Cross-platform:** none. No native or web surface changes.

Baseline recorded before any edit: `apps/whatsapp` 860/860 pass; the five API files this plan
touches 97/97 pass.

## Open questions for the gate

1. **Point 6, the plan's tool-use box.** Was the prompt ever run against a real model with tool
   use? If not, the box stays unchecked and gains a pointer to where it is tracked. I will not tick
   a box that records work nobody did.
2. **Point 8b wording.** `We couldn't read your current setting. Pick a new one below.` — acceptable,
   or would you rather the list simply omit the sentence?
