# spir-499 thread: apps/frontend in eight languages, with right-to-left (#499)

## 2026-12-18: spec and plan

- **Spec** approved by the owner at bcc8533e, recorded at 34d6ff2d.
  - Legacy translations count as reviewed (owner).
  - Account sync is cut to a follow-up (architect); the language is saved on the device only.
- **Plan** approved by the owner at 7523d4c7, recorded at d94b1919.
  - 9 phases. Stage 1 (phases 1–4) is its own PR, opened and merged before phase 5.
- **Owner's word on how checks run:**
  - iOS Simulator + idb runs go to the Mac Tower's ansari architect, brokered by our architect. When a
    phase needs one, I send the architect exactly what to run and on which commit.
  - Check builds come from `eas-build.yml` on the **development or preview profile only**, never
    production. Build spend is accepted.
  - **The stage 1 PR I merge myself**, once the architect relays the owner's merge word and
    `codev check pr` reports CLEAR on its head. This replaces the plan's "I do not merge it".
- **Owner's note (to me directly): reviewers review translations in staging before production.**
  Proposed to the architect as an amendment for phase 5:
  - the all-languages flag becomes the staging switch (staging web service, EAS preview);
  - a build guard refuses the flag in production (`check-web-env.mjs` for web, `app.config.ts` for
    the EAS production environment);
  - the review files ask reviewers to confirm the table B mappings too.
- **Environment:** `/tmp` is at quota and drops command output. Scratch and `TMPDIR` live in
  `~/.cache/spir-499-scratch`. afx and porch need Node 22 on PATH (mise).
- **Reviews:** Gemini's lane is skipped every round (agy CLI not installed); codex and claude ran.

## Phase 1: i18n runtime and typed English catalogue

- **Architect on the staging amendment (09:40):**
  - Code may honour `EXPO_PUBLIC_I18N_ALL_LANGUAGES` on staging web and EAS preview, but **I set
    it nowhere**. Railway dashboard config is main's and the owner's; the PR says what to set and
    where.
  - The production build guard: yes, negative-tested.
  - Table B stays a non-blocking "mapping to confirm".
  - The amendment is written into the plan file when phase 5 starts.
- **Runtime.** i18next 27.2.14, react-i18next 18.0.3 and @formatjs/intl-pluralrules 7.2.1. Init is
  synchronous (`initAsync: false`) and every catalogue is a static import.
- **Typed keys.** i18next 27 already types interpolation from literal resources
  (`strictInterpolationChecks`, default on), so `scripts/gen-i18n-types.mjs` only has to emit
  literal types. No wrapper of my own was needed.
  - Mutation check on `lib/i18n/types.test-d.ts`: removing each of the four `@ts-expect-error`
    lines one at a time made `tsc` fail with TS2345, TS2345, TS2345 and TS2769. Restoring them
    made `tsc` clean.
- **`useT()` takes every namespace** (`useTranslation(NAMESPACES)`). With no argument, the hook's
  `t` only accepts the default namespace's keys.
- **The polyfill test lives in a file of its own** (`plural-polyfill.test.ts`, which deletes
  `Intl.PluralRules` in `vi.hoisted`). Node caches the polyfill module once it is evaluated.
  Mutation: commenting out the polyfill import made both of its tests fail; restoring it made them
  pass.
- **`isolate()` only wraps when directions differ**, or when the interface is RTL. In English, LTR
  text is returned unchanged, so `DeleteAccountScreen.test.tsx`'s exact "Signed in as Amina
  Yusuf." still passes unedited.
- **Adjacent fix in `turbo.json`: the `gen:types` task now covers the i18n type file.**
  - Its inputs were only `src/global.css` and `package.json`, and its only output was
    `uniwind-types.d.ts`.
  - Added the catalogue and the generator as inputs, and `lib/i18n/resources.gen.d.ts` as an
    output.
  - Proved both: a deleted output came back on a cache hit, and an edited string was a cache miss.
- **Prettier.** The 12 existing files I touched were already failing `prettier --check` before my
  edits (checked against their unedited versions). I left their formatting alone and formatted
  only my new files. CI doesn't run `format:check`.
- **Sites converted.** The shared chrome words are Back, Menu, Close, Cancel, Try again, Log
  in/out, Sign up, Copy, Share and Delete, wherever they stood alone, plus "Signed in as {name}."
  in `account`. AuthSheet's "Log in"/"Create account" ternaries are left for phase 3, with the
  rest of the card.
- **Checks:** full frontend vitest 1155/1155 (93 files), then 9 i18n tests after the split;
  `tsc` clean; eslint has no new warnings; `turbo run build typecheck` for ansari-frontend passed
  from a deleted generated file.
