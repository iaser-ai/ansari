# Review: apps/frontend in eight languages, with right-to-left (#499)

## Summary

The app now has an i18n runtime with a typed English catalogue, logical start/end layout, the
choice of language (device, saved, legacy migration), a right-to-left interface on web, iOS and
Android, answers that pin their own direction, Arabic-script and Tamil interface faces, and
catalogues for all eight languages. It shipped in 9 plan phases over two PRs: stage 1 (phases
1–4, English only, no visible change) was PR #502, merged 2026-12-18; this PR carries phases 5–9.
**No language but English is offered yet.** Every other catalogue holds drafts awaiting the
owner's reviewers (`locales/review/<lang>.md`), so production looks as it does today; drafts are
shown only on development, preview and staging builds.

## Spec Compliance

- [x] **The English catalogue is complete** (phases 1–3). `tests/i18n-literals.test.ts` on the
  AST; last run 158 files, 87,878 nodes, 142 hits under 17 exemptions, 0 open; a stale exemption
  fails. Negative-tested on 10 planted cases and on the real tree. Rules were widened beyond the
  plan (any prose-shaped literal, JSX expression children, fragment sentences, `Alert.alert`
  buttons) after a real run showed what the plan's rules missed.
- [x] **Typed keys** (phase 1). `lib/i18n/types.test-d.ts`: an unknown key, a missing value and a
  wrong name fail `tsc`; each `@ts-expect-error` removed in turn made `tsc` fail.
- [x] **No physical direction outside the allowlist** (phase 4). `tests/physical-direction.test.ts`,
  2 exemptions with reasons, plus the `animated` and `corner` rules; negative-tested.
- [x] **No visible change in English after stage 1** (phases 1–4, PR #502). Web desktop and phone:
  75 before | after pairs. iOS Simulator Safari, native iOS and native Android: the Mac Tower's
  runs on PR #502 (comments of 2026-12-18 12:35 and 13:22). One deliberate change: three
  accessibility labels that read "Other sources sources" were corrected.
- [x] **Answers look the same in the English interface after stage 2** (phase 6). Web: 5 pairs,
  0 differing pixels. Native: the Mac's stage 2 run of `42db8fe6` found answers keeping their own
  direction on iOS and Android.
- [x] **Catalogue parity** (phase 5, tightened at PR #509's review). `tests/i18n-catalogue.test.ts`:
  offering a language with a draft or a missing key, in its own plural forms, fails; after
  offering, a later key must be named in `pending` and in the review list, and it reads in
  English (drafts are not registered in a build that does not show them).
- [x] **Provenance** (phases 5, 7, 9). Each `legacy` entry records its legacy value, pinned by the
  suite without reading `legacy/*`; `import-legacy-locales.mjs <lang> --check` re-reads the legacy
  JSON by hand: 0 differences for all seven languages.
- [x] **Arabic on the web** (phases 7–8). `<html lang="ar" dir="rtl">` at first paint (bundle
  held, `#root` empty), mirrored layout and flips, Terms/Privacy LTR English; desktop Chrome and
  Simulator Safari (Mac run). No clipping found at phone width after the stage 2 fixes.
- [x] **Arabic on native** (phase 7, stage 2 fixes). Mac runs at `42db8fe6` and `a93d4699`: restart
  into mirrored Arabic and back, refusal during a streaming answer (with an Arabic button), drawer,
  row swipe and back swipe mirrored on iOS; answers keep their direction. Android's edge swipe was
  inconclusive on the emulator (it competes with the system back gesture). VoiceOver/TalkBack with
  an Arabic voice: **pending, on the final pair** (below).
- [x] **Persistence** (phases 5, 7). Choice survives restart on every platform (Mac runs; web
  check); `ac-language=tur` → `tr` (web check and `resolve.test.ts`); sign-in/out leave it alone
  (`context.test.tsx`); nothing is sent (`tests/no-language-sync.test.ts`).
- [x] **Language detection** (phase 9). `lib/i18n/boot-offered.test.ts` offers all eight in a mock
  and boots on the real catalogues: `tr-TR`, `ta-IN`, `in-ID`, `id-ID`, `bs-BA`, `fr-CA` start in
  their language; an unoffered device language gets English (`resolve.test.ts`).
- [x] **Plurals** (phases 1, 7, 9). Unit tests for Arabic 0/1/2/5/11/100, Bosnian, French and
  Indonesian, with the polyfill proven necessary. Hermes on device: Arabic counts seen right on
  iOS and Android in the Mac runs ("7 · المصادر", "8 · المصادر").
- [x] **Bidi isolation** (phase 2). `isolateText` in "Delete {{title}}" and the other sentences
  that embed a value; `reading-surfaces.test.ts` asserts the isolates.
- [ ] **Stage 3** (phase 9): catalogues complete for all six; the Mac's run at `fec0983f` passed
  Urdu restart, mirroring, gestures and refusal, Tamil on all three platforms, and the four Latin
  languages' drawers and shelves. **Open:** the Android Urdu sign-in title (cause not found, a
  diagnostic proposed), and a device check of this round's fixes (disclaimer, Safari Urdu drawer,
  field sides).
