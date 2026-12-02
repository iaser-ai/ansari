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
