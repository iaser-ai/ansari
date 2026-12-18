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
