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

## Review, round 1

- Codex: APPROVE. Claude: APPROVE. Gemini: REQUEST_CHANGES, and right: `/v2/mcp-complete` has a local `createErrorResponse` that answers `{error}`, which I had read as the shared `{detail}` one. The shared reader now takes the route's own builder, and the test holds each route to its own shape. Gemini's two test notes are taken as well.
- Not taken, for the architect to decide: a source scan against a bare `request.json()` in a route; a `startsWithBrace` field and encoding flags (the record's fields were agreed with the owner of reporting).

## What the legacy clients put in the body

Read from `legacy/frontend-web`, `legacy/frontend-app`, and the `expo` and `expo-modules-core` versions `frontend-app`'s lockfile pins.

- One message: `JSON.stringify({content, role})`, where `content` is the input box's text. No history, no attachment, no kept failed message. The one resend is the same string after a 401. So, from this code, a declared size that grows between tries means the text being sent grew.
- No content makes that invalid JSON. Every UTF-16 unit, lone surrogates and half emoji included, was put through `JSON.stringify` and UTF-8 in Node and parsed back.
- On the web, `expo/fetch` is the browser's own `fetch`. On iOS the string is UTF-8 encoded, copied whole to native and set as the request's body.
- So the code does not support "the client makes invalid JSON"; damage after the client built the body fits better. Not proven. The repo cannot show whether the store build or the deployed web is this code, how Hermes's own `JSON.stringify` and `TextEncoder` behave (the check ran in Node), or what went onto the wire.

## Review, round 2

- On the commit with the `{error}` shape: Gemini, Codex and Claude all APPROVE.
- The 400 tests were run against the old code of all eight routes and fail on each.
- For the architect, not done here: a source scan against a bare `request.json()`; more fields in the record (the first byte, whether an encoding was declared, `Content-Type` reduced to a fixed set), which would tell a compressed or form-encoded body from a damaged one.
- Reading the record: `unexpected-end` wins over the escape and control-character classes when the parser stopped at the very end.
- Scan before the gate's push: home-path hits 0, attribution lines 0, review texts or hook files 0.

## After the architect's review

- **The record was not one line.** `console.warn(text, object)` under Node, with stdout not a terminal, printed the ten fields over 12 physical lines:

  ```
  request body is not valid JSON: {
    place: 'POST /api/v2/threads/[id]/chat',
    declaredBytes: 102902,
    receivedBytes: 102902,
    arrived: 'undeclared',
    class: 'bad-control-character',
    position: 102902,
    startsWithBrace: true,
    endsWithBrace: false,
    encoded: false,
    contentType: 'other'
  }
  ```

  The owner of reporting confirmed that production splits such a line into separate entries. The record is now one text of `key=value` pairs with no fields object, the place last because it holds a space; `lib/report/` is unchanged. A production build of this commit (`next start`, output to a file), sent a cut-short body and a non-JSON body with a marker in the body and both content headers, wrote:

  ```
  [json-body] refused declared=37 received=37 arrived=all class=unexpected-end position=37 starts_brace=true ends_brace=false encoding=false type=json place=POST /api/v2/app-check
  [json-body] refused declared=14 received=14 arrived=all class=bad-token position=none starts_brace=false ends_brace=false encoding=true type=other place=POST /api/v2/app-check
  ```

  Both were answered 400, a valid body 200, and the marker was in no line of the output.
- Three fields added: first byte `{`, `Content-Encoding` present, `Content-Type` as `json`, `other` or `none`.
- `arrived` is worded as an observation: it compares two numbers as the API sees them.
- Source scan `json-body-scan.test.ts`: 25 route files, 9 `request.json()` calls, 9 allowed, 0 problems, 7 files use `readJsonBody`. With the old `feedback` route put back on disk: 10 calls, 1 problem, and the scan fails.
- The PR says `Refs`, so the issue stays open until the first production records are read.
- Scan before this push: home-path hits 0, attribution lines 0, review texts or hook files 0.
