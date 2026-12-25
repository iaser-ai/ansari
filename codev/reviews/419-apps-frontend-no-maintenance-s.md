# Review: A maintenance switch for the web app

## Summary

The web app now asks the API whether it is under maintenance, as the phones do since #530, and shows the same screen in place
of the app. One switch, the API's `MAINTENANCE_MODE`, covers web and phones. It was built in one phase; a second one, a page
served by the web server itself, was dropped by the owner before any code was written.

## Spec Compliance

All delivered in phase 1.

- [x] A1: the request names the web, with empty version fields, no bearer, no cookies and the 5-second limit
- [x] A2: asks at page load and every 5 minutes while visible, every 60 to 90 seconds under the screen, never while hidden
- [x] A2b: no automatic ask within 60 seconds of the last ask; "Try again" always asks
- [x] A3: `true` puts the maintenance screen in place of the app, `false` removes it
- [x] A4: the update fields have no effect on the web
- [x] A5, A5b: a failed check, a 429 included, changes nothing and is not repeated within a minute
- [x] A6: a shared conversation comes back at its own address; every other page comes back at home
- [x] A6b: a password reset token still in memory is dropped at a takeover, on every platform
- [x] A7: the phones ask, send and show what they did before, apart from A6b
- [x] C1: `apps/frontend/README.md`
- [x] C2: seen in Chrome, with a production export against the real route run locally

Criteria B1 to B8 and C3 belonged to the web server's page and were dropped with it.

## Deviations from Plan

- **Phase 1:** the shared conversation's address is kept in a module variable, not in the gate's state. When maintenance is
  answered before the first page is drawn, the router mounts the root layout anew and state would be lost.
- **Phase 1:** a last ask that lies in the future, after the device's clock was set back, does not hold asks up.
- **Phase 2:** not built, by the owner's ruling of 2026-12-25.

**Known limits**

- While the screen is up the address bar shows `/`. A reload at that moment loses a shared conversation's link; waiting or
  "Try again" does not.
- A page opened while the API is down shows the app, with failing requests. Maintenance has to be turned on before the API or
  its database goes down.
- The app shows for a moment at page load before the screen.

## Consultation Feedback

No review ran per implementation phase, which is the protocol's default. Every answer is in the rebuttals beside the project's
`status.yaml`. Points about the dropped web server page are N/A now and are summed up in one line each.

### Specify Phase (Round 1)

#### Gemini (REQUEST_CHANGES)
- **Concern**: a tab loaded in the background: "asks at page load" contradicts "a hidden tab does not ask" → **Addressed**: it waits until it is shown
- **Concern**: say that the timer under the screen replaces the other one → **Addressed** (A2)
- **Concern**: a reset token held at a takeover → **Addressed** (A6b)
- **Concern**: the router goes home by itself, so the address has to be put back → **Addressed** (A6)
- **Concern**: name `apps/frontend/README.md` → **Addressed** (C1)
- **Concern**: the static page's reload rule and headers → **N/A**: page dropped

#### Codex (REQUEST_CHANGES)
- **Concern**: the web gate gets in the way of the cutover runbook's smoke test → **Rebutted** in part: the runbook's order is its owner's, who was told
- **Concern**: the static page would resend reset tokens, and other points about it → **N/A**: page dropped

#### Claude (APPROVE)
- **Concern**: `check.ts` is a second barrier on the web, besides the hook → **Addressed**
- **Concern**: whether the two timers run together → **Addressed**: one at a time
- **Concern**: a fallback for A6 if the router does not allow it → **Addressed**; it was not needed
- **Concern**: the web server's matchers and the three variables → **N/A**: page dropped

### Plan Phase (Round 1)

#### Gemini (REQUEST_CHANGES)
- **Concern**: the phones' 30-second timer would run on the web → **Addressed**: both phone effects return early there, tested
- **Concern**: an ask held back must set the timer again → **Addressed**, tested for both ways it can happen
- **Concern**: the takeover test runs as the web, so it now asks → **Addressed**
- **Concern**: how the web server reads its variable → **N/A**: page dropped

#### Codex (REQUEST_CHANGES)
- **Concern**: the 30-second timer, as above → **Addressed**
- **Concern**: nested share paths must not qualify → **Addressed**: `/share/` and one segment only, tested
- **Concern**: the request count could be cut → **Rebutted**: a short check of the rates agreed with the API's owner
- **Concern**: comparing the web server's answers, and its page's tests → **N/A**: page dropped

#### Claude (COMMENT)
- **Concern**: `verdictOf` needs no change → **Addressed**: left as it was
- **Concern**: the remembered address needs a lifetime → **Addressed**: dropped once used, with a test of two takeovers
- **Concern**: the takeover test runs as the web → **Addressed**
- **Concern**: documentation split and the web server's details → **N/A**: page dropped

## Lessons Learned

### What Went Well

- The API route, the screen, its texts and the failure rule all existed, so no API change was needed.
- Trying the router in throwaway form before planning settled the one criterion that might not have been possible.
- The plan's review found the unguarded 30-second timer before any code was written.

### Challenges Encountered

- **The root layout can mount anew during a takeover.** A test against the real expo-router showed it; the address moved out
  of the component.
- **The first browser run had three failures made by the script.** It jumped the browser's clock, which fired the check's own
  5-second limit. The script was corrected and the run repeated.

### What Would Be Done Differently

- Ask the owner whether both switches were wanted before specifying the second in detail. Much of the spec's review was about
  a page that was then dropped.

### Methodology Improvements

- None.

## How It Was Checked

- **Tests that can fail:** 16 rules were removed one at a time, and 15 removals made a test fail. The one that did not is a
  second safeguard: the address is set anew at each takeover, and it is already dropped after use, which is tested.
- **In Chrome:** page load; an open tab; "Try again"; the API stopped with the screen up and with it down; a real 429 at load
  and under the screen; a shared conversation; a conversation address with a question, where nothing was sent; a tab hidden
  while maintenance went on and off; light and dark, phone and desktop width.
- **Cost of one visible tab:** 2 asks in 10 minutes, and 4 in 5 minutes under the screen.
- **Not run on a phone.** The phones' path changes only by the dropped reset token, which tests cover.

## Architecture Updates

- Routed: cold — `arch.md`, "Required update and maintenance": no longer phones only; the web's schedule and why it is sparing;
  the shared address; the dropped reset token; what the answer can do on the web
- Hot: no change. `arch-critical.md`'s map already leads to that section

## Lessons Learned Updates

- Routed: cold — frontend — [From 419] When a platform is let into a feature it was kept out of, look for every place that
  relied on its absence
  - Applies when: removing a platform or feature check; does not apply when: adding a new code path
  - Came from: something that went wrong
- Routed: cold — frontend — [From 419] A rule that holds an ask back must set the timer again
  - Applies when: one-shot timers with a minimum gap; does not apply when: `setInterval`
  - Came from: something that went right
- Routed: cold — verification — [From 419] Jumping a browser's clock also fires the timeouts of requests in flight
  - Applies when: a faked clock with real requests; does not apply when: the request is mocked and resolves at once
  - Came from: something that went wrong
- Hot: only the map line in `lessons-critical.md` that leads to that section

## Flaky Tests

No flaky tests encountered.

## Follow-up Items

- A few lines in `docs/cutover/` say that `apps/frontend` has no maintenance switch, and `RELEASE.md` does not say that the web
  app now follows the API's. Both files have their own owner; the change is proposed to them, not made here.
- A page served by the web server would cover an API or database that is already down. Dropped for now; the spec keeps two
  findings for whoever builds it.
