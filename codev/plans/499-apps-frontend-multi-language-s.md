# Plan: apps/frontend in eight languages, with right-to-left

**Specification**: [codev/specs/499-apps-frontend-multi-language-s.md](../specs/499-apps-frontend-multi-language-s.md),
approved at commit bcc8533e.

## Executive Summary

The plan implements the spec's Approach 1:

- i18next, react-i18next and expo-localization;
- JSON catalogues typed from English;
- logical start/end styles;
- mirroring by the platform (`dir` on `<html>` on the web, `I18nManager` and a confirmed reload on
  native), with explicit flips only for transforms, gestures and chevrons;
- each answer pins its own layout direction.

The phases follow the three stages:

| Stage | Phases | What it delivers | Visible change |
|---|---|---|---|
| **1. English** | 1–4 | runtime; every string, in two surface halves; logical styles | none in English |
| **2. Arabic** | 5–8 | language choice; answer direction pin; right-to-left interface with the Arabic catalogue; Arabic interface type | Arabic offered only once its drafts are reviewed |
| **3. The rest** | 9 | Urdu, Tamil, Turkish, Bosnian, Indonesian, French | same gate per language |

Stage 1 ends at phase 4 and is **reviewable and shippable on its own**: no visible change, no
native module, and OTA-safe. At the end of phase 4 I will tell the architect that stage 1 is
ready. **Stage 1 is its own PR, opened and merged before phase 5 starts** (architect's
instruction). Under porch it works like this:

1. Phases 1–4 are built and committed on `builder/spir-499` as usual, each with `porch done`.
2. After phase 4's `porch done`, I push the phase 4 head to a separate branch,
   `builder/spir-499-stage1` (`git push origin HEAD:builder/spir-499-stage1`). I open a PR from it
   to `develop`, titled "[Spec 499] Stage 1: English catalogue and logical styles (no visible
   change)". I record it with `porch done 499 --pr <N> --branch builder/spir-499-stage1` and tell
   the architect.
3. I do not merge it. Porch hands a merge task only at the project's end, so a mid-flight merge
   is the human's word, carried out by whoever the architect names. Until it is merged I do not
   start phase 5, and say so in my thread.
