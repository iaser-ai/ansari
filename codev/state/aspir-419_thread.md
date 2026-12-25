# aspir-419: a maintenance switch for the web app

## Specify (2026-12-25)

- The issue predates #530, which gave the phones a maintenance screen through `POST /api/v2/app-check`. That route already
  answers `platform: web`, so the API needs no change.
- The spec proposes two switches: the app asks the API, as the phones do; and Caddy answers 503 with a static page. They fail
  in opposite conditions: the API's flag cannot be turned on once the database is down, and Caddy's does not reach open tabs.
- Found: the web container's health check is `/`, so a 503 on every path would keep the maintenance deployment from going
  live. The platform's health check host is exempt.
- The architect reads the spec before the plan starts.
- The web server's switch is `WEB_MAINTENANCE_PAGE`, not `MAINTENANCE_MODE`: the API and legacy web already use that name for
  two different effects (decision of the maintainer of RELEASE.md).
- Reviews of the spec: two asked for changes, one approved. Main fixes: the static page asks for `/` and never its own address
  (a reset link carries a token there), it reloads only on a 2xx, and a tab loaded in the background does not ask.

## Plan (2026-12-25)

- Two phases, one per switch, sharing no code. Building waits for the owner's choice and the architect's read of the plan.
- Tried first: Caddy's `file_server` is not needed, `respond` with a file placeholder gives 503 to every method. expo-router
  goes home on its own at a takeover but accepts a shared conversation's address again once the screen has cleared.
