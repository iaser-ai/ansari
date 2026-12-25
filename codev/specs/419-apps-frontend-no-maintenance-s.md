# Specification: A maintenance switch for the web app

> **Ruling, 2026-12-25 (owner):** only the API's switch reaches the web, with the same check and the same screen as the
> phones. The web server's own page (approach 2 below, criteria B1 to B8 and C3) was dropped, and with it its variable. It
> could come later, because it covers the one case this does not: an API or database that is already down.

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
- **On the web, expo-router's address is the browser's address.** The phones' rule "the app comes back at
  home" would replace a shared conversation's link in the address bar.
- **Only English is offered to readers today** (`locales/offered.json`).

## Desired State

With the API's `MAINTENANCE_MODE` on, the web app shows the same maintenance screen as the phones, in open tabs as well, and
it clears by itself. One switch covers web and phones.

| Situation, with the API's flag on | What the web shows |
|---|---|
| New page load | the app for a moment, then the screen |
| Open tab, visible | the screen, within 5 minutes |
| Open tab, hidden | the screen, once it is shown again |
| API down | what it was showing; a new page load shows the app, with failing requests |

So the flag has to be on before the API or its database goes down, as for the phones.

## Success Criteria

**A. The app asks (web)**

- [ ] A1. The web app sends `POST /api/v2/app-check` with `platform: "web"` and empty version fields, no
      bearer and no cookies, under the existing 5-second limit.
- [ ] A2. While the tab is visible it asks at page load and every 5 minutes. While the screen is up, that
      timer is replaced by one of a random 60 to 90 seconds, drawn anew each time, so that tabs do not all
      ask in the same second after a deployment. A hidden tab does not ask, also when the page was loaded
      in the background; it asks when it becomes visible.
- [ ] A2b. An automatic ask goes out only if 60 seconds have passed since this tab's last ask of any kind (since
      its return, if it got no answer that could be read);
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
- [ ] A6. (Amended 2026-12-26, on the architect's word: a reload is the first thing a person does on such a
      screen.) A conversation, shared (`/share/<id>`) or the reader's own (`/chat/<id>`), keeps its address in
      the address bar while the screen is up, so a reload does not lose it, and is shown again at that address
      once the screen clears. A question in the address (`?q=`) is left out, because opening it would send it a
      second time. Every other page comes back at home, which is the phones' rule (#530). An unsent draft is
      lost. expo-router goes home by itself when the app's screens unmount, so the address must be put back.
- [ ] A6b. A password reset token still held in memory at the takeover is dropped. The reader opens the
      link from the email again.
- [ ] A7. The phones behave as before: when they ask, what they send and what they show. The 5-minute timer,
      the 60-second gap and the random spread are web only, and phones keep their 30
      seconds. A6b holds on both: there too the app comes back at home.

**Documentation and proof**

- [ ] C1. `apps/frontend/README.md` says that the web follows the API's flag, when it asks, and what it cannot cover.
- [ ] C2. A3, A5 and A6 are shown in a real browser against the real route.

## Constraints

- **What the app-check answer may do** is fixed: raise or clear the maintenance screen, nothing else. It
  never signs anyone in or out, redirects, or carries text.
- The update screens stay phone-only.
- No change in `apps/api`, `apps/auth`, `packages/`, `turbo.json`, CI, `docs/`, `legacy/`, or the web server's files. No new
  variable. RELEASE.md and `docs/cutover/` belong to the main architect, who agreed at review to the lines this change makes necessary there.
- The switch is a notice, not access control: it does not stop the API from serving anyone.

## Assumptions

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

### Chosen: 1

Both 1 and 2 were recommended, since they fail in opposite conditions. The owner chose 1 alone (2026-12-25): one switch, and
the screen the phones already have. What that leaves open is stated under Desired State. Approach 2 shares no code with 1, so
it can be added later. Two findings for whoever does: the container's health check is `/`, so a 503 on every path would keep
the maintenance deployment from going live unless the platform's check is exempt; and the page must not request its own
address, because a reset link carries a token there.

## Open Questions

None blocks the work. One consequence is known to the owner of the cutover runbook: its order brings the web back before the
API's flag goes off, and this app would show the maintenance screen in between. The order is theirs to change.

**Already settled:** the native question in the issue was answered by #530. The issue's note on legacy web's
font loader is left alone: `legacy/` is out of scope, and this app's web build never waits for fonts.

## Test Scenarios

1. **Request:** exact body on the web; no bearer even when signed in; phone bodies unchanged.
2. **Meaning:** on the web, maintenance and nothing else, with every combination of the update fields.
3. **Failure:** network error, 429, 500, malformed body, 5-second stall; with the screen down and up.
4. **Timing:** load; hidden then visible; 5 minutes visible; hidden for longer (no request); 60 to 90
   seconds under the screen; load and visible together are one request; visible again soon after a 429; phones never on the 5-minute timer.
5. **Hidden:** loaded in the background asks nothing until visible. **Two checks at once:** the older answer is dropped (existing rule, now with the timer too).
6. **Address, against the real router:** the address under the screen, and the return, on `/share/<id>`, on `/chat/<id>?q=…` and on `/`;
   a reset link taken over before its page has mounted.
7. **Hidden throughout, in a browser:** maintenance goes on and off again while a tab is hidden; it is shown after each.
8. **The tests can fail:** each new rule is removed once, and a test fails.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The API or its database is down before the flag is on, so nobody sees the screen | Medium | Medium | Known and accepted by the ruling; the README says to turn it on first |
| An open tab loses an unsent draft at a takeover | Medium | Low | Accepted for the phones in #530; same rule |
| Many readers behind one address use up its shared allowance (600 bearer-less requests a minute per API instance), which sign-in and registration also draw on | Low | Medium | A2 and A2b: at most one automatic ask a minute per tab, spread at random; a 429 changes nothing. The API's owner has agreed to these rates |
| An expo-router upgrade changes how the address is kept | Low | Medium | Test against the real router |

## References

- Issue #419; #530 and PR #544 (phones); PR #418 (legacy web); #305 (moving production web); #466 (`/auth/apple`)
- `codev/resources/arch.md`, "Required update and maintenance"
