# Spec 479, review, iteration 1: answers to the reviews

Gemini: lane skipped (CLI not installed). Codex: REQUEST_CHANGES. Claude: APPROVE.

## Codex

1. **The pull request is a draft and the Docker builds of both images have not been
   run.** Not changed here. Both are decisions made above this builder and stated in
   the review document: the pull request stays a draft until the owner's approval, and
   the real builds of the api and auth images are the owner's, at the final head (there
   is no Docker on the machine this was built on; each Dockerfile's install and build
   steps were reproduced in a clean directory instead). The plan's risk row says the
   same: the owner runs them before the gate.
2. **Scrubbing an escaped error can itself throw.** Agreed, fixed in `51e18340`.
   `callSites` (`packages/server-errors/src/index.ts`) now gives no frames, and does
   not throw, for an error whose `stack` or `toString` throws when read. Without that,
   the wrapper would have thrown the accessor's own error in place of the scrubbed
   one. Tests: the package's own (20, 100% of `src/index.ts`) and a case in
   `apps/api/tests/report/route.test.ts` (such an error is reported once and rethrown
   scrubbed). With the fix reverted, one case fails in each; restored, both pass.
3. **Final-head CI could not be read.** CI on `e9f40c75` (the review commit): all
   eight checks pass. The fix above is pushed after it and CI runs again.

## Claude (approved; its notes, none blocking)

1. **The engine's `error` event inside a stream is reported at the route's place, not
   the stream's.** Kept, and now named in the review document as a departure from the
   wording of one criterion. It was built so in phase 6 on purpose: an engine failure
   is one kind of event for a route whether it comes before or after the first byte.
   The cost is the one the reviewer names: the two share a window.
2. **Scan 1 reads `apps/api/src` and `apps/api/lib` only.** That is the scope the spec
   sets (its Assumptions: tests, `scripts/` and `apps/eval` are outside). The Sentry
   config files are outside too; named in the review document under what is not
   tested.
3. **The wrapper reports a 5xx the helper did not build even when the handler reported
   a failure itself.** Deliberate (the plan, phase 9), and the suite fails any test in
   which it happens.
4. **Two table entries differ by a full stop.** Each is the wording one route used
   before, kept byte for byte; the table's test pins both. No change.
5. **The type-level check is a source file.** As planned; nothing imports it.
6. **Diagnostic events are not floored.** A follow-up item already.

The Claude lane's output ends with a notice that three files changed in the tree while
it ran. That was this builder writing the fix for Codex's point 2; the lane reviewed
the tree before it.