- [x] **Owner-facing review** (phases 5, 7, 9). `locales/review/<lang>.md` for all seven
  languages; no language with drafts is offered (`offered.json` is `{"en": {}}`), and the drafts
  rule fails closed in production builds.

## Deviations from Plan

- **`offered.json` holds `pending`, not `baseline`** (PR #509 review): see Consultation Feedback.
  Drafts are also no longer registered at all in a build that does not show them.
- **Stage 1 shipped as its own PR (#502)** and I merged it on the owner's word, relayed by the
  architect; the plan had said I would not merge it.
- **No `EXPO_PUBLIC_I18N_ALL_LANGUAGES` flag.** On the architect's decision (phase 1 thread entry),
  drafts are shown by a fail-closed rule instead (`lib/i18n/drafts-rule.ts`): native `__DEV__` or
  the `development`/`preview` channel, web the staging API host or localhost. The spec and plan
  wording were updated in phase 5.
- **Account sync was cut** before the plan (architect): the language is saved on the device only.
- **Phase 3:** `SERVER_COPY` keys a server message by code AND exact English, not code alone,
  because two codes each arrive with two different messages.
- **Phase 4:** animated styles use CSS's logical names, because Reanimated on the web skips
  react-native-web's preprocessing; `roundedTop` moved to `borderStart{Start,End}Radius` after
  review found the static family outranks the animated one on native.
- **Phase 8 (web only):** `Literata_500Medium` serves both a display role and a prose role, so a
  bold Arabic word inside an answer is set in Naskh 500 while the interface is Arabic.
- **Phase 9:** Tamil on native uses the system face, as the plan said; the web bundles a Noto Sans
  Tamil subset. 11 drafted suggestion questions were shortened to fit the chip at 390 px, each with
  a reviewer note.
- **Stage 2 fixes from the device runs** (not in the plan): the drawer row's gutter for a title in
  the other script, the composer's direction, the Sources heading split into three texts (Android
  lost the count; root cause unconfirmed, trigger removed, re-run passed), translated alert
  buttons, non-interface text aligned by its own script, the footer on one line or stacked, the
  first-strong rule for every non-answer text, the busy window during the paced reveal, and
  `constants/text-align.ts`'s double swap (below).
- **`constants/text-align.ts` was wrong from phase 4 to the stage 2 re-run.** It swapped
  `'left'`/`'right'` under RTL, and React Native swaps them again. Fixed at `fec0983f`: native
  values are plain, and `alignTo` places the folio's verse by its own script. Three sites, not
  the five the thread once counted.

## Consultation Feedback

Gemini's lane was skipped in every round (`agy` CLI not installed): its verdicts are `COMMENT`
with `LANE_SKIPPED`, no concerns. No `CONSULT_ERROR`. No review per plan phase ran (the project
default).

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: the drawer should enter from the start → **Addressed**.
- **Concern**: a failed save vs a native direction reload → **Addressed**: refused with a note.
- **Concern**: the endpoint is `/api/v2/preferences` → **Addressed** (later moot: sync was cut).
- **Concern**: the web-font criterion was untestable → **Addressed**: network-log criterion, binary
  delta measured with a budget.
- **Concern**: an unknown server value → **Addressed** (moot after the cut).
- **Concern**: cut the account sync → **Rebutted** in the spec (the issue asked for it); the
  architect then cut it.

#### Claude (REQUEST_CHANGES)
- **Concern**: `AnswerProse` already hand-flips; double-flip risk → **Addressed**: the answer pin
  replaced the flips in phase 6.
- **Concern**: stage 1 could change Arabic answers in English → **Addressed**: answer styles moved to
  stage 2, with a before/after criterion.
- **Concern**: reused entries unreviewed; `login.title` wrong → **Addressed**: tables A and B
  reviewed; "Welcome back" a draft everywhere.
- **Concern**: length/clipping in Arabic → **Addressed**: phone-width criterion.
- **Concern**: one later English key would de-offer every language → **Addressed**: gate at first
  offering, review list after.
- **Concern**: the Language control with only English offered → **Addressed**: hidden in production.
- **Concern**: pre-paint hardening → **Addressed**: literal list only.
- **Concern**: native binary bloat; search case-folding; `accessibilityLanguage` → **Addressed**
  (budget 1.5 MB, locale-invariant folding, Open Question 7).
- **Concern**: cut the account sync → as Codex.

#### Gemini
- Lane skipped (COMMENT, no concerns).

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: non-English loading undefined → **Addressed**: static imports, synchronous switch.
- **Concern**: two `offered.json` schemas → **Addressed**: one schema with `baseline`.
- **Concern**: native cold-start direction → **Addressed**: `supportsRTL: false` plus a one-shot
  reconciliation.
- **Concern**: English in `index.html`/`site.webmanifest` → **Addressed**: documented exemption.
- **Concern**: provenance check unsettled → **Addressed**: recorded values pinned in CI; legacy read
  only by the hand-run script (owner's no-checks-on-legacy rule).
- **Concern**: web font assets unspecified → **Addressed**: `build-web-fonts.mjs` with `--check`.
- **Concern**: pre-paint injection → **Addressed**: literal map pinned by a test.
- **Concern**: persistence/sign-in/no-server scenarios → **Addressed**.
- **Concern**: redundant `turbo.json` edit → **Addressed**: dropped.

#### Claude (REQUEST_CHANGES)
- **Concern**: typed interpolation from JSON → **Addressed**: generated literal types.
- **Concern**: nonexistent `showToast` → **Addressed**: the real notice APIs.
- **Concern**: no cross-platform logical `textAlign` → **Addressed** with `constants/text-align.ts`;
  its native swap was the plan's guess "to be settled on device", and it was wrong (see
  Deviations).
- **Concern**: font refactor blast radius → **Addressed**: role map at load, `unicode-range` on web.
- **Concern**: phase 2 too big → **Addressed**: split, 9 phases.
- **Concern**: native config pins; `accessibilityLanguage`; Reanimated on a live web switch →
  **Addressed**.

#### Gemini
- Lane skipped (COMMENT, no concerns).

### PR Phase (Round 1, PR #509 at `c799d367`)

#### Codex (REQUEST_CHANGES)
- **Concern**: device validation unfinished (VoiceOver/TalkBack, phase 9 native, IPA/APK delta) →
  **N/A here**: the Mac's final run at `fec0983f` is out, as the PR body states; its findings
  land as commits on the PR. The size delta needs the EAS build pages (no EAS login on this
  machine) and is asked of the architect.
- **Concern**: a stale RTL flag in production with only English offered shows English in a
  mirrored layout if the one restart is unavailable → **Addressed** as documentation and a test,
  not a behaviour change: `direction.ts` states the case, `boot.test.ts` pins it (English this
  run, `forceRTL(false)` for the next). Showing a draft right-to-left language to fill the gap
  would break the offering promise; the case needs a preview install replaced by a production one.
- **Concern**: web font rules installed in a passive effect → **Addressed** (fix 5 below).

#### Claude (COMMENT)
- **Concern**: the offering gate skips language-only plural forms → **Addressed** (fix 1).
- **Concern**: two comments in `Sidebar.tsx` separated from their code → **Addressed**: moved back,
  and `openLanguage` has its own comment.
- **Concern**: the Google button does not redraw on a language change → **Addressed** (fix 6b).
- **Concern**: the rail's endonym lacks `writingDirection`/`accessibilityLanguage` → **Addressed**.

#### Gemini
- Lane skipped (COMMENT, no concerns).

### PR #509 integration review (architect, two lanes and security)

All **Addressed**:
1. **Plural forms escaped the gate.** It now iterates the language's own keys (`languageKeys`).
   Regression test: French `_many` a draft with `_one`/`_other` reviewed fails; on the real tree
   Arabic's `answer:viewMore_few` is among the problems. Mutation (back to English's keys) fails 6.
