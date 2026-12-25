# Rebuttal, PR #541, iteration 1

## Codex (REQUEST_CHANGES)

1. **A redraw failure while waiting leaves the sheet locked: agreed, fixed.** `onGoogleUnavailable` in `AuthSheet.tsx` now frees the sheet if it was waiting for Google, and only then: a failure while a token is posted does not unlock it. One test for each; each fails when its rule is removed.
2. **A credential from an earlier Google window is accepted during a second Google wait: kept, wording corrected.** This is the approved plan's rule ("a credential is accepted while `google-waiting`"). Google does not say which click a credential answers, so the two cannot be told apart. The person has just finished that window, the credential must still carry the current nonce, and a second credential is dropped while the first is posted. The review and `arch.md` claimed more than this; both now state it, and a test covers it.

## Gemini (APPROVE)

1. **A page already hidden when the wait starts:** done, with a test.
2. **`signInWith` should be `startProvider` in the review:** corrected.

## Claude (APPROVE)

1. **A stalled page can turn a blocked window into `returned`:** the comment in `window-return.ts` now says so. The sheet is freed either way.
2. **The "isn't available" line stays if the window did open slowly:** left, and named in the review. Google gives no later signal to retract it on.
3. **Focus after `inert`:** read, not tried with a keyboard. react-native-web's modal listens for focus on the whole document and brings it back inside whenever it lands outside, whatever had it before.
4. and 5. No change needed.
