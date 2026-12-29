# Phase 4, iteration 1: responses

## Codex (REQUEST_CHANGES)

1. **A blank or whitespace revocation variable counted as unset, with no warning.** Fixed. Presence is now judged before trimming: a variable present in the environment, even blank, is "set", and a blank value is at fault, so it warns.
   - New cases: a blank team id alone; all three whitespace; a blank key. Each gives one warning naming only the variables.
   - Reverting to the trimmed check fails 2 tests.
2. **The revoke route left an unread oversized body's connection open.** Fixed.
   - The body helpers now live in one module, `apps/auth/src/http/body.ts`: `boundedBody`, `closeAfterUnreadBody` and `isJsonMediaType`. The revoke route closes the connection after refusing an unread body, as the social route does.
   - New test: an endless chunked body is cut at the bound and answered 400, with nothing outbound.

## Claude (REQUEST_CHANGES)

1. **Blocking: nothing tested the env → resolveAppleRevocation → router wiring.** Added `apps/auth/tests/apple-revoke-env.test.ts`:
   - with the three variables in `process.env` and no `account.apple`, there is no warning, `apple_linked` is true, a 204, and the 400 for a caller without Apple;
   - with a partial set, boot succeeds, the endpoint is the empty 404, `apple_linked` is false, and exactly one captured warning names only `APPLE_KEY_ID`, with no PEM body or team id in any output;
   - replacing the wire with `null` fails both.
2. **The Apple JwksCache had no provider label.** Fixed: `'apple'`. It is a separate instance from the sign-in verifier's by design. Per process its 30 s fetch bound is the same; sharing it would couple the account router to the auth instance's internals.
3. **The content type was exact on revoke and looser on /sign-in/social.** Fixed, as the architect asked separately: both routes use the one `isJsonMediaType`. The revoke tests admit `charset=utf-8` and mixed case, and still refuse `charset=latin1`. The iOS 400 client rule is raised with the architect for section 5.
4. **`boundedBody` imported across route modules.** Moved to `http/body.ts`.
5. **The `apple-web.ts` comment claimed the page exists.** Reworded: the page is added with the web sign-in work.
