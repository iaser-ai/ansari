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
- The owner ruled on 2026-12-25: only the API's switch reaches the web. The web server's page and its variable are dropped.

## Implement (2026-12-26)

- The web asks app-check with its own timing (`web-schedule.ts`) and shows the phones' screen. No API change.
- Surprise: when maintenance is answered before the first page is drawn, the router mounts the root layout anew, so the shared
  address to go back to is kept outside the component.
- Each new rule was removed once: 15 of 16 changes made a test fail. The one that did not is a second safeguard: the shared
  address is set anew at each takeover, and it is already dropped after use, which is tested.
- Real browser (Chrome, production export, the real route run locally with a dummy environment), all as specified: load, open
  tab, 5 minutes under the screen (4 asks), 10 minutes without it (2 asks), API stopped with the screen up and with it down, a
  real 429 at load and under the screen, a shared conversation, a conversation address with a question (nothing sent), and a
  tab hidden while maintenance went on and off. A first run had three failures made by the script, whose jumps of the browser
  clock fired the check's own 5-second limit; it was corrected and run again.
- Known limit: while the screen is up the address bar shows `/`. A reload at that moment loses a shared link; waiting or
  "Try again" does not.

## Review (2026-12-26)

- Read the whole diff again against the spec: nothing to change in the code. `develop` had not moved.
- `arch.md` said the check was native only; it now covers the web. Three lessons added, tagged `[From 419]`.
- `docs/cutover/` says in a few places that this app has no maintenance switch, and `RELEASE.md` does not say that it follows
  the API's. Both belong to someone else, so the change is proposed through the architect.
- The architect asked why a reload under the screen loses the address. expo-router resets itself to home when the app's
  screens unmount and writes `/`. The gate now writes the conversation's path back; the router does not notice. The reader's own
  conversations keep theirs too, without the question an address may carry, so nothing is sent twice. Spec A6 is amended.
- Seen in Chrome: blocked at load, reloaded under the screen, cleared, for a shared conversation, a conversation with a
  question in its address, and a page that goes home.
- The documents' owner agreed to the edits: `RELEASE.md`, and four places in `docs/cutover/` that said this app has no
  switch. The runbook now carries a marked open point about the order of its steps, which is not ours to change.
- PR #569. Three reviews and the architect's own. Fixed: the minute after a refusal runs from the refusal; Home was painted for
  about 40 ms before a conversation came back (seen frame by frame), now a blank moment. Back after the return leads
  home, in Chrome and Safari. I first "fixed" that from reading the code; the browser's own history list showed there was nothing to
  fix, and the change was taken out.
- The release documents have their owner's wording: staging runs the runbook's step 15 before step 14.
- Second round of reviews: all three approve. Next is the `pr` gate.
- At the gate, a person asked for the hook that decides when to ask to be split by platform file, as the app does elsewhere:
  `useAppCheck.ts` for the phones, `useAppCheck.web.ts` for the web. Behaviour is the same.

## Verify, before the merge (2026-12-26)

- The owner approved the PR. The app's code at the head is that of `4e8a188d`.
- Ran a fresh production web build of the head in Chrome against the real app-check route, run locally with a dummy
  environment: a shared conversation, a conversation with a question in its address, and the About page. Each was blocked at
  load, reloaded under the screen, and cleared. The conversations kept their address, the question was dropped and never sent,
  and About came back at home. An open tab was taken over too, with its address kept.
- The first run had two failures. The script moved the browser's clock while a request was in flight, which fired the check's own
  5-second limit. With each request's outcome logged, the failing case showed an aborted request; waiting for each request, all pass.
- Ran the same build in Chrome and Safari against a stand-in for the API: Back after the screen clears leads home, and a page
  reloaded under the screen comes back. All pass.
- Not run on a phone or on staging. After the merge, turning the switch on and off once on staging is worthwhile.
- Last entry before the merge.