- **Architect (10:01), the phase 5 switch, final.** Fail closed, with no
  `EXPO_PUBLIC_I18N_ALL_LANGUAGES`:
  - native shows drafts only when `__DEV__`, or when `Updates.channel` is `development` or
    `preview`; an empty or unknown channel shows none;
  - web shows drafts only on the staging API host or a localhost dev server;
  - the staging host is one named constant beside `PRODUCTION_API_HOSTS`;
  - at phase 5 this is written into the plan and into the spec's "development flag" wording.

## Phase 2: English catalogue, reading and chat surfaces

- **Namespaces.** `home`, `chat`, `answer`, `sidebar` and `topics` are new. `common` gained About,
  Terms, Privacy, Clear search and Dismiss notice. The whole of `Sidebar.tsx` is converted,
  including its account callout and colophon (`© {{year}} AH · Ansari`).
- **Composite strings are one entry each.**
  - The message sheet has separate Answer and Question entries.
  - The footnote toggle has one plural entry per group kind (`viewMoreQuran`, …).
  - The sources panel's label and announcement are plurals.
  - The thinking line's spoken status is one entry per state, joined by a catalogue separator.
- **Isolation.** `isolateText` wraps the question (not-delivered card, retry label), thread
  titles (`Delete {{title}}`, page titles), every `{{reference}}`, the panel excerpt, and the
  grade inside the grade summary.
- **Lib labels are read when drawn, not at import.**
  - `suggestedTopics()` is now a function, and its query key carries the language.
  - `SOURCE_CATALOGUE` labels are functions; footnote group headings come from `groupLabel(kind)`.
- **Translated at map time, so stale after a language change until refetch.** That covers
  `chat:untitled` in `mappers.ts`, and the Qur'an reference and grade summary built in
  `document-citations.ts`. To handle it:
  - the two parsers that take that text apart (`footnoteLabel`'s Qur'an prefix and
    `titleWithoutGrades`) accept both English and the language in force;
  - a test registers a second language and proves it, with a mutation check on each path (both
    caught);
  - **phase 5 should invalidate the thread queries when the language changes.**
- **Left as is, on purpose.**
  - `chat-trace.ts`'s `'the sources'` is an internal key and is never drawn.
  - `sample-citations.ts` is answer content.
  - The tafsir/mawsuah work titles are names of works.
- **English kept byte-identical, oddities included.** The toggle label still says "View 3 more
  Other sources sources". It is an accessibility label only, and the Arabic drafts need not copy
  it.
- **Test edits beyond imports, which could not be avoided.**
  - Three source scans read literal text that now lives in the catalogue:
    - `page-metadata.test.ts` now also reads the catalogue's titles (with an em-dash check on
      them);
    - `SidebarLegalLinks.test.ts` finds links by key;
    - `SidebarDeleteAccount.test.ts` plants its near-miss on the key. Its branch splitter used to
      end at the first `)}`, which now falls inside `{t('…')}`; it ends at the ternary's own line
      now.
  - `FootnoteToggle` lost its unused `label` prop, and its test lost that prop line.
  - The message sheet's test ids are fixed strings, no longer derived from the (translatable)
    label.
  - No behavioural assertion changed.
- **Checks.** `tsc` is clean, and frontend vitest passes 1167/1167 in 94 files. The new
  `lib/i18n/reading-surfaces.test.ts` covers the plurals, isolation in "Delete {title}", and the
  second-language parsers. ESLint shows no new warnings: every warning on the touched files is
  also there at HEAD.
- **Screenshots: before (`d94b1919`) and after, for every acceptance scene.**
  - Images: `codev/reviews/assets/spir-499/phase-2/`, 19 scenes, desktop 1440×900 and phone
    390×844.
  - Method (as in bugfix-497):
    - two `expo export -p web` builds against staging's API and auth;
    - each served in place of `staging.askansari.ai`'s files by CDP `Fetch` interception, in
      headless Chromium (`--ozone-platform=headless`), with reduced motion;
    - one real guest question ("What is the meaning of Surah Al-Fatihah?"), which gave 8 sources
      and a scripture box, and one share of that thread;
    - "not delivered" made by failing the follow-up's POST in the browser.
  - Pixel diff (`magick compare -metric AE`): 9 of 19 pairs are identical, and the rest differ by
    1–70 pixels:
    - the search field's blinking caret;
    - one antialiasing pixel in the colophon;
    - kerning between “ and A in the not-delivered sentence. It is now one text node instead of
      three, so the pair kerns.
  - No text or layout changed.
