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
| **1. English** | 1–3 | runtime, then every string, then logical styles | none in English |
| **2. Arabic** | 4–7 | language choice; answer direction pin; right-to-left interface with the Arabic catalogue; Arabic interface type | Arabic offered only once its drafts are reviewed |
| **3. The rest** | 8 | Urdu, Tamil, Turkish, Bosnian, Indonesian, French | same gate per language |

Stage 1 ends at phase 3 and is **reviewable and shippable on its own**: no visible change, no
native module, and OTA-safe. At the end of phase 3 I will tell the architect that stage 1 is
ready, so a stage 1 PR can be opened then if they want one. Otherwise all phases are commits in
one PR, per the protocol.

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
  import it, and only the boot-time language resolver (phase 4) does.
- **apps/auth already pins the frontend auth client.** `apps/auth/tests/frontend-client.test.ts`
  runs `apps/frontend/lib/auth/api.ts` against the real service. `apps/auth/turbo.json` lists the
  frontend files it imports as inputs, and the test fails if the client imports a file outside
  them. So `lib/auth/api.ts` must not import the catalogue or i18next (phase 2).
- **better-auth codes.** better-auth 1.7.29's codes and English messages are in
  `@better-auth/core/dist/error/codes.mjs` (e.g. `INVALID_EMAIL_OR_PASSWORD: "Invalid email or
  password"`).
