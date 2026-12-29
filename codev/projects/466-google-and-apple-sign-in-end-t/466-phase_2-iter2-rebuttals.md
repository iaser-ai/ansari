# Phase 2, iteration 2: responses

## Codex (REQUEST_CHANGES)

- **A key marked for something other than RS256 verification passed.** Fixed. `validKeySet` now resolves every key's `kid` for `{alg: 'RS256'}` through the same `createLocalJWKSet` resolver the verifier uses. That resolver applies `kty`, `alg`, `use` and `key_ops` and imports the key material. Any failure refuses the whole set, which therefore neither replaces the cache nor renews its age. New cases: `rs512`, `enc` and `no-verify` (real RSA material, wrong marking) in both "does not renew the age" and "never replaces a working set". A shape-only check fails 8 tests.
- **`VerifiedTokens` kept expired entries until the next put.** Fixed. Each put schedules its own expiry (an unref'd timer, injected for tests), and take prunes as well. An orphaned verification leaves memory within 60 s even with no other traffic. New tests: the orphan expiry, an expired entry neither handed over nor kept, and the default timer is unref'd. Removing the scheduled expiry fails 2 tests; removing the prune on take fails 1.

## Claude (APPROVE), minor

- **All-or-nothing key sets.** Kept, and now stated in the code comment as deliberate: Google and Apple publish only RS256 signing keys.
- **The fetch timeout was unpinned.** The recording-fetch test now asserts the init carries an AbortSignal.
