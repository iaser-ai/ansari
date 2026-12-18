# Specification: apps/frontend in eight languages, with right-to-left

Issue #499. Stages in the owner's order: **English**, then **Arabic**, then **the rest** (Urdu,
Tamil, Turkish, Bosnian, Indonesian, French).

## Problem Statement

`apps/frontend` is the Ansari app on the web, iOS and Android. Every string it shows is an English
literal in code, and its layout is written for left-to-right only. The legacy frontend it replaces
offers eight languages, and many Ansari readers are more at home in Arabic, Urdu, Tamil, Turkish,
Bosnian, Indonesian or French than in English. They lose that choice when they move to the new
app. Arabic and Urdu readers also lose a right-to-left interface. The legacy frontend only ever
gave them that on the web; on its native apps, Arabic and Urdu were hidden from the language
selector.

The new app also carries new text: its own screens, toasts, accessibility labels and suggested
questions. The legacy catalogues have no reviewed translation of that text. The owner requires that
such text is not shipped silently.

## Current State

**Strings.** An AST scan of `apps/frontend` (all `.ts`/`.tsx` outside tests, `vendor/` and
fixtures) finds about 400 user-facing strings. They are JSX text, `accessibilityLabel` /
`accessibilityHint` / `placeholder` / `label` / `title` / `subtitle` / `documentTitle` / `barTitle`
props, toast and notice text, screen-reader announcements and error copy. Some are built by
concatenating fragments, e.g. `` `Couldn't copy the ${noun.toLowerCase()}` ``, `` `View ${hidden}
more ${label} sources` ``, and About's "the [backend] and the [frontend] are public". The
suggested questions are a static English list in `lib/suggested-topics.ts`. There is no i18n
library and no catalogue.

**Direction.** There are about 95 sites with physical direction: 56 `left:`/`right:` positions,
plus `paddingLeft/Right`, `marginLeft/Right`, `borderLeft*/borderRight*`, corner radii and
`textAlign: 'left'|'right'`. None uses a logical start/end property. Motion is physical in
`translateX`:

- the sidebar drawer slides in from the left (`SidebarDrawer`);
- the edge swipe opens it from the left edge (`EdgeSwipe`);
- the chat screen's back swipe moves right (`app/chat/[id].tsx`);
- `SwipeToReveal` uncovers a row's delete action on the right;
- the sources panel slides in from the right (`useSourcePanel`).

Back controls use `chevron-left` (`AuthPage`, `LegalPage`, About). `I18nManager` is not used.
`public/index.html` sets `<html lang="%LANG_ISO_CODE%">` (English) at build. Web output is
`single` (a client-rendered SPA), so nothing is pre-rendered.

**Answer direction is already independent of the interface.** `lib/script.ts` and `AnswerProse`
pin each answer's text direction by its own script: `rtl` when more than 60% of its letters are
Arabic script. They do this through `dir` on the web, `writingDirection` on iOS, and a leading
U+200E/U+200F mark on Android. Scripture lifting, Amiri runs and the scripture box are described
in arch.md, "Scripture in prose and text direction (issue #228)". `AnswerProse` also hand-flips
part of an answer's layout by the answer's own direction, with physical styles:

- the quote rule: `quote` / `quoteRtl`, `borderLeftColor` / `borderRightColor`;
- the list marker: `listMarkerRtl`, with `row-reverse`, swapped margins and `textAlign: 'left'`.

The rest of an answer's layout (pill rows, footnotes, the scripture box's internals) takes the
platform's default direction, which is LTR today. Because `pinDirection` already sets `dir` on
the web, a logical style inside an answer would resolve by the answer's direction on the web but
by the interface's direction on native.

**Type.** The faces are Literata (display and prose), Inter (body/utility) and Amiri (Arabic
scripture). The native faces are bundled and gated by `useAppFonts`; the web faces are declared in
the document (`useAppFonts.web.ts`). Inter and Literata have no Arabic, Urdu or Tamil glyphs. On
all three platforms such text falls back to a system face today.

**Server text that reaches the screen in English:**

- better-auth's `message` on the email sign-in, sign-up and reset failures (`toAuthError` in
  `lib/auth/api.ts`). Provider sign-in already uses fixed client copy (`providerCopy`).
- the safety card's `message` and resources;
- the thread-history warning, which is part of the answer text;
- hadith grades (`grade_en`) and source titles.

apps/api's `FAILURE_TEXTS` do not reach the screen. The chat, share and thread failures shown
today are client copy ("Answer not delivered", "This conversation didn't load…"). The plan
confirms this by the inventory below.

**Legacy reference** (`legacy/frontend-app`, `legacy/frontend-web`; read only):

- i18next + react-i18next + expo-localization, with JSON namespaces `common`, `login`, `register`,
  `prompts` and `feedback`.
- The device language is used at start, overridden by a choice saved under `ac-language`.
- The codes are `ar, bs, en, fr, id, tml, tur, ur`. `tml` and `tur` are non-standard, so Tamil and
  Turkish devices never auto-selected.
- Right-to-left is web only, by `document.dir` plus hand-written `isRTL` flips.
- Known gaps:
  - Urdu `login` lacks 6 keys (`forgotYourPassword`, `yourEmail`, `forgotMessage`,
    `forgotSuccessMessage`, `emailValidationMessage`, `emailRequired`).
  - Indonesian `login` lacks 2 (`emailValidationMessage`, `emailRequired`).
  - Some values equal the English (e.g. French `promptPlaceholder`, `information`, `version`).
  - The app and web copies of Tamil `common` disagree on 8 keys, including
    `authorizedFooterText`.
  - The `tml` locale has no top-level `tml.json`.
