# PIR Plan: Required-update and maintenance screens on iOS and Android

## Understanding

The released app (3.5.0, `legacy/frontend-app`) asks `POST /api/v2/app-check` once at start
(`legacy/frontend-app/src/app/_layout.tsx:86-118`), replaces the whole app with a maintenance screen
when told to, and shows a forced or a dismissible update dialog. `apps/frontend` calls the route
nowhere. A store release cannot be rolled back, so this must exist before the first one.

The route (`apps/api/src/app/api/v2/app-check/route.ts`) stays as it is. It takes no bearer. It
answers three booleans, `maintenance_mode`, `update_available` and `force_update_required`. A
`native_build_version` that `parseInt` cannot read gets a 400. Note that when an update is forced and
the minimum is not above the latest, `update_available` is also true, so the order below matters.

## Proposed Change

### The check

- **When:** at start (after fonts and language are ready, without delaying the first screen), and on
  each return from the **background**. iOS also passes through `inactive` for Control Centre or a
  system dialog; that alone does not trigger a check.
- **What it sends:** `Platform.OS`, and `nativeApplicationVersion` and `nativeBuildVersion` from
  `expo-application`.
- **How:** the platform `fetch` to `resolveBaseUrl()`, with no `Authorization` header. It does not use
  `customFetch` or `apiFetch`, so it cannot attach a token, refresh a session or start a sign-in.
- **Timeout: 5 seconds**, by `AbortController`, covering the body as well as the headers.
- **A failed check** is a network error, a timeout, a non-2xx, a body that is not exactly three
  booleans (zod), or no readable build number. It is ignored: it never puts a screen or notice up.
- One check runs at a time. A return to the foreground replaces one still running, so an old answer
  cannot overwrite a newer one.

**A failure while a screen is already up keeps that screen.** The last answer the server really gave
stands, because an API being worked on is likely to stop answering, and clearing on failure would drop
people into a broken app. Nothing is stored, so a restart with a failing check opens the app normally.

If the API then stops answering altogether, the maintenance screen stays for the rest of that session. So
it has a visible **"Try again"** button that runs the check at once, showing that it is busy meanwhile.
If that check fails too, the screen stays.

### What is shown

Order: maintenance, then required update, then the notice (the released app also puts maintenance
first).

| Answer | Shown |
|---|---|
| `maintenance_mode` | Maintenance screen. Asks again every 30 s while the app is in the foreground, on each return to it, and at once on "Try again"; clears on the first answer with the flag off |
| `force_update_required` | Blocking screen with one button, to the store |
| `update_available` | A card at the top of the app with "Update" and "Later" |

- **The notice shows at most once per app start.** Once dismissed, later foreground checks do not raise
  it again until the app is next started. The released app also asks once per start.
- **Store links**, as in the released app: iOS `itms-apps://itunes.apple.com/app/id6743072108`, falling
  back to `https://apps.apple.com/app/id6743072108`; Android `market://details?id=chat.ansari.app`,
  falling back to the Play Store web page. The screen stays up if neither opens.

### Layering: why the screens win over everything

**The blocking screens replace the app; they do not cover it.** A native `Modal` (every `Sheet`) is
presented above any `zIndex`, and one opened later would also land above a covering `Modal` of ours. So
a gate renders *either* the app *or* the screen. With the app unmounted there is no sheet, terms card
or toast left to be on top.

- **The gate** is one self-contained component that takes `children`. It goes in `RootLayout`, directly
  inside the auth provider and around everything else in it: `<AppCheckGate>`, the existing children,
  `</AppCheckGate>`, plus the import. 484's `UnderCover`, its `TermsStepHost` (`zIndex: 500`) and the
  toasts (1000) are all inside that provider, so they unmount too. Nothing of 484's is imported. The auth
  provider stays mounted, so the session and a refresh in flight are untouched.
