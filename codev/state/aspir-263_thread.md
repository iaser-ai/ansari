# aspir-263: end-to-end tests for the web app

**2026-12-26, specify.** The issue's flows predate #484 and #535 (no guest on open, log-out leaves the app signed out), so the spec follows the app as it is. Chosen: a local mock server with a production export of its own (`dist-e2e/`), because `page.route` delivers a body whole and cannot show an answer streaming. Turbo tasks go in a package-level `apps/frontend/turbo.json`, so the root file stays untouched. The nightly staging run is out, by the architect's decision.
