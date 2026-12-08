# Spec 466, iteration 1: response to reviews

Gemini was skipped (its CLI is not installed on this machine). Codex and Claude both asked for changes. The architect also sent nine points, folded into the same revision. Every point below was checked against the code or the source before it was accepted.

## Codex

1. **S3 requires `azp` on every Google token; Google documents it only when presenter and audience differ.** Confirmed against Google's claim table: `azp` is not marked as always provided. The strict rule is the issue's, so it is not changed silently. It is now an owner question (Q8) with both rules and their consequences, an Assumptions table of the `aud` and `azp` each platform is expected to send, and a first device check that records the real values before the rule is relied on. The spec stays on the strict rule because it fails closed and visibly.
2. **D3b does not fit the real deletion path.** Correct: the app calls `apps/api`, which deletes app data and then the auth account. D3b is redesigned as a separate apps/auth endpoint (`POST /api/account/apple/revoke`) called before the unchanged delete, so `apps/api` and the `/v2/users` contract are untouched. Web and iOS reauthorization, the failure rules, the revoked-but-not-deleted case and older builds are stated. Current State is corrected.
3. **Cached keys have no maximum age.** Accepted. S6 now gives: one fetch per 30 seconds per provider (success or failure), shared by concurrent verifications; a 1-hour maximum age; 1 more hour on a failed refresh, then refusal; what counts as a successful fetch; and criteria for a key added, a key removed and a malformed 200.

## Claude

1. **No crypto module named.** Accepted. `expo-crypto` supplies the random bytes and SHA-256 on iOS and Android, Web Crypto on web; `Math.random` is never used. It is listed with the new native modules.
2. **D1-A copy sends passwordless accounts to a password.** Accepted. One copy for every kind of existing account, pointing at the earlier sign-in method or Forgot password, with the server answer identical so it reveals nothing. The provider-to-provider case is named in D1-A's cost and added to the matrix. The copy differs from the issue's, so the owner confirms it with D1.
3. **Apple's name contradicts the fact table.** Accepted. The two fields are read separately from the request; a joined name is never split.
4. **S3 and S6 make Ansari the verifier without saying so.** Accepted. S3 now says so, `jose` becomes a direct pinned dependency, and the risk table carries it.
5. **Per-IP reasoning ignores carrier NAT.** Accepted. Refusals (10 per minute) and all requests (60 per minute) are limited apart, and Q6 presents the reasoning.
6. **Web deletion under D3b.** Stated: web and iOS ask Apple; Android cannot.
7. **Env naming.** Kept the issue's names; the rename is listed for the owner as nice-to-know.
8. **Dynamic config invariant; fingerprint.** Accepted, with a test criterion comparing the resolved config with today's `app.json`, and a statement that released binaries stop receiving over-the-air updates from this branch onward.
9. **`api.ts` prefers the server message.** Accepted: the new call never shows it.
10. **Accuracy nits** (`customFetch`; `react-native-nitro-modules`). Fixed.
11. **Concurrency criterion admits a 500.** The criterion now says the loser gets a session or a refusal, a retry then signs in, and the test pins the loser's status. A refusal is accepted explicitly, with the reason.

### Suggested cuts, not taken by the builder

- **D3b to option c.** That is the owner's decision (D3). The reviewer's argument is now in D3 for the owner to weigh.
- **Drop the upgrade.** The issue requires it and the architect instructed that it lands first. The spec now records why (hardening found in the code this feature uses) and makes it a separate pull request released before the sign-in work.
- **Drop the Google library contract test.** The issue requires it; device checks happen late and by hand, and the test is the only automated warning that the library's methods changed.
