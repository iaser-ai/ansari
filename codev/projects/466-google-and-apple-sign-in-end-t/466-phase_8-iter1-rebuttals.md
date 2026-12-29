# Phase 8, iteration 1: responses

Gemini: lane skipped (agy CLI not installed). Nothing to answer.

## Codex (REQUEST_CHANGES)

1. **EAS gets only three variables, the spec says four.** Accepted. Spec line 442 puts all four in
   each EAS environment. The runbook's table, RELEASE.md's store-build step and self-hosting.md's
   "Where" column now say EAS holds all four, noting that the native app does not read the
   Services ID. A test now checks that all four names appear in self-hosting.md, the runbook and
   `.env.local.example`.
2. **Android `aud`/`azp` stated as fact.** Accepted. self-hosting.md's `GOOGLE_CLIENT_ID` and
   `GOOGLE_ANDROID_CLIENT_ID` rows now say this is expected, not documented by Google, and recorded
   by the first staging sign-in, with a token lacking `azp` stopping the release (RELEASE.md's
   `azp` record).

## Claude (APPROVE)

1. **account.ts header omits `apple_linked`.** Fixed.
2. **PR-approval gate in RELEASE.md.** Accepted. It is now a fact that lasts: the library's RN range,
   the EAS check recorded in the review, and that an upgrade must re-run it. The gate itself stays
   in the plan (Departures row 15) and the builder's standing orders.
3. **No test pins the new docs.** Added: RELEASE.md's "files that exist" list includes the
   runbook; self-hosting-docs.test.ts derives the `EXPO_PUBLIC_*` names from
   `lib/auth/providers/config.ts` and `app.config.ts` and requires each in self-hosting.md, the
   runbook and `.env.local.example`. Both frontend files are in apps/api's `test` and
   `test:coverage` turbo inputs. Negative-tested: removing the Services ID from the runbook fails
   the test with "missing from the runbook", and restoring it passes.
4. **O9 "then the same on the web".** Left as is, on purpose: the web deletion path has its own Apple
   JS code (Departures row 16), and the check costs one sign-in.
5. **arch-critical displacement.** One fact was displaced: the `workspace:*` cache-hash fact left
   the hot tier for the new social sign-in fact. It is still in full in arch.md ("Shared packages in
   the cache hash", with its spec 59 refinement), so nothing was lost. The hot tier stays at 10.
