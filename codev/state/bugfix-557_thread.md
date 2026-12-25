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
