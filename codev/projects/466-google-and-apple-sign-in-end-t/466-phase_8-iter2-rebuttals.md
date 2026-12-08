# Phase 8, iteration 2: responses

Gemini: lane skipped (agy CLI not installed).

## Codex and Claude: RELEASE.md says the EAS check happened
Accepted (my iteration 1 wording stated it as done). RELEASE.md now states it as a release
precondition: before the first store build, an EAS development build for Android and one for
iPhone must pass and be recorded in the review; a failed build stops the release; an Expo or
Google-library upgrade repeats the two builds. The builds themselves are with the owner (O5) and
the PR is not put up for approval until both are recorded (plan Departures row 15).

## Claude: `.env.local.example` missing from apps/api's turbo inputs
Fixed: added to both `test` and `test:coverage` input lists (turbo-coverage-inputs.test.ts passes).

## Claude (optional): apps/auth's schema is not pinned against self-hosting.md
Added, scoped to the sign-in family: every `GOOGLE_*`/`APPLE_*` name in `@ansari/auth`'s
`envSchema` (exactly eight) must have a docs row. An unscoped check fails on seven pre-#466
apps/auth variables that self-hosting.md never documented (`BETTER_AUTH_SECRET` among them);
documenting those is outside #466 and is noted for a follow-up. Negative-tested: renaming
`APPLE_KEY_ID` in the doc fails the test naming it; restoring it passes.
