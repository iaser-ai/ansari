# Phase 4, iteration 2: responses

## Codex (REQUEST_CHANGES)

- **Refusals before the body is read (off, JWT, budget, session) left an endless upload's connection open.** Fixed, route-wide.
  - The path's first middleware registers `destroyUnreadOnFinish` (`http/body.ts`): once any answer on the path is out, a body still streaming is ended by destroying the connection, whatever refused it.
  - Tests: an endless chunked body answered 404 with revocation off, 401 with no JWT, and 400 when too large; each connection is closed by the server.
  - Without the middleware, the off/JWT test and the oversized test both fail (they time out with the connection held).

## Claude (APPROVE), non-blocking

- **`if (!apple) return;` would hang if ever reached.** It answers the empty 404 now.
- **The iOS-with-no-bundle-id branch was untested.** Added: a Services-ID-only configuration answers an iOS revoke with the 400 and nothing outbound.
- **No pin on the 429's `X-Retry-After`.** Added: an integer number of seconds, 1 to 3600.
- **Unread bodies on pre-shape refusals are service-wide.** True for the other routes, which are bounded by Node's `requestTimeout`. This route now ends them itself (above).
