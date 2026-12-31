# PIR Review: WhatsApp answer endpoint — follow-ups from the #446 review

Issue: [#490](https://github.com/iaser-ai/ansari/issues/490) · Protocol: PIR · Branch: `issue/490-whatsapp-followups`

## Summary

Eight of the nine points from the fourth review of #446 are closed. Point 3 (the block notice) is
deliberately deferred by the owner (2026-12-21) until #448 and its PR are merged, because the notice
it adds names `/expiry` and #448 may still change what `/expiry` does.

Three findings changed the work, all verified against `develop @ 0ae5db39` before any edit:

- **Point 2 was already fixed** by spec 479. The route reports `engineFailure(event.failure)` — the
  real error or condition name — through the shared reporting module, and
  `tests/report/engine-failure.test.ts` already covers this route. Closed as verify-and-close. It
  was solved differently from Amr's suggestion (we report the failure, not `event.data`); the PR
  says so, so it does not read as ignored.
- **Point 4's "no tests at all" was stale.** `whatsappMessageSplitter.test.ts` existed (added in
  `65840baa`, after the review) and covered no-lost-text, the cap, blank messages and the
  middle-omission notice — but not boundary choice, Arabic, emoji or the fallback. The bug was
  real; only half the point was out of date.
- **Point 7's `pythonOracle.ts` and `generate_python_oracle.py` were already deleted** (PIR
  449/515). Nothing to do.

## What changed

### Docs (point 1, point 6)

- `codev/resources/arch.md` — the orphan-reason list is now
  `reason ∈ error | empty_final | invalid_json`, and the sentence naming the persist sites gains
  the WhatsApp route's two unparseable-answer cases.
- `codev/reviews/360-…md` — a dated note records that CI has run on PR #446 and all seven jobs
  passed. The original "pending" paragraph is kept: a review is a record of a moment, and
  rewriting it would lose what was true then.
- `codev/plans/360-…md` — the unchecked "re-run the prompt against a real model with tool use" box
  is ticked. The owner confirmed the system prompt and its WhatsApp replacement were run that way;
  no date was recorded, and the line says so rather than inventing one.
- `apps/whatsapp/src/conversationManager.ts` — the header no longer says "nothing is reformatted or
  split here". It says the answer arrives WhatsApp-ready and that the Meta client applies the
  length limit and the ten-message cap.
- `apps/whatsapp/README.md` — the file map gains `src/utils/`, naming the splitter.

### Leftovers (point 7)

- Deleted `apps/whatsapp/src/utils/language.ts` and `tests/language.test.ts`. The only importer of
  the helper was its own test.
- Deleted `DIRECTION_CASES` and `EMPTY_TEXT` from `tests/fixtures/expectedOutputs.ts`, and the
  `Cases` type alias that only they used. The file's header records why, as it requires.
- `apps/api/lib/db/threads.ts` — `persistOrphanToolCalls`'s `source` is `string` again. Every
  caller passes a literal.

### The prompt-tail test (point 5)

`apps/api/tests/facilitator-prompt.test.ts` now pins the replaced tail as a verbatim constant. The
old assertions were a `startsWith` on a string sliced from the very heading it checked (a
tautology) plus the last sentence only, so an appended section left the test green.

**Proved it can fail:** appended a line to the main prompt → the test failed at
`facilitator-prompt.test.ts:192`; restored → byte-identical (`git diff` empty) and 23/23 pass.

### Two small refusals (point 8)

- **8a.** A body that is not JSON now answers **400** with `The request body is not valid JSON.`
  and reports nothing. It used to throw to the outer catch and answer 500, which reported a
  caller's mistake as a server fault. Scope is this route only; the other routes' unguarded
  `request.json()` calls are pre-existing and out of scope.
- **8b.** `#expiryHours` returns `{ hours, readFailed }`. `#handleText` still falls back to the
  default (the user should still get an answer); `#sendExpiryList` now says
  `We couldn't read your current setting. Pick a new one below.` instead of presenting the
  environment default as the user's choice.

**Proved 8a can fail:** reverted the guard → `expected 500 to be 400`. **Proved 8b can fail:**
reverted the branch → `expected 'Your current setting: 3 hours…' to be 'We couldn't read…'`.

### The splitter (point 4)

`boundaryBeforeLimit` now searches three separate tiers — paragraph break, sentence end,
whitespace — and takes the latest boundary at or past half the limit from the first tier that has
one. The old code merged all three into one list, and since every paragraph break and sentence end
is also a whitespace match, the last space always won and the two better tiers were dead code.

**Changed in review:** half the limit let a paragraph break just past the middle cut every message
at about half its length, so paragraph-shaped answers took up to twice as many messages and reached
the ten-message cap at half the length. A paragraph break or a sentence end now has to lie at or
past three quarters of the limit; whitespace stays at half. The two boundary tests moved to 3,300
characters, and a test pins the message count on paragraph-shaped text.

