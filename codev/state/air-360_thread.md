# air-360: finishing PR #446 (spec 360)

2026-12-15. The owner ruled that we finish the contributor's PR ourselves. Five fixes, one commit each, on top of `db74bc77`.

- **Postgres suite.** `CI` does reach the test under turbo's strict mode, but unhashed: a cached local skip replayed as a pass with `CI=true`. Declared in `test:coverage`'s `env`, so the two runs no longer share a cache entry.
- **Final turn only.** The facilitator's `done` event now carries `finalText`. The route stopped summing `text` events, which also hold tool-round text and answers cut at the soft deadline.
- **Inkling.** Only text that does not look like JSON is wrapped as a message. JSON that is cut off or of the wrong shape is refused, as for Gemini.
- **Scan 6.** Removed from `apps/api`; `sourceFiles` is back to what `develop` has.
- **The 10-message cap** lives only in `apps/whatsapp` (`prepareWhatsAppMessages`), because only the service knows the count after splitting. The API checks the shape and returns every message. So eleven messages are now an answer, not a wrong shape. An answer that ten full messages cannot hold loses its middle, with a notice, and the operator is told.

Seen, not changed: `boundaryBeforeLimit` always takes the last whitespace, because every paragraph and sentence boundary is also whitespace, so the paragraph and sentence preference the docs describe never applies.

The full `apps/api` suite timed out in different tests on each of two runs on a loaded machine (`window-migration`, `cors`, `require-user`, then `system-key-backfill`).
