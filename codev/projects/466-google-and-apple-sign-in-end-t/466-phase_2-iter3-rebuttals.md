# Phase 2, iteration 3: responses

## Codex (REQUEST_CHANGES)

- **A repeated verification of one token reset a shared timestamp, keeping an orphaned hand-over past 60 s.** Fixed. Each hand-over now carries its own put time (`puts`, oldest first). Prune drops each expired hand-over on its own, and take consumes the oldest. New regression test: an orphaned put, a second put 30 s later, and at 60 s the first is gone and only the second remains. Re-stamping earlier hand-overs fails it.

## Claude (APPROVE), comments

- **A persistently unreachable key endpoint gives bare 401s, with no log, and those 401s would count against phase 3's refusal budget.** Raised with the architect before phase 3: the refusal counter and any warning (S7) are phase 3 decisions.
- **All-or-nothing key sets as an availability cliff.** Kept for now; iteration 2's Codex review pushed for strictness. Raised with the architect alongside the point above, as a possible "RS256-usable subset, refuse only when empty" rule.
- **The detached class comment.** Fixed: the comment sits on the class again, after `Scheduler`.

## After the force-advance: the architect's ruling (2026-12-08 11:48)

- **The all-or-nothing key set is reversed, by the architect's decision.** This reverses Codex's round 2 point (refuse the whole set when any key is not usable for RS256).
  - Why: the verifier pins RS256, so a key of another type can never verify a token whether or not it sits in the cache. Refusing the whole set adds no safety, and it would turn the day a provider publishes one EC key into a full sign-in outage.
  - The rule now: keep each key with a non-empty `kid` that the verifier's own resolver accepts for RS256, and drop the others silently. The fetch counts, replaces the old set and renews its age only if at least one key is kept. A body that is not a key set, or has no usable key, is a failure as before.
  - Tests: an RS256 set plus one EC key verifies RS256 tokens; a token naming the EC key's kid is refused (RS256- or ES256-signed); an EC-only set neither replaces a working set nor renews its age; a key with a blank or whitespace kid is dropped, not fatal, and a token naming it finds no key.
  - Mutations: all-or-nothing again fails 4 tests; an empty kept set counting fails 14; keeping a whitespace kid fails 1.
