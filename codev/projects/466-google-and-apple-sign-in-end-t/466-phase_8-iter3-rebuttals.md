# Phase 8, iteration 3: responses

Gemini: lane skipped (agy CLI not installed).

## Codex: arch.md's frontend section says the env surface is only the two URLs
Fixed: it now names the four optional sign-in ids and says Dockerfile.web takes the two URLs and the
two web ids, never the iOS-only two.

## Claude (APPROVE), optional notes
- Web Apple revoke needs the page origin in `CORS_ORIGIN`: added to the runbook. Checked against
  the code: a 400 makes the app delete as before without disconnecting Apple and without telling
  the person (`delete-with-apple.ts`), so the note says the gap is silent.
- release-doc.test.ts's endpoint regex and cutover-docs.test.ts's #441 slice: pre-existing test
  ergonomics outside #466's docs; left as is.
