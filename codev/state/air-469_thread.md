# air-469: the API image uploads its source maps

- 2026-12-25. Architect's decision: yes, upload, to the Sentry project `ansari-api`, on the web image's
  pattern (#468). First step of the issue, read by the architect: the project held no source-map
  artifacts and no events. It listed releases with no files, created by the SDK, not by an upload.
- **Release: left alone.** With no release configured, the SDK's `getSentryRelease` reads the host's
  commit variable at run time. `withSentryConfig` would bake one in at build time from a CI
  variable or git, and the image build has neither. Maps are matched by debug id, so no name is needed (#472).
- **Surprise 1.** `next build` already made server maps and the SDK's plugin already put ids on errors;
  only the upload was missing. Letting the plugin upload would have put the token in the environment
  of `next build`. So the plugin's handling is off and `scripts/source-maps.mjs` injects, checks and
  uploads with `sentry-cli`. One id per file: the script fails on two.
- **Surprise 2.** The API does serve pages (`/`, `/admin/analytics`). `sentry.client.config.ts` still
  configured nothing: `SENTRY_DSN` is not a public variable, so it was undefined in the browser.
  Removing it took about 52 kB off those pages' shared JavaScript.
- `SENTRY_AUTH_TOKEN` left `turbo.json`: no turbo task reads it any more, only the image build.
- The token must be on the service before the merge: an image with a DSN and no token fails its build.
- Proof, with real image builds against a local stand-in for Sentry: accepted upload builds, refused upload
  and missing token fail, no DSN builds and sends nothing. The served image has no map and no token in
  its history or environment. The staging check of `RELEASE.md`, run inside that image, sent one event
  whose debug ids are the built files' own, with the release taken from the host's variable.
- Three-way review of PR #551: gemini and claude approve, codex comments, nothing blocking. Taken: the upload
  now fails on a map left outside `server/`, the self-hosting page names the build arguments, and
  the runbook says what a build log without an upload means.
- Architect's integration review: no blocker, four small fixes taken. `base` refuses the token before the
  install; the build cache is removed before the served stage copies `.next` (`next start` does not
  need it, checked in the image), so the leftover-map check has no exemption; the staging check's
  server listens on loopback only; the runbook and `railway.toml` say that the running container holds the token
  too. Also taken: the upload step fails if a built file contains the token.
- 2026-12-26. The owner approved the PR. The upload token is set on the API service in staging and
  production (checked by the architect). Left for after the merge: the staging check in `RELEASE.md`, which the
  architect runs; only it shows Sentry resolving a frame. Moving the API off Next.js is #570.

## Follow-on: the first staging build failed at the upload

- The staging build of the merge failed in `maps`: `sentry-cli` could not verify sentry.io's certificate.
  `node:22-slim` has no CA certificates. My proof missed it because the stand-in for Sentry speaks plain HTTP: a
  stand-in for a remote service hides everything about the connection. Staging kept its previous
  deployment, as designed.
- Reproduced with a made-up token in the image. Fix: `maps` installs `ca-certificates`, above the token's `ARG`.
  The served image gains nothing. With the fix, a full build with a made-up token reaches Sentry's own 401.
- New check, `scripts/check-image-tls.sh`, run in a workflow of its own: it needs Docker and the network, so
  it is not a required check. The web image has no such gap: its Alpine base ships the CA list.
