# spir-466 thread

## 2026-12-08 — specify

- No spec file existed; wrote `codev/specs/466-google-and-apple-sign-in-end-t.md` from the issue body.
- The four owner decisions (D1 linking, D2 web flow, D3 Apple revocation, D4 replay) are put to the spec gate with the issue's recommendations. The spec is written on the recommended option for each and says what changes otherwise.
- Latest better-auth stable on the registry is 1.7.30 (1.8 is beta). Unpacked 1.7.7 and 1.7.30 and compared the sign-in route, link-account, and the Google and Apple providers. Every statement the issue makes about 1.7.7 still holds at 1.7.30. Differences, none of which changes the design:
  - Google's verifier now states its required claims and a 30 s clock tolerance.
  - Apple's ID-token config gained an explicit RS256 allow-list.
  - Key sets are fetched with a redirect-refusing fetch; still no cache for either provider.
  - A new optional provider hook (`getAccountFields`) can write account columns; unused here.
- Things found while reading that the issue did not state, raised in the spec:
  - Q5: a provider token with `email_verified` false would create an account. Proposed: refuse.
  - Q6: the per-IP number for `/sign-in/social` (proposed 10 per minute).
  - Q7: S2 written as a body allow-list, stricter than the issue's four named refusals.
  - D3b needs failure rules (cancel deletes nothing; Apple outage still deletes); proposed, for the owner.
  - Apple's name reaches better-auth's profile mapper as one joined string, so the plan needs another way to keep first and last apart.
- Dependencies are not installed in this worktree yet; the source reading used registry tarballs.