4. Once it is merged, I bring `builder/spir-499` up to date with `git fetch origin develop && git
   merge origin/develop` (a merge, no rebase, so porch's recorded commits stay valid). Then I
   start phase 5.
5. The project's final PR is from `builder/spir-499`, as porch expects. It shows only stages 2
   and 3, because stage 1 is already in `develop`.

**What the merged PR ships to readers:** stage 1's catalogue and styles (no visible change), and
the machinery for every language. **No new language is offered**, because `offered.json` stays
`{"en": {}}` until the owner's reviewer clears a language's drafts. That clearing is a later
commit, per language. The draft switch (phase 5) shows all eight for verification.

Verified facts this plan relies on:

- **react-native-web 0.21.4 maps logical styles to CSS logical properties.** In
  `dist/exports/StyleSheet/preprocess.js`: `marginStart`→`marginInlineStart`,
  `start`→`insetInlineStart`, `borderTopStartRadius`→`borderStartStartRadius`. So `dir` on
  `<html>` mirrors converted styles on the web.
- **Package versions.** `expo-localization` for SDK 58 is `~58.0.5`. Current i18next is
  27.2.14, react-i18next 18.0.3. i18next relies on `Intl.PluralRules`, which Hermes may lack, so
  phase 1 adds `@formatjs/intl-pluralrules`, polyfilled only where it is missing, with locale data
  for the eight languages.
- **Vitest config.** `apps/frontend/vitest.config.ts` aliases `react-native` to
  `react-native-web`, defaults to the node environment, and lets component tests opt into jsdom.
  `expo-localization` does not load there. So the i18n runtime that components import must not
  import it, and only the boot-time language resolver (phase 5) does.
- **apps/auth already pins the frontend auth client.** `apps/auth/tests/frontend-client.test.ts`
  runs `apps/frontend/lib/auth/api.ts` against the real service. `apps/auth/turbo.json` lists the
  frontend files it imports as inputs, and the test fails if the client imports a file outside
  them. So `lib/auth/api.ts` must not import the catalogue or i18next (phase 3).
- **better-auth codes.** better-auth 1.7.29's codes and English messages are in
  `@better-auth/core/dist/error/codes.mjs` (e.g. `INVALID_EMAIL_OR_PASSWORD: "Invalid email or
  password"`).
- **Platform tooling.** This machine has no Android SDK, Xcode or idb. See Risks and the
  verification note in phases 4 and 6–9.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "i18n runtime and typed English catalogue"},
    {"id": "phase_2", "title": "English catalogue: reading and chat surfaces"},
    {"id": "phase_3", "title": "English catalogue: accounts, pages, errors, and the scan"},
    {"id": "phase_4", "title": "Logical start/end styles outside answers"},
    {"id": "phase_5", "title": "Language choice: detection, saved choice, offering gate, selector"},
    {"id": "phase_6", "title": "Answers pin their own layout direction"},
    {"id": "phase_7", "title": "Right-to-left interface and the Arabic catalogue"},
    {"id": "phase_8", "title": "Arabic interface typeface"},
    {"id": "phase_9", "title": "Urdu, Tamil, Turkish, Bosnian, Indonesian and French"}
  ]
}
```

## Phase Breakdown

### Phase 1: i18n runtime and typed English catalogue

**Dependencies**: None

#### Objective

Give the app a translation runtime that is synchronous and typed, with every catalogue bundled.
One surface (the shared chrome strings) runs through it end to end, proving the stack on every
platform before the bulk conversion.

#### Files to Create / Modify

- `apps/frontend/package.json`, `pnpm-lock.yaml`: add `i18next`, `react-i18next` and
  `@formatjs/intl-pluralrules`.
- `apps/frontend/locales/en/*.json` (new): the English catalogue, split into namespaces by
  surface: `common`, `home`, `chat`, `answer`, `sidebar`, `auth`, `account`, `about`, `errors`,
  `topics`. Phase 1 fills `common` only.
- `apps/frontend/lib/i18n/index.ts` (new):
  - initialises i18next **synchronously** at import, with `initImmediate: false`, `lng: 'en'`,
    `fallbackLng: 'en'` and `interpolation.escapeValue: false`;
  - exports `useT()`, `t` and `Trans`;
  - imports nothing native.

  **Resource loading.** Every language's catalogue is a static import, registered at init. There
  are no lazy loaders and no `addResourceBundle` at run time, so `changeLanguage` is synchronous,
  the first render already has the chosen language, and a key missing in a language falls back to
  English per key (`fallbackLng`). The cost is about 400 short strings per language, a few tens of
  KB each. It is measured in phase 9 and reported in the PR. Phase 1 registers `en` only, and each
  later language joins the same static table.
- `apps/frontend/lib/i18n/plural-polyfill.ts` (new): loads `@formatjs/intl-pluralrules` only when
  `Intl.PluralRules` is missing, imported first by `lib/i18n/index.ts`.
- **Typed keys and interpolation, by codegen.** With `resolveJsonModule`, TypeScript widens JSON
  values to `string`, so no type can see a `{{placeholder}}` inside them. Instead:
  - `apps/frontend/scripts/gen-i18n-types.mjs` (new) reads `locales/en/*.json` and writes
    `lib/i18n/resources.gen.d.ts`, with every value as a **string literal type**.
  - That file is gitignored, like `uniwind-types.d.ts`.
  - The `gen:types` script in `package.json` runs `uniwind … && node scripts/gen-i18n-types.mjs`.
    `turbo.json` already makes `gen:types` a dependency of both `build` and `typecheck`, so the
    types are always current before `tsc`.
  - `lib/i18n/types.d.ts` declares `CustomTypeOptions.resources` from the generated file.
  - `useT()` returns a `t` whose parameter type is derived by a template-literal type that
    extracts `{{name}}` from the literal value. A key with placeholders requires an object with
    exactly those names.
- `apps/frontend/lib/i18n/isolate.ts` (new): `isolate(text)` wraps interpolated user or reference
  text in U+2068/U+2069.
- The shared chrome strings move into `common` and are read through `useT()`: Back, Close, Menu,
  Cancel, Try again, Log in, Log out, Sign up, Copy, Share, Delete. They are used in
  `components/AuthPage.tsx`, `LegalPage.tsx`, `AccountChrome.tsx`, `ToastStack.tsx`,
  `SidebarDrawer.tsx`, `lib/notice.ts`, `app/about.tsx` and `app/index.tsx`.
- `apps/frontend/lib/i18n/i18n.test.ts`, `lib/i18n/types.test-d.ts` and
  `scripts/gen-i18n-types.test.mjs` (new).

#### Deliverables

- [ ] Runtime initialised synchronously, with static resources. Components work unchanged under
  vitest, because importing `lib/i18n` initialises it.
- [ ] Generated literal types. **Decisive type test** (`types.test-d.ts`, checked by `tsc` in the
  `typecheck` task): `// @ts-expect-error` on an unknown key, on a placeholder key called without
  its value, and on a wrongly named value.
- [ ] Plural support that works without native `Intl.PluralRules`.
- [ ] `isolate()` with tests.

#### Acceptance Criteria

- [ ] `pnpm --filter ansari-frontend typecheck`, `test` and `build` pass.
- [ ] **The type test fails when it should, and stops failing when restored.** Removing a
  `@ts-expect-error` line makes `tsc` fail; putting it back makes `tsc` pass. Both runs are
  recorded in the thread.
- [ ] `gen-i18n-types.test.mjs` checks that a placeholder value becomes a literal type in the
  output, and that a malformed `{{` is reported.
- [ ] English text is unchanged. The converted chrome strings match their old literals, pinned by
  a test that compares the old string list with `t()` output.

#### Test Plan

`lib/i18n/i18n.test.ts` (node env) covers:

- init is synchronous, so `t()` works on the first call;
- English plurals for 0, 1, 2 and 5 with `Intl.PluralRules` deleted, proving the polyfill path;
- per-key fallback: a key absent from a fixture language returns English;
- `isolate()` wraps its text.

The type test and the generator test are described above. Existing component tests
(`AuthSheet.test.tsx`, `LegalPage.test.tsx` and the rest) pass unchanged.

### Phase 2: English catalogue: reading and chat surfaces

**Dependencies**: Phase 1

#### Objective

The first half of the string move, by surface: everything a reader sees while asking and
reading. There is no visible change.

#### Files to Create / Modify

- `apps/frontend/locales/en/{home,chat,answer,sidebar,topics}.json`.
- `app/`: `index.tsx`, `chat/[id].tsx`, `share/[id].tsx`.
- `components/`: `AnswerMessage`, `AnswerProse`, `BrassSendButton`, `ChatInput`, `CitationChip`,
  `FootnoteGroup`, `MessageActionSheet`, `SafetyCard`, `SearchField`, `Sidebar`, `SidebarDrawer`,
  `SourceFolio`, `SourcePanel`, `ThinkingLine`, `ToastStack`.
- `lib/`: `chat-trace.ts`, `footnote-groups.ts`, `document-citations.ts` (the "Grade:" and
  "Qur'an" words only; reference data stays), `answer-text.ts` ("Sources:"), `rail-search.ts`,
  `suggested-topics.ts`, `api/mappers.ts` ("New conversation").
- **Composite strings.** Strings built from fragments become one entry each:
  - `MessageActionSheet`'s `{noun}` sentences become separate Answer and Question entries;
  - `FootnoteGroup`'s "View {n} more {kind} sources" becomes one plural entry per kind;
  - `SourcePanel`'s "{n} source(s)" becomes a plural.
- **Bidi isolation.** Thread titles, the question and `{reference}` go through `isolate()`.
- `components/Sidebar.tsx`: search folding becomes `toLowerCase()` (Open Question 8). It is
  identical to today on an English host.
- **Checked and left alone:** `lib/announce.ts`, `lib/toast.ts`, `lib/messageActions.ts` and
  `lib/askExit.ts` carry no copy of their own; their callers do.

#### Deliverables

- [ ] These surfaces read every string from the catalogue.
- [ ] No sentence is assembled from fragments.
- [ ] Isolation where text is interpolated.

#### Acceptance Criteria

- [ ] **No visible change in English.** Before/after screenshots on desktop Chrome and at phone
  width, saved in the PR, for:
  - home;
  - chat, with an answer with sources and a scripture box, and the "not delivered" retry;
  - the sidebar/drawer, including empty and no-match search;
  - the sources panel;
  - a share page.
- [ ] All existing tests pass. Their assertions on English text pass unedited; only imports
  change.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

Unit tests for the plural entries (1 and 2+ sources; "View 3 more") and for `isolate()` in the
"Delete {title}" label. Manual: the screenshots above.

### Phase 3: English catalogue: accounts, pages, errors, and the scan

**Dependencies**: Phase 2

#### Objective

The second half of the string move, plus the scan that keeps every string in the catalogue from
now on. There is no visible change.

#### Files to Create / Modify

- `apps/frontend/locales/en/{auth,account,about,errors,common}.json`.
- `app/`: `+not-found.tsx`, `about.tsx`, `delete-account.tsx`, `forgot-password.tsx`,
  `reset-password.tsx`, `privacy.tsx`, `terms.tsx`.
- `components/`: `AccountChrome`, `AuthPage`, `AuthSheet`, `ErrorFallback`, `LegalPage` (chrome
  only), `ReadingPage`.
- `lib/`: `link.ts`, `notice.ts`, `auth/errors.ts`, `auth/store.ts`.
- `constants/featured.ts`: descriptions and month names; the titles stay.
- About's linked paragraphs use `<Trans>` with indexed tags.
- **`lib/auth/api.ts` and `app/delete-account.tsx`.** `AuthError` (and `AccountSessionEndedError`,
  `AccountDeleteNotSentError`) gain an optional `copy: {key, params}`. It is set for every fixed
  copy (`providerCopy`, `TOO_MANY`, `UNAVAILABLE`, `UNREACHABLE`, the fallbacks) and for the
  email-flow better-auth codes listed below. `message` keeps today's English text exactly.
  `api.ts` names keys as string literals and imports nothing new: the apps/auth test refuses
  `@/` and `.json` imports in its graph, and its turbo inputs stay valid. `AuthSheet`,
  `forgot-password`, `reset-password` and `delete-account` show `t(copy.key, copy.params)` when
  `copy` is set, and `message` otherwise. The better-auth codes:
  - `INVALID_EMAIL_OR_PASSWORD`, `USER_ALREADY_EXISTS`, `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`;
  - `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`, `INVALID_EMAIL`;
  - `INVALID_TOKEN`, `TOKEN_EXPIRED`;
  - apps/auth's `INVALID_RESET_TOKEN_MESSAGE` and `BANNED_USER`.
- `apps/auth/tests/frontend-client.test.ts`: new pins. For each code the service actually
  returns on the email flows (wrong password, duplicate email, short password, bad reset token),
  the client's `AuthError.message` equals the served message and `copy.key` is the expected key.
- `apps/frontend/lib/auth/copy-keys.test.ts` (new): each `copy.key`'s English catalogue value
  equals the `message` the same error carries. Together with the apps/auth pin, this makes the
  catalogue's English equal today's text.
- **Static web metadata stays English, as a documented exemption.** `public/index.html` (its
  `<title>` placeholder default, crawler `description`, Open Graph and Twitter tags, `og:image:alt`,
  the web-font comment) and `public/site.webmanifest` are read by crawlers and install prompts
  before any language is known. The per-route `<Head>` titles and descriptions the app sets at
  run time are translated. This is written in the allowlist and in arch.md.
- `apps/frontend/tests/i18n-literals.test.ts` (new): the catalogue scan.
- `apps/frontend/tests/i18n-literals.allow.ts` (new): exemptions, each with a reason:
  - `constants/legal.ts`;
  - `testID`/`nativeID` values;
  - developer-only `Error` messages never shown (`chat-stream.ts`, `decode.ts`, `share.ts`,
    `streaming.ts`, `load-script.ts`, `guest.ts`);
  - `surah-names.ts`, the `featured.ts` titles, the brand "Ansari" inside `<Head>` composition,
    and colour/style strings.

#### Deliverables

- [ ] The English catalogue holds every user-facing string.
- [ ] The scan, with its negative tests and stated limits.
- [ ] The auth copy keys and their pins.

#### Acceptance Criteria

- [ ] **The scan has proven teeth.** `tests/i18n-literals.test.ts` walks the TS AST of every
  non-test `.ts`/`.tsx` under `app`, `components`, `hooks`, `lib` and `constants`. `src` holds
  only `global.css`, and `public/` is the static exemption above. It flags:
  - JSX text with letters;
  - string or template literals in `accessibilityLabel`, `accessibilityHint`, `placeholder`,
    `label`, `title`, `subtitle`, `documentTitle`, `barTitle`, `content` and `aria-label`;
  - the real notice APIs:
    - `toast(...)` and `toast.<kind>(...)` (`lib/toast.ts`): the first argument, `detail` and
      `action.label`;
    - `showNotice(title, message)` and `confirmDestructive(title, message, actionLabel, …)`
      (`lib/notice.ts`): their text arguments;
    - `announce(...)`;
  - `new <X>Error("…")` and `super("…")` in the user-facing error classes (`AuthError`,
    `AccountSessionEndedError`, `AccountDeleteNotSentError`);
  - **sentence-shaped module constants:** a `const` initialised to a string literal that has a
    space and ends in `.`, `?` or `!`, or starts with a capital and has two or more words.

  It is negative-tested on in-memory sources:
  - flagged: a planted JSX text node, an `accessibilityLabel` literal, a `toast.error('…', {detail:
    '…'})`, a `confirmDestructive` literal, and a sentence constant;
  - not flagged: `testID="Send"`, a style string, a URL constant.

  The test prints its hit counts (files scanned, nodes checked, exemptions used). **Its known
  limit, stated in the test's header:** a non-sentence string in a plain constant that is later
  shown (a single word kept in a map) is not caught. Reviewers check those.
- [ ] Every Appendix A string of the spec is in the catalogue. A string the scan finds that the
  spec did not list joins the review list (phase 5).
- [ ] **No visible change in English.** Before/after screenshots on desktop Chrome and at phone
  width for: the sign-in sheet (log in, sign up, each provider note), About, Terms, Privacy,
  delete account (each state), forgot password, reset password (each state), not-found, and the
  error fallback. iOS-Simulator mobile web and native English screenshots are taken in the
  phase 4 stage 1 check.
- [ ] All existing tests pass unedited apart from imports, and typecheck, lint, test and build
  pass. The apps/auth suite passes with its new pins.

#### Test Plan

- Unit: the scan and its negative tests, `copy-keys.test.ts`.
- Integration: the apps/auth `frontend-client.test.ts` pins against the real service (pglite).
- Manual: the screenshots above.

### Phase 4: Logical start/end styles outside answers

**Dependencies**: Phase 3

#### Objective

Replace physical left/right styles with logical ones everywhere outside the answer, so that the
interface mirrors under RTL with no hand flips, with no change in English. This completes
stage 1.

#### Files to Create / Modify

**Physical sites, by spec-time count:**

| Area | Files (sites) |
|---|---|
| `app/` | `about.tsx` (6), `chat/[id].tsx` (4), `index.tsx` (10) |
| `components/` | `AuthPage` (1), `AuthSheet` (1), `ChatInput` (4), `EdgeSwipe` (1), `ErrorFallback` (1), `HeaderBar` (2), `LegalPage` (4), `ScrollEdgeFade` (2), `Sheet` (4), `Sidebar` (10), `SourceFolio` (1), `SourcePanel` (3), `SourceStack` (2), `SwipeToReveal` (2), `ToastStack` (7) |
| `constants/`, `hooks/`, `lib/` | `constants/radius.ts` (2, the `rounded()` helper's corners become start/end), `hooks/useSidebarCollapsed.ts` (2), `hooks/useSourcePanel.ts` (2), `lib/auth/context.tsx` (1) |

**Conversions:**

- `paddingLeft`→`paddingStart` (and so on for margin and padding);
- `left:`→`start:`, `right:`→`end:`;
- `border{Left,Right}*`→`border{Start,End}*`;
- corner radii → `border{Top,Bottom}{Start,End}Radius`;
- `textAlign: 'left'|'right'` → `textStart` / `textEnd` from a new `constants/text-align.ts`.

**`textAlign` has no single logical value across platforms.** react-native-web accepts
`'start'`/`'end'`, and `'auto'` is not valid CSS there. Native RN accepts
`'auto'|'left'|'right'|'center'|'justify'`, and not `'start'`/`'end'`. So
`constants/text-align.ts` exports:

- `textStart` / `textEnd` via `Platform.select`;
- on the web: `'start'` / `'end'`;
- on native: `'left'` / `'right'`, swapped when `I18nManager.isRTL` (read once at module load;
  native direction only changes across a reload).

Whether native RN already swaps physical `textAlign` under RTL is settled on device in phase 7.
If it does, the native values become unswapped there, in this one file. In LTR all values are
identical to today. The five sites are `about.tsx`, `LegalPage.tsx` and `SourceFolio.tsx`, plus
`AnswerProse.tsx`'s two in phase 6. `text-align.ts` is in the scan's allowlist.

**Allowlisted, each with a `// physical-direction: <reason>` comment:**

- `BrassSendButton` (glint), `AnsariMarkBrass`, the `AmbientVideo` pan and `lib/script.ts`.
- The answer files, until phase 6 converts them: `AnswerProse`, `AnswerMessage`, `CitationChip`
  and `FootnoteGroup`. They are listed in the allowlist file with "phase 6" as the reason.

**New files:**

- `apps/frontend/tests/physical-direction.test.ts`, the scan.
- `apps/frontend/tests/physical-direction.allow.ts`, its allowlist.

#### Deliverables

- [ ] Every non-answer physical site converted.
- [ ] The scan and its allowlist.

#### Acceptance Criteria

- [ ] **The scan has proven teeth.** `tests/physical-direction.test.ts` flags any
  `(margin|padding|border)(Left|Right)*`, `left:`/`right:`, physical corner radius, or
  `textAlign: 'left'|'right'` in a style object outside the allowlist. It is negative-tested: a
  planted `paddingLeft: 4` is flagged, and the near-misses `paddingStart: 4`, a `left` in a
  comment and `'left'` as a non-style value are not. It reports its hit counts. The allowlist
  names a reason per entry and fails on a stale entry, i.e. an allowlisted line that no longer
  exists.
- [ ] **No visible change in English.** This is stage 1's whole-stage check, done once here
  for phases 1–4. Before (at the commit before phase 1) and after images of the phases 2–3 screen
  set on:
  - desktop Chrome and phone width;
  - the iOS Simulator (Safari) with idb;
  - a native iOS build;
  - a native Android build.

  The images are in the PR. The iOS Simulator and native runs need a Mac and devices this
  machine lacks; see Risks.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

- Unit: the scan and its negative tests.
- Manual: the stage 1 image comparison above, including RTL-agnostic surfaces: the sheet
  corners (`rounded()`), the toast stack's offsets, the sidebar fade.

**Stage 1 ends here.** Stage 1 changes no native code, so it ships as an OTA update or a web
deploy.

### Phase 5: Language choice: detection, saved choice, offering gate, selector

**Dependencies**: Phase 4

#### Objective

The app resolves its language at start, saves the reader's choice on the device, and offers
only languages whose drafts are cleared. This phase is still left-to-right only: no non-English
language is offered yet, so production looks the same, and the selector is reachable where the
draft switch shows drafts.

#### Files to Create / Modify

- `apps/frontend/package.json`, `pnpm-lock.yaml`: add `expo-localization` `~58.0.5`.
- `apps/frontend/app.json`: the `expo-localization` plugin, configured `supportsRTL: false`
  (phase 7 explains why). `app.config.test.ts`'s exact pin of `APP_JSON.plugins` is updated with
  it.
- `apps/frontend/lib/i18n/languages.ts` (new):
  - the language table: code, endonym, direction, and its statically imported resources;
  - `normalizeCode()`: `tur`→`tr`, `tml`→`ta`, `in`→`id`, matching on the language subtag;
  - `isOffered(code)`, read from `locales/offered.json`.
- `apps/frontend/locales/offered.json` (new). One schema, used by the runtime, the pre-paint
  script's pin (phase 7) and the catalogue test: an object keyed by language code. English is
  `"en": {}`. A language is added only by the commit that offers it, as `"<code>": {"pending":
  []}`. **Amended at PR #509's review:** the first design recorded a `baseline` (the English keys
  at the offering commit), and a thin baseline would have let drafts through by omission.
  `pending` instead NAMES the keys an offered language may hold as a draft or lack (keys that
  arrive later, added by `scripts/i18n-sync.mjs`), in the language's own plural forms; a pending
  key must be listed for review, and leaves the list once reviewed. The file starts as
  `{"en": {}}` and is edited only when a language's review clears.
- `apps/frontend/locales/<lang>/_provenance.json` (new per language, from phase 7): each key
  maps to `{"source":"legacy","ref":"<ns>.<key>","value":"<legacy value as copied>"}`,
  `{"source":"draft"}` or `{"source":"reviewed"}`.
- `apps/frontend/lib/i18n/resolve.ts` (new, pure): `resolveLanguage({saved, legacy,
  deviceLocales, offered})` implements the spec's order (saved → `ac-language` → device → `en`).
  An unoffered stored value is ignored and **kept**.
- `apps/frontend/lib/i18n/store.ts` (new): reads and writes `ansari-language` in AsyncStorage,
  reads legacy `ac-language` (and writes its mapped value under the new key, leaving the legacy
  key), and turns failures into results, never throws.
- `apps/frontend/lib/i18n/device.ts` and `device.web.ts` (new): the device's preferred
  languages, from `expo-localization` `getLocales()` and `navigator.languages`.
- `apps/frontend/lib/i18n/boot.ts` (new): runs during the existing splash/font gate in
  `app/_layout.tsx`, resolves the language and calls `changeLanguage` before the first render.
- `apps/frontend/app/_layout.tsx`: gate on `boot` beside `useAppFonts`.
- `apps/frontend/components/LanguageSheet.tsx` (new): lists offered languages by endonym, with
  the title `common.selectLanguage`. A same-direction choice applies at once and is saved.
  Direction changes arrive in phase 7.
- `apps/frontend/components/Sidebar.tsx`: a "Language" row in the footer, rendered only when more
  than one language is offered, or where the draft switch shows drafts.
- **The draft switch** (agreed with the architect at phase 5, replacing the planned
  `EXPO_PUBLIC_I18N_ALL_LANGUAGES`; fail closed, no variable to set):
  - `lib/i18n/drafts-rule.ts` (pure): native shows drafts only when `__DEV__`, or when
    `Updates.channel` is `development` or `preview`; an empty, missing or unknown channel shows
    none. Web shows drafts only in a bundle whose API host is the staging host, or on a page served
    from localhost;
  - the staging host is one named constant, `STAGING_API_HOST`, beside `PRODUCTION_API_HOSTS` in
    `scripts/check-web-env.mjs`; the app's copy is the host of `DEFAULT_API_URL`, pinned equal by
    `drafts-rule.test.ts`;
  - `lib/i18n/drafts.ts` / `drafts.web.ts` read it at boot (`expo-updates` by `import()`; a failure
    shows none);
  - showing drafts lists every language with a catalogue in the selector and lets a saved choice
    select one; the device's language still selects only an offered language;
  - `drafts-rule.test.ts` negative-tests production, an unknown host, an empty and a missing
    channel, and look-alike hosts.
- No `turbo.json` change and no new environment variable.
- `apps/frontend/scripts/import-legacy-locales.mjs` (new; run by hand, never by CI or tests):
  - reads `legacy/frontend-app/src/i18n/locales/<legacyCode>/*.json`;
  - for each key in a mapping table (`scripts/legacy-map.json`: spec Appendix B's A and B rows,
    minus `login.title`), writes the value into the new catalogue with provenance `legacy`;
  - marks as `draft` any value that equals its English, any Tamil key where the app and web
    copies disagree, and any key missing in legacy (e.g. Urdu `login.forgot*`);
  - **What runs once and what CI verifies.** The legacy JSON is read **only** by this script,
    when a language's catalogue is generated (phases 7 and 9). That is the spec's "read once, to
    generate entries". The script records each copied value in the provenance. CI then pins the
    catalogue to those recorded values inside apps/frontend's own suite (`i18n-catalogue.test.ts`),
    without reading `legacy/*`. This is the plan's reading of the spec's "generation check" under
    the owner's no-checks-on-legacy rule, and I am naming it to the architect at plan approval.
    The script's `--check` (regenerate in memory and diff) is a manual re-verification; its output
    is recorded in the thread at phases 7 and 9. It is not a CI step.
- `apps/frontend/scripts/i18n-review.mjs` (new): writes `locales/review/<lang>.md`, a table of
  key, English and translation for every `draft` key, plus table B's mappings as "to confirm".
  This is what the reviewer receives.
- `apps/frontend/tests/i18n-catalogue.test.ts` (new) checks that:
  - every catalogue file parses;
  - for every offered language, every key of the language (its own plural forms included) is
    present and not `draft`, unless `pending` names it (amended at PR #509's review, above);
  - every pending key is really missing or a draft, and appears in `locales/review/<lang>.md`;
  - `offered.json` parses to the one schema, and no language is offered unless it is in
    `languages.ts`;
  - every provenance entry names an existing key, and every `legacy` entry's value equals its
    recorded `value`;
  - placeholders (`{{x}}`, `<1>…</1>`) match English for every non-English entry.
- `apps/frontend/lib/i18n/resolve.test.ts`, `store.test.ts` (new).

#### Deliverables

- [ ] Resolution and the saved choice, with the legacy key mapping.
- [ ] The offering gate and the review-list generator.
- [ ] The legacy import script and its `--check`.
- [ ] The selector behind the flag.

#### Acceptance Criteria

- [ ] `resolve.test.ts` covers:
  - a saved choice wins;
  - `ac-language=tur` gives `tr` and is written under the new key;
  - `tml` gives `ta`;
  - device locales `tr-TR`, `ta-IN`, `ar-SA` and `in-ID` select their language when offered, and
    English when not;
  - an unknown stored code is ignored and still present in storage afterwards;
  - a storage read failure falls back to device detection.
- [ ] `i18n-catalogue.test.ts` is negative-tested: a fixture language with a draft key that is
  marked offered fails, a placeholder mismatch fails, and an offered language with a missing key
  not in its review list fails.
- [ ] The production build shows no Language row; where the draft switch shows drafts, it shows English only.
- [ ] The release note says this phase adds a native module (`expo-localization`): from here on,
  shipping needs a store build. Following the #466/#428 lessons, `tests/native-lazy-imports.test.ts`
  and `bundle-providers.test.ts` still pass.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

Unit tests as above. Manual: on web, set `localStorage['ac-language']='tur'` and reload. Phase 5
offers English only, so the screen stays English, while storage shows `ansari-language=tr` kept.

### Phase 6: Answers pin their own layout direction

**Dependencies**: Phase 4

#### Objective

Each answer lays out by its own script, on every platform and whatever the interface direction,
and the existing hand flips are retired in the same change. This is invisible in English and is
the precondition for the RTL interface.

#### Files to Create / Modify

- `apps/frontend/components/AnswerProse.tsx`:
  - the answer root gets `direction: answerDirection` (native) beside the existing `dir` (web);
  - `quote`/`quoteRtl` collapse into one logical style (`borderStartWidth`, `paddingStart`);
  - `listMarker`/`listMarkerRtl` collapse into one, with `row-reverse` removed and margins made
    start/end;
  - the rule-colour ternary becomes `borderStartColor`;
  - code blocks keep `direction: 'ltr'`.
- `apps/frontend/components/AnswerMessage.tsx`, `CitationChip.tsx`, `FootnoteGroup.tsx`: their
  physical sites become logical.
- `apps/frontend/components/AskedQuestion.tsx`, and the thread rows in `Sidebar.tsx`: text
  direction from the text's own script (`dir="auto"` on web, `writingDirection` from
  `answerDirection` on iOS, the mark on Android, as `pinDirection` does).
- `apps/frontend/tests/physical-direction.allow.ts`: remove the "phase 6" entries.
- `apps/frontend/components/AnswerProse.test.tsx`: new cases.

#### Deliverables

- [ ] The layout pin replaces the hand flips.
- [ ] Answer-internal styles converted.
- [ ] User-written text keeps its own direction.

#### Acceptance Criteria

- [ ] `AnswerProse.test.tsx` (jsdom) asserts that an Arabic answer's root carries `dir="rtl"`
  and its quote and list marker carry logical styles, with no `row-reverse`. It also asserts
  that an English answer has `dir="ltr"` with the same styles.
- [ ] Test scenario: an Arabic answer rendered under an RTL ancestor and under an LTR ancestor
  produces the same computed `direction` on the answer root. This shows the interface cannot
  change it.
- [ ] **Before/after images in the English interface:** an Arabic answer (quote and list) and an
  English answer with a scripture box, on desktop Chrome, phone width, the iOS Simulator, and a
  native iOS and Android build. They match.
- [ ] The physical-direction scan has no answer entries left.

#### Test Plan

jsdom component tests as above. Manual: the image set above.

### Phase 7: Right-to-left interface and the Arabic catalogue

**Dependencies**: Phases 5 and 6

#### Objective

The interface mirrors right-to-left on the web and on native, with the reload rules and the
explicit flips, and carries a complete Arabic catalogue. Arabic is offered to readers only when
its review clears; until then, the draft switch (phase 5) shows it.

#### Files to Create / Modify

- `apps/frontend/locales/ar/*.json` and `locales/ar/_provenance.json` (new):
  - the legacy entries come from `import-legacy-locales.mjs`;
  - the drafts (spec Appendix A, plus `login.title` and any phase 2–3 additions) are written by me
    and marked `draft`;
  - `locales/review/ar.md` is generated.
- `apps/frontend/public/index.html`: an inline script before any other script.
  - It reads `localStorage['ansari-language']`, or failing that `['ac-language']` mapped.
  - It accepts only a code in a **literal map in the script** (`{en:'ltr', …}`) and does nothing
    for anything else.
  - It sets `document.documentElement.lang` and `dir`.
  - There is no build-time injection: Expo substitutes only `%LANG_ISO_CODE%` and `%WEB_TITLE%`,
    and the dev server serves the same file.
  - `tests/prepaint-languages.test.ts` (new) parses the script out of `index.html` and checks
    that its literal map equals the offered codes from `offered.json`, with their directions from
    `languages.ts`. Offering a language without updating the script fails CI. The development
    flag is a runtime feature only: the pre-paint script never applies a draft language, so a
    flagged Arabic session on the web paints LTR for one frame. That is accepted, because it is
    development only.
- `apps/frontend/lib/i18n/direction.ts` (new) and `direction.web.ts`:
  - web: sets `<html lang dir>` on every change, live;
  - native: `forceRTL(dir === 'rtl')`, then the reload flow. The app, not the OS, decides
    direction: the `expo-localization` plugin is configured `supportsRTL: false`, so
    `allowRTL` is off and a device set to Arabic cannot flip the layout while Arabic is unoffered.
    `forceRTL` overrides `allowRTL` (RN: RTL is forced, or allowed and the device language is
    RTL). Android's manifest keeps `android:supportsRtl="true"`, without which nothing can mirror;
  - both export `useInterfaceDirection()` for the explicit flips.
- **Cold-start reconciliation, in `lib/i18n/boot.ts` (native).** After resolving the language,
  behind the splash: if its direction differs from `I18nManager.isRTL`, call `forceRTL(desired)`
  and `Updates.reloadAsync()` **once**, guarded by a one-shot `ansari-direction-reload` flag in
  storage so it cannot loop. If, after that attempt, the direction still differs (reload
  unavailable, or a prior failed reload), the app shows the offered language whose direction
  matches the current layout (English for LTR). `forceRTL` is already set, so the next launch is
  right. This covers:
  - first launch;
  - a legacy `ac-language` migration to an RTL language;
  - a choice saved when the reload then failed;
  - a reinstall where the OS kept the old RTL flag.

  Text and direction therefore never disagree on screen.
- `apps/frontend/app.config.test.ts`: two new prebuild pins in the existing real-prebuild
  harness (`app.config.test.ts:174-204`):
  - the generated Info.plist/manifest carry `expo-localization`'s RTL keys with `supportsRTL`
    false;
  - the Android manifest's `application` has `android:supportsRtl="true"`.

  This is the only automated native-config check possible on this machine. These native config
  changes need the store build that phase 5 already requires.
- `apps/frontend/components/LanguageSheet.tsx`: a direction-changing choice on native shows the
  confirm dialog ("Ansari will restart to switch to {language}"). It refuses while an answer is
  streaming, using `common.cantChangeLanguageWhileAnsariWritingAlert*`, read from the existing
  stream state in `app/chat/[id].tsx` through a small module store, `lib/i18n/busy.ts`. It also
  refuses when the save fails. Only after a successful save does it call `I18nManager.forceRTL`
  and `Updates.reloadAsync()` (expo-updates is a dependency). If the reload is unavailable or
  throws, it shows "Applies the next time you open Ansari".
- **Explicit flips** via `useInterfaceDirection()`:
  - `components/SidebarDrawer.tsx`: `translateX` from `-SIDEBAR_WIDTH` becomes the start side;
  - `components/EdgeSwipe.tsx`: the start edge;
  - `app/chat/[id].tsx`: the back swipe sign;
  - `components/SwipeToReveal.tsx`: the reveal sign;
  - `hooks/useSourcePanel.ts`: the end side;
  - the `chevron-left` back chevrons in `components/AuthPage.tsx`, `LegalPage.tsx` and
    `app/about.tsx` become a direction-aware chevron.

  A small `lib/i18n/flip.ts` holds the sign helper and its tests.
- `apps/frontend/components/LegalPage.tsx`: the document body gets `dir="ltr"` and `lang="en"`
  (web) and `direction: 'ltr'` (native). The bar and back control follow the interface.
- `apps/frontend/lib/auth/providers/google.web.tsx`: pass `locale: i18n.language` to
  `renderButton`. This is the only change there, and `google.web.test.tsx` asserts it.
- **No server sees the language.** `tests/no-language-sync.test.ts` (new) scans the app for any
  `/preferences` call and any request body naming `language`. It is negative-tested on a planted
  line. `lib/auth/context.test.tsx` gains cases showing that sign-in and sign-out leave the stored
  language untouched.
- **Screen-reader language:** `lang` on `<html>` (web), and `accessibilityLanguage` on each
  screen root (iOS) through `hooks/useScreenLandmark.ts`. The screens that use it today are
  `app/index.tsx`, `chat/[id].tsx`, `share/[id].tsx`, `about.tsx`, and `components/AuthPage.tsx`
  and `LegalPage.tsx` (AuthPage covers the account and reset screens). `app/+not-found.tsx`
  gets the prop directly. UIKit may not pass `accessibilityLanguage` down to descendants. The
  fallback, if VoiceOver ignores it, is the app-level locale: set the `AppleLanguages` user
  default to the interface language during the native reload, so the whole app's accessibility
  language follows.

**Carried into phase 7 (found in phases 5–6, or agreed with the architect, 2026-12-18/19):**

- **Android `supportsRtl`.** `expo-localization`'s plugin with `supportsRTL: false` also writes
  `android:supportsRtl="false"` into the manifest (`withExpoLocalization.js`,
  `setAndroidSupportsRtl`). A small local config plugin, ordered after it, sets it back to
  `"true"`; the prebuild pin above checks the result.
- **The web's locale context.** react-native-web compiles logical styles (`marginStart`, …) to
  physical sides from its own locale context, which only an element carrying `dir` or `lang`
  opens. So the RTL interface on the web sets `dir` and `lang` on an app-root RNW element, not
  only on `<html>`, or the phase 4 styles would not flip.
- **`cantChangeLanguage*`.** The two English keys arrive in `common` here, with their rows in
  `scripts/legacy-map.json` (table A).
- **`APPLE_CHOICE_COPY`.** Its getters become a plain function when the file is touched.
- **The iOS Simulator build profile** (main's five conditions): its own commit, build wiring
  only; a NEW `preview-simulator` profile (extends `preview`, `ios.simulator: true`), no change
  to an existing profile, channel or `runtimeVersion`; `eas-build.yml` maps it to the `preview`
  Environment, never production, and the profile choices gain only that value; a pin test and
  RELEASE.md's profile table change in the same commit; the PR says it adds iOS cloud builds.
- **The iPhone.** Besides the Simulator runs (brokered to the Mac Tower by the architect, with
  exact commands and commit), one session on the owner's own iPhone: VoiceOver in Arabic, the
  restart on a direction switch, and the feel. The architect gets the build ids and a short
  screen list.
- **Security's three wordings** ("Invalid email or password", the reset "If an account exists
  for …", `auth:providerEmailTaken`) go past the security architect before Arabic is offered.
  Arabic stays unoffered in this PR, so this gates the offering commit, not this phase.

#### Deliverables

- [ ] Web RTL: live switching and pre-paint.
- [ ] Native RTL: the reload flow and its guards.
- [ ] The explicit flips.
- [ ] Legal body pinned LTR.
- [ ] The complete Arabic catalogue and its review list.

#### Acceptance Criteria

- [ ] **Unit:**
  - `flip.test.ts` gives the correct sign per direction.
  - `LanguageSheet.test.tsx` covers four cases, with mocked `Updates` and `I18nManager`:
    - refused while busy;
    - refused on a failed save, with no `forceRTL` call;
    - on a confirmed reload, `forceRTL` is called after the save;
    - a same-direction switch makes no reload.
  - `boot.test.ts` (native branch, mocked `I18nManager`, `Updates` and storage) covers:
    - a mismatch calls `forceRTL` then one reload;
    - a mismatch on the second start, with the flag set, makes no reload and shows the language
      matching the layout;
    - a match makes no reload.
  - `prepaint-languages.test.ts` fails when `offered.json` gains a code the script's map lacks
    (negative test on a fixture).
  - An `index.html` script test (jsdom, evaluating the inline script) checks that `ar` sets
    `dir=rtl` and that an injected value such as `"><script>` or `xx` changes nothing.
- [ ] **Catalogue:** `i18n-catalogue.test.ts` passes for `ar`. Arabic is not in `offered.json`,
  and the test proves it cannot be added while drafts remain. `import-legacy-locales.mjs --check`
  is clean, with the output recorded in the thread.
- [ ] **Web, Arabic (flag on).** On desktop Chrome and the iOS Simulator (Safari) with idb:
  - first-paint screenshot with `dir=rtl`, taken on a local verification build whose
    `offered.json` and pre-paint map include `ar`. That build is not committed, because Arabic
    is not offered in this PR;
  - a live switch to Arabic, then open the drawer: it enters from the right. This shows the
    Reanimated worklet picked up the new direction with no reload;
  - layout mirrored; drawer, sources panel, swipe and chevrons flipped;
  - English answer LTR, Arabic answer RTL;
  - Terms and Privacy bodies LTR English;
  - no clipped or truncated text at phone width across the screen set.
- [ ] **Native, Arabic (flag on).** On an iOS build and an Android build:
  - ask, reload, mirrored; back to English the same way; Cancel changes nothing;
  - refused mid-stream;
  - edge swipe, drawer, back swipe and row swipe work mirrored;
  - answers keep their own direction;
  - VoiceOver and TalkBack read Arabic with an Arabic voice;
  - first launch with a stored `ac-language=ar` and Arabic flag-offered: comes up mirrored, by the
    cold-start reconciliation, with no LTR Arabic frame after the splash;
  - `textAlign` under RTL: the five `textStart`/`textEnd` sites sit at the start/end. This
    settles whether native already swaps physical values (phase 4).
- [ ] **Persistence on every platform:** the choice survives a full restart (web reload, native
  cold start), and sign-in and sign-out leave it unchanged (also unit-tested). The network log
  shows no request carrying the language (also scanned).
- [ ] **Bidi:** an English thread title in the Arabic "Delete {title}" label and toast renders in
  order, and a unit test asserts the isolates.
- [ ] **Plurals:** Arabic at 0, 1, 2, 5, 11 and 100 gives the right CLDR form in a unit test, on
  Hermes (iOS and Android), and on the web.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

Unit tests as above. Manual: the web and native runs above, with screenshots in the PR.

### Phase 8: Arabic interface typeface

**Dependencies**: Phase 7

#### Objective

When the interface is Arabic (and Urdu, in phase 9), Arabic-script interface text is set in a
bundled Arabic face rather than the system fallback, with no change in English. On the web the
face is fetched only while the interface needs it.

**Approach.** The `fonts` roles are used 73 times in 24 files, almost all inside module-level
`StyleSheet.create`. Moving them to a hook would touch every English surface. So the plan keeps
the **same role names and every call site**, and changes only what a name resolves to:

- **Web: same family name, scoped by `unicode-range`.** While the interface language needs it,
  `useAppFonts.web.ts` injects a `<style>` whose `@font-face` rules register the Noto faces under
  the existing family names (`Inter_400Regular`, …, `Literata_600SemiBold`) with an Arabic-script
  `unicode-range`. It removes the `<style>` when the language changes away. Latin glyphs keep
  Inter and Literata, and the browser fetches the Arabic face only for Arabic glyphs, only while
  the rule exists. In the English interface the rule does not exist, so nothing is fetched, even
  for an Arabic thread title.
- **Native: the role map is chosen once, at module load, by `I18nManager.isRTL`.** A native file
  has one face per family name, so aliasing Inter would lose Latin glyphs. Instead
  `constants/colors.ts`'s `fonts` resolves the interface roles (`body*`, `display*`) to the Noto
  names when `I18nManager.isRTL` is true. Native direction only changes across a reload, and
  after phase 7's cold-start reconciliation `isRTL` equals the interface direction, so the map is
  constant for the run. Arabic and Urdu share the Naskh faces, so direction alone picks the map.
  **What a reader sees for Latin text inside the Arabic interface on native.** I checked the
  `@expo-google-fonts` files themselves, by reading their `cmap` tables:
  `NotoSansArabic_400Regular.ttf`/`600SemiBold.ttf` (0.4.3) and
  `NotoNaskhArabic_400Regular.ttf`/`600SemiBold.ttf` (0.4.5) each carry all 52 Latin letters A–Z
  and a–z, the 10 ASCII digits, and 256 Arabic code points. So there is no fallback to the
  system face. An English thread title in the Arabic sidebar, the word "Ansari", or an email
  address is set in **Noto Sans Arabic's own Latin glyphs** (body roles), or Noto Naskh Arabic's
  (display roles). That is Noto's Latin design, close in weight and size to Inter but not Inter.
  On the web, the `unicode-range` scope keeps Latin in Inter and Literata, so the two platforms
  differ here. Both are recorded in the review, and the phase 8 screenshot set includes an English
  thread title in the Arabic sidebar on web and native so the owner can see it.
- **What doesn't change:** the `prose*` roles, which answers use, and `fonts.arabic` (Amiri) stay
  as they are in every language. The interface never changes how an answer is set. The About
  page's reading text uses `prose*`, so its Arabic glyphs fall back to the system face; that is
  noted in the review.

#### Files to Create / Modify

- `apps/frontend/package.json`: `@expo-google-fonts/noto-sans-arabic` (400, 500, 600, 700),
  `@expo-google-fonts/noto-naskh-arabic` (500, 600), and `subset-font` (devDependency, for the web
  build below).
- `apps/frontend/scripts/build-web-fonts.mjs` (new). It is the script the `index.html` comment
  already names but that does not exist. It subsets the Noto TTFs from those packages to their
  Arabic-script ranges as WOFF2 in `public/fonts/` (`NotoSansArabic_400Regular.woff2`, …), and
  `--check` verifies the committed files are current. The outputs are committed, like the
  existing faces. `package.json` gets a `build:fonts` script; it is run by hand when a face
  changes.
- `apps/frontend/hooks/useAppFonts.web.ts`: the injected, `unicode-range`-scoped rules, keyed by
  interface language.
- `apps/frontend/hooks/useAppFonts.ts`: registers the Noto faces only when `I18nManager.isRTL`.
- `apps/frontend/constants/colors.ts`: `fonts` picks the RTL role map at module load on native.
  The web map is unchanged.
- `apps/frontend/constants/colors.test.ts` (new or extended) and
  `hooks/useAppFonts.web.test.ts` (new).

#### Deliverables

- [ ] Web Arabic faces, injected only when needed.
- [ ] Native role map by direction.
- [ ] Committed subset WOFF2 files and their generator.
- [ ] Size measurement.

#### Acceptance Criteria

- [ ] **Unit:**
  - with `isRTL` false, `fonts` deep-equals today's map;
  - with `isRTL` true, the body and display roles resolve to the Noto names, and `prose*` and
    `arabic` are unchanged;
  - `useAppFonts.web.test.ts` (jsdom): no injected rule in English; a rule per role with the
    Arabic `unicode-range` in Arabic; the rule is removed when switching back.
- [ ] **No visible change in English:** before/after images of the phase 2–3 screen set on web
  and on a native build.
- [ ] **Web fetching:** with English active, the network log shows no Noto request, even with an
  Arabic thread title in the sidebar. With Arabic, Noto is fetched. Recorded in the thread.
- [ ] **Measured cost:** the IPA/APK size delta and the web export size delta are reported in the
  PR. If the native delta is above about 1.5 MB, the Naskh display weight is dropped (spec Open
  Question 9).
- [ ] **Look:** an Arabic interface screenshot set on web and native, with no clipped glyphs at
  existing line heights.
- [ ] `build-web-fonts.mjs --check` is clean, and typecheck, lint, test and build pass.

#### Test Plan

Unit tests as above. Manual: the network log, size measurement and screenshots above.

### Phase 9: Urdu, Tamil, Turkish, Bosnian, Indonesian and French

**Dependencies**: Phases 7 and 8

#### Objective

The remaining six languages, under standard codes, each with its legacy entries, its drafts and
its review list. Urdu is right-to-left by the same mechanism as Arabic. Urdu and Tamil get
interface faces.

#### Files to Create / Modify

- `apps/frontend/locales/{ur,ta,tr,bs,id,fr}/*.json` and `_provenance.json`, produced by
  `import-legacy-locales.mjs` with the legacy codes `ur`, `tml`, `tur`, `bs`, `id` and `fr`.
  The drafts are written by me. `locales/review/<lang>.md` is generated for each.
- `apps/frontend/lib/i18n/languages.ts`: the six entries.
- The interface faces:
  - **Urdu** uses the Arabic faces from phase 8 unchanged. It is RTL, so the native role map
    applies, and the web rules key on `ur` too.
  - **Tamil on the web:** Noto Sans Tamil (`@expo-google-fonts/noto-sans-tamil`, 400–700) is
    subset by `build-web-fonts.mjs` and injected under the existing family names with a Tamil
    `unicode-range` while the interface is Tamil.
  - **Tamil on native:** Tamil is LTR, so `isRTL` cannot pick its map at module load, and there is
    no synchronous store to read. Native Tamil therefore uses the system's Tamil face through
    per-glyph fallback. On Android that face is Noto Sans Tamil already; on iOS it is Tamil Sangam
    MN. This departs from the spec's Open Question 1 default ("bundle Noto Sans Tamil") on iOS
    only, and I am naming it to the architect at plan approval. The alternative is the 24-file
    stylesheet refactor phase 8 avoids.
- `scripts/legacy-map.json`: unchanged; the same keys apply to every language.

#### Deliverables

- [ ] Six complete catalogues and their review lists.
- [ ] Urdu RTL.
- [ ] Tamil and Urdu faces.

#### Acceptance Criteria

- [ ] `i18n-catalogue.test.ts` passes for all eight languages, and `--check` is clean.
- [ ] Urdu meets phase 7's web and native Arabic criteria.
- [ ] Tamil, Turkish, Bosnian, Indonesian and French: one screen per platform (web, iOS, Android)
  checked for clipping and glyph coverage, with the Tamil long strings at phone width on the
  sign-in sheet, the sidebar and the home screen.
- [ ] Device-locale detection for `tr-TR`, `ta-IN` and `in-ID` when offered, covered by the unit
  tests from phase 5 with these languages now present.
- [ ] The size deltas are updated in the PR.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

Catalogue test and unit tests as above; manual checks per platform as above.

**After phase 9, the owner's review.** `locales/review/*.md` (spec Appendix A as completed) goes
to the reviewer. A language moves into `offered.json` only in a later commit that marks its
drafts `reviewed`, made on the reviewer's corrections. Until then, production offers English only
and the draft switch (phase 5) shows every language.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| No Mac, Android SDK or idb on this machine; native and iOS-Simulator checks can't run here | Certain | High | Native builds through the existing EAS workflows (`eas-build.yml`). iOS Simulator + idb runs on the Mac Tower. How these checks are run is the owner's decision, put to them with this plan. Phases 4 and 6–9 do not pass until those images exist |
| Hermes lacks `Intl.PluralRules`, so English plurals break on device in stage 1 | Medium | High | Polyfill in phase 1, and the polyfill path is unit-tested with `PluralRules` deleted. Verified on native in the phase 4 stage 1 check |
| iOS swaps `textAlign: 'left'` under RTL and Android doesn't | High | Medium | No physical `textAlign` survives phase 4 (scan); `textStart`/`textEnd` are settled on device in phase 7's native RTL check |
| `I18nManager.forceRTL` before a failed save leaves mixed state | Low | High | Order: save, then `forceRTL`, then reload. Unit-tested |
| A literal escapes the catalogue | Medium | Low | Negative-tested scan. Review list for later additions |
| Typed interpolation can't be read from JSON (`resolveJsonModule` widens values) | Certain | Low | Generated literal types (`gen-i18n-types.mjs` in `gen:types`), proven by the type test (phase 1) |
| `lib/auth/api.ts` grows an import outside apps/auth's turbo inputs | Low | Medium | `api.ts` names keys as literals and imports nothing new. The apps/auth test already fails on an out-of-input import |
| The OS flips the layout for an unoffered RTL language (a device set to Arabic) | Medium | High | `supportsRTL: false` (no `allowRTL`); direction only by `forceRTL`; cold-start reconciliation; prebuild pins in `app.config.test.ts` |
| A live web direction switch leaves a Reanimated worklet on the old direction | Medium | Medium | Manual check in phase 7: live switch, then open the drawer |
| `accessibilityLanguage` at screen roots isn't inherited by VoiceOver | Medium | Medium | Fallback: the app-level `AppleLanguages` locale during the native reload |
| `expo-localization` and the RTL config need a store build | Certain | Medium | Stage 1 has no native change. Phase 5's release note says store build from there on |
| The faithful-copy check reads legacy only at generation (legacy is off-limits to checks) | Certain | Low | CI pins catalogue values to the recorded provenance values. `--check` is a manual re-verification at phases 7 and 9. Named to the architect |
| Mistranslation in drafts | Medium | Medium | No draft reaches readers: offering gate plus review list |

## Documentation Updates

- `codev/resources/arch.md`, "Frontend chat display": a new paragraph "Interface language and
  direction (#499)" covering:
  - the catalogue, typed keys and the namespaces;
  - provenance and the offering gate;
  - resolution order and the storage keys;
  - the web pre-paint script;
  - the native reload rule;
  - the explicit flips;
  - answers pinning their own layout direction (amending the #228 paragraph's note on
    hand-flipped quotes and lists);
  - the legal body pinned LTR;
  - the interface faces (web `unicode-range` injection under existing family names; the native
    role map chosen by `isRTL`);
  - the static web metadata exemption.

  The arch-critical map line for this section gains "interface language/direction".
- `codev/resources/lessons-learned.md`: lessons from the review phase.
- `apps/frontend/README.md`: how to add a string, run `i18n-review.mjs`, and use the development
  flag.
- The release notes say that phase 5 onward needs a store build.
