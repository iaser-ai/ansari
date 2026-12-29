# Review (whole PR), iteration 1: responses

The full record is in the review's "Review: the whole PR (Round 1)" section. In short:

- Codex, both EAS builds pending and #477 not merged: these are the PR's own two declared readiness conditions. The PR stays a draft until both are met. No code change can satisfy them.
- Claude:
  - The no-op reporter: arch.md corrected.
  - The double report after the swap: recorded for the swap.
  - The unread-body cleanup on `/sign-in/social`: fixed and tested. The helper now drains a short leftover body and cuts the connection only past 64 KB or 1 s.
  - The role-line position: arch.md.
  - The PR body's header count: fixed.

## Disputed: `appleLinked` should map a missing `apple_linked` to `'unknown'`

The field is missing only from an apps/auth that predates S10. That server has no Apple revocation, so `'not-linked'` describes it correctly. The two values behave the same: `delete-with-apple.ts:77` goes ahead with the deletion as today for anything but `'linked'`. The mapping changes a label, not a behaviour.
