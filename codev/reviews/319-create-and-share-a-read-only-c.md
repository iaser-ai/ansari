# PIR Review: Create and share a read-only conversation link

Fixes #319

> **Do NOT merge before `FRONTEND_URL` is set on the main (staging) API.** This change makes it required in production mode, so without it the new API does not start. The value must also be an `http(s)` address with no path, query or sign-in details: an older value was never checked, and one that breaks the rule also stops the API from starting. This holds even once the PR is approved, and again for production before the promotion.

## Summary

Share on an answer now opens a small sheet with two choices: **Share this answer** (the words and their sources, as before) and **Share conversation link**, which creates a read-only link to the conversation as it stands and offers to copy it or hand it to the system's share panel. It works on the web, iOS and Android, from the Share button and from the hold menu, for questions as well as answers. The link opens the existing `/share/[id]` page, with no sign-in; later messages do not appear in it.

- The API now answers with a full link built from `FRONTEND_URL`. No route is removed. The legacy web app and the released mobile app read only `id` from this response, so they are not affected.
- A slow create shows that it is working; a failed one says so and offers Try again. A link that is not a full address is treated as a failure, never copied or shared.
- There is no way to withdraw a link yet. The sheet says that anyone with the link can read the conversation.
- `/share/*` is served with `noindex`, by the new web app and by the legacy one (`legacy/frontend-web`), which serves production's links until the web switch (#305).
- **Also fixed:** on iOS, Share in the hold menu never opened the system panel, because it was asked for while the menu's modal was still being removed. And closing the browser's share panel no longer shows "Sharing is unavailable".

## Files Changed

- `apps/api/.env.example` (+4 / -0)
- `apps/api/eslint.config.mjs` (+4 / -0)
- `apps/api/lib/config.ts` (+37 / -1)
- `apps/api/scripts/probes/environment-boot-probe.ts` (+1 / -0)
- `apps/api/src/app/api/v2/threads/[id]/share/route.ts` (+6 / -4)
- `apps/api/tests/boot-check.test.ts` (+11 / -0)
- `apps/api/tests/config.test.ts` (+41 / -0)
- `apps/api/tests/cutover-docs.test.ts` (+8 / -5)
- `apps/api/tests/eslint-env-guard.test.ts` (+1 / -0)
- `apps/api/tests/thread-share.test.ts` (+130 / -0)
- `apps/frontend/Caddyfile` (+5 / -0)
- `apps/frontend/app/chat/[id].tsx` (+7 / -2)
- `apps/frontend/components/AnswerMessage.test.tsx` (+32 / -6)
- `apps/frontend/components/AnswerMessage.tsx` (+15 / -4)
- `apps/frontend/components/MessageActionSheet.tsx` (+34 / -13)
- `apps/frontend/components/ShareSheet.test.tsx` (+442 / -0)
- `apps/frontend/components/ShareSheet.tsx` (+356 / -0)
- `apps/frontend/components/Sheet.dismiss.test.tsx` (+88 / -0)
- `apps/frontend/components/Sheet.tsx` (+11 / -1)
- `apps/frontend/lib/api/create-share.test.ts` (+45 / -0)
- `apps/frontend/lib/api/create-share.ts` (+31 / -0)
- `apps/frontend/lib/api/wire-schemas.ts` (+9 / -0)
- `apps/frontend/lib/i18n/busy.ts` (+4 / -3)
- `apps/frontend/lib/messageActions.ts` (+2 / -0)
- `apps/frontend/lib/share-content.test.ts` (+67 / -0)
- `apps/frontend/lib/share-content.ts` (+34 / -0)
- `apps/frontend/lib/shareSheet.ts` (+115 / -0)
- `apps/frontend/tests/web-image.test.ts` (+9 / -0)
- `docs/cutover/better-auth-cutover.md` (+2 / -2)
- `docs/cutover/deploy-guide.md` (+5 / -3)
- `docs/cutover/rollback.md` (+1 / -0)
- `docs/self-hosting.md` (+6 / -0)
- `legacy/frontend-web/Caddyfile` (+4 / -0)
- `turbo.json` (+3 / -2)
- `apps/frontend/locales/*`: 14 new strings in eight languages, the seven translations marked `draft`; review sheets regenerated with `scripts/i18n-review.mjs`
- `codev/`: plan, review, thread, architecture and lessons notes

## Commits