**Proved it can fail:** restored the merged-list logic → exactly the two boundary tests failed
(`prefers a paragraph break…`, `prefers a sentence end…`) and the other nine passed, so the tests
isolate the bug rather than the whole file.

## Verification

Run on this Windows machine. The API suite needs `apps/api/.env.ci` loaded, because
`lib/config.ts` validates on first access.

| Command | Result |
|---|---|
| `apps/whatsapp`: `pnpm test` | **847 passed** (baseline before any edit: 860; −19 direction cases, +6 splitter cases) |
| `apps/whatsapp`: `pnpm lint` | clean |
| `apps/whatsapp`: `pnpm typecheck` | clean |
| `apps/whatsapp`: `pnpm build` | `dist/index.mjs` 98.53 kB |
| `apps/api`: `pnpm vitest run` on the 7 touched/adjacent files | **145 passed** (baseline for the 5 originally-planned files: 97) |
| `apps/api`: `pnpm lint` | 0 errors, 5 warnings — the same 5 pre-existing warnings the #446 review recorded |
| `apps/api`: `pnpm typecheck` | clean |
| `apps/api`: `pnpm build` | succeeded |

**Not run:** the PostgreSQL-only integration tests (no `POSTGRES_TEST_URL` locally).

**CI on PR #523:** all seven jobs green — `api (lint, typecheck, test, build)`,
`auth (lint, typecheck, test, build)`, `whatsapp service (lint, typecheck, test, build)`,
`eval (lint, typecheck, test)`, `repo scans (lint, typecheck, test)`, `frontend (lint, typecheck)`,
`gitleaks (secret scan)`.

**Consultation:** `.codev/config.json` names `claude` as the only reviewer. It is installed but not
logged in (`authMethod: none`), so it produced no verdict. Recorded as unavailable in
`codev/projects/490-whatsapp-followups/490-review-iter1-claude.txt` rather than invented. The
review above is the agent's own.

**The full monorepo suite, measured rather than assumed.** An earlier draft of this review said the
whole suite "cannot pass on native Windows". That was stale — it repeated a comment in
`.codev/config.json` written before the Windows work landed. Measured on this machine on
2026-12-20:

| Package | Result |
|---|---|
| `apps/api` | **2199 passed, 5 skipped** (132 files) — the whole suite, not a subset |
| `apps/whatsapp` | **847 passed** |
| `@ansari/auth` | **480 passed** |
| `@ansari/server-errors` | **20 passed** |
| `apps/repo-scans` | **22 passed** |
| `apps/eval` | 2 failed — `spawnSync …node_modules\.bin\tsx ENOENT` |
| `apps/auth` | 11 failed — shell scripts, symlinks, one `ECONNRESET` |
| `apps/frontend` | 15 failed — path separators in the scans, symlinks, `npx` |

Every remaining failure is one of the causes already catalogued in **issue #491** (path separators,
symlinks refused in temp dirs, a program looked up by name, shell scripts run from tests, one
connection reset). None is in a file this change touches, and none is caused by it. The line-ending
cause is gone: the root `.gitattributes` (#492) checks every text file out as LF, and the `apps/api`
suite (#496) now passes in full.

**Not verified:** nothing here is visual or timing-sensitive, so no device or manual check applies.
The splitter's effect is fully asserted by unit tests.

## Architecture Updates

`codev/resources/arch.md` changed in one place: the tool-call-persistence paragraph's orphan-reason
list now reads `reason ∈ error | empty_final | invalid_json`, and the persist-site sentence names
the WhatsApp route's two unparseable-answer cases. No other architecture fact changed — the
splitter's tier order and the `/expiry` fallback are local behaviour, not system shape.

## Lessons Learned Updates

`codev/resources/lessons-learned.md` gained one entry under *TypeScript WhatsApp service (issue
#358)*: a boundary search that merges tiers into one list silently disables every tier but the
loosest, because the loosest matches a superset of the others. The general form — *when a
"prefer A, then B, then C" rule is implemented as one ranked list, check that A and B are not
subsets of C* — is what makes it worth keeping.

## Deferred — point 3

**Decision (owner, 2026-12-21): postponed until #448 and its PR are merged.** Point 3's whole
purpose is telling a WhatsApp user how to start again, and the only answer it can give is
`/expiry`. If #448 changes what `/expiry` does, a notice written now would name the wrong thing, so
it ships after #448 rather than alongside it and then needs amending.

Not in this pass. The agreed design is recorded here so the follow-up starts from it:
WhatsApp gets its own notice naming `/expiry` → "New session each message"; a blocked turn stores
the notice but not the question and does not bump `updatedAt`; the size check moves before the
write, inside the existing per-user transaction. It overlaps #448 and the wording must be settled
together.