- **Platform tooling.** This machine has no Android SDK, Xcode or idb. See Risks and the
  verification note in phases 5–8.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "i18n runtime and typed English catalogue"},
    {"id": "phase_2", "title": "Every user-facing string in the English catalogue"},
    {"id": "phase_3", "title": "Logical start/end styles outside answers"},
    {"id": "phase_4", "title": "Language choice: detection, saved choice, offering gate, selector"},
    {"id": "phase_5", "title": "Answers pin their own layout direction"},
    {"id": "phase_6", "title": "Right-to-left interface and the Arabic catalogue"},
    {"id": "phase_7", "title": "Arabic interface typeface"},
    {"id": "phase_8", "title": "Urdu, Tamil, Turkish, Bosnian, Indonesian and French"}
  ]
}
```

## Phase Breakdown

### Phase 1: i18n runtime and typed English catalogue

**Dependencies**: None

#### Objective

Give the app a translation runtime that is English-only, synchronous and typed. One surface
(the shared chrome strings) runs through it end to end, proving the stack on every platform
before the bulk conversion.

#### Files to Create / Modify

- `apps/frontend/package.json`, `pnpm-lock.yaml`: add `i18next`, `react-i18next` and
  `@formatjs/intl-pluralrules`.
- `apps/frontend/locales/en/*.json` (new): the English catalogue, split into namespaces by
  surface: `common`, `home`, `chat`, `answer`, `sidebar`, `auth`, `account`, `about`, `errors`,
  `topics`. Phase 1 fills `common` only.
- `apps/frontend/lib/i18n/index.ts` (new):
  - initialises i18next **synchronously** at import (bundled resources, `initImmediate: false`,
    `lng: 'en'`, `fallbackLng: 'en'`, `interpolation.escapeValue: false`);
  - exports `useT()`, `t` and `Trans`;
  - imports nothing native.
- `apps/frontend/lib/i18n/plural-polyfill.ts` (new): loads `@formatjs/intl-pluralrules` only when
  `Intl.PluralRules` is missing, imported first by `lib/i18n/index.ts`.
- `apps/frontend/lib/i18n/types.d.ts` (new): `CustomTypeOptions` with `resources` typed from
  `locales/en/*.json`.
- `apps/frontend/lib/i18n/isolate.ts` (new): `isolate(text)` wraps interpolated user or
  reference text in U+2068/U+2069.
- The shared chrome strings move into `common` and are read through `useT()`: Back, Close, Menu,
  Cancel, Try again, Log in, Log out, Sign up, Copy, Share, Delete. They are used in
  `components/AuthPage.tsx`, `LegalPage.tsx`, `AccountChrome.tsx`, `ToastStack.tsx`,
  `SidebarDrawer.tsx`, `lib/notice.ts`, `app/about.tsx` and `app/index.tsx`.
- `apps/frontend/lib/i18n/i18n.test.ts` and `lib/i18n/types.test-d.ts` (new).

#### Deliverables

- [ ] Runtime initialised synchronously in English. Components work unchanged under vitest,
  because importing `lib/i18n` initialises it.
- [ ] Typed keys. **Decisive type test:** `// @ts-expect-error` on an unknown key, and on a key
  whose `{{placeholder}}` is not passed. If i18next 27's own types do not reject a missing
  interpolation value, `useT()` wraps `t` with a template-literal type that extracts placeholders
  from the English JSON, and the test proves the wrapper does reject it. `tsc` runs the test
  through the existing `typecheck` task.
- [ ] Plural support that works without native `Intl.PluralRules`.
- [ ] `isolate()` with tests.

#### Acceptance Criteria

- [ ] `pnpm --filter ansari-frontend typecheck`, `test` and `build` pass.
- [ ] The type test fails if either `@ts-expect-error` line becomes valid. This is shown once by
  removing the error and seeing `tsc` complain, and the result is recorded in the thread.
- [ ] English text is unchanged. The converted chrome strings match their old literals, pinned by
  a test that compares the old string list with `t()` output.

#### Test Plan

`lib/i18n/i18n.test.ts` (node env) covers:

- init is synchronous, so `t()` works on the first call;
- English plurals for 0, 1, 2 and 5 with `Intl.PluralRules` deleted, proving the polyfill path;
- `isolate()` wraps its text.

`types.test-d.ts` is checked by `tsc`. Existing component tests (`AuthSheet.test.tsx`,
`LegalPage.test.tsx` and the rest) pass unchanged.

### Phase 2: Every user-facing string in the English catalogue

**Dependencies**: Phase 1

#### Objective

Move every user-facing string into the English catalogue, as the spec defines it, with no
visible change, and add the scan that keeps it there.

#### Files to Create / Modify

- `apps/frontend/locales/en/*.json`: all namespaces filled.
- Every file with user-facing literals, per the spec-time AST scan:
  - `app/`: `+not-found.tsx`, `about.tsx`, `chat/[id].tsx`, `delete-account.tsx`,
    `forgot-password.tsx`, `index.tsx`, `privacy.tsx`, `terms.tsx`, `reset-password.tsx`,
    `share/[id].tsx`;
  - `components/`: `AccountChrome`, `AnswerMessage`, `AnswerProse`, `AuthPage`, `AuthSheet`,
    `BrassSendButton`, `ChatInput`, `CitationChip`, `ErrorFallback`, `FootnoteGroup`,
    `LegalPage` (chrome only), `MessageActionSheet`, `ReadingPage`, `SafetyCard`, `SearchField`,
    `Sidebar`, `SidebarDrawer`, `SourceFolio`, `SourcePanel`, `ThinkingLine`, `ToastStack`;
  - `lib/`: `chat-trace.ts`, `footnote-groups.ts`, `document-citations.ts` (the "Grade:" and
    "Qur'an" words only; reference data stays), `answer-text.ts` ("Sources:"), `link.ts`,
    `notice.ts`, `rail-search.ts`, `suggested-topics.ts`, `auth/errors.ts`, `auth/store.ts`,
    `api/mappers.ts` ("New conversation");
  - `constants/featured.ts`: descriptions and month names; titles stay.
- **Composite strings.** Strings built from fragments become one entry each:
  - `MessageActionSheet`'s `{noun}` sentences become separate Answer and Question entries;
  - `FootnoteGroup`'s "View {n} more {kind} sources" becomes one plural entry per kind;
  - `SourcePanel`'s "{n} source(s)" becomes a plural;
  - About's linked paragraphs use `<Trans>` with indexed tags.
- **`lib/auth/api.ts` and `app/delete-account.tsx`.** `AuthError` gains an optional `copy:
  {key, params}`, set for every fixed copy (`providerCopy`, `TOO_MANY`, `UNAVAILABLE`,
  `UNREACHABLE`, the fallbacks) and for the email-flow better-auth codes listed below. `message`
  keeps today's English text exactly. `api.ts` names keys as string literals and imports
  nothing new, so `apps/auth/turbo.json` inputs stay valid. `AuthSheet`, `forgot-password` and
  `reset-password` show `t(copy.key, copy.params)` when `copy` is set, and `message` otherwise.
  The better-auth codes:
  - `INVALID_EMAIL_OR_PASSWORD`, `USER_ALREADY_EXISTS`, `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`;
  - `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`, `INVALID_EMAIL`;
  - `INVALID_TOKEN`, `TOKEN_EXPIRED`;
  - apps/auth's `INVALID_RESET_TOKEN_MESSAGE` and `BANNED_USER`.
- `apps/auth/tests/frontend-client.test.ts`: new pins. For each code the service actually
  returns on the email flows (wrong password, duplicate email, short password, bad reset token),
  the client's `AuthError.message` equals the served message and `copy.key` is the expected key.
- `apps/frontend/lib/auth/copy-keys.test.ts` (new): each `copy.key`'s English catalogue value
  equals the `message` the same error carries. Together with the apps/auth pin, this makes the
  catalogue's English equal today's server text.
- `components/Sidebar.tsx`: search folding becomes `toLowerCase()` (Open Question 8). It is
  identical to today on an English host.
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
- [ ] No sentence is assembled from translated fragments.
- [ ] Interpolated user or reference text goes through `isolate()`: thread titles, the question,
  `{reference}`, `{email}`, `{name}`.
- [ ] The scan test, with its negative tests.
- [ ] The auth copy keys and their pins.

#### Acceptance Criteria

- [ ] **The scan has proven teeth.** `tests/i18n-literals.test.ts` walks the TS AST of every
  non-test `.ts`/`.tsx` under `app`, `components`, `hooks`, `lib` and `constants`. It flags:
  - JSX text with letters;
  - string literals in `accessibilityLabel`, `accessibilityHint`, `placeholder`, `label`,
    `title`, `subtitle`, `documentTitle`, `barTitle`, `content` and `aria-label`;
  - literal first arguments to `showToast`/`showNotice`/`announce`.

  It is negative-tested: a planted JSX text node and a planted `accessibilityLabel` literal (in
  in-memory sources) are flagged, and a near-miss (`testID="Send"`, a style string) is not. The
  test prints its hit counts: files scanned, nodes checked, exemptions used.
- [ ] Every Appendix A string of the spec is in the catalogue. A new string the scan finds that
  the spec did not list is added to Appendix A's review list (see phase 4's review file).
- [ ] **No visible change in English.** Before/after screenshots on desktop Chrome and at phone
  width, saved in the PR, for: home, chat (an answer with sources and a scripture box), the
  sidebar/drawer, the sources panel, the sign-in sheet (log in and sign up), About, Terms,
  delete account, forgot password and reset password. iOS-Simulator mobile web and native
  English screenshots are taken in the phase 3 stage 1 check.
- [ ] All existing tests pass. Their assertions on English text pass unedited; only imports
  change.
- [ ] typecheck, lint, test and build pass. The apps/auth suite passes with its new pins.

#### Test Plan

- Unit: the scan and its negative tests; `copy-keys.test.ts`; plural entries in English (1 and
  2+ sources).
- Integration: the apps/auth `frontend-client.test.ts` pins against the real service (pglite).
- Manual: the before/after screenshots above, compared side by side.

### Phase 3: Logical start/end styles outside answers

**Dependencies**: Phase 2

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
- `textAlign: 'left'`→`'auto'` where it is the natural alignment, `'right'` → the logical end.

`textAlign` gets special care. RN's iOS swaps `left` and `right` under RTL by default, while
react-native-web and Android do not. So no `textAlign` stays physical.

**Allowlisted, each with a `// physical-direction: <reason>` comment:**

- `BrassSendButton` (glint), `AnsariMarkBrass`, the `AmbientVideo` pan and `lib/script.ts`.
- The answer files, until phase 5 converts them: `AnswerProse`, `AnswerMessage`, `CitationChip`
  and `FootnoteGroup`. They are listed in the allowlist file with "phase 5" as the reason.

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
  for phases 1–3. Before (at the commit before phase 1) and after images of the phase 2 screen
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

### Phase 4: Language choice: detection, saved choice, offering gate, selector

**Dependencies**: Phase 3

#### Objective

The app resolves its language at start, saves the reader's choice on the device, and offers
only languages whose drafts are cleared. This phase is still left-to-right only: no non-English
language is offered yet, so production looks the same, and the selector is reachable under the
development flag.

#### Files to Create / Modify

- `apps/frontend/package.json`, `pnpm-lock.yaml`: add `expo-localization` `~58.0.5`.
- `apps/frontend/app.json`: the `expo-localization` plugin.
- `apps/frontend/lib/i18n/languages.ts` (new):
  - the language table: code, endonym, direction, and namespace loader;
  - `normalizeCode()`: `tur`→`tr`, `tml`→`ta`, `in`→`id`, matching on the language subtag;
  - `isOffered(code)`, read from `locales/offered.json`.
- `apps/frontend/locales/offered.json` (new): `["en"]`, a recorded fact, edited only when a
  language's review clears.
- `apps/frontend/locales/<lang>/_provenance.json` (new per language, from phase 6): each key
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
  Direction changes arrive in phase 6.
- `apps/frontend/components/Sidebar.tsx`: a "Language" row in the footer, rendered only when more
  than one language is offered, or when `EXPO_PUBLIC_I18N_ALL_LANGUAGES=1` (the development flag).
- `turbo.json` `globalEnv`: add `EXPO_PUBLIC_I18N_ALL_LANGUAGES`. Strict env mode needs it; it is
  derived the four ways arch-critical requires.
- `apps/frontend/scripts/import-legacy-locales.mjs` (new; run by hand, never by CI or tests):
  - reads `legacy/frontend-app/src/i18n/locales/<legacyCode>/*.json`;
  - for each key in a mapping table (`scripts/legacy-map.json`: spec Appendix B's A and B rows,
    minus `login.title`), writes the value into the new catalogue with provenance `legacy`;
  - marks as `draft` any value that equals its English, any Tamil key where the app and web
    copies disagree, and any key missing in legacy (e.g. Urdu `login.forgot*`);
  - **The faithful-copy check has two halves.** In CI, `i18n-catalogue.test.ts` (apps/frontend's
    own suite) checks that every `legacy` entry's catalogue value equals the `value` recorded in
    its provenance. Reading the legacy JSON itself is the script's `--check`, which regenerates
    the provenance in memory and diffs it. The owner's rule bars checks and tests on `legacy/*`,
    so `--check` runs by hand at each phase that touches catalogues (6 and 8), and its output is
    recorded in the thread. This is how the plan reads the spec's "generation check … inside
    apps/frontend's own suite" under that rule. If the architect wants the legacy read in CI
    instead, it is a one-line move.
- `apps/frontend/scripts/i18n-review.mjs` (new): writes `locales/review/<lang>.md`, a table of
  key, English and translation for every `draft` key, plus table B's mappings as "to confirm".
  This is what the reviewer receives.
- `apps/frontend/tests/i18n-catalogue.test.ts` (new) checks that:
  - every catalogue file parses;
  - every offered language has every English key, and none is `draft` at the time it was
    offered. "At the time it was offered" is recorded in `offered.json` as `{code, since}` with
    the key set at that time;
  - after offering, every missing or `draft` key appears in `locales/review/<lang>.md`;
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
- [ ] The production build shows no Language row; with the flag, it shows English only.
- [ ] The release note says this phase adds a native module (`expo-localization`): from here on,
  shipping needs a store build. Following the #466/#428 lessons, `tests/native-lazy-imports.test.ts`
  and `bundle-providers.test.ts` still pass.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

Unit tests as above. Manual: on web, set `localStorage['ac-language']='tur'` and reload. Phase 4
offers English only, so the screen stays English, while storage shows `ansari-language=tr` kept.

### Phase 5: Answers pin their own layout direction

**Dependencies**: Phase 3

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
- `apps/frontend/tests/physical-direction.allow.ts`: remove the "phase 5" entries.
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

### Phase 6: Right-to-left interface and the Arabic catalogue

**Dependencies**: Phases 4 and 5

#### Objective

The interface mirrors right-to-left on the web and on native, with the reload rules and the
explicit flips, and carries a complete Arabic catalogue. Arabic is offered to readers only when
its review clears; until then, the development flag shows it.

#### Files to Create / Modify

- `apps/frontend/locales/ar/*.json` and `locales/ar/_provenance.json` (new):
  - the legacy entries come from `import-legacy-locales.mjs`;
  - the drafts (spec Appendix A, plus `login.title` and any phase 2 additions) are written by me
    and marked `draft`;
  - `locales/review/ar.md` is generated.
- `apps/frontend/public/index.html`: an inline script before any other script.
  - It reads `localStorage['ansari-language']`, or failing that `['ac-language']` mapped.
  - It accepts only a code in a literal list and an `offered` literal written at build. The build
    script injects `locales/offered.json` so the script can't offer what the app doesn't.
  - It sets `document.documentElement.lang` and `dir`.
- `apps/frontend/lib/i18n/direction.ts` (new) and `direction.web.ts`:
  - web: sets `<html lang dir>` on every change, live;
  - native: `I18nManager.allowRTL(true)` and `forceRTL(dir === 'rtl')`, then the reload flow;
  - both export `useInterfaceDirection()` for the explicit flips.
- `apps/frontend/app.json`: `extra.supportsRTL: true`, plus the `expo-localization` plugin option
  `supportsRTL: true`; Android `supportsRtl`. This changes native config, so it needs the store
  build that phase 4 already requires.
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
- **Screen-reader language:** `lang` on `<html>` (web), and `accessibilityLanguage` on each
  screen root (iOS) through `hooks/useScreenLandmark.ts`. The screens that use it today are
  `app/index.tsx`, `chat/[id].tsx`, `share/[id].tsx`, `about.tsx`, and `components/AuthPage.tsx`
  and `LegalPage.tsx` (AuthPage covers the account and reset screens). `app/+not-found.tsx`
  gets the prop directly.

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
  - An `index.html` script test (jsdom, evaluating the inline script) checks that `ar` sets
    `dir=rtl` and that an injected value such as `"><script>` or `xx` changes nothing.
- [ ] **Catalogue:** `i18n-catalogue.test.ts` passes for `ar`. Arabic is not in `offered.json`,
  and the test proves it cannot be added while drafts remain. `import-legacy-locales.mjs --check`
  is clean, with the output recorded in the thread.
- [ ] **Web, Arabic (flag on).** On desktop Chrome and the iOS Simulator (Safari) with idb:
  - first-paint screenshot with `dir=rtl`;
  - layout mirrored; drawer, sources panel, swipe and chevrons flipped;
  - English answer LTR, Arabic answer RTL;
  - Terms and Privacy bodies LTR English;
  - no clipped or truncated text at phone width across the screen set.
- [ ] **Native, Arabic (flag on).** On an iOS build and an Android build:
  - ask, reload, mirrored; back to English the same way; Cancel changes nothing;
  - refused mid-stream;
  - edge swipe, drawer, back swipe and row swipe work mirrored;
  - answers keep their own direction;
  - VoiceOver and TalkBack read Arabic with an Arabic voice.
- [ ] **Bidi:** an English thread title in the Arabic "Delete {title}" label and toast renders in
  order, and a unit test asserts the isolates.
- [ ] **Plurals:** Arabic at 0, 1, 2, 5, 11 and 100 gives the right CLDR form in a unit test, on
  Hermes (iOS and Android), and on the web.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

Unit tests as above. Manual: the web and native runs above, with screenshots in the PR.

### Phase 7: Arabic interface typeface

**Dependencies**: Phase 6

#### Objective

When the interface is Arabic, the body/utility and display roles are set in a bundled Arabic
interface face rather than the system fallback. On the web it is fetched only when needed.

#### Files to Create / Modify

- `apps/frontend/package.json`: `@expo-google-fonts/noto-sans-arabic` (400, 500, 600, 700) and
  `@expo-google-fonts/noto-naskh-arabic` (600, display).
- `apps/frontend/constants/colors.ts`:
  - `fonts` becomes `fontsFor(language)`; English returns today's map unchanged;
  - `useFonts()` reads the interface language;
  - `fonts.arabic` (Amiri) and the prose faces used inside answers stay as they are.
- Every caller of `fonts.body*`/`fonts.display*` outside answers moves to `useFonts()`. The plan
  inventories them with `rg "fonts\.(body|display)" app components`.
- `apps/frontend/hooks/useAppFonts.ts`: registers the Arabic faces only when the interface is
  Arabic or Urdu.
- `apps/frontend/hooks/useAppFonts.web.ts`: declares the Arabic `@font-face` rules only when
  active.

#### Deliverables

- [ ] Language-aware font roles.
- [ ] Conditional registration and fetching.
- [ ] Size measurement.

#### Acceptance Criteria

- [ ] **Unit:** `fontsFor('en')` deep-equals today's `fonts`, and `fontsFor('ar')` resolves the
  body and display roles to the Arabic faces.
- [ ] **Web:** with English active, the network log shows no Noto request; with Arabic, it does.
  Recorded in the thread.
- [ ] **Measured cost:** the IPA/APK size delta and the web export size delta are reported in the
  PR. If the native delta is above about 1.5 MB, the display weight is dropped (spec Open
  Question 9).
- [ ] **Look:** an Arabic interface screenshot set on web and native, with no clipped glyphs at
  existing line heights.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

Unit test of `fontsFor`. Manual: the network log, size measurement and screenshots above.

### Phase 8: Urdu, Tamil, Turkish, Bosnian, Indonesian and French

**Dependencies**: Phases 6 and 7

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
  - `constants/colors.ts` `fontsFor`: Urdu uses the same Naskh faces as Arabic; Tamil uses
    `@expo-google-fonts/noto-sans-tamil` (400, 500, 600, 700);
  - `useAppFonts.ts` and `useAppFonts.web.ts`: conditional, as for Arabic;
  - `package.json`: the Tamil face.
- `scripts/legacy-map.json`: unchanged; the same keys apply to every language.

#### Deliverables

- [ ] Six complete catalogues and their review lists.
- [ ] Urdu RTL.
- [ ] Tamil and Urdu faces.

#### Acceptance Criteria

- [ ] `i18n-catalogue.test.ts` passes for all eight languages, and `--check` is clean.
- [ ] Urdu meets phase 6's web and native Arabic criteria.
- [ ] Tamil, Turkish, Bosnian, Indonesian and French: one screen per platform (web, iOS, Android)
  checked for clipping and glyph coverage, with the Tamil long strings at phone width on the
  sign-in sheet, the sidebar and the home screen.
- [ ] Device-locale detection for `tr-TR`, `ta-IN` and `in-ID` when offered, covered by the unit
  tests from phase 4 with these languages now present.
- [ ] The size deltas are updated in the PR.
- [ ] typecheck, lint, test and build pass.

#### Test Plan

Catalogue test and unit tests as above; manual checks per platform as above.

**After phase 8, the owner's review.** `locales/review/*.md` (spec Appendix A as completed) goes
to the reviewer. A language moves into `offered.json` only in a later commit that marks its
drafts `reviewed`, made on the reviewer's corrections. Until then, production offers English only
and the development flag shows every language.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| No Mac, Android SDK or idb on this machine; native and iOS-Simulator checks can't run here | Certain | High | Native builds through the existing EAS workflows (`eas-build.yml`). iOS Simulator + idb runs on the Mac Tower. I will ask the architect at plan approval how to reach it. Phases 3 and 5–8 do not pass until those images exist |
| Hermes lacks `Intl.PluralRules`, so English plurals break on device in stage 1 | Medium | High | Polyfill in phase 1, and the polyfill path is unit-tested with `PluralRules` deleted. Verified on native in the phase 3 check |
| iOS swaps `textAlign: 'left'` under RTL and Android doesn't | High | Medium | No physical `textAlign` survives phase 3 (scan). Native RTL check in phase 6 |
| `I18nManager.forceRTL` before a failed save leaves mixed state | Low | High | Order: save, then `forceRTL`, then reload. Unit-tested |
| A literal escapes the catalogue | Medium | Low | Negative-tested scan. Review list for later additions |
| i18next's types don't reject missing interpolation values | Medium | Low | Template-literal wrapper in `useT()`, proven by the type test |
| `lib/auth/api.ts` grows an import outside apps/auth's turbo inputs | Low | Medium | `api.ts` names keys as literals and imports nothing new. The apps/auth test already fails on an out-of-input import |
| `expo-localization` and the RTL config need a store build | Certain | Medium | Stage 1 has no native change. Phase 4's release note says store build from there on |
| The faithful-copy check isn't in CI (legacy is off-limits to checks) | Certain | Low | `--check` run by hand at phases 6 and 8, with its output in the thread. The catalogue test still checks shape and placeholders in CI |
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
  - `fontsFor`.

  The arch-critical map line for this section gains "interface language/direction".
- `codev/resources/lessons-learned.md`: lessons from the review phase.
- `apps/frontend/README.md`: how to add a string, run `i18n-review.mjs`, and use the development
  flag.
- The release notes say that phase 4 onward needs a store build.