2. **A thin baseline passed.** `baseline` is replaced by `pending`, which NAMES the keys an offered
   language may hold as drafts; the offering commit writes `[]`. A draft passes only by being
   named, never by being left out, and a review listing alone is no licence (test). A pending key
   that is reviewed, unlisted or not a key fails.
3. **A draft in an offered language showed the draft.** `lib/i18n/index.ts` registers only English
   and offered languages minus their pending keys; `registerDrafts()` adds everything at boot in a
   drafts build only. `lib/i18n/reviewed-resources.test.ts` shows both builds (mutation caught);
   `boot.test.ts` shows registration happens only with drafts, before the language is chosen.
4. **README vs test.** The test is kept (every language complete). `scripts/i18n-sync.mjs` drafts a
   new key in all seven languages, keeps `pending`, removes dropped keys and regenerates the review
   lists; README, arch.md and the plan say so. Tests: the sync on a fixture, the sync changing
   nothing on the real tree, and every review list current.
5. **Web font rules after first paint.** Installed from i18next's `languageChanged`, which fires
   inside `changeLanguage`, before the gate opens and before a live switch re-renders. Test with
   no hook rendered; mutation caught.
6. **Security:** (a) "no Ansari server", and Google's `locale` named, in the test, arch.md and the
   PR body; (b) the Google button redraws on the language (test, mutation caught); (c) the scan is
   described as a tripwire.