- The legacy native app has the same bundle id and package (`chat.ansari.app`) as
  `apps/frontend`. A user who updates from it keeps its AsyncStorage, `ac-language` included.

**Preferences.** apps/api has `GET`/`PUT /api/v2/preferences`: a per-user string→string map,
JWT-authenticated, with any key accepted. Nothing in `apps/frontend` or the legacy frontend reads
or writes a language there today.

## Desired State

### Stage 1: English (no visible change)

- **One English catalogue holds every user-facing string**, with typed keys. "User-facing" means
  everything a reader can see or hear:
  - text, accessibility labels and hints, placeholders;
  - toasts, notices and dialogs;
  - screen-reader announcements;
  - web page titles and meta descriptions;
  - error copy, the suggested questions, month names, and the "AH" of the colophon.
  - **Excluded:** the verbatim legal text in `constants/legal.ts` (Terms and Privacy stay English,
    by the owner's decision); developer-only error messages that are never shown; brand marks;
    proper names of external works (the titles in `constants/featured.ts`); reference data (surah
    transliterations, hadith collections).
- **Typed keys.** An unknown key, or a missing interpolation value, fails `tsc`.
- **No sentence is assembled from translated fragments.** Every string that interpolates a value
  or embeds a link or emphasis is one catalogue entry, with named placeholders or indexed tags.
  Plural-dependent text uses the language's CLDR plural categories. Arabic has six; English has
  two.
- **Logical direction everywhere.** Every physical left/right style becomes a logical start/end
  one, or `textAlign` becomes start-relative. The exception is a short allowlist of sites that
  are physical on purpose, each with a comment saying why: decorative glints and the ambient pan.
  **Answer-internal styles are not converted in stage 1.** They are converted in stage 2, together
  with the answer's layout-direction pin (below), because on the web a logical style inside an
  answer already resolves by the answer's `dir`. Converting them alone would change Arabic answers
  in the English interface.
- **English looks and behaves exactly as before**, on all three platforms.

### Stage 2: Arabic (the first right-to-left language)

- **Choosing a language.** A "Language" control is reachable from the sidebar (rail on desktop,
  drawer on phones), by guests and signed-out readers alike. It lists each offered language by
  its own name (English, العربية, اردو, தமிழ், Türkçe, Bosanski, Bahasa Indonesia, Français). The
  sheet's title reuses legacy `common.selectLanguage`. While English is the only offered language
  (e.g. stage 2 shipped before the Arabic review clears), the control is hidden in production
  builds and shown under the development flag.
- **The language in force at start** is the first of these that holds:
  1. the choice saved on this device;
  2. a legacy `ac-language` value on this device, mapped (`tur`→`tr`, `tml`→`ta`, others as is)
     and saved under the new key once read;
  3. the first of the device's preferred languages that is offered, matched on the language
     subtag (`ar-EG`→`ar`; Android's legacy `in`→`id`);
  4. English.

  A stored value that is not an offered code is ignored for this start but **kept**, not
  overwritten, so the language returns once it is offered.
- **Saved on the device.** The key is `ansari-language`, holding one of the codes below, in
  AsyncStorage (localStorage on the web).
- **Saved with the account.** When the session is a non-guest account, the choice is also saved
  in `/api/v2/preferences` under `language`. The rules:
  - **A choice made while signed in** writes the device first, then `PUT {language: <code>}`. If
    the PUT fails, the device keeps the choice and a local `ansari-language-pending` flag is set.
    The next start with a session retries the PUT, and clears the flag on success.
  - **At sign-in, and at each start with a non-guest session,** the app reads the preferences:
    - pending flag set: the device's choice is PUT instead (the device wins);
    - server has an offered `language` that differs from the device's: it is adopted on the
      device (see the native reload rule for when it takes effect);
    - server has no `language`: the device's choice is PUT, so the account learns it;
    - server has a `language` that is not an offered code (unknown, legacy-style or not yet
      offered): it is ignored and left in place. It is not overwritten until the reader makes a
      choice on this device;
    - the read fails: the device's choice stands, silently.
  - **Two devices that disagree** converge on the last successful write. That is the server's
    last-write-wins; the client adds no stronger guarantee.
  - Guests are not synced; a guest account is disposable. Signing out leaves the device's choice
    in place.
- **Web.** `<html lang>` and `<html dir>` follow the interface language. A saved right-to-left
  choice is applied before first paint by a small inline script in `public/index.html` that reads
  the saved key, so an Arabic reader never sees a left-to-right flash. The script accepts only a
  value from a literal list of codes inside it, and does nothing for anything else (localStorage
  is untrusted, #264). Switching language on the
  web is live: no reload, the layout mirrors in place.
- **Native.** Layout mirrors through the platform (`I18nManager`, with RTL support declared in
  the app config), not by hand.
  - **Switching to a language of the other direction needs a reload.**
    - **From the selector:** after a choice, the app asks for confirmation ("Ansari will restart
      to switch to العربية") and then reloads itself. Cancel keeps the current language. A
      same-direction switch applies at once, with no reload.
    - **While an answer is streaming:** a direction-changing switch is refused, with legacy's
      reviewed `cantChangeLanguageWhileAnsariWritingAlert*` strings. Reloading would cut the
      answer.
    - **When the choice comes from the account at sign-in or start:** it is saved and takes effect
      at the next launch if it changes direction, and at once if it does not. A session is never
      reloaded without the reader's say.
  - **If the reload fails** (e.g. a dev build without an update runtime): the choice is saved, and
    the app tells the reader it applies on next launch.
  - **If the device save fails before a direction-changing reload,** the switch is refused and the
    reader is told. Reloading would come back in the old language with the new direction. A
    same-direction switch whose save fails still applies for the session.
  - **The language is resolved before the first render**, behind the existing splash/font gate.
    Text and direction never disagree on screen. The one exception is a deferred account change,
    which keeps both the old text and the old direction until relaunch.
- **What must be flipped explicitly.** A transform or gesture is not mirrored by the platform, so
  each of these follows the interface direction in code:
  - the sidebar drawer enters from the start side (left in LTR, as today);
  - the edge swipe opens it from the start edge;
  - the chat back swipe moves toward the end;
  - `SwipeToReveal` uncovers its action at the end;
  - the sources panel enters from the end;
  - back chevrons point to the start.

  Decorative motion is not flipped (the brass glint, the ambient pan, the mark animations).
- **Answers keep their own direction, in layout as well as text.** An answer's container pins its
  layout direction to `answerDirection`. On native, that is the `direction` style. On the web, it
  is the `dir` already set. The pin **replaces** `AnswerProse`'s hand flips (`quoteRtl`,
  `listMarkerRtl` and its `row-reverse`, the rule-colour ternary), and answer-internal styles
  become logical in the same change. Keeping both would flip an RTL answer twice. So an English
  answer inside the Arabic interface keeps its bullets, numbers, quote rule and scripture pill row
  left-to-right, and an Arabic answer in the English interface stays right-to-left, looking
  exactly as it does today. Code blocks stay LTR. The interface language never changes how
  an answer is parsed, lifted or set (#228).
- **User-written text keeps its own direction.** The asked question, thread titles in the
  sidebar, and the composer and search fields follow the text's own script (first strong
  character, `dir="auto"` on the web), whatever the interface direction.
- **Interpolated user or reference text is bidi-isolated.** It is wrapped in U+2068/U+2069 inside
  translated sentences, e.g. `Delete «title»` with an English title in an Arabic sentence. This
  keeps punctuation and word order right.
- **Legal pages.** Terms and Privacy keep their English text. Their document body is pinned LTR
  with `lang="en"` in every interface language. The page's bar title and back control follow the
  interface language, translated and mirrored.
- **Interface type for Arabic.** When the interface language is Arabic, the body/utility and
  display roles resolve to a bundled Arabic interface face (see Open Questions 1). On native, the
  faces ship in the binary for everyone and are registered only when their language is active.
  On the web, they are fetched only when their language is active. Amiri remains the scripture
  face, unchanged.
- **The Google button.** On the web, Google's rendered button gets the interface language through
  its `locale` option. The button label is in scope; its behaviour is not. Apple's web script URL
  stays as it is (see Open Questions 6). The native Apple and Google buttons are the app's own
  and are translated like any label.
- **Better-auth failure copy.** Email sign-in, sign-up and reset failures are translated by the
  error's `code`, for a fixed list of codes that the plan enumerates from better-auth. Each code's
  English entry equals today's server message, pinned by a test, as `INVALID_RESET_TOKEN_MESSAGE`
  already is. An unknown code shows the server's message as today.

### Stage 3: the rest

Urdu (right-to-left, same mechanism as Arabic), Tamil, Turkish, Bosnian, Indonesian and French,
with standard codes `ur, ta, tr, bs, id, fr`. Urdu and Tamil get interface faces under the same
rule as Arabic (see Open Questions 1).

### Translation provenance and review (all stages)

Every non-English catalogue entry records where it came from: `legacy` (a reviewed legacy key, cited
as `<namespace>.<key>`) or `draft` (no reviewed translation exists). Drafts are written as part of
this work so that the language is complete, and they are listed for review.

**A language is first offered only when it has no `draft` entries left.** "Offered" covers two
things: the language is shown in the selector, and the device language can auto-select it. Each
language's offered state is a recorded fact in the catalogue, not derived at run time. A test
enforces the rule, and the reviewer clears entries by marking them `reviewed`. A development flag
shows every language, so drafts can be verified on device before review. English is always
offered. Appendix A lists the drafts known at spec time. Any string the plan's inventory adds
joins the list under the same rule, so nothing reaches readers unreviewed.

**Reused entries are reviewed too.** Appendix B's tables, A and B alike, are part of the review.
"Same words" was judged on the English side, and a legacy translation is not always faithful to
its own English. For example, Arabic `login.title` says "Sign in", not "Welcome back". The
provenance check proves an entry was copied faithfully, not that it means the right thing. Until
the review confirms them, reused entries count as drafts for the offering rule.

**After a language is offered**, a later change that adds an English string does not withdraw the
language. A key that is missing or `draft` in an offered language falls back to English for that
key alone. A test requires every such key to be listed in the language's review list. Readers
never lose their language because of an unrelated PR, and the English fallback is visible and
listed, not silent.

### Out of scope

- Passing the interface language to the model (Open Questions 3).
- Translating server-supplied text other than better-auth codes: the safety card, the history
  warning, grades and source titles.
- Arabic surah names in pills (Open Questions 5).
- Account-preference sync stays in scope: the issue names it ("when signed in, in
  `/v2/preferences`"). Reviewers suggested cutting it to a follow-up; that is the architect's
  call, and the sync rules above are written so they can be removed as one unit.
- Nastaliq for Urdu (Open Questions 1).
- A "follow the device" item in the selector.
- Localized digits. Western digits are used in every language (Open Questions 7).
- Any change to sign-in behaviour.

## Success Criteria

- [ ] **The English catalogue is complete.** A source-scan test fails on a user-facing string
  literal outside the catalogue, with documented exemptions (legal text, testIDs, dev-only
  errors, reference data). In the spirit of `lib/no-classname.test.ts`, it is negative-tested:
  it flags a planted JSX text node and a planted `accessibilityLabel` literal, and passes a
  known-good near-miss. Its hit counts are reported.
- [ ] **Typed keys:** `tsc` fails on an unknown key and on a missing interpolation value. A
  type-level test proves both.
- [ ] **No physical direction outside the allowlist.** A source-scan test fails on a physical
  `left/right` style outside its allowlist, negative-tested the same way. The allowlist has a
  reason for every entry.
- [ ] **No visible change in English**, after stage 1. Every screen matches its before image on:
  - web desktop and phone width;
  - iOS Simulator mobile web;
  - one native iOS build and one native Android build.

  The screens are home, chat, the sidebar/drawer, the sources panel, the sign-in sheet, About,
  Terms, delete account and the reset pages. All existing tests pass unchanged, apart from
  imports.
- [ ] **Answers look the same in the English interface after stage 2.** This is the answer pin and
  the logical conversion of answer-internal styles. An Arabic answer (quote and list included)
  and an English answer with a scripture box match their before images on web, iOS and Android.
- [ ] **Catalogue parity.** A test fails if a language is first marked offered while it has a
  missing key or a `draft` entry (reused entries included until reviewed). After that, a
  missing or `draft` key in an offered language must appear in the language's review list; it
  falls back to English for that key only.
- [ ] **Provenance is correct.** Each `legacy` entry's value equals the cited legacy key's value,
  pinned by a generation check that reads the legacy JSON. It is read only: no test runs against
  `legacy/*` itself, and the check runs inside apps/frontend's own suite.
- [ ] **Arabic on the web.** `<html lang="ar" dir="rtl">` is set with no LTR flash on reload,
  shown by a screenshot taken at first paint. The layout is mirrored. Drawer, sources panel,
  swipe and chevrons are flipped. An English answer stays LTR, an Arabic answer RTL, and Terms
  and Privacy bodies stay LTR English. No text is clipped or truncated at phone width on the
  screens of the English set; reused legacy strings are often longer than the new English.
  Verified on the iOS Simulator (Safari) with idb and on desktop Chrome.
- [ ] **Arabic on native.** On an iOS build and an Android build:
  - choosing Arabic asks, reloads, and comes back mirrored in Arabic;
  - choosing English reverses it;
  - Cancel changes nothing;
  - a switch during a streaming answer is refused with the legacy alert;
  - the edge swipe, drawer, back swipe and row swipe work mirrored;
  - answers keep their own direction;
  - VoiceOver (iOS) and TalkBack (Android) read the Arabic interface with an Arabic voice.
- [ ] **Persistence:**
  - the choice survives a restart on every platform;
  - a legacy `ac-language=tur` becomes `tr` on first start;
  - a non-guest choice appears in `GET /api/v2/preferences` as `language`;
  - signing in on a second device adopts it, under the deferred-reload rule on native;
  - a failed PUT is retried at next start, and the device wins over the stale server value.
- [ ] **Language detection.** A device set to `tr-TR`, `ta-IN`, `ar-SA` or `in-ID` auto-selects
  `tr`, `ta`, `ar` or `id` respectively, once those languages are offered. A device set to an
  unoffered language gets English.
- [ ] **Plurals.** Counts render in the correct CLDR form in Arabic (0, 1, 2, 3–10, 11–99, 100+) on
  Hermes (iOS and Android) and on the web.
- [ ] **Bidi isolation.** An English thread title inside an Arabic "Delete …" label and toast
  renders in the right order. A test asserts the isolates are present.
- [ ] **Stage 3:** Urdu meets the Arabic criteria. Tamil, Turkish, Bosnian, Indonesian and French
  meet parity, and each is checked on one screen per platform for clipping and glyph coverage.
- [ ] **Owner-facing review.** Appendix A, as completed by the plan, is presented for review. No
  language with `draft` entries is offered in a production build.

## Constraints

- **Owner's decisions (2026-12-18), settled:**
  - English first, then Arabic, then the rest.
  - Reuse the reviewed legacy translations wherever a string still exists; list new strings for
    review rather than shipping them silently.
  - Legal pages stay English only.
- **Library:** carry over i18next, react-i18next and expo-localization, as the issue directs. Do
  not carry over `isRTL` hand-flipping, the codes `tur`/`tml`, or aligning message text by the
  interface language.
- **Styles:** `className` is unusable (Uniwind unwired, #264; `lib/no-classname.test.ts`). Styles
  are StyleSheet objects.
- **Answer rendering:**
  - The rules of arch.md "Frontend chat display" and lessons #228, #202, #245 and #254 hold.
  - The answer's script decides its direction, never the interface language.
  - The mobile contract and answer parsing are untouched.
- **Auth:** translating the sign-in sheet and its Google/Apple labels is in scope; changing their
  behaviour is not. That covers the providers, the token flow, the busy and epoch rules, and the
  web script loading rules in arch.md (#466).
- **Native releases.** expo-localization and the RTL config change native code, so the release
  that first ships them must be a store build, not an OTA update. Follow the arch.md and lessons
  guidance for adding a native module.
- **Verification on the real path:** iOS Simulator + idb for mobile web, plus a native iOS build
  and a native Android build. Headless Chrome alone is not enough.
- **Legacy:** no checks, tests or scans on `legacy/*`; reading it is fine. The legacy JSON is read
  once, to generate entries, and is not imported at runtime.
- **No apps/api change.** `/api/v2/preferences` already accepts the key.

## Assumptions

- The owner, or a translator they choose, reviews the Appendix A drafts. Until then those
  languages stay unoffered (development flag only).
- Hermes on the shipped React Native (0.88) provides the `Intl` features i18next needs for
  plurals. If `Intl.PluralRules` is missing, a polyfill is added and that is verified on device.
- react-native-web 0.21 maps logical style properties to CSS logical properties, so `dir` on
  `<html>` mirrors the layout. The plan verifies this on the first converted screens before
  converting the rest.
- The web app may share its origin with the legacy web frontend. Honouring `ac-language` costs
  nothing if it does not.
- Western digits are acceptable in all eight languages for now.

## Solution Approaches

### Approach 1: i18next catalogues + logical styles + platform mirroring (recommended)

JSON catalogues per language, typed through i18next's `CustomTypeOptions` from the English
catalogue. `useTranslation` and `Trans` are used for rich text. Styles are logical. Direction comes
from the platform: `I18nManager.forceRTL` plus a reload on native, `dir` on `<html>` on the web.
Explicit flips cover only transforms, gestures and icons. Answers pin their own layout direction.

- **Pros:** the library and the JSON format are those of the reviewed translations, so reuse is
  mechanical. Native components follow the platform direction: text inputs, scroll views,
  gesture-handler and screens. Few hand-written flips (about six), so new code is right by
  default.
- **Cons:** a native direction switch needs a reload, which needs a confirmation and a streaming
  guard. Answer containers must now pin layout direction, not just text.
- **Risk:** medium. The reload path and Android/iOS RTL quirks need real-device verification.

### Approach 2: same catalogues, root `direction` style instead of `I18nManager`

Set Yoga's `direction: 'rtl'` on the root view on native and switch it live, with no reload.

- **Pros:** live switching on native, with no restart dialog.
- **Cons:**
  - `I18nManager.isRTL` stays false, so libraries that read it keep LTR behaviour: gesture
    handler, react-native-screens, keyboard controller.
  - `TextInput` alignment, system alerts and the share sheet do not follow.
  - Native text natural alignment follows the OS locale, not the root.
  - The result is a partly mirrored app with subtle bugs, a large verification surface, and an
    approach outside the platform's supported path.
- **Risk:** high. Rejected.

### Approach 3: carry over legacy's hand-flipping

`isRTL ? … : …` at each site, web only.

- **Pros:** proven on legacy web.
- **Cons:** the issue excludes it. About 95 sites to keep flipped by hand forever, no native
  support, and every new style is a new bug.
- **Rejected.**

### Catalogue format, within Approach 1

- **JSON per namespace (recommended).** This is the format of the legacy translations and of
  common translator tools. Types are derived from the English JSON.
- **TypeScript objects.** Stronger types for free, but a format translators cannot take or return
  directly, and the reuse step becomes a conversion.

### Unreviewed text, within Approach 1

- **Hold the language until its drafts are reviewed (recommended).** No reader sees unreviewed
  text, and the rule is enforced by a test, not by discipline.
- **Fall back to English for draft keys.** The language ships earlier, but every screen mixes two
  languages, and an RTL screen with English fragments reads worse than either.

## Open Questions

**Critical.** None block the spec. Each question below carries a recommended default that the
plan follows unless the owner says otherwise at spec approval.

**Important (shape the design):**

1. **Interface typeface.** Inter and Literata have no Arabic, Urdu or Tamil glyphs; today those
   fall back to system faces.
   - *Recommendation:* bundle Noto Sans Arabic at Inter's four weights for the body role, and a
     Naskh display weight for the display role, used for both Arabic and Urdu. Bundle Noto Sans
     Tamil for Tamil. Load each only while its language is active.
   - *Urdu Nastaliq:* readers often prefer it. Noto Nastaliq Urdu's tall metrics clip in fixed
     line heights across the interface. Recommend Naskh now and Nastaliq as a follow-up, with
     line-height work.
2. **Who reviews the Appendix A drafts, and in what form?** Recommendation: per language, a table
   of key, English and draft. The reviewer returns corrections, and the builder applies them and
   flips the entries to `reviewed`.
3. **Send the interface language to the model?** Recommendation: no, not in this work. The model
   already answers in the question's language, and translated suggested questions ask in the
   reader's language. An interface hint could override a reader who deliberately asks in another
   language. Revisit with data.
4. **Failure texts from apps/api.** apps/api's `FAILURE_TEXTS` do not reach the screen today
   (Current State). Recommendation: translate better-auth's email-flow messages by `code` on the
   client (Desired State), and leave all other server text English.
5. **Interface words inside answer chrome.** These are "Sources", "View N more", the kind words on
   pills and footnotes ("Qur'an", "Hadith"), and the thinking line. Recommendation: they follow
   the interface language like all interface text. Reference data stays as served: surah
   transliterations, collections, grades and source titles. An English answer in the Arabic
   interface therefore shows Arabic chrome words beside English references. Arabic surah names
   are a follow-up.
6. **Apple's web script locale.** Its URL names `en_US`, which sets the language of Apple's popup.
   Changing the URL touches the sign-in path whose origins arch.md marks unconfirmed.
   Recommendation: leave it; follow-up.
7. **Screen-reader language.** An Arabic interface read by an English voice fails the feature's
   own audience. Recommendation: `lang` on `<html>` on the web, and the interface language as
   `accessibilityLanguage` on each screen's root on iOS. Android follows the app locale once
   `I18nManager` and the app's locale are set. Verified with VoiceOver and TalkBack (Success
   Criteria). Per-text language for answers is a follow-up.
8. **Search case-folding.** The sidebar search folds case with `toLocaleLowerCase()` and no
   locale, so it follows the host. Recommendation: make it locale-invariant (`toLowerCase()`).
   That is what an English host does today, so nothing changes in English. With a Turkish
   interface, a Turkish fold would stop "Islam" matching "islam".
9. **Native binary size.** Every native install carries every interface face. Recommendation:
   report the measured IPA/APK delta in the PR, and drop the display weight if it exceeds about
   1.5 MB.

**Nice-to-know:**

10. Arabic-Indic digits in the Arabic and Urdu interfaces (recommend Western now, as legacy did).
11. A "follow the device language" entry in the selector.

## Test Scenarios

**Functional:**

1. Fresh install on a `tr-TR` device, with Turkish offered: the interface is Turkish and LTR. The
   same device with Turkish still in draft: English.
2. Legacy update: `ac-language=tml` in storage, first start: Tamil. The new key is written; the
   legacy key is left in place.
3. Web, Arabic chosen: the layout mirrors live. Reload: `dir=rtl` from first paint. Choose
   English: it mirrors back.
4. iOS, Arabic chosen: confirm, reload, mirrored. Cancel: unchanged. During a streaming answer:
   the alert is shown and nothing changes.
5. Android, same as 4, plus the hardware back gesture and the edge swipe from the right edge.
6. Signed in, choose French: `PUT /api/v2/preferences {language:"fr"}`. A second device signs in and
   adopts French at once (same direction).
7. Signed in on native, the account says `ar` and the device says `en`: the app saves `ar`,
   applies it at next launch, and does not reload mid-session.
8. PUT fails offline: the device shows the choice, the pending flag is set. The next start (with a
   different server value) PUTs the device's choice, and the server value is not adopted.
9. A guest chooses Urdu: device only, no PUT.
10. An English answer in the Arabic interface: bullets, numbers, quote rule and scripture pill row
    are LTR, and the scripture box is unchanged from #228. An Arabic answer in the English
    interface is RTL throughout.
11. Terms in Arabic: the bar title is in Arabic and mirrored; the body is English and LTR.
12. Deleting an English-titled thread in Arabic: the label, the confirmation and the toast keep
    the title intact and in order.
13. Plural strings at counts 0, 1, 2, 5, 11 and 100 in Arabic and English.
14. Email sign-in with a wrong password in Arabic: the translated copy for the code. An unknown
    code: the server's English message.

**Non-functional:**

15. English before/after screenshots, identical (stage 1).
16. While English is active on the web, no language-specific font is fetched or registered (the
    network log has no request for it).
17. Each scan test flags its planted bad line, passes its near-miss, and reports its hit counts.
18. Tamil long strings: no clipped buttons or headers at phone width (stage 3).

**Error conditions:**

19. Storage write fails: a same-direction choice applies for the session, and a
    direction-changing choice on native is refused with a note.
20. Storage read fails: device detection is used.
21. Preferences read times out: the device's choice stands.
22. Unknown stored code: ignored.
23. `reloadAsync` unavailable: the "applies on next launch" note is shown.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Native RTL quirks (Android `textAlign`, gesture handler, keyboard controller) mis-mirror a surface | Medium | High | Logical styles only. Native verification on iOS and Android of every flipped surface. No reliance on `swapLeftAndRightInRTL` |
| Answers mirrored by the interface direction (bullets/pills on the wrong side) | High if missed | High | Answer containers pin layout direction. Test scenario 10 on all platforms |
| Stage 1 silently changes English (a wrong key, a broken concatenation) | Medium | Medium | Before/after screenshots. Existing tests unchanged. Typed keys |
| A string escapes the catalogue | Medium | Low | Negative-tested scan. Provenance rule for late additions |
| Unreviewed translations reach readers | Low | High | Offered-only-when-no-drafts test |
| Hermes lacks `Intl.PluralRules` | Low | Medium | Polyfill, verified on device |
| A direction-switch reload loses unsent composer text | Medium | Low | The confirmation dialog says the app restarts. Streaming is refused |
| Interface faces enlarge the native binary | High | Low | Measured delta in the PR; drop the display weight above about 1.5 MB (Open Questions 9). On the web, fetched only when active |
| A reused legacy translation means something else (Arabic `login.title` = "Sign in") | Medium | Medium | Reused entries are reviewed too, and count as drafts until confirmed |
| Answer styles flipped twice (hand flips kept beside the pin) | Medium | High | The pin replaces the hand flips in one change. Answer before/after images in the English interface |
| LTR flash on web for RTL readers | Medium | Medium | Inline pre-paint script. First-paint screenshot |
| Large single PR across three stages | High | Medium | Stages are independently shippable. The architect may ask for a PR per stage |

## References

- Issue #499 and the owner's decisions (2026-12-18).
- `codev/resources/arch.md`: Frontend chat display (#228 text direction, #241 reading/legal pages,
  #245 sign-in sheet, #466 Google/Apple), Monorepo layout & deploy (`app.config.ts`).
- `codev/resources/lessons-learned.md`: #228, #202, #245, #254; adding a native module (#466,
  #428).
- `legacy/frontend-app/src/i18n/`, `legacy/frontend-web/src/i18n/` (read only).
- `apps/api/src/app/api/v2/preferences/route.ts`.
- i18next plural rules (CLDR); React Native `I18nManager`; Expo localization and RTL config.

## Appendix A: Strings with no reviewed translation (drafts for review)

Found by the spec-time AST scan; the plan's inventory completes the list. Within each line, `·`
separates strings. `{x}` is an interpolated value.

**Home and composer:**

- Welcome, seeker of knowledge · Ask Ansari (composer placeholder) · Ask a follow-up… · Verify
  results with scholars.
- Couldn't start that question · Check your connection and ask again.
- Your question · Type a question. On the web, press Enter to send and Shift Enter for a new line.
- Send question · Answer is being prepared.
- Page title and description: "Ansari · Ask about the Qur'an and Sunnah" · "Ask Ansari about the
  Qur'an and Sunnah. Every answer cites its sources, so you can open the original text and
  verify."

**Suggested questions** (all eight; no legacy counterpart):

- Topics: To get you started · Qur'an · Everyday life.
- How do I perform wudu correctly? · Is investing in cryptocurrency permissible in Islam? ·
  What's one small step I can take to strengthen my faith? · What is the meaning of Surah
  Al-Fatihah? · How should I begin memorising the Qur'an? · What does Islam say about kindness
  to parents? · How do I give zakat, and who is eligible to receive it?

**Chat screen:**

- Answer not delivered · "{question}" was not delivered. Check your connection, then retry. ·
  Retry question: {question} · Retry.
- This conversation didn't load. Check your connection. · Try loading this conversation again ·
  Try again.
- Jump to latest message · Latest · Menu.
- Ansari is working on your answer. · Ansari has answered. The reply is on the page.
- {threadTitle} · Ansari · New conversation.

**Answer chrome:**

- Sources · Copy · Share · Copy answer · Copy answer with sources · Share answer · Share answer
  with sources.
- Answer copied · Answer and sources copied · Couldn't copy the answer · Sharing is unavailable ·
  Hold the answer down and select the part you need.
- Source {n}: {kind}, {reference} · Source {n}: {reference} · Opens in your browser.
- View {n} more · Show less · View {n} more {kind} sources · Show fewer {kind} sources · Sources
  for this answer, from source {n}: {reference}, {title}.
- Grades · Read the full source · Read the full source for {reference} · Grade: {grade} (+{n}
  more).
- Scholarly works · Scholarly work · Other sources · Hadith · Fiqh · Tafsir.
- Searching · not searched / searching / done · Searching sources. {list}. · the sources.
- Sources panel: Sources for the answer beginning {excerpt}. {n} source(s), showing {reference}.
  · Close sources.
- Copied-text footer: "Sources:".
- You are not alone (safety card).

**Message actions:**

- Answer · Question · Your question · {noun} copied · Couldn't copy the {noun}.
- Try "Select text" and copy the part you need. · Try "Select text" and share the part you need.
- Press and hold to select · This {noun} can now be selected, word by word. · Actions for this
  {noun} · Share.
- Each `{noun}` sentence becomes one entry per noun.

**Sidebar:**

- Your questions · Search questions · Search · Clear search · Search results · Questions.
- Nothing matches that yet. · Your questions will collect here. · Your questions follow you across
  devices.
- Keep what you've learned · Sign in and your questions stay with you, with their sources
  attached.
- Expand sidebar · Collapse sidebar · Close menu · Ask Ansari · Signed in.
- Delete {title} · About · {year} AH · Ansari. ("Delete conversation?" reuses legacy
  `common.deleteThread`; see Appendix B.)

**Sign-in sheet:**

- Create your account · Keep your questions and their sources with you, across devices. · Pick up
  your questions where you left them.
- or continue with email · or · Password (min 8 characters) · Enter your email and password.
- Create account · Create an account · New to Ansari?
- Continue with {provider} · Sign in with {provider} isn't available right now. Use your email
  below.
- Couldn't start a guest session. Please try again.
- Couldn't sign in with {provider}. Use your email below. · An Ansari account already uses this
  email. Sign in the way you did before, or choose Forgot password to set a password. · You have
  been banned from this application. Please contact support if you believe this is an error.
- Too many attempts. Please wait a minute and try again. · Couldn't reach Ansari. Check your
  connection and try again. · Sign-in is unavailable right now. Please try again shortly. · Could
  not sign you in. Please try again. · Could not create your account. Please try again. · Your
  session has ended. Please sign in again. · Could not sign you out.
- The better-auth codes' English messages, as the plan enumerates them.

**Password reset:**

- Too many reset requests for this address. Try again later. · Ansari can't be reached right now.
  Please try again shortly.
- Enter the email you signed up with. · Send reset link · Back to sign in.
- If an account exists for {email}, a link to reset its password is on its way. It works once, for
  one hour.
- Open your reset link · Open the link from your email again, or ask for a new one. · Send a new
  link.
- This link no longer works · Reset links work once, for one hour. Ask for a new one and use the
  newest email.
- Choose a new password · At least 8 characters. Mix letters, numbers and symbols. · New password ·
  Set new password.
- You've been signed out everywhere. Sign in with your new password. · Could not send the reset
  email. Please try again. · Could not reset your password. Please try again.
- Page titles: Reset your password / Password changed / Reset link expired / Choose a new password
  · Ansari.

**Delete account:**

- Delete your account · Sign in to the account you want to delete. A guest session has no account
  to delete. · Signed in as {name}. · your account.
- Deleting your account removes it and every question you have asked, with its answers. It cannot
  be undone, and you will be signed out on every device.
- Delete my account · Are you sure? This is permanent.
- Account deleted / Your account has been deleted · Your account and its questions are gone. You
  can keep using Ansari as a guest. · Back to Ansari.
- Session ended / Your session has ended · If you already confirmed, your account is deleted.
  Otherwise, sign in and try again. · Your session has ended.
- Delete without disconnecting Apple.
- The six Apple-revoke messages (mismatch, unavailable and rate-limited, each in a retry and a
  no-retry form).
- We couldn't confirm the deletion. If this device has been signed out, your account is gone;
  otherwise try again. · We couldn't reach Ansari, so nothing was deleted. Try again.

**Share page:** Continue in Ansari · Shared conversation · Ansari · This shared conversation
doesn't exist, or is no longer shared. · This shared conversation didn't load. Check your
connection. · Try loading this shared conversation again.

**About page** (all of it is new text):

- Page title and description.
- Lead: "An assistant for understanding Islam…".
- Section headings: What Ansari is · How it answers · How it has been checked · Who builds it ·
  What it costs · Getting in touch · Recently featured.
- Their eleven paragraphs, each one entry with its links as indexed tags.
- Email {address} · Opens in a new tab · Ask Ansari a question.
- The seven featured descriptions; the work titles stay as published.
- The twelve month names.

**Legal page chrome:** the bar titles and sidebar links reuse legacy keys (Appendix B). "Effective
Date:" stays with the English body.

**Errors and misc:**

- Oops! · This screen doesn't exist. · Go to home screen!
- Something went wrong · Please reload the app to continue. · Try Again · Error Details · View
  error details · Close error details.
- Link could not be opened · No mail app is set up · Dismiss notice.
- Local storage is unavailable; the session cannot be saved.

**New for the language feature itself:**

- Language · Ansari will restart to switch to {language}. · Restart · Applies the next time you
  open Ansari.

**All languages:** Welcome back (the sign-in title). Legacy `login.title` is "Welcome Back" in
English, but its Arabic and Urdu values say "Sign in" / "Log in", the same as `common.login`, so
it is not reused.

**Urdu only, from the legacy gap:** `login.forgotYourPassword`, `forgotMessage` and
`forgotSuccessMessage` are cited in Appendix B but missing in Urdu. They are drafts for Urdu only.

## Appendix B: Reused legacy translations

The English text is the new app's; the translation is the cited legacy key's. **A** means the
same words up to case or punctuation. **B** means the same meaning, different words. The reviewer
confirms both tables, A and B, with each language's translation in front of them. Any entry they
reject becomes a draft. "Same words" is judged on the English side only.

**A (same words):**

| New text | Legacy key |
|---|---|
| Cancel | `common.cancel` |
| Copy | `common.copy` |
| Select text | `common.selectText` |
| Close | `common.close` |
| Delete | `common.delete` |
| Delete account | `common.deleteAccount` |
| Yes, delete my account | `common.deleteAccountConfirm` |
| Log in | `common.login` |
| Log out | `common.logout` |
| Email | `login.email` |
| Password | `login.password` |
| Back | `login.back` |
| First name | `register.firstName` |
| Last name | `register.lastName` |
| Already have an account? | `register.alreadyHaveAccount` |
| Password must be at least 8 characters. | `login.passwordLength` |
| Select a Language (selector title) | `common.selectLanguage` |
| You can't change language… | `common.cantChangeLanguageWhileAnsariWritingAlertMessage`, `…AlertTitle` |

**B (same meaning, different words):**

| New text | Legacy key | Legacy English |
|---|---|---|
| Sign up | `common.register` | "Register" |
| Forgot password? | `login.forgetPassword` | |
| continue as a guest | `login.guestLogin` | |
| Something went wrong. Please try again. | `login.unexpectedError` | |
| Reset your password | `login.forgotYourPassword` | |
| Enter your account's email and we'll send you a link to choose a new password. | `login.forgotMessage` | |
| Confirm new password | `register.confirmPassword` | |
| The two passwords do not match. | `register.confirmPasswordMatch` | |
| Password changed | `register.passwordResetSuccess` | |
| Delete conversation? | `common.deleteThread` | "Delete thread?" |
| Verify results with scholars. | `common.authorizedFooterText` | |
| Terms | `common.termOfUse` | |
| Privacy | `common.privacyPolicy` | |

**Rules for the reused entries:**

- Where the legacy app and web copies disagree (Tamil `common`: 8 keys), the `legacy/frontend-app`
  value is used, and the disagreement is listed for the reviewer.
- Where a legacy value equals its English source (e.g. French `promptPlaceholder`), it is treated
  as untranslated and becomes a draft.
