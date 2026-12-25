# Review, iteration 1: dispositions

Verdicts: codex REQUEST_CHANGES, gemini COMMENT, claude APPROVE. Nothing is disputed. The reviews were of an
earlier head; the fixes below are on the branch, each with a test that fails without it.

## Codex (REQUEST_CHANGES)

1. **A pending question can be sent after maintenance clears: fixed**, once #484 had merged, on its home screen.
   A conversation still being made, or in the exit animation, neither opens nor raises a notice; a question waiting
   for agreement is dropped. A navigation already queued did arrive after the takeover, because expo-router's queue
   is above the root layout, so the gate leaves whatever page lands under the screen
   (`tests/takeover-navigation.test.tsx`, against the real expo-router).
2. **The message menu and the language sheet come back: fixed.** `PUT_AWAY` in `lib/app-check/state.ts` runs at the
   takeover and again when the screen clears.

## Gemini (COMMENT)

1. **Message menu, language sheet and side menu come back: fixed**, as above, also for a side menu swiped halfway.
2. **Android's navigation bar does not follow the theme while blocked: fixed.** `NativeChrome` and `WebManners` are
   mounted above the gate.
3. **CI to be green before the merge:** all checks pass on 3ba61e56.

## Claude (APPROVE)

1. **The PR body was stale: fixed.** It is regenerated from the review file.
2. **A listener that throws leaves "Try again" stuck: fixed.** Each one is caught on its own.
3. **The update notice's height on About, Terms and Privacy: left.** Cosmetic; named in the PR body.
4. **Minor test notes: left.** The install-referrer check shares the slow prebuild of another test on purpose.
