# air-549: the update notice follows the page it is on

- The notice asks `phoneTopOf(path)` what the page has at its top: the back bar (About, Terms, Privacy and the account
  pages), nothing (a shared conversation), or the floating button (everywhere else), and stands just under it.
- Public pages keep the notice: it is about the installed app, not about who is reading. The reason is written in
  `UpdateNotice.tsx` and beside `isPublicPath`. `app/_layout.tsx` is not touched, on the architect's instruction, because
  other work is near it. So its own list of reading pages stays separate from `phoneTopOf`.
- Checked on release builds on the `production` channel against a small stand-in server. Arabic is still a draft, which a
  production build does not offer, so `locales/offered.json` was changed for those builds only and never committed.
- Found on the iPhone at the largest text size: the title in the back bar had no size cap, outgrew the bar and pushed the
  back button under the notice. Capped at 1.4x.
- PR #565. The owner approved the `pr` gate (2026-12-25, 21:30 UTC). `develop` with #559 (the About page's addresses) was merged
  in first: no conflict in `app/about.tsx`, and the frontend tests and type check pass with both changes. Merged last, from
  porch's merge task.
