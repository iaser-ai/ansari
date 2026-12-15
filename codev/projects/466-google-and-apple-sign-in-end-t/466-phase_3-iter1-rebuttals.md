# Phase 3, iteration 1: responses

The architect ruled on every point, 2026-12-08 12:50.

## Codex (REQUEST_CHANGES)

1. **An untrusted `callbackURL` got 403, not S2's 400.** Fixed.
   - Why it happened: better-auth's global origin check reads `callbackURL` before any hook.
   - The fix: apps/auth's exact-path handler now runs the same exported `isSocialSignInBody` before better-auth, so any extra key is the fixed 400, counted. The hook keeps the check for in-process calls.
   - The read is bounded at `SIGN_IN_SOCIAL_BODY_LIMIT` (16 KB, reason in limits.ts) by a reader of our own. A declared length over the bound is refused unread; a stream is cut at the bound and the connection closed after the answer.
   - Express's parser is not used: past its limit it drains the rest before it answers, so a never-ending body never got an answer. Measured.
   - Tests: a 1 MB body and a chunked stream with no length are each the 400 at the bound, never reaching better-auth and both counted; a good body just under the bound reaches better-auth intact.
2. **The key-outage 503 is logged and reported per request.** By the architect's ruling this is kept as an ordinary 5xx of the path:
   - `authHandler` keeps #470's exact shape: it logs the status only and reports.
   - After the swap, #470's reporter floors events per `where`.
   - S6's "at most once per cooldown" governs the provider-named warning, which stays once per 30 s per provider.
   - Added: the availability check reports under its own `where`, `social-sign-in-keys-<provider>`, so the owner can tell a key outage from a database outage. It is a no-op until the swap. Pinned: 5 unavailable answers give 5 reports under that name and 1 warning.
   - S6 is reworded, marked "clarified after approval".
3. **OPTIONS on a variant spelling answered 204.** Fixed. A spelling check mounted before `corsFor` answers any variant preflight with the empty 404, uncounted, whatever the origin. Tested from the trusted and an untrusted origin with four variants.

## Claude (REQUEST_CHANGES)

1. **The key-outage 503 is reported per request.** As Codex 2 above.
2. **No test for "provider not configured → 404".** Added: `apps/auth/tests/social-sign-in-unconfigured.test.ts`, with Google configured and Apple not. It gives 404 `PROVIDER_NOT_FOUND`, no key endpoint is asked, and it pins `keysAvailable` returning null.
3. **`INVALID_REQUEST_BODY` duplicated.** apps/auth now imports `INVALID_SOCIAL_REQUEST` from `@ansari/auth`.
4. **`arch-critical.md`'s "ROUTER_RULES all false".** On the phase 8 doc list.
