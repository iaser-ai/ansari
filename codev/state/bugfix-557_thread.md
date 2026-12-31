# bugfix-557: the About page's feedback and docs addresses

## 2026-12-25: investigate and fix
- The owner's addresses are on the issue: `feedback@askansari.ai` and `https://docs.askansari.ai/`.
- Cause: About kept its own `FEEDBACK_EMAIL`, though `constants/legal.ts` already exported the current one (used by the
  Terms, Privacy and the agreement step), and the docs address was typed into all eight `about.json` files.
- Fix: About imports the one `FEEDBACK_EMAIL`. The docs host is written once in `app/about.tsx` and reaches the text as
  `{{docs}}`; no translation's wording changed, and the catalogue test already fails if a language drops a placeholder.
  Review lists regenerated with `scripts/i18n-sync.mjs`.
- `tests/about-addresses.test.tsx` renders the page in all eight languages, clicks each address, and refuses an address
  typed into an `about.json`. Before the fix: 16 of 17 failed (the 17th tests the scan itself).
- Search of `apps/frontend` for the old domain: nothing else a reader is shown. What remains is the guest account
  identifier, a production API host in the web build guard, test data, and a Tamil review note quoting the legacy apps.
- Both docs addresses answer 200. Not checked: that mail to the feedback address is delivered.
- Web export in Chrome, all eight languages: no old address shown, the mail link asks for `mailto:feedback@askansari.ai`,
  the docs link opens the documentation in a new tab. One docs load (French) failed in the browser; the site then
  answered 12 of 12 requests. iOS and Android not run: the page and its link helpers are shared code.

## 2026-12-25: blocked on porch's `tests` check
- Three runs, three failures, each one test in apps/api, which this branch does not touch:
  `tests/history-limit-thread-get.test.ts` ("is refused on both routes and leaves no row…") once, and
  `tests/toolcalls-routes.test.ts` ("turn 2 history contains no document text…") twice. Alone: 1 of 5 and 0 of 6 failed.
- Both read a question and its answer back in the wrong order. Messages are ordered by `created_at, id`; the likely cause
  is two rows sharing pglite's millisecond, which leaves the order to a random UUID. Not proven by a forced tie.
- Everything else in the check passed, apps/frontend included (2416 tests). Waiting for the architect.
- Architect's ruling: the two flaky apps/api tests are fixed under issue 558, which merges first; no apps/api edit here.
- The three GitHub links became one, to `https://github.com/iaser-ai/ansari`, on the project's name. "backend" and
  "frontend" stay as plain words, so no sentence changes in any language. One commit of its own, to drop if the owner
  meant otherwise.
- Fourth run of porch's checks passed, so the PR opens with the flaky tests named. Issue 558 still goes first.
- The GitHub link seen in the web export in Chrome, English and Arabic: one link in the sentence, opening the repository.
- PR #559. The owner confirmed the GitHub link, so that commit stays. Reviews: gemini, codex and claude all APPROVE.
- Left for a later translation round: "along with the rest of the Ansari Project" now names the repository that also
  holds the backend and the frontend. Rewording it would send seven translations back to review.
- The test's address scan knows only the two Ansari domains, emails and full URLs; another bare host would pass it.
- Before the merge: issue 558's fix lands, then develop comes into this branch.

## 2026-12-25: approved
- The owner approved the pr gate (relayed by the architect, 21:21 UTC). Merging now on the architect's word, ahead of
  issue 558: develop has not moved, and CI is green with the flaky tests as they are.
- Last entry: the merge follows, on the head porch names, once `codev check pr 559` is CLEAR and its 7 checks pass.
