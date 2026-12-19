# task-C28v: dependency security refresh

Brief from the security architect, 2026-12-20: one PR to develop clearing the Dependabot alerts that matter, smallest
diff that does it. Supersedes Dependabot PRs 486 (@sentry/nextjs) and 455 (@hono/node-server).

## 2026-12-20: what moved, and how

- Manifests: express `^5.1.0` -> `^5.3.0` (apps/auth, apps/whatsapp); @sentry/nextjs `^10.39.0` -> `^10.78.2` (apps/api);
  apps/mcp's exact pins @hono/node-server 2.1.5 -> 2.1.11, vite 6.4.1 -> 6.4.6. @sentry/node in auth/whatsapp left at
  10.69 (both on the same line; not required to move).
- pnpm-workspace.yaml: only the dompurify override and its two comment lines (3.4.17 -> 3.5.0). Every other byte kept.
- No `pnpm update`: both `pnpm update -r vite` and `pnpm update -r body-parser qs` re-resolved far more than asked
  (babel 7.29.x duplicated, metro 0.87.3 -> 0.87.4, prettier, webpack plugins, @types/node 25.9.9 -> 25.9.13) and the
  first one still left vite at 8.2.1. Reverted both.
- Transitives were moved one at a time instead: drop the old version's `packages:`/`snapshots:` entries, `pnpm install`,
  then diff the resolved name@version set. Each kept only if the ONLY change was the package itself. body-parser, qs,
  cross-spawn, shell-quote, node-forge, compression, ws 7, brace-expansion 1, semver 6/7 and glob 13 moved cleanly.
- vite 8.2.1 (why an in-range update did not move it): no importer declares vite 8. It is an auto-installed PEER of
  vitest 5.1.1 (`vite: ^6.4.0 || ^7.0.0 || ^8.0.0`) and @vitest/mocker; `pnpm update` only refreshes declared
  dependencies, and pnpm resolves an auto-installed peer from versions already in the graph. Dropping the 8.2.1 entries
  made pnpm pick vite 6.4.6 (the version apps/mcp declares) for every vitest in the repo, and drift webpack's peer from
  esbuild to lightningcss: rejected. Fix: the lockfile's 19 `vite@8.2.1` references renamed to 8.2.6 with 8.2.6's
  integrity and its two widened peer ranges (esbuild `^0.27.0 || ^0.28.0`, @vitejs/devtools `^0.4.0 || ^0.5.0`) [CORRECTED
  in review round 2: the esbuild peer in the final lockfile is `^0.28.1`, which pnpm itself wrote at the next
  re-resolution because pnpm applies the workspace override `esbuild: ^0.28.1` to peer ranges; see round 2]; its
  dependencies (rolldown ~1.2.18, postcss ^8.5.26, ...) are all satisfied by entries already locked. `pnpm install
  --frozen-lockfile` accepts it and a full non-frozen `pnpm install` leaves the file byte-identical. 8.2.5 was never
  published to npm (8.2.4 then 8.2.6), so 8.2.6 is the first release >= the advisory's 8.2.5.