7. **Small:** `Direction` declared once (`pin-direction.ts`); the pre-paint script falls back to
   `navigator.language` as `device.web.ts` does (test); the restart-rule sentence in `direction.ts`
   and the font-map comment in `constants/colors.ts`.

### Final device run at `fec0983f` (Mac Tower; architect's disposition on PR #509)

1. **French/Turkish (and Bosnian/Indonesian) footer stacked** → **Rebutted: the rule working.**
   Shaped with HarfBuzz in the rail's face (Inter Medium, 12 px, two `·`, four 5 px gaps): English
   140 px; Turkish 274, Indonesian 284, Bosnian 284, French 363, against a 226 px row at 390 px.
   None fits, so each stacks; the screen list's expectation was wrong.
2. **Home disclaimer cut off in five languages** → **Addressed.** Its wrapper animated a fixed
   one-line height (15); the text is now laid out in an absolute, full-width measure box and the
   wrapper animates its measured height. Audit of other one-line texts: the clamped translated
   ones (About and legal bar titles) end in an ellipsis and fit in all eight (Mac A3 passed).
3. **Web Urdu drawer at the left (Safari)** → **Addressed.** No code keys on `'ar'`. The root View
   passed `lang` with `dir`, and react-native-web's locale context takes direction from `lang`,
   guessing from `Intl.Locale(lang).maximize().script`; a Nastaliq script code (`Aran`) is not on
   its list. The root now carries `dir` alone (`tests/web-root-locale.test.ts`, which reproduces
   the trap with a Nastaliq-maximizing `Intl.Locale`). Not yet seen in Safari after the fix.
