# Review (whole PR), iteration 2: responses

The full record is in the review's "Review: the whole PR (Round 2)" section.

- Codex: the two readiness conditions (EAS builds pending; #477 not merged, so the reporters are no-ops in production). These are the PR's own declared gates. The PR stays a draft until both are met.
- Claude:
  - The `limits.ts` docblock: fixed.
  - The first-bundle-id limit on iPhone revocation: a boot warning (tested, negative-checked) and docs.
  - The `/auth/apple` inline script in arch.md's CSP note: added.
  - The 429 that precedes the spelling 404: documented in arch.md.

## Disputed: a key outage reporting twice after the #477 swap

This is by design (architect's ruling). The two reports go under two names, `social-sign-in` for the path and `social-sign-in-keys-<provider>` for the keys. Each is floored to one event a minute, so an outage costs two events a minute and the second one names the provider. arch.md says exactly this.
