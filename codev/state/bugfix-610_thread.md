# bugfix-610 thread

## Investigate
- All 19 alerts reproduced against `pnpm-lock.yaml`; `pnpm audit` agrees (32 advisories, 18 of them in the five packages: hono's one advisory has two alerts).
- A released parent helps only wrangler. recharts (newest 3.11.3) still declares es-toolkit `^1.39.3`; every @expo/cli 58 and @expo/code-signing-certificates still declare node-forge `^1.4.0`.
- The issue calls hono "a plain patch bump". That is not enough: `@saga-a2ui/mcp` pins hono 4.13.16 exactly, its newest release (1.0.6) included, so the vulnerable copy would stay. It needs an override too, scoped by version because the MCP packaging test keeps SAGA package names out of `pnpm-workspace.yaml`.

## Fix, first attempt (replaced)
- wrangler 4.151.3 -> 4.171.1 for undici 7.30.2 and ws 8.23.1, hono 4.13.26, overrides for node-forge and es-toolkit. `pnpm audit`: 32 advisories down to 14, none new. Every check passed.
- Review (Codex) found it did not hold: undici 7.30.2, ws 8.23.1 and hono 4.13.26 each have advisories of their own, published in December by their maintainers and not yet in GitHub's database. Dependabot and `pnpm audit` read that database, so both were silent. Confirmed on each repository's advisories page.
- Review (Claude) found a hand edit of the lockfile on the wrong line: the install had moved `@jridgewell/sourcemap-codec` under `@jridgewell/trace-mapping@0.3.9`, and `@expo/metro-config` was "restored" to a version it never had. Diff against the base, do not infer which line moved.

## Fix
- undici 7.30.5, ws 8.23.4, hono 4.13.28, node-forge 1.6.0, es-toolkit 1.54.0.
- No wrangler release has a patched miniflare (the newest pins undici 8.13.1 and ws 8.23.1, both affected), so undici and ws are overrides and wrangler stays at 4.151.3. This also adds no package; the wrangler bump added about fifteen.
- The lockfile was regenerated from develop's, with no hand edit.
- Regression test: scan 11 in `apps/repo-scans`, its ranges taken from the maintainers' advisories. On the old lockfile it names exactly the five vulnerable versions; on the new one it passes. It also refuses the first attempt's versions.

## Checks
- Porch's build and full test checks passed on the first attempt. The second changes only what apps/mcp installs, and the scan.
- recharts draws nothing when rendered on the server, so that was no check of es-toolkit. Rendered in jsdom, its line, bar and area charts give byte-identical markup on 1.50.0 and 1.54.0.
- Not run here: the MCP container build (no Docker on this machine) and the frontend end-to-end suite. Their CI workflows cover both; both trigger on the lockfile.

## Review
- Second round: Claude APPROVE, Codex COMMENT (no blocker). Mended from it: the scan now covers the neighbouring release lines too (undici 6 and 8, ws 7, hono 5), and `apps/mcp/README.md` describes the new overrides. Gemini was skipped in both rounds (sign-in failure on this machine), then ran on `4ef974bb` with the architect's workaround: APPROVE.
- CI on `4ef974bb`: 9 of 9 green, the MCP container build and the frontend end-to-end suite included. The owner approved the merge; the architect relayed it.
