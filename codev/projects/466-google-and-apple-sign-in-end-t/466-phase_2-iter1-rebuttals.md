# Phase 2, iteration 1: responses

## Codex (REQUEST_CHANGES)

- **jwks-cache accepted a near-valid key set.** Fixed. `validKeySet` now requires a non-empty `keys` array in which every key has a `kty` and a non-empty string `kid`, at least one RSA key, and every RSA key importing as an RS256 public key (`importJWK`). This runs before the new set replaces anything, so a broken 200 neither replaces a working set nor renews its age. Tests: `broken-key`, `no-kid` and `no-rsa` were added to "does not renew the age", and a new case shows each "never replaces a working set" (the good key still verifies after the refused refetch). With the import step removed, both broken-key cases fail.

## Claude (APPROVE), notes

1. **Race loser copy.** Agreed. It is deferred to phase 5 and will be raised with the architect there. The client will not read server messages.
2. **`isKeySet` and a missing `kid`.** Fixed by the same change as Codex's point.
3. **`VerifiedTokens` in arch.md.** Phase 8 documents why the hand-over exists, and that it holds raw ID tokens in memory for at most 60 s and only for an orphaned verification.
4. **Role line before the nonce and azp checks.** Kept, by design (O7).
5. **`providers.ts` as its own file.** Kept; options.test.ts pins the result.
6. **Env-clearing hooks in the social suites.** Kept.