- **The notice** must stay *under* the terms card, so it cannot be a toast (1000). It is its own card
  inside `AppFrame`, at `zIndex: 26`: over the page (at most 25), under the open rail (29-30). 484 wraps
  `AppFrame` in its `UnderCover`, so its card covers the notice and hides it from screen readers.
- **A small conflict with 484 in `RootLayout` is expected.** 484 is reworking the same block: its current
  work replaces `RouteAuthProvider` with `AuthProvider` there. The gate's lines fit either version.
  Whoever merges second resolves it and re-runs both layout tests (484's and
  `components/AppCheckGate.layout.test.ts`). The other line of mine is the notice in `AppFrame`. I touch
  none of the other files on the brief's list.

**Nothing is sent from an app that was unmounted.** The rule: when a blocking screen takes over, that is
announced exactly once, before the app unmounts. `lib/app-check/state.ts` exposes it as
`onAppBlocked(listener)`. It fires once per change from app to blocking screen: not on each poll, and not
when maintenance turns into a required update. It fires again only if the app came back in between.
Nothing listens to it today. 484 will hold a waiting question in a module store that outlives the
unmount, so the second to merge adds one line there, hanging 484's `dropQuestion` on it.

**The app shows first, then may be replaced.** Because the check never delays the first screen, a person
who is to be blocked sees the app briefly. An answer can take effect for at most 5 seconds after its
check starts, the timeout; the same holds on a return from the background. If that check fails, the app
stays up until a later check succeeds. Nothing typed or waiting to be sent in that window is carried over
to after the screen. A question that had already reached the server is not recalled.

**Cost:** a draft in the composer is lost when a blocking screen appears, and an answer being streamed
leaves the screen. Clearing maintenance may also return the reader to the home screen instead of the
thread they were in; I will check on a device and report which. The released app replaces its tree the
same way.

**Not covered:** something the operating system itself has open over the app (the system share panel,
the Google or Apple sign-in panel, an in-app browser page). It closes first, and our screen is behind it.

### Which build number is compared

**The number compared is the store build number inside the installed binary**: `CFBundleVersion` on iOS
and `versionCode` on Android. It is not the app version (`4.0.0`) and not the over-the-air update.

- EAS assigns it (`eas.json`: `appVersionSource: remote`), and only the `production` profile increments
  it. iOS and Android have separate counters, matching the server's separate
  `IOS_MINIMUM_BUILD_VERSION` and `ANDROID_MINIMUM_BUILD_VERSION`.
- An over-the-air update does not change it, so an update can neither satisfy nor trip the minimum.
- Both apps call the same route, so raising the minimum above the released app's build also forces
  3.5.0 users to update.

**Is the next store build higher than the released one?** By configuration it should be: `app.json` in
both apps has the same EAS project id, bundle id and package, and both use the remote counter with
`autoIncrement` on `production`, so the new app continues the old app's count. **I could not confirm the
numbers themselves**, because the EAS CLI on this machine is not signed in. Someone with access needs
to run, from `apps/frontend`:

```bash
npx eas-cli build:version:get --platform ios --profile production
npx eas-cli build:version:get --platform android --profile production
```

and check that neither is below the build live in App Store Connect and Play Console, and that the
production API's two minimums are not above the next build. Only the conclusion needs to come back here.

### The server side (no change to it)

- **Database down:** the route still answers. It reads three values from the environment; neither it, the
  middleware nor their imports open a database connection. So a running API with a dead database can
  still say `maintenance_mode: true`.
- **Turning the flag on needs a new deployment**, because the variables are read when the process starts,
  and a deployment must pass `/api/health`, which answers 503 while the database is unreachable. So
  maintenance has to be turned on *before* the database goes down. Turned on afterwards, the deployment
  fails its health check and phones never hear of it. That is how the API works today; this goes in the
  `RELEASE.md` lines.
- **API down altogether:** every check fails. Nobody is newly blocked, and a maintenance screen already up
  stays, with "Try again".
