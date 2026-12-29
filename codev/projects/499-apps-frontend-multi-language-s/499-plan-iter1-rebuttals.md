# Plan 499, iteration 1: answers to review

Gemini's lane was skipped again (agy CLI not found). Codex and Claude both returned
REQUEST_CHANGES. Every point is accepted and changed in the plan. Where a point forced a choice
that departs from the approved spec, the departure is named here for the architect.

## Codex

| Point | Answer |
|---|---|
| Loading of non-English resources is undefined | **Fixed (phase 1).** Every catalogue is a static import, registered at init. There are no lazy loaders and no `addResourceBundle` at run time, so `changeLanguage` is synchronous and per-key English fallback comes from `fallbackLng`. Unit-tested. The size is measured in phase 9. |
| `offered.json` has two schemas | **Fixed (phase 5).** One schema: an object keyed by code. English is `{}`; an offered language is `{"baseline": [the English keys at the commit that offered it]}`. The runtime, the pre-paint pin and the catalogue test all use it. |
| Native cold-start direction: `supportedLocales`, OS-driven RTL | **Fixed (phase 7).** `expo-localization` is configured `supportsRTL: false`, so the OS never mirrors for an unoffered RTL language, and direction comes only from `forceRTL`. A one-shot cold-start reconciliation in `boot.ts` covers first launch, the legacy migration, a failed reload and a reinstall, and is unit-tested. Prebuild pins are added in `app.config.test.ts`, and a native first-launch scenario is added. Declaring `supportedLocales` is not needed, because the app, not the OS, sets direction. |
| `public/index.html` and `site.webmanifest` hold English | **Fixed (phase 3).** A documented exemption: static crawler and install metadata is read before any language is known, so it stays English. The run-time `<Head>` titles and descriptions are translated. It is recorded in the allowlist and in arch.md. |
| The provenance check is unsettled | **Fixed (phase 5).** Legacy JSON is read only by the generation script, once per language (phases 7 and 9). CI pins catalogue values to the values recorded in the provenance, without reading `legacy/*`. `--check` is a manual re-verification. This reading of the spec's "generation check inside the suite", under the owner's no-checks-on-legacy rule, is named to the architect. |
| Web font assets are unspecified | **Fixed (phases 8 and 9).** `scripts/build-web-fonts.mjs` (the script `index.html`'s comment names, which doesn't exist) subsets Noto WOFF2 files into `public/fonts/`. They are committed, with a `--check`. `@font-face` rules are injected at run time under the existing family names, scoped by `unicode-range` and removed on switch. jsdom tests and a network-log check are added. |
| Pre-paint build injection is unspecified | **Fixed (phase 7).** There is no injection: a literal code→direction map in the script, plus `tests/prepaint-languages.test.ts` pinning it to `offered.json` and `languages.ts`, negative-tested. |
| Persistence, sign-in/out and no-server scenarios are missing | **Fixed (phase 7).** A persistence check on every platform, `context.test.tsx` cases for sign-in and sign-out, and `tests/no-language-sync.test.ts` (negative-tested). |
| The `turbo.json` edit is redundant | **Agreed, dropped.** `EXPO_PUBLIC_*` already covers it. |

## Claude

| Point | Answer |
|---|---|
| Typed interpolation can't come from JSON | **Agreed, fixed (phase 1).** `scripts/gen-i18n-types.mjs` writes a literal-typed `resources.gen.d.ts` (gitignored) in the `gen:types` script, which turbo already runs before `build` and `typecheck`. The type test covers an unknown key, a missing value and a wrong name, and is shown to fail and to pass. |
| The scan names a nonexistent `showToast` | **Fixed (phase 3).** The scan covers `toast(...)`/`toast.<kind>(...)` (first argument, `detail`, `action.label`), `showNotice`, `confirmDestructive`, `announce`, `new XError`/`super` in the user-facing error classes, and sentence-shaped module constants. All are negative-tested. The residual blind spot (single words in plain constants) is stated in the test header. |
| `textAlign` has no cross-platform logical value | **Fixed (phase 4).** `constants/text-align.ts` exports `textStart`/`textEnd`: `'start'`/`'end'` on the web, `'left'`/`'right'` swapped by `isRTL` on native. Whether native already swaps is settled on device in phase 7. The file is allowlisted. |
| No HTML injection mechanism | **Fixed:** a literal map in the script, pinned by a test (as Codex). |
| Phase 7 font refactor blast radius | **Agreed; the cheaper shape is taken (phase 8).** No call site changes. The web uses `unicode-range`-scoped `@font-face` under the existing family names, injected only while needed. Native picks the role map at module load by `I18nManager.isRTL`, which is constant per run after reconciliation. An English no-visible-change criterion is added. **Consequence for Tamil on native:** it uses the system Tamil face (Noto Sans Tamil on Android, Tamil Sangam MN on iOS), not a bundled one. That departs from the spec's Open Question 1 default on iOS only, and is named to the architect. |
| Native config bypasses `app.config.test.ts` | **Fixed (phases 5 and 7):** the plugin pin is updated, and RTL prebuild pins are added. |
| Phase 2 as one commit | **Agreed:** split into phase 2 (reading and chat surfaces) and phase 3 (accounts, pages, errors, plus the scan). The plan now has 9 phases. |
| `turbo.json` redundant; `src` scope; exit condition; files checked | All fixed. `src` holds only `global.css`. The exit condition is stated in the summary: no new language offered until review. `announce`/`toast`/`messageActions`/`askExit` were checked and carry no copy of their own. |
| `accessibilityLanguage` inheritance | **Fallback named (phase 7):** the app-level `AppleLanguages` locale during the native reload. |
| Reanimated worklet on a live web switch | **Added (phase 7):** a manual check that switches live, then opens the drawer. |
