# pir-467 thread: better-auth 1.7.7 → latest 1.7.x (#467)

## 2026-12-08 plan phase

- Registry: `latest` is 1.7.30 for `better-auth`, `@better-auth/expo`, `@better-auth/api-key`
  (published 2026-12-07). `beta` is 1.8.0-beta.13, not used.
- Route enumeration (work item 4), read from the installed 1.7.7 and from the registry tarballs of
  1.7.7 and 1.7.30 with better-call's own filter (`dist/router.mjs:21-24`): 53 routed paths and 5
  server-only endpoints at both versions, empty diff. 7 are called by a client, 23 are refused
  today, 23 are routed with no client and not refused today. Full list sent to the architect and
  written in the plan.
- Two owner decisions asked for: `/get-session` (plan default: kept, the suites use it as their
  session probe) and `/ok` (plan default: refused).
- `getAuthTables()` for this configuration is identical at both versions; no migration expected.
- 1.7.30 moves `@better-auth/utils` to 0.5.2 and `better-call` to 1.4.6, and plugins take
  better-call as a peer; the single-copy check runs on the new lockfile in phase 1.
- Surprise: `afx` fails here with a better-sqlite3 ABI error under the default Node; putting the
  mise Node 22 bin directory first on PATH fixes it.
- Plan committed; waiting at `plan-approval`.
