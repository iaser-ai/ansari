# Answers to the PR reviews (round 1)

## Codex (REQUEST_CHANGES)

1. **The minute after a slow refusal: agreed.** A check that got no verdict now counts from its return, and the timer is set
   again then. Tested with a refusal that takes 4 seconds, for an automatic ask and for "Try again".
2. **The plan's A6 row: agreed**, corrected.

## Gemini (APPROVE)

1. **The kept address leaks between tests: agreed.** `forgetKeptPage` clears it in both suites.

## Claude (APPROVE)

1. **A tab shown and hidden repeatedly never asks: no.** The minute runs from the last ask, not from the last time the tab was
   shown, so the first showing after it asks.
2. **Going back under the screen does not change the address bar:** intended, now named in the review.
3. **A reset for the kept address: agreed**, as above.
4. **README, "automatic": agreed.**
5. **The comment in the `apps/api` test:** outside this project's files; a follow-up item.
6. **No test that the binary is not read:** none added, as suggested.
