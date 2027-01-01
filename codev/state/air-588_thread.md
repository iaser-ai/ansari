# air-588 thread

## Implement
- Scan 12 in `apps/repo-scans`: `tests/stand-in-routes.ts` (the readers) and its test. It parses source with the TypeScript parser and imports nothing from the apps.
- The stand-in writes routes in three forms: `route === '…'`, `switch (route)`, and a regular expression with a list of what is answered. The scan accounts for every use of `route` in the two handlers and throws on any other form, so a route it cannot read turns it red instead of dropping out.
- `/api/auth/*`: no hand-made pin was needed. `packages/auth/tests/config/routes.test.ts` already holds an inventory of the library's paths and methods to the installed library, and `USED_AUTH_PATHS` says which our clients call. The scan reads both.
- Parameters are compared exactly: `/threads/export` in the stand-in is not excused by `/threads/[id]`. Next would serve it from `[id]`, but a removed static route would otherwise go unseen.
- `turbo.json` needed no change: this package's `test` is already `cache: false`, and `task-config.test.ts` fails if that stops.

## Shown failing, in a scratch copy of the tree
- `threads/[id]/documents/` renamed to `docs/`: red, names `GET /api/v2/threads/[]/documents`.
- `POST` of the terms acceptance changed to `PUT`: red, and says what the path serves instead.
- The stand-in's `GET /api/v2/threads` changed to `/thread` (near miss): red.
- `GET /api/auth/list-sessions`, which the library has and apps/auth refuses, planted in the stand-in: red.
- Each restored: green. It compared 8 routes of apps/api and 4 of apps/auth.

## Review
- PR #641. First round: Claude APPROVE, Codex and Gemini REQUEST_CHANGES. All mended:
  - Codex: apps/auth's mounts were assumed. The scan now fails unless `app.ts` has `app.all(AUTH_ROUTE, …)` and `app.use(ACCOUNT_PATH, …)`.
  - Codex: `export default function GET` and `export { type GET }` counted as served. They no longer do.
  - Gemini: apps/auth serves 12 routes our clients call, not 13. One has a guard and an endpoint on the same path and was counted twice.
  - Smaller: the API root is derived from one constant, the guard must be `!`, and `part` must default to an empty string.
- Second round, on the mend: Gemini APPROVE, Codex COMMENT. Left as a stated limit: the scan reads that apps/auth registers a route, not that the handler behind it is the endpoint (a guard left alone on `/apple/revoke` would count as served). apps/auth's own tests call those endpoints.
- Architect's integration review: a catch-all folder (`[...slug]`) was read as a literal and now fails the scan; the parameter's id tested against a text (`id === 'export'`) now fails it too; the stand-in's handlers and the library inventory each carry a comment that the scan reads them.
- The commits were reworded once and pushed with a lease; their content did not change.
