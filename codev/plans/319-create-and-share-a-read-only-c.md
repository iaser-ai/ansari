# PIR Plan: Create and share a read-only conversation link

## Understanding

The new app can open a shared conversation (`apps/frontend/app/share/[id].tsx`, #307) but cannot
create one. Its Share buttons only pass on the answer's text
(`components/AnswerMessage.tsx:107`, `components/MessageActionSheet.tsx:87`). The server can
already take the snapshot, but `POST /api/v2/threads/[id]/share` answers with a relative path
(`share_url: /share/<id>`), which is useless once pasted. Only the legacy apps create links today.

The three baked decisions hold unchanged: frozen snapshot, `/chat/<id>` stays private, and the
existing `/share/[id]` page is reused.

## Answers to the open questions

These need your yes or no at `plan-approval`.

| # | Question | Proposal |
|---|---|---|
| 1 | Share button | **Agree: a menu.** Two choices: share this answer's text (as today) or share a link to the conversation. I suggest the labels "Share this answer" and "Share conversation link" over "Share to App" and "Share Link", because both choices can end in the share sheet. What differs is *what* is shared. |
| 2 | Who builds the full link | **Agree: the backend**, from `FRONTEND_URL` on `apps/api`. The name is the one `apps/auth` uses for reset links, and it is already in `turbo.json`. **Required in production**, like the `AUTH_*` variables: a server without it refuses to boot, rather than failing on the first share. |
| 3 | Two create routes | **Agree: keep `POST /api/v2/threads/[id]/share`, delete `POST /api/v2/share/[id]`.** Nothing in this repo calls the second one, legacy apps included. Its public `GET` stays. I cannot see callers outside the repo. |
| 4 | Revoking | **Agree: no revoke.** One existing fact: `shares.thread_id` cascades, so deleting the conversation already kills its links. |
| 5 | Search engines (new) | `robots.txt` hides `/chat/` but not `/share/`, so a link posted publicly could be indexed. I propose `X-Robots-Tag: noindex` on `/share/*` in the `Caddyfile`. Unlike a `robots.txt` block, it does not stop chat apps fetching a preview. |

## Proposed Change

### What the user sees

1. Share on an answer opens a sheet with the two choices. On a phone, Share in the hold menu opens
   the same sheet, for questions as well as answers.
2. "Share this answer" behaves as Share does today (for a held question, "Share this question").
3. "Share conversation link" creates the link and shows it in the same sheet, with **Copy link** and
   **Share link…**, and one line of explanation: anyone with the link can read the whole
   conversation up to now, and later messages are not included.
4. A failure shows in the sheet with "Try again".

**Why a second tap.** Browsers allow the share panel and clipboard only shortly after a tap, and
that permission can be lost while the link is being created. Copy and Share therefore each run
directly from their own tap, with the link already in hand. It also lets the user read what becomes
public before sending it.

### Details

- **Link creation:** the route resolves the base URL *before* taking the snapshot, so a missing
  setting leaves no orphan row. The snapshot stays a single insert. There is no migration.
- **While an answer is being written**, the link choice is disabled with a short reason, using the
  existing `useAnswerStreaming()`. Otherwise the snapshot could end on an unanswered question.
- **Repeat use:** a double tap creates one link. Reopening the sheet creates a new snapshot, because
  the conversation may have grown.
- **On the shared page itself** Share stays text-only with no menu: the viewer does not own the
  thread. `AnswerMessage` shows the menu only when the chat screen passes it a `threadId`.
- **Share link…** sends `{ url }` on iOS and web and `{ message: url }` on Android, where React
  Native ignores `url`. It is hidden in browsers without `navigator.share`; Copy link remains.
- **Bug fixed on the way:** closing the browser's share panel rejects with `AbortError`, which
  today shows "Sharing is unavailable". One helper will treat it as a cancel.
- **Native sheets:** the next sheet or OS panel opens from the closing sheet's `onExited`, not a
  timer, so iOS is never asked to present over a modal that is still leaving.
- **Old server, new app:** the client accepts only an absolute `http(s)` URL. A relative path is
  shown as a failure, never copied.

## Files to Change

**apps/api**
- `lib/config.ts` — `FRONTEND_URL` (URL, optional outside production, required in it); a
  `config.webOrigin` getter that throws naming the variable when unset
- `src/app/api/v2/threads/[id]/share/route.ts` — absolute `share_url`
- `src/app/api/v2/share/[id]/route.ts` — remove `POST` and its imports
- `lib/report/places.ts:38` — remove `sharePost`
- `.env.example`, `README.md` — document the variable and the one create route
- `scripts/probes/environment-boot-probe.ts` — add the variable to its production env
- `tests/thread-share.test.ts` — new
- `tests/config.test.ts`, `tests/boot-check.test.ts`, `tests/cutover-docs.test.ts`
- `tests/failure-answers/answers.ts`, `share.pins.test.ts`, `inventory.pins.test.ts` (33 → 32 handlers)
- `tests/auth/layer.test.ts` — drop the `PUBLIC` entry, since the share file no longer has a guarded handler

**apps/frontend**
- `lib/shareSheet.ts` — new store, same pattern as `lib/authSheet.ts`
- `components/ShareSheet.tsx` — new sheet; mounted in `app/_layout.tsx`
- `lib/share-content.ts` — new helper around `Share.share` (shared, dismissed or failed)
- `lib/api/create-share.ts`, `lib/api/wire-schemas.ts` — new authenticated call and its schema.
  Kept out of `lib/api/share.ts`, which must never send a credential
- `components/AnswerMessage.tsx`, `components/MessageActionSheet.tsx`, `lib/messageActions.ts`,
  `app/chat/[id].tsx` — pass `threadId` and open the sheet
- `locales/en/*.json`, then `scripts/i18n-sync.mjs` for the other seven languages (added as drafts,
  as the script does; only English is offered today)
- `Caddyfile` — `noindex` on `/share/*`, if you agree to row 5
- Tests: `components/ShareSheet.test.tsx`, `components/MessageActionSheet.test.tsx`,
  `lib/share-content.test.ts`, `lib/api/create-share.test.ts` (new);
  `components/AnswerMessage.test.tsx`, `tests/web-image.test.ts` (extended)

**Docs**
- `turbo.json` — comment only: `FRONTEND_URL` is now read by both services
- `docs/self-hosting.md`
- `docs/cutover/deploy-guide.md`, `better-auth-cutover.md`, `rollback.md` — they say the new code
  ignores `FRONTEND_URL` on `backend` and that the contract PR removes it. Both become false

No new dependency or native module, so no native rebuild is needed for this change alone.

## Risks & Alternatives Considered

- **Risk: `FRONTEND_URL` missing at deploy.** The new `apps/api` would not boot. It must be set on
  staging and production *before* the deploy. The cutover guide says production `backend` still has
  it; I cannot verify either environment from the repo, so someone must check the dashboard.
- **Risk: wrong deploy order.** `apps/api` goes first. Against the old API, the new app's link
  choice shows a failure.
- **Risk: existing clients.** Legacy web and the released mobile app read only `id` from this
  response (`SharePopup.tsx:51` in both) and build the URL themselves, so they are unaffected.
- **Risk: sharing more than intended.** The button sits under one answer but the link covers the
  whole conversation. The label and the explanation both say so.
- **Not included: opening links inside the installed app.** A tapped link opens the browser.
  Universal links and app links need domain files and a native build, and #305 records a check to do first.
- **Alternative: the app builds the URL.** Rejected: a phone has no address bar, so every build
  would need its own web-domain setting.
- **Alternative: one tap that creates and shares.** Rejected for the browser permission reason above.
- **Alternative: a Share button in the thread's header.** It fits a whole-conversation link, but
  the phone layout deliberately has only the menu disc there. It could follow later.

## Test Plan

### Automated

| Behaviour | Test |
|---|---|
| `share_url` is `${FRONTEND_URL}/share/<id>`, no double slash; `GET` on that id returns the thread | `apps/api/tests/thread-share.test.ts` (pglite) |
| A later message does not appear in an existing link | same file |
| Someone else's thread gives 404; no bearer gives 401; neither inserts a row | same file |
| `FRONTEND_URL` unset: 500 and no row inserted | same file |
| Production requires `FRONTEND_URL`; development does not | `config.test.ts`, `boot-check.test.ts` |
| The duplicate `POST` is gone and the public `GET` remains | `inventory.pins.test.ts`, `api.test.ts` |
| Menu with a `threadId`, plain text share without one | `AnswerMessage.test.tsx` |
| Hold menu's Share opens the share sheet after it has left | `MessageActionSheet.test.tsx` |
| Create, copy, share, retry, double tap, disabled while answering | `ShareSheet.test.tsx` |
| iOS, Android and web payloads; cancelling raises no error | `share-content.test.ts` |
| A relative or non-http `share_url` is refused | `create-share.test.ts` |
| Catalogues complete and in sync | existing `i18n-catalogue.test.ts` |

### Manual, at `dev-approval`

The app talks to staging by default, and staging will still run the old API, so this needs local
`apps/api` and `apps/auth` on a local Postgres. I will set that up with a seeded conversation and
give you the commands.

- **Web, desktop:** Share → conversation link → Copy link. Open it in a private window: the
  conversation shows, with no sign-in. Add a message, reload the link: it has not changed.
- **Mobile Safari:** the same, plus Share link…, which must open the share panel. Cancel it: no error.
- **iOS and Android:** from the button and from the hold menu, copy and share to another app. The
  pasted text must be a full URL.
- **Offline:** creating a link fails in the sheet, and Try again works once back online.
- **Arabic layout (preview build):** the sheet mirrors, and the URL stays left to right.

I will run web and the iOS Simulator myself, and Android if an emulator is available here. A real
phone is still worth your check for the share panel. I will report which of these I actually ran.
