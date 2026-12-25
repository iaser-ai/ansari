# Plan: A maintenance switch for the web app

**Specification**: [codev/specs/419-apps-frontend-no-maintenance-s.md](../specs/419-apps-frontend-no-maintenance-s.md)

## Executive Summary

Two phases, one per switch. They share no code, file of code, test or variable, so either can be dropped whole. Each carries
its own documentation. The two phases touch the same three documents only in separate paragraphs.

- **Phase 1, the app asks (A):** let the web through the existing check, with its own timing, and put a shared
  conversation's address back afterwards.
- **Phase 2, the web server answers (B):** a static page and one block in the Caddyfile, switched by `WEB_MAINTENANCE_PAGE`.

**No building starts before the owner has chosen between A and B and A alone, and the architect has read this plan.** If the
owner chooses A alone, phase 2 is not built, and spec items B1 to B8 and C3 are struck. C1 then asks only for what phase 1 writes (README and RELEASE.md: this app follows
the API's flag), and C2 only for the browser run. The architect has approved phase 1 for
building once the owner has answered. Phase 2 is not approved, and the architect recommends phase 1 alone for now.

Tried in throwaway form before planning, nothing kept:

| Question | Result |
|---|---|
| Can Caddy (2.11.9, the image in use) serve a file with 503 to every method? | Yes, with `respond` and the `{file.…}` placeholder. GET, POST and DELETE got the page, HEAD the headers. Text in braces inside the page is left as it is |
| Is the health check host matched with a port and in capitals? | Yes, by Caddy's `host` matcher; `xhealthcheck.railway.app` is not matched |
| Does `/auth/apple` keep its answer by order alone? | Yes, GET gives 200; `/auth/apple/` and a POST give 503 |
| Which values are on? | `true`, `True`, `1`; not `false`, empty, unset, `yes` or `TRUE` |
| Can expo-router return to `/share/<id>`? | Yes, with `router.replace` after the screen clears. The address must be read before the app unmounts; by the time the screen is up the router has gone home |

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "app_check_on_web", "title": "The web app asks app-check and shows the maintenance screen"},
    {"id": "web_server_page", "title": "The web server answers 503 with a static page"}
  ]
}
```

## Phase Breakdown

### Phase 1: The web app asks app-check and shows the maintenance screen

**Dependencies**: None. `develop` is merged in first.

#### Objective

With the API's `MAINTENANCE_MODE` on, readers on the web see the phones' maintenance screen, in open tabs too, and it goes
away by itself.

#### Files to Create / Modify

All in `apps/frontend` unless noted.

| File | Change |
|---|---|
| `lib/app-check/check.ts` | On the web, send `platform: "web"` with two empty version fields without reading the binary or the channel, and give `verdictOf` no channel. `verdictOf` itself does not change: without the store channel it already answers `maintenance` or `ok` and reads no update field |
| `lib/app-check/state.ts` | Remember when the last ask of any kind went out; `resetAppCheck` clears it. Add `takeResetToken` to `PUT_AWAY` (A6b, phones too) |
| `lib/app-check/web-schedule.ts` (new) | The web's timing, plain functions without React. One timer at a time: 5 minutes, or a random 60 to 90 seconds under the screen, replaced when the screen comes up or clears. An automatic ask goes out only 60 seconds after the last ask. **An ask held back by that rule always sets the timer again**, whether it came from the timer or from the tab being shown, so asking never stops. Hidden: no timer, also when the tab was hidden while a request was running |
| `hooks/useAppCheck.ts` | On the web, run that schedule. **Both** phone effects return early on the web: the 30-second one has no such guard today, and would run beside the schedule once the web can be under maintenance. On the phones nothing changes |
| `components/AppCheckGate.tsx` | On the web, read the address in `onAppBlocked`, before the app unmounts, and hold it in the gate. If it is `/share/` and one segment, `router.replace` it after the screen clears. Each takeover sets it anew, to nothing on any other page, and it is dropped once used. The path only, never a query |
| `lib/app-check/check.test.ts`, `lib/app-check/web-schedule.test.ts` (new), `hooks/useAppCheck.test.tsx`, `components/AppCheckGate.test.tsx`, `tests/takeover-navigation.test.tsx` | Below |
| `README.md` | "Required update and maintenance" covers the web |
| `/RELEASE.md` | One added paragraph: this web app follows the API's flag, which goes off before the web app is tested |

`app/_layout.tsx`, `BlockingScreen.tsx`, the locales and `apps/api` do not change.

#### Deliverables

- [ ] A1 to A7 as in the spec
- [ ] Tests for this phase
- [ ] Its part of C1
- [ ] The PR says that a reset token still in memory is dropped at a takeover on every platform (A6b), for the security review

#### Acceptance Criteria

| Criterion | Decisive test |
|---|---|
| A1 | `check.test.ts`: exact URL and body on the web, `credentials: 'omit'`, no `Authorization` with a token getter set, abort at 5 seconds |
| A2, A2b, A5b | `web-schedule.test.ts` with fake timers and a fixed random source: load; loaded hidden; hidden and visible; 5 minutes; 60 and 90 seconds at the two ends of the random range; the timer replaced when the screen comes up and when it clears; two asks falling together; shown again soon after a 429; the timer firing soon after "Try again"; in each held-back case the next ask still comes. `useAppCheck.test.tsx`: under maintenance on the web nothing is asked at 30 seconds, visible or hidden |
| A3 | `useAppCheck.test.tsx` and `AppCheckGate.test.tsx` on the web |
| A4 | `check.test.ts`: all four combinations of the update fields, with maintenance on and off |
| A5 | `check.test.ts`: network error, 429, 500, malformed, stall. `AppCheckGate.test.tsx`: each with the screen down and up |
| A6 | `takeover-navigation.test.tsx`, real expo-router: `/share/<id>` returns to its address, drawn or not yet drawn, the root layout not mounted once more than today; `/chat/<id>?q=…` goes home and is not opened again; a second takeover, on home, does not bring the shared page back; `/share/a/b` goes home |
| A6b | `AppCheckGate.test.tsx`: a token handed over and not yet taken is gone after a takeover |
| A7 | The existing phone tests pass unedited, except the one that says the web never asks, which this replaces. `takeover-navigation.test.tsx` runs as the web, so it now asks once when mounted: its mocked answer is reset before each test and no timer is left behind |

Each new rule is removed once to see its test fail. Build, type check, lint and tests pass, the `apps/api` suite included, since
its `cutover-docs.test.ts` reads RELEASE.md.


#### Test Plan

- **Automated:** as above.
- **In a real browser (C2):** a production export served locally, against the real route in a local `apps/api`. Screen up and
  cleared in an open tab; the API stopped with the screen up and with it down; a shared conversation; light and dark; phone
  and desktop width. A tab hidden the whole time: maintenance goes on, the tab is shown and the screen comes up; it is hidden
  again, maintenance goes off, the tab is shown and the app is back. Look for a flash of the home screen before a shared conversation comes back.
- **Cost:** count the requests of one visible tab for ten minutes with the screen down, and five with it up.
- **Phones:** no device run; the phones' path changes only by the dropped reset token, which tests cover.

If A6 fails in the browser although the router test passes, shared conversations go home, the architect is told, and the spec
is amended before the PR.

### Phase 2: The web server answers 503 with a static page

**Dependencies**: None on phase 1.

#### Objective

With `WEB_MAINTENANCE_PAGE` on, the web container tells readers about the maintenance with nothing else running.

#### Files to Create / Modify

| File | Change |
|---|---|
| `maintenance.html` (new) | One self-contained page: inline style and script, the wordmark inline, an empty inline favicon, light and dark from the system setting. "Try again" is a link to the page's own address, so it needs no JavaScript |
| `Caddyfile` | One named matcher, `@maintenance`: an `expression` on the placeholder `{env.WEB_MAINTENANCE_PAGE}` and `not host healthcheck.railway.app`. The placeholder is read per request as a value. Never `{$WEB_MAINTENANCE_PAGE}`, which is pasted into the file, so that a quote in it could stop the container from starting. One `handle` block, after `/auth/apple` and before the app: 503, the page, the headers of B2. `/share/*` also keeps its `noindex` header under maintenance, since Caddy applies it first; that is wanted, as these pages are never to be indexed |
| `Dockerfile.web` | One `COPY` of the page to `/usr/share/caddy-maintenance/`, outside the served folder. No `ARG`: the value is read when the container runs |
| `tests/maintenance-page.test.ts` (new) | Below |
| `scripts/check-maintenance-image.sh` (new) | Runs a given image with the switch at each value and checks B1 to B5. Run by hand, since CI builds no image here |
| `railway.toml` | In the commented record: the three switches in short, this one optional, read at start, a service variable; `MAINTENANCE_MODE` on this service does nothing |
| `README.md` | "Web": the switch, and how to run the script |
| `/RELEASE.md` | An added block: the three switches, when to use which, how to turn this one on and off, and the staging proof (C3) with its sign of failure. Existing sentences stay, `apps/api/tests/cutover-docs.test.ts` pins some |
| `/docs/self-hosting.md` | One entry, since it lists this image's variables. **Outside `apps/frontend`: needs the architect's word; left out without it** |

`turbo.json` does not change: no build task reads the variable.

#### Deliverables

- [ ] B1 to B8 as in the spec
- [ ] Tests for this phase, and the image script
- [ ] Its part of C1, and the written step for C3

#### Acceptance Criteria

| Criterion | Decisive test |
|---|---|
| B1 to B5 | `check-maintenance-image.sh` on the image built from `Dockerfile.web`: one image, each value, `"true"` with its quotes included (off, and the container starts); an unknown path, `/share/<id>`, a real file, `/auth/apple`, `/auth/apple/`, a POST to it; GET, HEAD, POST; the health check host plain, with a port, in capitals. For B5 the same exported files are served with `develop`'s Caddyfile and with the new one, switch off, and status, headers without `Date`, and body are equal. In CI, `maintenance-page.test.ts` pins the matcher, the headers and the order of the blocks |
| B6 | `maintenance-page.test.ts`: no `src`, no outside `href`, no `url(`, no import; the wordmark's paths equal `constants/ansariMark.ts`. In a browser: one request on load; keyboard, large text and screen reader names |
| B7 | `maintenance-page.test.ts` runs the page's own script in jsdom with fake timers: asks `/` with `credentials: 'omit'` and `cache: 'no-store'`; the two ends of the random range; gives up at 5 seconds; reloads on 200 and 204; stays on 503, 502, 504, 404 and a network error; one request at a time; nothing while hidden or loaded hidden, and at once when shown. In a browser: the switch goes off and the tab returns to its address; a stored 200 does not reload it; "Try again" with JavaScript off |
| B7b | `maintenance-page.test.ts`: `token` leaves the address and the history entry on `/reset-password`, other parameters and the hash stay, other paths are not touched. In a browser: neither "Try again" nor the automatic return brings the token back. Removing it needs JavaScript; without it the address stays as the reader opened it |
| B8 | `maintenance-page.test.ts`: the text equals `locales/en/common.json`, and `offered.json` offers English only |

Every scan is run against a planted fault. Build, type check, lint and tests pass, including `web-image.test.ts` and
`apple-return-page.test.ts` unedited, and the `apps/api` suite, whose `cutover-docs.test.ts` reads RELEASE.md.

#### Test Plan

- **Automated and image:** as above. The image is built with placeholder addresses and no upload token.
- **C3 is after the merge**, on staging, by someone with access to the service. The builder writes the step and does not run it.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The platform's health check does not carry the documented host | Low | High | C3 on staging before production relies on B |
| The home screen shows for a moment before a shared conversation comes back | Medium | Low | Looked for in the browser; reported to the architect if visible |
| Another branch edits `README.md` or `RELEASE.md` | Medium | Low | Added paragraphs only; `develop` merged in before each phase and before the PR |
| A later Caddy version changes `respond` or the placeholder | Low | Medium | The image script; the README says to run it after a Caddy upgrade |

## Documentation Updates

- With each phase: `apps/frontend/README.md`, `RELEASE.md`; with phase 2 also `railway.toml` and, if agreed, `docs/self-hosting.md`.
- At review: `codev/resources/arch.md`, whose app-check section says "native only", and `lessons-learned.md`.
- The cutover runbook is not changed; its order is its owner's.