- `35694b25` [PIR #319] Review points: no dead share choice, sheet closes with its conversation, share test on the real migrations
- `dc80bbc0` [PIR #319] Review + retrospective
- `13ef82b3` [PIR #319] Thread: Android run
- `6708b2e4` [PIR #319] Thread: checks and remaining steps
- `fd2b388f` [PIR #319] Fix: on iOS, share only once the sheet's modal is gone (the hold menu's Share too)
- `3770bcd5` [PIR #319] App: share a link to the conversation, or an answer's words, from one sheet
- `3c2181d5` [PIR #319] API: share_url is a full link built from FRONTEND_URL
- `8c5262f8` [PIR #319] Thread: Android toolchain available
- `78d96fb7` [PIR #319] Thread: sheet must survive being closed by the terms card
- `78795f0e` [PIR #319] Plan revised: main architect's additions to the API section
- `150a5bcb` [PIR #319] Plan revised
- `1523a449` [PIR #319] Plan draft

## Test Results

- Build: ✓ pass. Tests: ✓ pass (the full `porch check`; the later approval run was served from cache).
- New tests cover the API's link and settings, the share store and sheet, the exit order on iOS, the request, the share outcomes and the `noindex` header. Five deliberate faults in the closing guards were each caught.
- Run for real, with creation slowed to 10 seconds:
  - **Web, Chrome:** 17 checks pass, among them a dropped response and a relative link (failure shown, Try again works), copying, cancelling the panel, opening signed out, and a later message staying out of an old link. All seven draft languages at 320 px: nothing cut off, Arabic and Urdu mirror, the address stays left to right.
  - **Mobile Safari** (iOS Simulator): create, share panel, cancel, copy.
  - **iOS app** (Simulator): copy, both panels, both hold menus.
  - **Android app** (emulator, debug build of this branch): the same, plus failure and Try again, and Back while a link is being created.
- The owner tried it and approved `dev-approval`.

### Not tested

- Desktop Safari.
- A physical phone, iOS or Android.
- A full iOS build of this branch: the Simulator ran an existing build's native shell with this branch's JavaScript. No native dependency changed.
- Opening a link in Chrome on the Android emulator.
- The `noindex` header on a running Caddy: check it on staging after the merge. The legacy web app's is checked on the running site after its next deploy; nothing here tests it.
- The seven translations are drafts that no speaker has reviewed.

## Architecture Updates

- **Cold:** `arch.md`, "Frontend chat display": a paragraph on sharing a conversation (where the link comes from, the store and sheet, the two exits of `Sheet`).
- **Hot:** nothing. No fact here changes decisions outside this feature.

## Lessons Learned Updates

- **Cold:** `lessons-learned.md`, a new section for #319:
  - On iOS, wait for the modal's own dismissal before raising a system panel. Applies when a sheet leads to a system panel or another modal; not when the next thing is drawn inside the app. *Went wrong.*
  - A stand-in must keep the timing the code guards against. Applies when mocking anything with an exit; not when the code never runs during it. *Went wrong.*
  - Slow the request down to test a tap. Applies when a clipboard or share call follows a network call; not when the value is in hand. *Went right.*
  - Two Next.js processes cannot share one `.next`. Applies when a person is trying a worktree while checks run in it; not for different apps. *Went wrong.*
- **Hot:** only the map line in `lessons-critical.md` that leads to that section.

## Things to Look At During PR Review

- **`FRONTEND_URL` in `apps/api/lib/config.ts`.** Required in production mode, and refused if it has a path. Every production-mode deployment needs it before it takes this version; the deploy, cutover, rollback and self-hosting docs say so.
- **`PRODUCTION_REQUIRED_VARS`** (same file) is now the one list of settings production needs; the deploy docs test reads it, and a lint rule stops `FRONTEND_URL` being read around `config`. The sign-in service still accepts looser values for the same name; that is a separate change.
- **`components/Sheet.tsx`, `onDismissed`.** All sheets go through this file. The new prop is optional and only the hold menu and the share sheet use it.
- **`lib/shareSheet.ts`.** Closing the sheet at any moment must leave nothing to run later, and `isShareOpen` guards what comes back after an await.
- **Closing the sheet while a link is being created** drops the link on the reader's side only. The server may still have saved the snapshot, under an address nobody was given. With no way to withdraw a link yet, it stays until the conversation is deleted.
- **The three reviews** (Gemini, Codex, Claude) all approved. Their small points are fixed here: a browser with no share panel is no longer offered "Share this answer", which could only fail there; the sheet closes if the screen moves to another conversation; the API's share test builds its tables from the real migrations, and no longer depends on two messages getting different clock readings (it could fail at random); and a wrong count in the deploy guide. Left for the terms card (#484): on a shared page, the hold menu's own Share is not cancelled by `closeShareSheet()`.
- **A share asked for on a screen that has gone** (from the integration review): the hold menu lives above the chat screen, so its Share could be tapped after that screen had gone, and the sheet then opened on the next conversation. The store now ignores a request for a conversation that is not on screen, and each sheet shows only its own.
- **PR #537** also changes `Sheet.tsx`. Whichever merges second keeps both sets of props.

## How to Test Locally

- **View diff**: VSCode sidebar → right-click builder pir-319 → **View Diff**
- **Run dev**: VSCode sidebar → **Run Dev**, or `afx dev pir-319`, with `FRONTEND_URL` in `apps/api/.env` set to the web app's address
- **What to verify**:
  - Share → Share conversation link → Copy link, opened in a private window, shows the conversation with no sign-in.
  - A message sent afterwards does not appear at that link.
  - Share link… opens the system panel, and closing it shows no error.
  - With the API stopped, creating a link fails visibly; Try again works once it is back.
  - The same from the hold menu on a phone.
