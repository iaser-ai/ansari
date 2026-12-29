# bugfix-610 thread

## Investigate
- All 19 alerts reproduced against `pnpm-lock.yaml`; `pnpm audit` agrees (32 advisories, 18 of them in the five packages: hono's one advisory has two alerts).
- A released parent helps only wrangler. recharts (newest 3.11.3) still declares es-toolkit `^1.39.3`; every @expo/cli 58 and @expo/code-signing-certificates still declare node-forge `^1.4.0`.
- The issue calls hono "a plain patch bump". That is not enough: `@saga-a2ui/mcp` pins hono 4.13.16 exactly, its newest release (1.0.6) included, so the vulnerable copy would stay. It needs an override too, scoped by version because the MCP packaging test keeps SAGA package names out of `pnpm-workspace.yaml`.

## Fix
- wrangler 4.151.3 -> 4.171.1, not newer. 4.171.0 is the first with ws 8.23.1 beside undici 7.30.2. 4.172 makes `@cloudflare/workers-types` a hard dependency, which `drizzle-orm` then takes as a peer in apps/api and apps/auth; 4.173 moves to undici 8.
- The install also moved `@jridgewell/sourcemap-codec` under `@expo/metro-config` (1.5.5 -> 1.6.0). Nothing here needs that: put back by hand, and `pnpm install --frozen-lockfile` accepts it.
- Regression test: scan 11 in `apps/repo-scans`. On the old lockfile it names exactly the five vulnerable versions; on the new one it passes.
- `pnpm audit` after: 14 advisories, all in the packages the issue leaves out, none new.
- Rebased on develop after PR 613, then porch's build and full test checks passed. `mcp verify`'s parts passed before the rebase, which touched no dependency file: 159 tests, 78 browser checks.
- Native fingerprint, from clean exports of base and head: unchanged on iOS and Android.
- recharts draws nothing when rendered on the server, so that was no check of es-toolkit. Rendered in jsdom, its line, bar and area charts give byte-identical markup on 1.50.0 and 1.54.0.
- Not run here: the MCP container build (no Docker on this machine) and the frontend end-to-end suite. Their CI workflows cover both; both trigger on the lockfile.
