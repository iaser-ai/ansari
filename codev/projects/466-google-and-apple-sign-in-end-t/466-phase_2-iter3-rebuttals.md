# Phase 2, iteration 3: responses

## Codex (REQUEST_CHANGES)

- **A repeated verification of one token reset a shared timestamp, keeping an orphaned hand-over past 60 s.** Fixed. Each hand-over now carries its own put time (`puts`, oldest first). Prune drops each expired hand-over on its own, and take consumes the oldest. New regression test: an orphaned put, a second put 30 s later, and at 60 s the first is gone and only the second remains. Re-stamping earlier hand-overs fails it.

## Claude (APPROVE), comments

- **A persistently unreachable key endpoint gives bare 401s, with no log, and those 401s would count against phase 3's refusal budget.** Raised with the architect before phase 3: the refusal counter and any warning (S7) are phase 3 decisions.
- **All-or-nothing key sets as an availability cliff.** Kept for now; iteration 2's Codex review pushed for strictness. Raised with the architect alongside the point above, as a possible "RS256-usable subset, refuse only when empty" rule.
- **The detached class comment.** Fixed: the comment sits on the class again, after `Scheduler`.
