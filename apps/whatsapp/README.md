# apps/whatsapp

The WhatsApp service (issue #358): a TypeScript port of the Python service that used to live in `legacy/whatsapp`, which
was deleted at the production cutover on 2026-12-19. A user writes to
Ansari's WhatsApp number, Meta posts the message to this service, and the service signs the user in with `apps/auth`, asks
`apps/api` for the answer, and sends it back through Meta.

```
Meta ──POST /whatsapp/v3──> this service ──token exchange──> apps/auth
                                 │  ▲
                                 │  └── answer ── apps/api (one complete answer)
                                 └──────────────> Meta (reply)
```

Meta gets its HTTP 200 first. Signing in, asking `apps/api` and replying all happen afterwards, so a slow answer never makes
Meta send the same message again.

## Run it

```bash
pnpm install                                   # once, at the repo root
cp apps/whatsapp/.env.example apps/whatsapp/.env
pnpm whatsapp dev                              # restarts on change
```

The service refuses to start unless its configuration is valid, and says which variable is wrong. `.env.example`
documents every variable. With `ENVIRONMENT=development` the three `MOCK_*` switches let it run with no Meta, `apps/auth` or
`apps/api` at all (they are refused anywhere else). It is left out of the root `pnpm dev` on purpose: it needs its own
`.env`, and without one it exits at once.

| Command | What it does |
|---|---|
| `pnpm whatsapp dev` | run from source, restarting on change |
| `pnpm whatsapp build` | bundle to `dist/index.mjs` |
| `pnpm whatsapp start` | run the bundle |
| `pnpm whatsapp test` / `lint` / `typecheck` | the checks CI runs |
| `pnpm whatsapp meta:subscriptions` | operator menu for Meta's webhook subscription (see below) |

### The Meta subscription script

`pnpm whatsapp meta:subscriptions` (`scripts/checkMetaSubscriptions.ts`) is the port of the Python
`check_meta_subscriptions.py` (deleted with `legacy/whatsapp`). Run it by hand when messages to the business number stop arriving: it shows which Meta apps
are subscribed to the Messaging account, the token's own app and expiry, and the phone numbers, and can subscribe or
unsubscribe the token's app (each change asks for `yes` first). It reads `META_ACCESS_TOKEN_FROM_SYS_USER` and
`META_MESSAGING_ACCOUNT_ID` from `.env` (or asks; the token is typed hidden) and never prints the token. Options 1 to 4 and 7
only read; 5 and 6 change Meta. It is not part of the service image.

## Which environment answers (prefix routing)

The production WhatsApp number can be subscribed to three Meta apps (production, staging and your local zrok one), so every
message reaches all three. The first characters of a text message decide which environment answers; the others ignore it
(`202`, nothing logged or stored). The check is always on and has no setting.

| `ENVIRONMENT` | Answers | Ignores |
|---|---|---|
| `production` | text with no `!d ` or `!s ` prefix | `!d ` and `!s ` messages |
| `staging` | text starting with `!s ` | everything else |
| `development` | text starting with `!d ` | everything else |

Prefixes are exact (lowercase, with the space). A bare prefix with nothing after it is ignored, as apps/api refuses an empty message. The answering environment cuts the prefix off before the question goes to
apps/api. A message that is not text (image, audio...) has no prefix, so only production answers it. **On staging, testers
must start every message with `!s `.** The Meta side is separate and is not done by this code: the staging and test apps
subscribed to the production WhatsApp account, and each instance's `META_BUSINESS_PHONE_NUMBER_ID` and token pointing at
the production number.

**Upgrading a local `.env`:** `DEPLOYMENT_TYPE` is no longer read and `local` is no longer a value. Replace
`DEPLOYMENT_TYPE="local"` with `ENVIRONMENT="development"`, or the service refuses to start.

**Order of the Meta steps.** Subscribe the production WhatsApp account to the staging (or development) Meta app only once
the prefix code is running there. In the other order, staging answers every real user's plain message on the production
number, and users get two answers.

### Staging smoke test

Steps 3 to 5 start with `!s `, because staging ignores messages without it.

1. `GET /` returns 200.
2. Meta's webhook verification succeeds for the staging callback URL (`https://<domain>/whatsapp/v3`).
3. A message starting with `!s ` gets an answer, and a message with no prefix or with `!d ` gets no reply from staging.
4. A message that is only `!s ` (nothing after the prefix) gets no reply.
5. A second message within the retention window continues the same conversation.

## Routes

| Route | Purpose |
|---|---|
| `GET /` | health probe (always 200 once listening; it checks no other service) |
| `GET /whatsapp/v3` | Meta's one-time handshake when the callback URL is saved |
| `POST /whatsapp/v3` | every message and delivery receipt, checked against `X-Hub-Signature-256` |
| `GET /sentry-debug` | fails on purpose to prove errors reach Sentry; not served in production |

The routes are `/whatsapp/v3` where the Python service used `/whatsapp/v2`. Meta's callback URL was changed to `/v3` at
the production cutover on 2026-12-19; every environment now answers `/v3`.

## Where things are

The source files carry `Python counterpart:` header comments naming the file each one was ported from. Those paths
(`legacy/whatsapp/src/ansari_whatsapp/...`) no longer exist: the Python service was deleted at the 2026-12-19 cutover. The
comments are kept as provenance — they explain why the code is shaped as it is — not as live references.

| Path | What |
|---|---|
| `src/index.ts` | starts everything, handles SIGTERM |
| `src/app.ts` | the routes |
| `src/conversationManager.ts` | what happens to a message: sign in, the introduction, chat expiry, answer, `/expiry` list, `/help`, notices |
| `src/services/` | the three outside services (`apps/auth`, `apps/api`, Meta), each with a real and a mock client |
| `src/utils/` | the WhatsApp message splitter (`prepareWhatsAppMessages`: the 4,096-character limit and the ten-message cap) and the Python-`repr` helper |
| `src/webhook/` | reading Meta's payload, the signature check, Meta's reply body |
| `src/config.ts` | every environment variable, validated |
| `tests/` | Vitest; no test touches the network |

## Chat expiry (/expiry) and the introduction (/help)

A user's conversation is kept until it has been silent for the chosen time, then a new one starts. A user sends /expiry and
picks from a list of 0, 1, 2, 3, 6, 12 or 24 hours (0 means a new session for every message). The choice is saved in apps/api's
preferences table under whatsapp.chat_retention_hours. Until the user chooses, WHATSAPP_CHAT_RETENTION_HOURS (default 3)
applies. The list rows name the environment, so staging's list is answered by staging only.

`/help` sends the introduction: what Ansari is, where it answers from (the Qur'an and the hadith collections through
Kalimat, tafsir and the Mawsuah through Usul), and the two commands. The same introduction is sent once on a user's first
message, recorded by the `whatsapp.intro_sent` preference, so a new user finds the commands without knowing them.

Both commands are plain text, matched after any environment prefix, ignoring case and surrounding spaces, and only when the
whole message is the command. **Meta's `/` command popup is not relied on** (issue #448): it is documented for the mobile
clients only, is absent on WhatsApp Web and Desktop, and can be missing on a phone even when the command is registered on the
number. The `expiry` command stays registered on the production number for the clients that do show it; discovery is the
service's job.

The history-block notice is the one WhatsApp-specific text in apps/api: it names `/expiry` with "New session each message",
because "start a new conversation" is not something a WhatsApp user can do (#490 point 3).
## Deploy

`Dockerfile` builds from the repo root (`docker build -f apps/whatsapp/Dockerfile .`) and `railway.toml` records the Railway
settings. Railway reads its settings from the dashboard, not that file; keep the two in step. Railway sets `PORT` itself.

## Behaviour that differs from the Python service

The port keeps the Python behaviour except where a header comment in the code says otherwise. The main differences are the
route version above, a stricter reading of
true/false settings (`true`, `false`, `True`, `False`, `1`, `0` only), and no trace sampling in Sentry.

The Python service is gone (`legacy/whatsapp`, deleted 2026-12-19), so these notes are history: they explain why the code
looks as it does, not a service that still runs.