- **Per-IP cap:** the check has no bearer, so it counts in the `anon` bucket: 600 a minute per IP by
  default (`API_IP_RATE_LIMIT_PER_MINUTE`), per API instance, shared with every other bearer-less call
  from that address. A phone showing maintenance uses 2 a minute, so about 300 phones behind one address
  would fill it. Over it, the 429 is a failed check: the screen stays and clears on a later try. It
  cannot block anyone, only delay the clearing.

### Development and preview builds

`force_update_required` and `update_available` are acted on **only when the binary's EAS update channel
is `production`** (`expo-updates`, already used this way in `lib/i18n/drafts.ts`). Development and
preview builds, local builds and Expo Go have another channel or none, so they are never blocked or
nagged, whichever API they point at. An unreadable channel counts as not production. A test pins which
`eas.json` profiles carry the channel, so renaming it cannot silently switch the feature off.

`production-internal` is on the `production` channel and does obey the minimum. It takes the current
counter without incrementing it, so it is blocked only if the minimum is above the last store build.

`maintenance_mode` is acted on in every native build, since it describes the API that build talks to.

### Web

Out of scope; on web the gate renders its children and asks nothing. The same check would serve the web
cheaply: the route already answers `platform: "web"` with only the maintenance flag, and the store and
screen have nothing native in them. I will say that on #419 and stop there.

## Files to Change

New, in `apps/frontend`:

- `lib/app-check/check.ts`: the request, timeout, schema, and the rule from answer + channel to what is shown
- `lib/app-check/binary.ts`: versions and channel, through `await import()` like the other native modules
- `lib/app-check/state.ts`: module store (current state, notice dismissed, newest check wins)
- `lib/app-check/store-link.ts`: the store links and their fallback
- `hooks/useAppCheck.ts`: start, foreground and 30 s maintenance polling
- `components/AppCheckGate.tsx`, `components/BlockingScreen.tsx`, `components/UpdateNotice.tsx`
- Tests beside these, listed below

Changed, in `apps/frontend`:

- `app/_layout.tsx`: the gate in `RootLayout`, the notice in `AppFrame`, and their imports
- `package.json`: `expo-application` `~58.1.2`, the version Expo SDK 58 names. `expo-constants` does not
  serve: its Android build number is deprecated in favour of this package. The released app uses it too
- `tests/native-lazy-imports.test.ts`: add `expo-application`; the lazy-load count goes from 4 to 5
- `locales/en/common.json` by hand, then the other seven languages. `scripts/i18n-sync.mjs` adds the new
  keys to each `common.json` and marks them `draft` in `_provenance.json`. I replace its English
  placeholders with translations, still `draft`, starting from the released app's wording where it has one
  (its maintenance text is English only). Then `scripts/i18n-review.mjs <lang>` regenerates each review
  sheet, `locales/review/<lang>.md`; none is edited by hand. "Try again" already exists
  (`common:tryAgain`)
- `README.md`: the check, the build number rule, and how to raise the minimum

Outside `apps/frontend`:

- `pnpm-lock.yaml`: the new dependency (agreed by the app architect)
- `RELEASE.md`, "Native builds and updates" (agreed by the main architect): two or three lines saying to raise a minimum only after the
  build is live in that store, and to check it is not above that build. Without this an operator can lock
  everyone out with nothing to update to
- `codev/resources/arch.md` in the review phase

No new environment variable, and no change to `apps/api`, `turbo.json` or CI. The new native module
changes the update fingerprint, so this reaches phones only through a new build, which the first store
release is.

## Risks & Alternatives Considered

- **Risk: a wrong minimum locks everyone out.** The screen obeys the server, so the remedy is lowering
  the variable; the app picks it up on its next return to the foreground. The `RELEASE.md` lines are the
  prevention.
- **Risk: the channel is missing from a store build**, so the minimum does nothing. The `eas.json` test
  covers the configuration; the first `production-internal` build should be checked once against it.
