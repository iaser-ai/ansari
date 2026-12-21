# air-526: sign-in sheet order, and the Apple button's look

## 2026-12-22: implement
- Order: Apple then Google in the iOS app only (`Platform.OS === 'ios'`, so Safari on an iPhone counts as web);
  Google then Apple on the web; Android has Google alone. `AuthSheet.tsx` builds each button once and places the
  two by platform, so keyboard and screen-reader order follow by construction (DOM/tree order, no `order` style).
- Google's busy spinner on the web used to come last, so under the new order it would have landed below Apple's
  button. It now stays directly under Google's. The shared provider note stays last.
- Owner ruling app-1 (issue comment): by day the Apple button is white with a black outline, mark and label.
  Night is unchanged. No wording, catalogue, `lib/auth/providers` or `offeredProviders` change.
- arch.md, the runbook and self-hosting.md state neither the old order nor the old look; nothing to fix there.
- Each new assertion was mutation-checked (order forced both ways, white rim by day, the old black button): all caught.

### The local `tests` check is scoped to the frontend (architect's instruction)
- Root `npm test` fails here in ansari-api (`Environment validation failed`): the shell has no CI dummy env, and this
  session may not read `.env*` files. The architect ruled: an uncommitted `.codev/config.local.json` in this worktree runs
  `pnpm --filter ansari-frontend test`; CI on the PR is the evidence for apps/api and apps/auth.
- Hidden from git status by an uncommitted `.codev/.gitignore` holding `*` (it ignores itself too).
- Proof that it is loud, one assertion in AuthSheet.native.test.tsx broken on purpose:
  `Test Files  1 failed | 121 passed (122)`, `Tests  1 failed | 1539 passed (1540)`, `RESULT: CHECKS FAILED`.
- Restored: porch prints `Check "tests" overridden: pnpm --filter ansari-frontend test` and `RESULT: ALL CHECKS PASSED`.
  Porch prints no count on a pass; the same command run directly gives `Test Files  122 passed (122)`,
  `Tests  1540 passed (1540)`.

### Web check (headless Chrome, https://localhost, exported build, dummy ids, Google's real script)
- 390 light and dark, 1280 light and dark, Arabic at 390 light and 1280 dark. Google above Apple in all; Tab goes
  Google, Apple, email, password. Apple by day: white fill, black rim and ink. At night: all white, black ink.
- Seen, not changed (architect has it, for the auth lane): in Arabic, Google's own button keeps its English label and
  sets its G against it. At 390 light the G touches the "e"; at 1280 dark the G's white disc covers part of the "e".
  Seen with a dummy client id, so it needs a look on staging with the real one.

### iOS check (Release build of this branch, iPhone 17 Simulator, iOS 27.2, dummy ids)
- Light and dark: Apple above Google. Apple by day white with a black rim, at night white. Google unchanged.
- VoiceOver itself was not run; the native test pins the tree order, which it reads.

## 2026-12-22: PR
- Screenshots are on the never-merged branch `review/526-sign-in-sheet` and in a PR comment, none on this branch.
- No CMAP: small, fully specified UI change.
- Architect's review of #527, three additions: by day Apple's fill differs from the Log in button's (web and iOS);
  Google's web button is told `dark`; arch.md says the order is decided in `AuthSheet.tsx`. Mutations (white
  `primary`, `dark` always false) are caught. The arch.md clause is the diff's one step outside apps/frontend; it was asked for.
- CI green on eecfe751, all 7 jobs (api and auth included). The human approved the pr gate (relayed by the architect,
  2026-12-21 22:23 UTC). Last entry: the merge follows, on the head porch names, once `codev check pr 527` is CLEAR.
- Left for others: Google's own button in Arabic (auth lane, staging with the real client id). VoiceOver not run on a device.
- For a later issue: in `next dev`, a missing apps/api variable logs only `Error: middleware`, never its name, because
  the reporting wrapper scrubs the message (production's boot check does name it).
