# bugfix-511 thread

## Investigate
- Reproduced on develop (88586c27) after `npm ci --ignore-scripts` in legacy/frontend-app:
  iOS 62c27b13…, Android 0480e2e2… (store builds: 4796f760…, eb79bd1a…). `packageJson:scripts` is one of
  the fingerprint's sources; cause as the issue states (submit:production, test, generate:lk-map added after v3.5.0).

## Fix
- Removed the three scripts (lint is the last entry again). Both platforms now hash to the store values.
- References updated: lkCitations.ts comment, generateLkHadithLineMap.mjs usage. README gains a
  "Keep the fingerprint matching the store builds" note under OTA Updates.
- Regression test `src/storeFingerprint.test.ts` runs `npx expo-updates fingerprint:generate` per platform
  and pins the store hashes. Spawning the CLI because adding @expo/fingerprint as a dependency would itself
  change the fingerprint. Verified: fails with develop's package.json (shows 62c27b13… / 0480e2e2…), passes with the fix.
- Surprise worth knowing: the test file itself doesn't affect the fingerprint (JS sources aren't hashed).
- The suite now runs with `npx jest` (no `test` script, by design). Nothing in CI runs legacy/frontend-app tests.

## Fix phase: porch's tests check (architect rulings a, then b)
- The root `npm test` failed on env (the known shared-.env.ci problem). Ruling (a): a worktree-only, untracked
  `.codev/config.local.json` runs each app under its own .env.ci, serially, every suite in full.
- That run passed api and failed 2 apps/auth tests: a 30s timeout under load (passes alone) and
  `social-sign-in.test.ts` "a body over the bound … 1 MB" failing deterministically on this Mac with
  `write EPIPE` (Linux CI passes it; apps/ identical to develop). Ruling (b): every leg in full, no stopping at
  auth; the two named tests run in a separate non-gating step; any other failure still fails the check.
  Proved loud with a throwaway failing auth test (gating run exited 1). Filed the EPIPE as #512.
- Final run: api 2199 passed/5 skipped; server-errors 20; @ansari/auth 480; ansari-auth 1020 passed/2 skipped
  (the two named); non-gating: timeout test passed on rerun (load ~8.8/14 cores), EPIPE test failed;
  whatsapp 859; eval 150; frontend 1239; repo-scans 17. porch advanced to pr.
- Noticed: `.github/workflows/eas-update.yml` is manual-dispatch for apps/frontend only, so merging this
  publishes nothing for the legacy app.

## PR #513, CMAP round 1
- codex APPROVE, gemini APPROVE. Took gemini's two non-blocking notes: `--no-install` on npx and a 110 s `timeout` on execFileSync in the regression test. Rechecked: fails on develop's package.json, passes with the fix (legacy suite 15/15).

## pr gate approved
- Owner approved the pr gate (relayed by architect main, 01:34 UTC) on PR #513 at 1e0890ef; recorded with porch approve. Merge waits for porch's merge task and `codev check pr 513` CLEAR, with CI api and auth green on Linux (the evidence for the auth suite, #512).