- **Risk: load.** See "The server side" above.
- **Risk: 484 lands first or second.** Handled as above: a small conflict, both layout tests re-run, and
  one line for the waiting question. I will test
  the gate against a stand-in cover at `zIndex: 500` and an open `Sheet`.
- **Alternative: cover the app with a `Modal` or iOS `FullWindowOverlay`.** Keeps the draft and the
  place, but a sheet presented later goes above it. Rejected: it cannot guarantee the brief's point 2.
- **Alternative: raise the notice as a toast.** Less code, but it would stand above the terms card.
- **Alternative: react-query.** Its retries, cache and focus rules would all need switching off here.
- **Alternative: remember a required update across restarts.** A failed check at start would then block
  the app, which the issue rules out.

## Test Plan

### Unit and component tests (vitest, `apps/frontend`)

| Acceptance | Test file |
|---|---|
| Request has platform, version, build and no `Authorization`; never calls the 401 refresh | `lib/app-check/check.test.ts` |
| Network error, 5 s timeout (stalled headers, stalled body), 400, 429, 500, malformed JSON, missing or non-boolean field, no build number: each shows nothing | `lib/app-check/check.test.ts` |
| Order of the three answers; version answers ignored on `development`, `preview`, empty and unreadable channels, maintenance still obeyed | `lib/app-check/check.test.ts` |
| `eas.json`: `production` and `production-internal` carry the channel; the others do not | `lib/app-check/channels.test.ts` |
| Asks at start and on background to active, not on inactive to active; polls only during maintenance and only in the foreground; clears by itself; a failed poll keeps the screen; a late old answer is dropped; "Try again" asks at once; web asks nothing | `hooks/useAppCheck.test.tsx` |
| Maintenance and required update unmount the app, an open `Sheet` and a `zIndex: 500` cover; a pending or failed check leaves the app up | `components/AppCheckGate.test.tsx` |
| `onAppBlocked` fires once per takeover, before the app unmounts; not on polls or a change of blocking screen; again after the app returned; never on a failed check | `components/AppCheckGate.test.tsx` |
| Notice can be dismissed, stays dismissed for that start, and sits below 500 | `components/UpdateNotice.test.tsx` |
| Store link per platform, and the fallback | `lib/app-check/store-link.test.ts` |
| Gate placement in the root layout, read from source | `components/AppCheckGate.layout.test.ts` |

The existing catalogue, literal-text, direction, environment-read and lazy-import scans also cover the
new files. I will break the gate and the channel rule once each to confirm their tests fail.

### On devices

Release-mode builds made locally, not on EAS and not submitted anywhere. In the *generated* native
projects only, never committed, I set the channel to `production`, a known build number, and update
downloads off. They talk to `apps/api`'s real route run locally, with its own variables changed between
runs (or a small stand-in server if the API will not start without its database).

On an iOS Simulator of my own, then the shared Android emulator once you have booked it for me:

1. No flags: the app opens normally.
2. Maintenance on: the screen appears; turn it off and it clears untouched within 30 s, and at once with "Try again".
3. Minimum above the build: blocked; Android's back button leaves the app; the store link opens.
4. Same, with a sheet open when the answer arrives: the sheet goes and the screen stands.
5. Latest above the build: the notice, dismissed, stays away after background and foreground.
6. API stopped, and API stalled past 5 s: the app is usable throughout, with no maintenance screen.
7. Channel `preview` with the minimum above the build: not blocked.
8. Arabic (right to left), dark mode and the largest text size on each screen.

Screenshots go in PR comments. **What a simulator cannot show:** it has no App Store, so there the iOS
link is seen falling back to the web page. Opening the App Store itself needs a real iPhone, which I ask
the owner to check at `dev-approval`.

## Decisions for the reviewer

1. The blocking screens replace the app, at the cost of an unsent draft.
2. A failed check keeps a screen that is already up, instead of clearing it.
3. The update notice returns once per app start.
4. Someone signed in to EAS runs the two commands above, before the first store release.
