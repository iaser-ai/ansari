# task-0GGv — #441 production release record (docs only)

## 2026-12-02

Docs-only update after #441's production release (develop 22ebe3e3 → main, 2026-12-02). No code or test logic changed.

- `codev/reviews/441-leaderboard-endpoint-api-v1-ch.md`: the staging checks run on 2026-12-02 (streamed chat turn and per-IP cap by the main architect; burst past the key's window by the owner, with the earlier per-IP-answered attempt as a note, cause not established); the revoked key not run; a "Production release" subsection (push, Railway statuses, probes, smoke, the security architect's agreement); "Still open after production's release" replaces "Still owed before production".
- `RELEASE.md`, "The API key release (#441)": dated notes at steps 5, 6, 7, 8 and 10. Step 10 records the owner's acceptance ("let's release") of the revoked-key check and edge distinctness as open.
- `docs/cutover/edge-check.md`: distinctness accepted open at the release, still owed (#439).
- `docs/cutover/service-keys-runbook.md`: production key issued before the release (owner's statement, method not recorded), no real call yet; the `ansari_api_` pattern still to be registered.

Recorded only the facts the architect relayed. No key, email address or IP address written.

Later the same day the architect relayed two owner statements (not measured by an architect): a real call to production `/api/v1/chat/completions` with the production key succeeded, and `LEADERBOARD_API_KEY` was deleted from production `backend`. Both moved to done, attributed to the owner. RELEASE.md's rollback text (the #441 paragraph and the general Rollback section) now says a rollback to a pre-#441 `backend` needs the variable set again first, or the endpoint answers 503 `not_configured`. Still open: revoked-key check, edge distinctness (#439), the `ansari_api_` pattern, telling the client's operator to switch.