- ws 8.21.3 (expo's `^8.12.1`) re-resolved only down to 8.21.0, the copy miniflare pins; moved to 8.23.4 the same way
  as vite (peers and engines identical between the two).

## Left as they are (each needs an override or a parent major/minor bump)

- @hono/node-server 2.1.5: @saga-a2ui/mcp 1.0.2 pins it exactly (its `server/node` listener). Not in the shipped
  bundles: dist/server/index.js carries only `@hono+node-server@2.1.11`, dist-worker only hono and zod 4.
- undici 7.29.1 and ws 8.21.0: miniflare 5.20261019.1-beta (wrangler 4.151.3, apps/mcp devDependency) pins both exactly.
  wrangler 4.176.0's miniflare pins ws 8.23.1 and undici 8.13.1, so a wrangler bump clears them. Local worker dev only.
- glob 13.0.7 (two alerts want 14.0.6): @sentry/bundler-plugins declares `^13.0.6`.
- minimatch 10.2.6 (wants 11): @expo/fingerprint declares `^10.2.6`.
- css-what 6.2.2 (wants 8.1.0): css-select 5.2.2 (react-native-svg, frontend) declares `^6.1.0`.
- zod 3.25.76: no in-range fix. @saga-a2ui/core aliases it as `zod3`; imported only by the faithful card
  (components/faithful-card catalog.ts, card-layout.ts) and @a2ui/web_core. The esbuild server bundle and the worker
  bundle contain only zod 4.6.7 (path comments in the unminified output): the SERVER does not import the zod 3 copy.
- dnspython (2): legacy/whatsapp/uv.lock, legacy/ is out of scope.

## body-parser GHSA-27r3-jxmh-p828: reproduced

The architect could not reproduce on 2.3.0. The fix commit (1260c38) and its test show the trigger: one gzip frame, a
zero byte, then 100 KiB more IN THE SAME REQUEST, so the trailing bytes arrive in later chunks after zlib has ended the
readable side. Standalone, Node 22.23.4: 2.3.0 json+gzip and raw+gzip crash (`Z_DATA_ERROR incorrect header check`,
uncaught); deflate with the same tail survives; 2.4.0 survives all four.

Regression tests: apps/auth/tests/compressed-trailing-bytes.test.ts (verify-key, pre-credential, answers
`{"valid":false}`; WhatsApp exchange with a real key, mints a token) and
apps/whatsapp/tests/compressedTrailingBytes.test.ts (webhook, signed over the decoded JSON, 200). Each asserts the body
decoded, no uncaughtException within 300 ms, and the service still answers.
- On develop's lockfile (express 5.2.1 / body-parser 2.3.0, frozen install): auth 2 failed, whatsapp 1 failed, each
  with `Error { code: "Z_DATA_ERROR" }` in the recorded uncaught exceptions.
- On this branch: auth 2 passed, whatsapp 1 passed.

## Production-shaped boots (built dist, NODE_ENV=production, ENVIRONMENT=staging, cwd outside the repo so no .env loads)

- apps/auth on a pglite socket server with the auth journal applied; a staging whatsapp key made through
  scripts/service-keys.ts. health 200; verify-key plain 200 `{"valid":false}`; verify-key gzip + 100 KiB trailing 200
  `{"valid":false}`; WhatsApp exchange gzip + trailing with the key 200 (token); health after 200; process alive.
- apps/whatsapp: GET / 200; webhook gzip + trailing unsigned 403; signed over the decoded JSON 200 (parsed, then
  DEV_FILTER: staging ignores non-`!d` text, as designed); GET / after 200; process alive.

## Sentry 10.69 -> 10.78.2

Read every release note 10.70.0 to 10.78.2. What touches what we send: 10.71 turns `enableLogs` on by default, but it
sends nothing unless `Sentry.logger.*` or a log integration is used (apps/api uses neither); 10.70 removes tracing from
the middleware wrappers (fewer spans); 10.75.2, 10.77.1 and 10.78.1 filter query parameters in more places (less data;
our own scrub already strips them). Nothing sends more. `tunnelRoute`, `dataCollection` and `sendDefaultPii` are not
set, and the request-privacy options are unchanged. The one new build warning: importing `withSentryConfig` from
`@sentry/nextjs` is deprecated since 10.73; next.config.ts now imports it from `@sentry/nextjs/config` (one line), and
the warning is gone from the build.

## Local suites (branch head, each app's committed .env.ci loaded the way ci.yml does, turbo --force)

api lint/typecheck/build + test:coverage 132 files 2199 passed (tests/sentry: 7 files, 26 passed); whatsapp lint/
typecheck/build + 25 files 860 passed; mcp lint/typecheck/test (build + build:worker, 158 pass); repo-scans 22 passed;
eval 150 passed; frontend lint/typecheck + 1536 passed; packages lint/typecheck. auth lint/typecheck/build green, test
1023 passed and 1 failed: the flaky one below.

## Flaky / pre-existing

- apps/auth tests/social-sign-in.test.ts, "a body over the bound is the fixed 400, … 1 MB with a length": `write EPIPE`
  (the server closes the socket before the client finishes writing 1 MB, and `send` rejects on the request error). Fails
  3/3 in isolation on develop's own lockfile too (express 5.2.1), so not this change. Left running.
- Under the full parallel auth run, one other file now and then fails on this machine, on develop as on the branch:
  limits.test.ts (sign-up 404 in beforeAll) once on the branch, frontend-client.test.ts (28 tests) once on develop.
  Both pass on a rerun.

## Merged develop (PIR 515 retired legacy/whatsapp)

No conflict; develop's lockfile had not moved, `pnpm install --frozen-lockfile` clean. Re-ran on the merged head:
whatsapp lint/typecheck/build/test (25 files, 860 passed), api test:coverage (132 files, 2198 passed). Open alerts
re-fetched: 89 (the two dnspython alerts closed with legacy/whatsapp/uv.lock). Matcher: 89/89 match develop's lockfile,
68 no longer match the branch's, 21 remain (listed above).

## 2026-12-20: review round 1 (security, relaying main's comment on PR 520)

- @hono/node-server 2.1.5 (SAGA's exact pin) is now overridden: `"@hono/node-server@<2.1.6": "2.1.11"`. Main
  suggested the parent-scoped key `"@saga-a2ui/mcp>@hono/node-server"`; with it, apps/mcp's guard
  `test/packaging.test.ts` "no workspace file overrides a SAGA package" fails, because it forbids any mention of
  `@saga-a2ui` in pnpm-workspace.yaml. The version-range selector follows the existing `@xmldom/xmldom@^0.9.0` entry,
  overrides no SAGA package, and matches exactly the vulnerable range; the only installed copy in that range was SAGA's.
  Lockfile effect: 2.1.5's two entries removed, SAGA's mcp snapshot now points at 2.1.11, the override recorded;
  nothing else moved; frozen install stable. apps/mcp lint/typecheck/test 158 pass (SAGA guards 33-39 included).
- Reachability, for the record: in SAGA only `@saga-a2ui/mcp/src/server/node/listener.ts` imports @hono/node-server
  (`getRequestListener`, no websocket), reached only through `@saga-a2ui/react-mcp-stack/server/node`, which apps/mcp
  never imports. apps/mcp's own server is `createAdaptorServer({fetch: app.fetch})` (2.1.11, no websocket). Note: of
  the two open alerts only GHSA-qv5m is websocket-specific; GHSA-jpvv (backslash as path separator) applies to any
  server on that copy, so the override is the closure, not the websocket argument.
- Alerts: 89/89 match develop's lockfile; 72 no longer match the branch; 17 remain.
- next.config.ts: in 10.78.2 `@sentry/nextjs`'s root `withSentryConfig` is `deprecatedWithSentryConfig.js`, which
  warns once and calls the same `config/withSentryConfig` the new import names. Same function, same options.
- EPIPE test: issue #512, referenced in the PR, not fixed here.

## 2026-12-20: review round 2 (security: two reviewers plus its own read; no blocker)

1. Override key scoped to the advisories' range: `"@hono/node-server@>=2.0.0 <2.1.6": "2.1.11"`, comment says so.
   Lockfile: only the override key line changes. apps/mcp lint/typecheck/test 158 pass.
2. vite 8.2.6's esbuild peer. The reviewer's reading was right about my thread: the line says `^0.28.1`, not the
   published `^0.27.0 || ^0.28.0`. My edit had written the published range (lock.step2); pnpm rewrote it to `^0.28.1`
   at the next re-resolution (step3, the body-parser/qs drop). Cause: pnpm applies the workspace's `esbuild: ^0.28.1`
   override to peer ranges. develop's own lockfile shows the same for vite 8.2.1 (registry `^0.27.0 || ^0.28.0`,
   lockfile `^0.28.1`). Proof, pnpm 10.33.0, brand-new store and metadata cache, `pnpm install --lockfile-only` of
   vite 8.2.6 in a probe: with the override, the `packages:` entry is IDENTICAL to the branch's (43 lines); without it,
   the only difference is `esbuild: ^0.27.0 || ^0.28.0`. So `^0.28.1` is the faithful entry for this workspace, and it
   stays. Clean-store proof: `git archive HEAD` (e0cb5f85) installed with `--no-frozen-lockfile`, fresh `--store-dir`
   and `--cache-dir`: pnpm-lock.yaml byte-identical. Control: the same with the peer hand-set to the published range is
   ALSO byte-identical, so a non-frozen install does not re-derive an entry the manifests already satisfy, and the
   byte-identical check alone cannot settle a field like this one; the fresh-resolution probe does.
3. README and HTML explainer: the @hono/node-server override beside dompurify, in all three places.
4. Tests: the fixed 300 ms wait is gone. The wait ends when the server has read the whole request and every stream it
   was piped into (the decoder) has closed, or at the first uncaught exception (zlib decodes on its thread pool, so the
   request's 'end' alone could precede the decoder's error). The hook is a `prependOnceListener('request')` wrapping
   `req.pipe`, adds no 'error' listener, and the test asserts the body was piped into at least one stream. Helpers
   expose their `server`. Runs: develop's lockfile (express 5.2.1 / body-parser 2.3.0): auth 2 failed, whatsapp 1
   failed, each `Z_DATA_ERROR`, in 15-19 ms; branch: auth 2 passed, whatsapp 1 passed.
