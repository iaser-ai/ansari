# bugfix-648 thread

## Investigate

**Root cause of the 500.** `POST /api/v2/threads/[id]` calls `request.json()` with no guard of its own, so the parser's `SyntaxError` reaches the route's outer `catch`, which answers 500 and reports it. `/v2/chat/complete` has the guard already (#490) and is the pattern: 400, `The request body is not valid JSON.`

**Every route in apps/api that calls `request.json()`** (17 calls):

| Route | Today, on a body that is not JSON | Here |
|---|---|---|
| `POST /v2/threads/[id]` | 500, reported | fix |
| `PATCH /v2/threads/[id]` | 500, reported | fix |
| `POST /v2/threads/[id]/chat` | 500, reported | affected |
| `POST /v2/threads/[id]/name` | 500, reported | affected |
| `PUT /v2/preferences` | 500, reported | affected |
| `POST /v2/feedback` | 500, reported | affected |
| `POST /v2/app-check` | 500, reported | affected |
| `POST /v2/mcp-complete` | 500, reported | affected |
| `POST /v2/chat/complete` | 400 | already guarded |
| `POST /v1/chat/completions` | 400 | already guarded |
| `POST /v2/terms/acceptance` | treated as a body naming no version | already guarded |
| `POST /v2/threads` | treated as an empty body, on purpose | already guarded |
| `POST /v2/users/login`, `register`, `refresh_token` | 500, reported | unchanged: frozen legacy contract |
| `POST /v2/request_password_reset`, `reset_password` | 422 | unchanged: frozen legacy contract |

**Why the bodies are bad: still not known, but one guess is ruled out at our server.** A throwaway app on the same Next (15.5.29, a Node-runtime middleware, which makes Next copy each body) was sent bodies of 1 to 90 KB. Whole, slow, paused halfway, and 200 at once: all arrived complete. Cut off halfway, or disconnected after the upload while the route was still waiting before its read: the read fails with `ECONNRESET`, never a `SyntaxError`. So a connection that drops at our server is a different failure from the one in production. Bodies that reach the parser incomplete or damaged must have been so before our server, or the cause is something this probe did not have (the host's edge, other clients). The record added here (declared size, received size, class) is what will tell.

## Fix

- Architect: go for all eight affected routes; the five sign-in and password routes stay as they are (security's ruling). The record is one `warn` line from `apps/api/lib/json-body.ts`, no Sentry event, `lib/report/` unchanged (agreed by its owner), with the parser's stop position and "last byte is `}`" added at the owner's request.
- Only a parse failure becomes a 400. A failed read of the body still throws and takes the route's old path (500, one report); a test holds that on every route.
- V8 quotes the body in some messages, and always ends those in `is not valid JSON`. The position pattern is held to the end of the message, so a body that spells out "JSON at position 7" cannot supply a number.
- The `app-check-500` pin provoked its 500 with a body that was not JSON. It now uses a body that cannot be read, which is what its description already said.
- What counts log lines: the reporting source scan passes (the line goes through `logLine`); `apps/eval` counts four fixed phrases in `warn`/`error` lines written while the engine runs, and no route runs there; its `log-phrases` suite passes.

## PR

- Scan of what the first push sends (every commit's patch and message) for a home path, run before the push: result in the next line.
- Home-path hits: 0 (a planted line is found: 1). Attribution lines: 0. Review texts or hook files: 0.
