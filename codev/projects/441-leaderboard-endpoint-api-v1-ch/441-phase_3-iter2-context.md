### Iteration 1 Reviews
- gemini: COMMENT — Gemini lane skipped — agy CLI not found (install: https://antigravity.google/cli/install.sh)
- codex: REQUEST_CHANGES — Phase 3 is well structured, but its verify-client suite currently contains a decisive contract failure.
- claude: APPROVE — Phase 3 delivers the per-service verify client and the rate-limit answer memory exactly as planned, with MCP behaviour verified unchanged against the base files and well-targeted tests; only minor, non-blocking hardening suggestions.

### Builder Response to Iteration 1
# Phase 3, iteration 1: response to review

Verdicts: Codex REQUEST_CHANGES, Claude APPROVE, Gemini skipped (`agy` CLI not installed).

## Codex: the valid answer's schema is not strict

**Accepted and fixed in `f87d5ff0`.** The valid shape in `answerSchemaFor()` (`apps/api/lib/auth-service/client.ts`) is now `.strict()` for both services, so a valid answer carrying any other field, including `limited`, throws `AuthServiceUnavailableError`. The plan lists "an extra field" among the off-contract shapes, so this is what the phase asked for; my first reading (leave the valid shape as it was before the spec, to keep the MCP path untouched) was too narrow.

Tests added, on each path: a valid answer that also says limited, and a valid answer with an extra field. Both are refused as unavailable.

Effect on MCP: none against apps/auth as it stands, whose valid body is exactly `{ valid, client_id, key_id }` (pinned by apps/auth's own tests). No existing MCP expectation changed.

**One part of the finding is not correct:** no test was failing. The case Codex names carried no `client_id` or `key_id`, so it was refused for that reason, and the suite was green in porch's check (tests 549.9 s). That case is kept and relabelled; the new cases above are the ones that exercise the fix.

## Claude: non-blocking notes

- Permission-set order is now pinned against the registry (apps/auth matches the set in order; `toStrictEqual` alone does not compare key order). Fixed in `f87d5ff0`.
- `LIMITED_KEY_MAX_HOLD_MS` is now pinned by a test to the longest rate-limit window any verified service's bounds allow. Fixed in `f87d5ff0`.
- `limited-keys.ts` also holding `bearerOf`: left, it is the plan's placement.
- `>=` at the memory's size bound against `>` in `lib/rate-limit.ts`: left, no consequence.

## Checks after the fix

`tsc --noEmit` clean in apps/api; eslint clean on `lib/auth-service`; `verify-service-key`, `limited-keys`, `mcp-complete-key`, `mcp-complete` and `route-persistence-rollback`: 213 passed, 3 skipped.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
