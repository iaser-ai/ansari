# Specification: A maintenance switch for the web app

## Problem Statement

`apps/frontend` on the web has no maintenance screen. The web app it replaces (`legacy/frontend-web`) has
one, switched by `MAINTENANCE_MODE` (PR #418). When production web moves to `apps/frontend` (#305), that
ability is lost: during planned work or an outage, readers would see an app whose requests fail, with no
explanation. It affects everyone who opens the web app, including visitors with a shared link, and whoever
runs a release or handles an outage.

## Current State

| | Phones (`apps/frontend`, #530) | Web (`apps/frontend`) | Legacy web (PR #418) |
|---|---|---|---|
| Switch | the API's `MAINTENANCE_MODE`, read through `POST /api/v2/app-check` | none | its own `MAINTENANCE_MODE`, fixed when the image is built |
| When it is asked | at start, on return from the background, every 30 s while the screen is up | never: `useAppCheck` returns early, and `check.ts` sends nothing without a store build number, which the web has not | on page load |
| With the API down | nothing changes: a failed check neither raises nor clears a screen | the app, with failing requests | works, it makes no API request |

Facts that shape the design, each read from the code or the platform's documentation:

- **The API route already serves the web.** For `platform: "web"` it returns `maintenance_mode`, with both
  update fields `false`, before it looks at the build number. The two version fields are required strings
  and may be empty. No API change is needed.
- **The API's flag cannot be turned on once the database is down.** Changing it takes a deployment of the
  API, whose health check answers 503 without the database, so that deployment never goes live (RELEASE.md).
- **The web container's health check is `/`.** Railway requires a 2xx before a deployment goes live and
  keeps checking afterwards. It documents `healthcheck.railway.app` as the hostname it uses. A web server
  that answered 503 to everything would never go live, so the switch would silently do nothing.
- **On the web, expo-router's address is the browser's address.** The phones' rule "the app comes back at
  home" would replace a shared conversation's link in the address bar.
- **Only English is offered to readers today** (`locales/offered.json`).

## Desired State

Two independent switches, each useful alone:

- **A. The API's switch covers the web too.** With the API's `MAINTENANCE_MODE` on, the web app shows the
  same maintenance screen as the phones, in open tabs as well, and it clears by itself.
- **B. The web server has its own switch.** With `WEB_MAINTENANCE_PAGE` on for the web service, the web
  container answers 503 with a small static page and needs nothing else to be running.

| Situation | API flag only | Web flag only | Both |
|---|---|---|---|
| New page load, API up | the app for a moment, then the screen | static page, 503 | static page, 503 |
| New page load, API down | the app, with failing requests | static page, 503 | static page, 503 |
| Open tab, API up | the screen, within 5 minutes while visible | the app goes on | the screen |
| Open tab, API down | what it was showing | what it was showing | what it was showing |
| Phones | the screen | not affected | the screen |

For planned work, turn on A. When the API will be or already is down, turn on B as well.

## Success Criteria

**A. The app asks (web)**

- [ ] A1. The web app sends `POST /api/v2/app-check` with `platform: "web"` and empty version fields, no
      bearer and no cookies, under the existing 5-second limit.
- [ ] A2. While the tab is visible it asks at page load and every 5 minutes. While the screen is up, that
      timer is replaced by one of a random 60 to 90 seconds, drawn anew each time, so that tabs do not all
      ask in the same second after a deployment. A hidden tab does not ask, also when the page was loaded
      in the background; it asks when it becomes visible.
- [ ] A2b. An automatic ask goes out only if 60 seconds have passed since this tab's last ask of any kind;
      otherwise the running timer asks next. So a page-load ask and a tab-visible ask that fall together are
      one request. "Try again" always asks.
- [ ] A3. `maintenance_mode: true` puts the existing maintenance screen in place of the app, and
      `maintenance_mode: false` removes it.
- [ ] A4. On the web no other field has any effect: an answer with either update field `true` changes nothing.
- [ ] A5. A check that fails is no news: the last known state stays. This covers a network failure, a
      timeout, a malformed body, **a 429** and every other refusal. None is read as maintenance on or off.
- [ ] A5b. After a 429, also one that answers "Try again", no automatic ask goes out for 60 seconds: A2b ensures it. The API's
      `Retry-After` is never longer than its 60-second window, and a browser cannot read the header here:
      the API does not list it in `Access-Control-Expose-Headers`. The fixed wait honours it unread.
- [ ] A6. After the screen clears, a shared conversation (`/share/<id>`) is shown again at its own address:
      its visitor may have nothing but that link. Everyone else is on the home screen, **including a reader
      who had one of their own conversations open**; it is still in their list, one tap away. The reason is
      that a conversation's address can carry a question, which opening it sends, so returning there could
      ask it a second time. This is the phones' rule (#530). An unsent draft is lost.
      expo-router goes home by itself when the app's screens unmount, so the shared address must be put
      back. If the real router does not allow that, shared conversations go home too, the architect is told,
      and this criterion is amended before the PR.
- [ ] A6b. A password reset token still held in memory at the takeover is dropped. The reader opens the
      link from the email again.
- [ ] A7. The phones behave as before: when they ask, what they send and what they show. The 5-minute timer,
      the 60-second gap and the random spread are web only, and phones keep their 30
      seconds. A6b holds on both: there too the app comes back at home.

**B. The web server answers**

- [ ] B1. The container reads `WEB_MAINTENANCE_PAGE` when it starts, not when the image is built: one image
      serves both states. `true`, `True` and `1` are on; anything else, or unset, is off.
- [ ] B2. When on, every path and method gets status 503 with the static page (`HEAD`: the headers only),
      `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`
      and `Retry-After: 300`, except those in B3 and B4.
- [ ] B3. A request for the host `healthcheck.railway.app`, in any letter case and with or without a port, is
      answered as if the switch were off, so `/` is 200. It is the host and not a path that is exempt,
      because the health check's path is set in the dashboard. Anyone who can send that host sees the app;
      this is accepted, since the switch is a notice.
- [ ] B4. `/auth/apple` keeps its fixed answer (#466) in both states, for exactly that path with GET or HEAD.
      Any other spelling or method is an ordinary path under B2.
- [ ] B5. When off, every response is what it is today.
- [ ] B6. The page is served by the container itself, has no subresource, a favicon request included, and
      contacts no other origin. It cannot be reached when the switch is off. It carries the Ansari wordmark,
      drawn inline, and the English text of `common:maintenanceTitle`, `common:maintenanceBody` and
      `common:tryAgain`. It follows light and dark, and is usable by keyboard and screen reader.
- [ ] B7. While visible, the page asks for `/`, never for its own address, after a random 60 to 90 seconds and
      when a hidden tab becomes visible. It sends no credentials, bypasses the browser's cache, gives up
      after 5 seconds, and has one request running at most. It reloads, keeping the address, **only on a 2xx**.
      Anything else, a 502 or 504 from the platform included, leaves the page as it is. "Try again" reloads
      at once and works without JavaScript.
- [ ] B7b. On `/reset-password` the page removes `token` from the address and from the history entry at once,
      as the app does (#304). After maintenance the reader opens the link from the email again.
- [ ] B8. A test fails if the page's text differs from the catalogue, or if a second language is offered
      while the page has only English.

**Both**

- [ ] C1. `apps/frontend/README.md`, RELEASE.md and `apps/frontend/railway.toml` name the three switches that
      exist until #305: the API's `MAINTENANCE_MODE`, legacy web's `MAINTENANCE_MODE` (fixed at build) and
      `WEB_MAINTENANCE_PAGE` (read at start, unlike this service's other variables). They say what each does
      and when to use it, that B is a service variable and never a shared one, and that this web app now
      follows the API's flag, so that flag goes off before the web app is tested after a release.
- [ ] C2. B1 to B5 are shown on the real image, with the switch on, off and unset. A3, A5 and A6 are shown
      in a real browser against the real route.
- [ ] C3. **Before production uses B, it is proven on staging**, as a written step in RELEASE.md: turn the
      switch on for the staging web service; the deployment goes live, `/` answers 503 with the page, and the
      service is still healthy after 10 minutes; turn it off and the app is back. Until this has passed,
      RELEASE.md says B is unproven and that the sign of failure is a failed deployment with the app still
      showing. It needs someone with access to the service, after the merge; it does not hold up the merge.

## Constraints

- **What the app-check answer may do** is fixed: raise or clear the maintenance screen, nothing else. It
  never signs anyone in or out, redirects, or carries text.
- The update screens stay phone-only.
- No change in `apps/api`, `apps/auth`, `packages/`, `turbo.json`, CI or `legacy/`. `WEB_MAINTENANCE_PAGE` is
  read only by Caddy in the running container; no build task reads it, so `turbo.json` does not need it.
- RELEASE.md, at the root, gets a documentation change that only adds: `apps/api/tests/cutover-docs.test.ts` pins
  its sentences about legacy web's switch.
- `tests/apple-return-page.test.ts` allows one line of the Caddyfile to name `/auth/apple`, so B4 comes from the
  order of the blocks and not from an exception by name.
- No access log is added to the web container (#466).
- The switch is a notice, not access control: it does not stop the API from serving anyone.

## Assumptions

- Railway's checks carry `healthcheck.railway.app` as the Host header. Its documentation names the hostname
  but not the header. **If this is wrong, turning B on does nothing:** the maintenance deployment fails its
  check, the running one is expected to stay, and readers go on seeing the app. C3 proves it on staging.
- Changing a service variable on Railway takes effect with a deployment of that service. Whether it rebuilds
  the image is not documented; the design does not depend on it.
- The API's CORS rules already allow this app's origin, as for every other request it makes.

## Solution Approaches

### Approach 1: The app asks the API (A alone)

- **For:** one switch for web and phones; reaches open tabs; reuses the screen, texts and failure rule of
  #530; small.
- **Against:** cannot say anything when the API is down, nor be turned on once the database is down. The
  page answers 200. The app shows for a moment first.
- **Risk:** low.

### Approach 2: The web server answers (B alone)

- **For:** needs nothing but the web container; nothing of the app is seen first; 503 is the right status
  for crawlers and monitors. This is what legacy web's switch is for, without fixing it at build time.
- **Against:** a second switch; open tabs do not notice; the page is not the in-app screen.
- **Risk:** low once the health check is exempt; without that it silently does nothing.

### Approach 3: A flag fixed in the bundle, as in legacy web

Rejected: it needs a rebuild, misses open tabs and answers 200, with no advantage over Approach 2.

### Recommended: 1 and 2 together

They fail in opposite conditions. A is the everyday switch and the only one that reaches open tabs. B covers
the case A cannot, an API or database that is down, which is also what would be lost with legacy web. They
share no code, so either can be dropped without changing the other.

**The variable for B is `WEB_MAINTENANCE_PAGE`.** Legacy web's switch is called `MAINTENANCE_MODE`, by the
owner's choice, which the issue notes. This one differs on purpose, by decision of the maintainer of
RELEASE.md: the API and legacy web already use `MAINTENANCE_MODE` for two different effects, and a third would
make "is maintenance on?" ambiguous in a release. The distinct name also means that a value set for one
service, or shared by mistake, cannot turn this page on. The on-values stay the same. Setting
`MAINTENANCE_MODE` on this web service does nothing; the documentation says so for whoever moves the service
in #305.

## Open Questions

**Critical:** none.

**Important, for the owner, since readers see the difference:**

1. **A and B, or A alone?** This spec is written for both. With A alone, a page opened while the API is down
   shows the app with failing requests.
2. **The web would follow the API's flag from now on.** The Better Auth runbook brings web back (step 13)
   before the API's flag goes off (step 15), and its staging smoke test runs on this app in between. If that
   order is used again, this app would still show the maintenance screen during that test. The order is the
   runbook owner's to change, and they know; nothing is changed here.

**Nice-to-know:**

3. The web container sets no `Cache-Control` on `index.html`, so a browser may open its stored copy without
   asking the server and miss B on that load. A reload asks. Legacy web sends `no-cache`; adding it here is
   one line, but it changes ordinary responses, so it is left out unless wanted.

**Already settled:** the native question in the issue was answered by #530. The issue's note on legacy web's
font loader is left alone: `legacy/` is out of scope, and this app's web build never waits for fonts.

## Test Scenarios

1. **Request:** exact body on the web; no bearer even when signed in; phone bodies unchanged.
2. **Meaning:** on the web, maintenance and nothing else, with every combination of the update fields.
3. **Failure:** network error, 429, 500, malformed body, 5-second stall; with the screen down and up.
4. **Timing:** load; hidden then visible; 5 minutes visible; hidden for longer (no request); 60 to 90
   seconds under the screen; load and visible together are one request; visible again soon after a 429; phones never on the 5-minute timer.
5. **Hidden:** loaded in the background asks nothing until visible. **Two checks at once:** the older answer is dropped (existing rule, now with the timer too).
6. **Address, against the real router:** takeover and return on `/share/<id>`, on `/chat/<id>?q=…` and on `/`;
   a reset link taken over before its page has mounted.
7. **Real image:** switch `true`, `True`, `1`, `false`, empty, unset, `yes`; an unknown path and a real file;
   `/auth/apple`, `/auth/apple/` and a POST to `/auth/apple`; GET, HEAD, POST; the health check host, with a
   port and in capitals, and an ordinary host.
8. **Static page in a browser:** returns by itself when the switch goes off, address kept; stays on 502, 504,
   a network failure, a stall and a cached 200; a reset link under both the automatic and the manual retry;
   light, dark, narrow screen, large text, JavaScript off.
9. **The checks can fail:** each scan of the Caddyfile and the page is run against a planted fault.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The health check fails under B, so the switch does nothing | Low | High | B3, tested on the image; C3, proven on staging before production uses it |
| B is left on after the work | Low | High | RELEASE.md's steps end with turning it off and loading the app |
| Whoever runs the release sets the wrong switch, such as `MAINTENANCE_MODE` on this service | Medium | Medium | Distinct names; one table in RELEASE.md: which service, what it shows, when |
| An open tab loses an unsent draft at a takeover | Medium | Low | Accepted for the phones in #530; same rule |
| Many readers behind one address use up its shared allowance (600 bearer-less requests a minute per API instance), which sign-in and registration also draw on | Low | Medium | A2 and A2b: at most one automatic ask a minute per tab, spread at random; a 429 changes nothing. The API's owner has agreed to these rates |
| An expo-router upgrade changes how the address is kept | Low | Medium | Test against the real router |

## References

- Issue #419; #530 and PR #544 (phones); PR #418 (legacy web); #305 (moving production web); #466 (`/auth/apple`)
- `codev/resources/arch.md`, "Required update and maintenance"
- Railway health checks: https://docs.railway.com/deployments/healthchecks
