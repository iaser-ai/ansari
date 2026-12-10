# bugfix-480 thread

## 2026-12-10 — investigate
- Reproduced from source and tests: `apps/api/src/app/api/v2/users/refresh_token/route.ts` answered
  `{access_token, refresh_token, token_type}`; the contract test asserted `status` absent.
  `legacy/frontend-web/src/services/ApiService.ts:110` throws `TokenRefreshError` unless
  `data.status === 'success'`, so every 15-minute refresh signed the person out.
- Scope: one key on the route, fixture + contract test, dated notes in spec 300, plan 300, plan 63.

## 2026-12-10 — fix
- Added `status: 'success'`. New contract test "legacy web cycle" applies the web app's exact
  acceptance check; without the fix it fails (4 tests failed, incl. the new one), with it 93/93 pass
  in the contract + layer files.
- Fixture `$comment` records the one deliberate edit to the frozen contract.
- Released mobile app reads only `access_token`/`refresh_token` (`refreshAccessToken` +
  `refreshTokens` reducer): unaffected.
- No change under `legacy/`, no migration, no env var.
- Full suite surfaced `contract-frozen.test.ts`: SHA pins on the fixture and the contract body.
  Moved both hashes once with a dated note (precedent 2026-10-17); the code says this needs the
  security architect's sign-off, so it is asked for explicitly. Preamble hash unchanged.
- `tests/migration/window-migration.test.ts` "aborts on a row in any single scaffold table" timed
  out (30.7 s) in the full run and passed alone: flaky under load, unrelated, left running.

## 2026-12-10 — pr
- PR #481 against develop. CMAP: codex APPROVE, claude APPROVE, gemini lane skipped (agy CLI not installed).
- Security architect signed off on the hash move at af2b8da4; the owner decision is dated 2026-12-09 UTC
  (spec 300 Departure note, frozen-test note; contract-frozen.test.ts is not itself hashed).
- Claude minor, reported not changed: docs/cutover/better-auth-cutover.md:741 cites route.ts:32, now :34.
