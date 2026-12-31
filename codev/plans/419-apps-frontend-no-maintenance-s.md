# Plan: A maintenance switch for the web app

**Specification**: [codev/specs/419-apps-frontend-no-maintenance-s.md](../specs/419-apps-frontend-no-maintenance-s.md)

## Executive Summary

Let the web through the phones' existing check, with its own timing, and put a shared conversation's address back afterwards.

**Phase 2, the web server's own page, was dropped by the owner's ruling of 2026-12-25:** only the API's switch reaches the web.
It could come later, for an API or database that is already down; it shares no code with phase 1. Its entry stays in the list
below because porch keeps it, marked as skipped.

Tried in throwaway form before planning: expo-router can return to `/share/<id>` with `router.replace` after the screen clears.
The address must be read before the app unmounts; by the time the screen is up the router has gone home.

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

`app/_layout.tsx`, `BlockingScreen.tsx`, the locales, `apps/api`, RELEASE.md and the web server's files do not change.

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
| A6 (amended after the build: `/chat/<id>` keeps its address too, without the question; see the spec) | `takeover-navigation.test.tsx`, real expo-router: `/share/<id>` returns to its address, drawn or not yet drawn, the root layout not mounted once more than today; `/chat/<id>?q=…` comes back as `/chat/<id>` and its question is not sent again; a second takeover, on home, does not bring the shared page back; `/share/a/b` goes home |
| A6b | `AppCheckGate.test.tsx`: a token handed over and not yet taken is gone after a takeover |
| A7 | The existing phone tests pass unedited, except the one that says the web never asks, which this replaces. `takeover-navigation.test.tsx` runs as the web, so it now asks once when mounted: its mocked answer is reset before each test and no timer is left behind |

Each new rule is removed once to see its test fail. Build, type check, lint and tests pass.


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

Dropped by the owner's ruling of 2026-12-25. Not built.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The home screen shows for a moment before a shared conversation comes back | Medium | Low | Looked for in the browser; reported to the architect if visible |
| Another branch edits `README.md` | Medium | Low | One section only; `develop` merged in before the PR |

## Documentation Updates

- With the phase: `apps/frontend/README.md`. A line for RELEASE.md is proposed to the architect.
- At review: `codev/resources/arch.md`, whose app-check section says "native only", and `lessons-learned.md`.
- The cutover runbook is not changed; its order is its owner's.