4. **Android Urdu sign-in sheet without a title** → **Open: cause not found.** Ruled out: glyph
   coverage (HarfBuzz shapes "خوش آمدید" with no `.notdef` in Noto Naskh Arabic 600 and Noto Sans
   Arabic), the catalogue (same draft handling as Arabic, which shows its title on Android), and
   the component (shared with Arabic). No Android toolchain here. Proposed: a diagnostic on the
   next Android build (the title in the body face, and its laid-out size).
5. **Urdu placeholders on the wrong side** → **Addressed.** `pinFieldDirection` now gives Android a
   physical `textAlign` too (React Native maps it to `Gravity.LEFT/RIGHT`; Android makes a password
   field left to right otherwise), and the sign-in fields and the search field take it as the
   composer does. `tests/field-direction.test.ts` holds every `TextInput` to it.
6. **Urdu restart dialog stacks its buttons on iOS** → **N/A** (the system's alert).
7. **Restart allowed at 1200 of 1209 characters** → **Examined.** The rule compares the revealed
   text with the STREAMED text, which has its `[N]` markers stripped; the persisted answer brings
   them back at the hand-off. So an answer whose streamed text is all on screen still grows by a
   few characters, and a switch then cuts nothing. Tests: busy at 1200/1209 and 1208/1209 of the
   streamed text; idle when it is all revealed although the raw answer is longer. To confirm on the
   device: whether that answer had citation markers.

**Sizes.** The APK grew by 1,493,760 bytes from stage 1 to `fec0983f`. Its fonts grew by exactly
the two Arabic packages' 13 TTFs, 2,548,904 bytes uncompressed (Noto Sans Arabic's 9 weights and
Noto Naskh Arabic's 4), of which the app uses 6 (1,177,236 bytes). Importing one face at a time
drops the other 7 (1,371,668 bytes). The rest of the growth is the JS bundle (catalogues and code).
**The display weight stays**: with the Arabic faces at 1,177,236 bytes uncompressed, the faces are
under the spec's 1.5 MB line. The same index import was already shipping every Inter, Literata and
Amiri weight (11,924,080 bytes for 11 faces of 3,312,984), so the fix also takes about 8.6 MB of
unused TTFs out of every build; the measured APK delta needs the next build. That part is its own
commit, because it changes what every English build ships; `tests/font-imports.test.ts` requires
every role of both font maps, and every face named in app code, to be registered, and every
registered face to be used. The last device run looks at English type on both platforms.

### Last device check at `9d4687b5` (Mac Tower)

All passed (disclaimers, the Safari Urdu drawer, field sides, footers, English type on both native
builds, all eight languages listed; APK 122,962,101 bytes, 4,798,461 smaller than at `fec0983f`),
except the **Android sign-in title**, clipped to "Welcome" on reopening (6 of 6) or blank once, in
English too. **Not from #499:** the title, its `key={shown}` + `entering={FACE_ENTER}`, its column
(`alignItems: 'center'`) and its style are unchanged since `430db88e` (#262), apart from
`paddingLeft` → `paddingStart` and the literal → `t()`. **Mechanism, from React Native's source:**
with prepared text layout (the node reads as `android.view.View`, which `PreparedLayoutTextView`
is), Android draws the layout prepared when the text was measured, and
`ParagraphShadowNode::findUsableLayout` chooses among a node's measured layouts by size alone, never
by the width a layout was prepared at. A title sized to its own text is measured with at-most widths,
so a layout wrapped at a narrower pass can be drawn into the final frame: full bounds, "Welcome"
painted, "back" on an unseen second line; a blank when not even one word fits. The exact Yoga pass
that measures it narrower was not identified (no Android toolchain here). **Fix, layout only:** the
title is `alignSelf: 'stretch'` (centred by `textAlign`), so every measure is at the column's exact
width and a layout's measured width is the width it was prepared at. Pinned by
`components/AuthSheet.title.test.ts`; the device must confirm. The Türkçe row read as a Link by idb:
all eight rows are the same `Choice` component with the same role (`radio`) and props apart from
code, name and direction, so the difference is in how iOS reports that element, not in the app.

### Stage 1 PR #502 integration review (architect)

Six fixes asked, all **Addressed** (thread, "Stage 1 PR #502"): fragment sentences, the
directory-vs-import test, the native corner precedence bug, the English accessibility labels, the PR
body, and the web bundle size.

## Lessons Learned

### What Went Well

- **Scans on the AST, driven by a real worklist.** The literal and physical-direction scans caught
  real sites the plan's rules would have missed, and each was negative-tested on planted code and
  on mutations of real files.
- **Recording each legacy value in the provenance** let CI pin reused translations without ever
  reading `legacy/*`, honouring the owner's rule.
- **Separating "shown" from "offered".** Reviewers can read drafts on staging and preview builds,
  while production cannot offer a language with a single draft.
- **The device runs paid for themselves.** Every finding in the two Mac runs was a real defect
  that no headless check could have shown (composer direction on iOS, the Android digit run, the
  system "OK" button, the busy window).

### Challenges Encountered

- **What React Native does with "left"/"right".** The plan guessed, and the code encoded the guess.
  A device run passed it by coincidence; reading `RCTAttributedTextUtils.mm` and
  `TextLayoutManager` settled it, and the source lines are now pinned in a test.
- **Reanimated on the web and native corner precedence**: both silent; found by reading the
  libraries' source and pinned with tests against the real builders.
- **Android's Sources heading lost its count in Arabic.** The cause was not confirmed (no Android
  toolchain here); the trigger, a nested span mixing an RTL word and a digit run, was removed, and
  the re-run passed.
- **Repository weight.** 145 screenshots would have grown every clone permanently; the branch was
  rewritten and evidence lives on never-merged `review/499-…` branches.
- **Machine load.** Porch's test check hit #508 once (below); the re-run after a quiet window passed.

### What Would Be Done Differently

- Settle every platform behaviour the plan marks "to be settled on device" by reading the
  platform's source in the phase that introduces it, not after a device run.
- Run a phone-width check of drafted text before generating review files.
- Plan the device runs per stage from the start, rather than asking for them after the code.

### Methodology Improvements

- Porch's phase checks run the whole monorepo's tests; a frontend-only change paid ~10 minutes a
  phase and inherited unrelated flakes (#508). A per-package check scope would help.
- The Gemini lane was skipped every round because `agy` was not installed; a startup check that
  says so once would save reading a skip notice per round.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, "Frontend chat display" — new paragraph "Interface
  language and direction (#499)": catalogues and provenance, the offering gate and the drafts rule,
  resolution order and storage keys, the web pre-paint script and root `dir`, the native reload
  rule and `supportsRtl` fix, the explicit flips, animated logical names, `text-align.ts`, answers
  pinning their own layout, the legal body, the interface faces, bidi isolation.
- Routed: cold — `arch.md`, "Whose direction a text takes (#499)" — corrected: non-answer text uses
  the first-strong rule (`firstStrongDirection`), answers the majority rule; it named
  `answerDirection` for both. The #228 paragraph's "ink left rule" now says start side.
- Routed: cold — `arch.md`, "Interface text (#499)" — already written in stage 1; unchanged.
- Routed: hot — `codev/resources/arch-critical.md` map line for "Frontend chat display" gains
  "interface language/direction". No new critical fact: none of this is cross-cutting beyond
  apps/frontend. No demotion needed (map lines unchanged in number).
- Also: `apps/frontend/README.md` gains "Interface languages (#499)" (adding a string, the import
  and review scripts, offering, seeing drafts, fonts) and its `gen:types` note now names the i18n
  types. RELEASE.md's "The interface language release" (a store build first) was added in phase 5.

## Lessons Learned Updates

- Routed: cold — `codev/resources/lessons-learned.md`, new section "Interface languages and
  right-to-left — frontend (issue #499)", thirteen lessons, each tagged with its source and whether it
  came from something that went wrong or right:
  - [From 499] Read the platform's source before encoding what it does with left/right; pin it.
    Applies when: any style depends on the platform's direction handling. Came from: went wrong
    (`text-align.ts` double swap).
  - [From 499] A right-looking screenshot can hide cancelling mistakes; test where the candidates
    are far apart. Came from: went wrong.
  - [From 499] Reanimated on the web skips react-native-web's preprocessing; use CSS logical names
    in animated styles. Came from: found before shipping.
  - [From 499] A static corner radius can pin an animated one on native. Came from: caught at review.
  - [From 499] react-native-web resolves start/end by the nearest `dir`/`lang`. Came from: went right.
  - [From 499] One direction rule per kind of text on every platform. Came from: went wrong on device.
  - [From 499] "Busy" covers what the reader still sees arriving. Came from: found on device.
  - [From 499] The OS dialog follows the phone, not the app; translate every button. Came from:
    found on device.
  - [From 499] Width-check drafts at phone size before review. Came from: went right.
  - [From 499] A literal scan's rules come from a real worklist. Came from: went right.
  - [From 499] A font package's index ships every weight; import one face at a time. Came from:
    went wrong (found from the APK's file count).
  - [From 499] react-native-web takes direction from `lang` over `dir`; give a root `dir` alone.
    Came from: went wrong (Safari only).
  - [From 499] A gate that trusts a hand-written list passes by omission: name the exceptions,
    check the target's own key space, enforce at the reader. Came from: caught at integration
    review (PR #509).
  - Applies when: working in apps/frontend on text, direction or languages; does not apply to the
    services.
- Routed: hot — `codev/resources/lessons-critical.md` map line for "Scripture in answer prose" now
  also names #499 and its triggers. No new critical lesson: the general one ("verify the real user
  path… on the real device") already covers the cross-cutting part, and the rest is
  frontend-specific. No demotion needed.

## Flaky Tests

- **#508**: `apps/auth/tests/limits.test.ts`, "the list-walk alert fires once at 20 distinct
  emails, with no raw email". Timed out at 30 s under machine load during porch's first phase 9
  test check; passed on the re-run. This branch changes nothing in apps/auth. Left running, not
  skipped; filed by the security architect.
- `apps/frontend/lib/worklets.test.ts`: its two source walks hit the 5 s timeout once (6.1 s,
  5.5 s) with default vitest workers under load in phase 3; passed alone and under porch's
  `--maxWorkers=2`. Not seen again.

## Follow-up Items

- **Offer the languages.** Each needs its reviewer to clear `locales/review/<lang>.md`; then a
  commit adds it to `offered.json` as `{"pending": []}` (the pre-paint map follows, pinned by test).
  Security's three wordings in Arabic go past the security architect before the Arabic offering.
- **Delete the evidence branches** (`review/499-stage1-web-screenshots`,
  `review/499-ios-simulator-screenshots`, `review/499-stage2-rtl-screenshots`, and the final
  run's) once this PR merges.
- **Account sync** of the language (`/v2/preferences`), cut from this spec.
- **Failure texts from apps/api** (`FAILURE_TEXTS`) stay English; translating them by code is a
  follow-up. `PASSWORD_TOO_WEAK`'s server-built suggestions also stay English.
- **The interface language is not passed to the model**; the model answers in the question's
  language, as today.
- **Android Sources heading**: root cause of the lost count unconfirmed (trigger removed).
- **Android edge swipe in RTL** was inconclusive on the emulator; check on a device.
- **VoiceOver `accessibilityLanguage`**: if a device ignores the prop, the `AppleLanguages`
  fallback named in the plan.
- **Sources and message-action sheets on mobile Safari** (pre-existing, #245): still run under the
  toolbar.
