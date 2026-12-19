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
