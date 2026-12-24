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
| 2 | Who builds the full link | **Agree: the backend**, from a configured web address. See "apps/api changes". |
| 3 | Two create routes | **Use `POST /api/v2/threads/[id]/share`, which the legacy web and app sources also call (`ChatService.ts:189`). Remove nothing here.** `POST /api/v2/share/[id]` is unused in this repo and can go later. |
| 4 | Revoking | **Agree: no revoke in this change**, and the sheet says plainly that anyone with the link can read the conversation. One existing fact: `shares.thread_id` cascades, so deleting the conversation already kills its links. |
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

- **Slow or failed creation:** the sheet shows progress at once. Copy and Share do not exist until a
  valid link has arrived, so a missing or broken link cannot be passed on.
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
- **Where the sheet lives:** in the chat screen, not `app/_layout.tsx`, which another builder is
  changing (#484). Only the chat screen can raise it, so nothing is lost.

## apps/api changes

Agreed by the main architect on 2026-12-24, with the additions included below. It covers `apps/api`, `turbo.json` and the cutover docs. No code is written
until the plan is approved.

**New setting: `FRONTEND_URL`**, the public web address links are built from. `apps/auth` already
uses this name for reset links, and it is already in `turbo.json`'s `globalEnv`. Rule: the same
value as `auth`'s in the same environment.

| Environment | Value |
|---|---|
| Production | `https://askansari.ai` (the web address named in #305). To confirm against `auth`'s value |
| Staging | the staging web address: copy `auth`'s value. It is not in the repo |
| Local | `http://localhost:8081` (in `.env.example`) |
| Tests, CI | set by the tests that need it; `.env.ci` is unchanged |

The cutover guide says production `backend` still carries this variable for the old code. I cannot
verify that, or staging, from the repo.

**What it accepts:** an `http` or `https` origin with no path, query or credentials. A bare trailing
slash is accepted. The link is built from the parsed origin, so the slash cannot double up. Anything
else fails validation and names the variable.

**When it is unset**
- *Production mode:* the server refuses to boot and names the variable, as for the `AUTH_*`
  settings. `apps/api/Dockerfile` sets `NODE_ENV=production`, so this includes staging.
- *Development and tests:* the server boots; creating a link gives the route's existing 500, and
  the report names the variable.
- In every case the address is read **before** the snapshot is taken, so a failure leaves no row.

**Exact response change**, `POST /api/v2/threads/[id]/share` only:

```diff
 {
   "id": "<id>",
-  "share_url": "/share/<id>",
+  "share_url": "https://askansari.ai/share/<id>",
   "created_at": "..."
 }
```

Status codes and the other fields do not change. The legacy clients read only `id`
(`SharePopup.tsx:51` in both) and build the link themselves. No route is removed, and there is no
migration.

**Files**
- `apps/api/lib/config.ts` — the setting, and a `config.webOrigin` getter
- `apps/api/src/app/api/v2/threads/[id]/share/route.ts` — the full link
- `apps/api/.env.example`, `apps/api/scripts/probes/environment-boot-probe.ts`
- `turbo.json` — comment only: it says `FRONTEND_URL` belongs to `apps/auth` alone
- `docs/self-hosting.md`; `docs/cutover/deploy-guide.md`, `better-auth-cutover.md`, `rollback.md`:
  the last three say the new code ignores `FRONTEND_URL` on `backend`, or that it goes in the
  contract PR. Both become false, and removing it then would stop the server booting

**Tests**

| Behaviour | Test in `apps/api/tests/` |
|---|---|
| `share_url` is `<FRONTEND_URL>/share/<id>`, with and without a trailing slash in the setting, and `GET` on that id returns the thread | `thread-share.test.ts` (new, pglite) |
| A later message does not appear in an existing link | same |
| Someone else's thread gives 404, no bearer gives 401, and neither inserts a row | same |
| Unset: 500 and no row | same |
| Refused: a path, a query, credentials, a scheme other than http(s), not a URL. Accepted: an origin, with or without a trailing slash | `config.test.ts` |
| Required in production, optional in development | `config.test.ts`, `boot-check.test.ts` |
| The deployment guide lists the setting for `backend` | `cutover-docs.test.ts` |

**Deploy order**

**Do not merge until FRONTEND_URL is set on the staging API.**

`develop` deploys to staging on merge, so the staging setting comes before the *merge*, not before
a release.

1. **Before this PR merges:** the owner sets `FRONTEND_URL` on the staging API. The architect tells me
   when it is done; until then I do not merge, even with the merge approved. The line above also goes
   in the PR body. Without it the new API refuses
   to start there, and every later API change is stuck behind it.
2. Merge. Staging gets the API and the web app from the same merge. If the web app is up first, its
   link choice shows a failure until the API follows.
3. **Before the promotion to production:** the owner sets `FRONTEND_URL` on the production API.
4. Promote, with the API live before the web app. Native builds with this feature come after that.

## Files to Change

The `apps/api`, root and docs files are listed in "apps/api changes" above.

**apps/frontend**
- `lib/shareSheet.ts` — new store, same pattern as `lib/authSheet.ts`
- `components/ShareSheet.tsx` — new sheet; mounted in `app/chat/[id].tsx`
- `lib/share-content.ts` — new helper around `Share.share` (shared, dismissed or failed)
- `lib/api/create-share.ts`, `lib/api/wire-schemas.ts` — new authenticated call and its schema.
  Kept out of `lib/api/share.ts`, which must never send a credential
- `components/AnswerMessage.tsx`, `components/MessageActionSheet.tsx`, `lib/messageActions.ts`,
  `app/chat/[id].tsx` — pass `threadId` and open the sheet
- `locales/en/*.json`, then draft translations in the other seven languages, marked `draft`.
  `scripts/i18n-sync.mjs` adds the keys; `scripts/i18n-review.mjs` regenerates the review sheets
- `Caddyfile` — `noindex` on `/share/*`, if you agree to row 5
- Tests: `components/ShareSheet.test.tsx`, `components/MessageActionSheet.test.tsx`,
  `lib/share-content.test.ts`, `lib/api/create-share.test.ts` (new);
  `components/AnswerMessage.test.tsx`, `tests/web-image.test.ts` (extended)

No new dependency or native module, so no native rebuild is needed for this change alone.

## Risks & Alternatives Considered

- **Risk: `FRONTEND_URL` missing at the merge or the promotion.** The new API would not start. See
  "Deploy order".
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

### Automated (apps/frontend; the API tests are in its section)

| Behaviour | Test |
|---|---|
| Menu with a `threadId`, plain text share without one | `AnswerMessage.test.tsx` |
| Hold menu's Share opens the share sheet after it has left | `MessageActionSheet.test.tsx` |
| Create, copy, share, retry, double tap, disabled while answering | `ShareSheet.test.tsx` |
| iOS, Android and web payloads; cancelling raises no error | `share-content.test.ts` |
| A relative or non-http `share_url` is refused | `create-share.test.ts` |
| Catalogues complete and in sync | existing `i18n-catalogue.test.ts` |

### Manual, at `dev-approval`

The app talks to staging by default, and staging will still run the old API, so this needs local
`apps/api` and `apps/auth`. This machine has no Postgres and no Docker, so each service gets its own
pglite database served over TCP by `@electric-sql/pglite-socket`. That package is installed in a
scratch folder: nothing goes in the repo or machine-wide.

I tried this on 2026-12-24 with the current code. Both services started on their real migrations, and
register, log in, create a thread, share it and read the share signed out all worked, as did 12
parallel reads. No AI keys are set, so I insert the conversation's messages directly instead of
asking questions. pglite is not production Postgres, but this change has no migration and adds no
new query. I will give you the commands.

- **Web, desktop:** Share → conversation link → Copy link. Open it in a private window: the
  conversation shows, with no sign-in. Add a message
  with the seed script, reload the link: it has not changed.
- **Safari, desktop and iOS, as well as Chrome:** the same, plus Share link…, which must open the share
  panel. Cancel it: no error. Repeat with the create request slowed to about 10 seconds, to prove
  the second tap keeps the browser's permission.
- **iOS and Android:** from the button and from the hold menu, copy and share to another app. The
  pasted text must be a full URL.
- **Offline:** creating a link fails in the sheet, and Try again works once back online.
- **Arabic layout (preview build):** the sheet mirrors, and the URL stays left to right.

I will run web and the iOS Simulator myself. **Android is a gap today:** I found no Android SDK or
emulator on this machine. The architect has raised it, and I will not install one myself. I will report what I ran.
