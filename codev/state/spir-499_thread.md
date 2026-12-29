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
  - Images: [`phase-2/`](https://github.com/iaser-ai/ansari/tree/d5c9617aca3f524e2a48918c2dc3c90379b9450a/codev/reviews/assets/spir-499/phase-2) (evidence branch, see below), 19 scenes, desktop 1440×900 and phone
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

## Phase 3: accounts, pages, errors, the scan (2026-12-18)

- **Moved to the catalogue.** New namespaces `auth` (sign-in sheet, forgot/reset, every auth
  failure), `about` (About, its featured list and month names, the Terms/Privacy `<Head>`, "Ask
  Ansari a question", "Email {{address}}"), `errors` (not-found, error fallback, link notices,
  storage). `account` gained the delete page. About's linked paragraphs are `<Trans>` entries with
  indexed tags (`<0>…</0>`); the rendered text and links are unchanged (screenshots).
- **Auth copy keys.** `AuthError` gained `copy?: {key, params}`; `message` is unchanged.
  - Fixed copy (the fallbacks, `TOO_MANY`, `UNAVAILABLE`, `UNREACHABLE`, `providerCopy`) always
    carries a key.
  - A server message carries a key only when BOTH its code and its exact English are in
    `SERVER_COPY`. A reworded server message is shown as served, in English, never under a key
    that says something else. That is stricter than the plan's code-only list, on purpose:
    `USER_ALREADY_EXISTS` and `INVALID_TOKEN` each come with two different messages (apps/auth's
    and better-auth's).
  - `PASSWORD_TOO_WEAK` (apps/auth's zxcvbn suggestions) is built at run time, so it stays
    English. It joins the phase 5 review list as a known English-only text.
  - `AccountSessionEndedError`, `AccountDeleteNotSentError` and the new `StorageUnavailableError`
    (was a bare `Error` in `store.ts`) carry fixed keys.
  - Screens show `authErrorText(error, fallback)` (`lib/auth/error-text.ts`), whose map has one
    literal `t('auth:…')` per key so `tsc` checks each.
  - Pins: `lib/auth/copy-keys.test.ts` (33 cases, every key exercised) and apps/auth
    `frontend-client.test.ts` (`servedCopy`: the client's message is the served one, word for
    word, and the key is the listed one) for wrong password, taken email, short password (new
    test), the reused and the invented reset token, and a banned email sign-in. Both
    negative-tested: changing one `SERVER_COPY` message fails the apps/auth pin.
- **The scan** (`tests/i18n-literals.{scan,allow,test}.ts`). Rules as the plan lists, plus: a
  literal in a JSX expression child, and the sentence rule applies to ANY prose-shaped literal
  (not only module constants). The worklist proved why: `{isRegister ? 'Create account' : 'Log
  in'}`, `setError('…')` and a local `const title = …` were all invisible to the plan's rules.
  - Last run: 158 files, 87,878 nodes, 142 hits exempted by 17 entries, 0 open. A stale
    exemption fails.
  - Negative-tested on planted sources (10 cases) and on the real tree: putting "Go to home
    screen!" back into `+not-found.tsx` fails the scan.
  - Plan exemptions with no hit today (`load-script.ts`, `guest.ts`, `surah-names.ts`,
    `testID`, styles) are named in the allowlist header rather than as entries, since an unused
    entry fails.
- **Also translated, not in Appendix A** (they join the phase 5 review list): the seven featured
  venues ("podcast", "essay", "conference talk" are interface words); the Terms and Privacy page
  titles and descriptions; better-auth's and apps/auth's email-flow messages, one entry each
  (Appendix A names them only as "the better-auth codes' English messages").
- **Kept English:** "Effective Date:" (with the legal body), the work titles, the brand
  "Ansari" as masthead and as a new thread's page title, the dev-only stack dump.
- **Known staleness:** an error or provider note already on screen stays in the language it was
  raised in until the next attempt. Not worth state plumbing; the language selector is never on
  the same screen as these.
- **Deviations.**
  - `lib/page-metadata.test.ts` (a source scan) lists About's, Terms' and Privacy's catalogue
    titles beside Home's and Chat's, as phase 2 did for those; no assertion changed.
  - `InlineLink`'s `children` became optional (`<Trans>` supplies it).
  - `APPLE_CHOICE_COPY` keeps its export and shape (its test reads it); its values are getters
    over the catalogue.
- **Checks.** `tsc` clean. Frontend vitest 1216/1216 in 96 files with `--maxWorkers=2` (porch's
  setting). With default workers, `lib/worklets.test.ts`'s two source walks hit the 5 s timeout
  once (6.1 s, 5.5 s) under load and pass alone; not touched by this change, noted here in case
  it recurs. apps/auth `frontend-client.test.ts` 51/51. ESLint: no new warnings.
- **Screenshots** [`phase-3/`](https://github.com/iaser-ai/ansari/tree/d5c9617aca3f524e2a48918c2dc3c90379b9450a/codev/reviews/assets/spir-499/phase-3) (evidence branch, see below), 50 before (`d94b1919`) | after
  pairs, desktop and phone, same CDP method as phase 2 (driver scene `accounts`):
  - About (every scroll position), Terms, Privacy, not-found, delete account (signed out; signed
    in: start, confirm, and deleted, with a throwaway staging account deleted through the page),
    forgot password (form, empty, sent), reset password (no token, form, too short, mismatch,
    invalid token), the sign-in sheet (log in, empty, a real "Invalid email or password" from
    staging, sign up, too short).
  - Pixel diff: 31 of 50 identical; About and the legal pages differ by 1–80 px (scrollbar,
    antialiasing); the rest differ only where the typed address differs between the two runs
    (each run used its own addresses, because staging limits resets to 3 an hour per address,
    which an earlier run hit).
  - **Not shot:** the provider buttons and their notes (this build has no provider ids; covered
    by `AuthSheet.providers.test.tsx` through the same `unavailableCopy`/copy keys), the delete
    page's "session ended" and Apple-choice states, reset "password changed" (needs a real
    emailed token), and the error fallback (no way to raise it in a production build). Their
    English is pinned by tests instead: `DeleteAccountScreen.apple.test.tsx` reads
    `APPLE_CHOICE_COPY`, and `ResetScreens.test.tsx` the reset states.

## Phase 4: logical start/end styles; stage 1 check (2026-12-18)

- **Converted** every physical site outside the answer: `app/` (about, index, chat), the
  components in the plan's table, `constants/radius.ts` (`roundedTop` corners →
  `borderTop{Start,End}Radius`) and the two hooks. `paddingLeft`→`paddingStart`, `left`→`start`,
  `borderLeft*`→`borderStart*`, and so on. The three `textAlign: 'right'` sites use `textEnd` from
  the new `constants/text-align.ts` (web `'start'`/`'end'`; native `'left'`/`'right'`, swapped
  under `I18nManager.isRTL`, read once at load).
- **A trap found on the way, and guarded.** Reanimated writes an animated style to the DOM through
  `createReactDOMStyle` *without* react-native-web's `preprocess`, so `paddingStart`, `start` or
  `borderTopStartRadius` in a `useAnimatedStyle` result become `element.style.paddingStart`: not a
  CSS property, silently dropped (checked with RNW 0.21.4's own function). Animated styles
  therefore use CSS's names: `paddingInlineStart`/`End`, `insetInlineStart`/`End` (sidebar inset
  and edge, source-panel inset and edge) and `borderStartStartRadius`/`StartEndRadius` (the sheet's
  pulled corners). Native Fabric takes them too and gives them precedence over `start`/`end`
  (`YogaLayoutableShadowNode::applyAliasedProps`), so an animated value still wins over the static
  one, as before.
- **The scan** `apps/frontend/tests/physical-direction.{test,allow}.ts`, on the TypeScript AST:
  - rule 1: physical keys (`(margin|padding|border)(Left|Right)*`, physical corner radii, `left`,
    `right`) in any object literal, and `textAlign: 'left'|'right'`. Symmetric hit areas
    (`hitSlop`/`pressRetentionOffset`/`.hitSlop()`/`…SLOP` with equal `left` and `right`) pass; a
    one-sided one is flagged;
  - rule 2 (`animated`, no exemptions): an RN-only logical name inside a `useAnimatedStyle`
    function;
  - the shipped app: 159 files, 87,976 nodes, 17 hits exempted by 3 of 3 exemptions, 0 open;
  - negative tests on planted sources (planted `paddingLeft: 4` caught; `paddingStart`, comments,
    type members and `'left'` as a value pass), and on the real tree: `paddingLeft: 17` planted in
    `ToastStack.tsx` → 1 open hit; a line exemption's `physical-direction:` comment removed →
    fails; `paddingStart` put back into `useSidebarInset` → the `animated` rule fails. All restored
    green. Stale and missing-file exemptions fail.
- **Deviations from the plan.**
  - Exemptions: `BrassSendButton` (glint), `EdgeSwipe`'s one-sided `.hitSlop({ left: 0 })` (the RTL
    stage flips drawer, swipe and strip together) and `AnswerProse` whole-file (phase 6).
    `AnswerMessage`, `CitationChip` and `FootnoteGroup` have no hit (their only physical keys are
    symmetric hit areas, or none), so no entry: an entry would be stale. `AmbientVideo`'s pan (a
    transform), `AnsariMarkBrass` (SVG emboss) and `lib/script.ts` are outside the scan's reach;
    each carries a `physical-direction:` comment. `constants/text-align.ts` needs no entry (no
    `textAlign` key in it).
  - `lib/auth/context.tsx`'s counted "site" was the word "left" in a comment: nothing to convert.
- **Checks.** `tsc` clean; frontend vitest 1230/1230 in 97 files; ESLint no errors, no warnings in
  the new files.
- **Screenshots, web** [`phase-4/`](https://github.com/iaser-ai/ansari/tree/d5c9617aca3f524e2a48918c2dc3c90379b9450a/codev/reviews/assets/spir-499/phase-4) (evidence branch, see below), 75 before (`d94b1919`, before
  phase 1) | after (phase 4) pairs, desktop 1440×900 and phone 390×844, same CDP method:
  the phases 2–3 set (home, drawer, sidebar, search, thread, sources, sources panel, not
  delivered, share, About, Terms, Privacy, not found, reset/forgot, sign-in sheet, delete account)
  plus phase 4's own: the collapsed desktop rail (chat and home), a hovered row with its action,
  and the toast stack (desktop and phone, with clipboard permission granted so the toast shows).
  Fresh staging guest thread `be92a316-21d0-4286-8fdd-5e1f8206b475`.
  - Pixel diff (2 % fuzz): every pair 0–8 px except where the content differs between runs: the
    typed addresses (auth, forgot: each run its own address), About desktop 0 (the sidebar list
    caught loading in one run), and About scroll positions (≤80 px, antialiasing). The first
    not-delivered pair was caught at different scroll offsets; re-shot: 8 px.
  - The phase-4 scene's "open the sources panel with the rail collapsed" click did not open the
    panel in either build; that pair is dropped. The panel's inset and edge are in
    `sources-panel-desktop` (0.8 px).
- **Still owed for stage 1:** the iOS Simulator (Safari + idb), native iOS and native Android
  before | after images. They need the Mac; asked of the architect.

## Stage 1 PR #502: integration review fixes (2026-12-18)

The architect's integration review (PR comment at `6149eca`) asked for six fixes. All done; no
phase 5 work started.

1. **Fragment sentences.** AuthSheet's footer lines are one entry each with the action as a tag
   (`auth:switchToLogIn`, `auth:switchToRegister`, `auth:orContinueAsGuest`; the five fragment
   keys are gone). About's featured item: `about:featuredLabel` and `about:featuredVenueMonth`.
   The catalogue scan gained a `fragment` rule: a template of only substitutions and punctuation
   in a text position, or JSX values joined by a punctuation-only separator. Planted tests and
   near-misses (`{' '}`, keys, testIDs); on the real tree it reports About's two old sites (lines
   90, 130) and nothing in the fixed file. Spec Appendix B gained a rule for these joined entries.
2. **Directory vs import table.** `lib/i18n/i18n.test.ts` compares `locales/en/*.json` with
   `resources.en`, by name AND content; tested on a temp dir with a planted file and a mis-wired
   namespace, and by planting a file in the real `locales/en` (fails; removed, green).
3. **"Native takes too" was half wrong, and hid a real bug.** Reanimated 4.7.1 on native passes
   every style update through `stylePropsBuilder` (`updateProps.native.ts`). Its `{ as:
   'paddingLeft' }` entries borrow only the *processing*; the key is kept, so
   `paddingInlineStart` reaches Fabric under its own name and Yoga resolves it by direction.
   Pinned by `hooks/animated-logical.test.ts` against the real builder. The four hooks' styles
   are applied on the web only (callers gate on `desktop` / `useSourcePanelPresentation`, both
   web-only; native is phone-only); comments now say so. **But** RN's
   `CascadedRectangleCorners::resolve` takes `topStart ? topStart : startStart`: the sheet's
   static `borderTopStartRadius` (from `roundedTop`) would have pinned the corner under the
   animated `borderStartStartRadius` on native, so the corner would not grow mid-drag.
   `roundedTop` now uses `borderStart{Start,End}Radius`, and the physical-direction scan has a
   `corner` rule (any `border{Top,Bottom}{Start,End}Radius`), negative-tested by reverting
   `roundedTop`. Web pixels unchanged (sheet corners 0 px on phone).
4. **English fixed (the one deliberate visible change in stage 1, accessibility labels only):**
   "View N more Other sources sources" → "View N more other sources"; "Scholarly works sources"
   → "scholarly works"; and the `_one` forms say "source"/"work". `answer:gradeMore` at 0 is
   unreachable: `grades` is set only with two or more (`lib/document-citations.ts:233`).
5. PR body: the two auth-file changes that are not string moves, and `SERVER_COPY`'s 5 of 11
   rows pinned against the real service.
6. **Web size:** the single web JS bundle grows from 3,863,685 to 4,058,532 bytes (+194,847,
   +5.0 %), gzip 949,391 → 1,010,673 (+61,282, +6.5 %). The English catalogue is ~20 KB of that
   raw; the rest is i18next, react-i18next and the plural rules data for the eight languages.

Checks: `tsc` clean; frontend vitest 1237/1237 in 98 files; ESLint no errors. Re-shot About's
featured line and the sign-in sheet (log in, sign up) before | after: same text, 0–41 px.

## Screenshots moved off the merging branches (2026-12-18)

The owner's concern: the 145 before | after JPEGs (9.2 MB) would have grown every clone by about a
quarter, permanently, once merged (the repo merges with merge commits only, so deleting them in
a later commit would still carry the blobs into develop's history). With the architect's approval:

- **Evidence branch `review/499-stage1-web-screenshots`**, never merged, pinned at `d5c9617a`
  (the head the integration reviews and the EAS after-build were done on). The images:
  https://github.com/iaser-ai/ansari/tree/d5c9617aca3f524e2a48918c2dc3c90379b9450a/codev/reviews/assets/spir-499. A default clone still fetches that branch, so it is **to be deleted once the project's
  final PR has merged**.
- The 14 commits after `2de6acd9` were rewritten (`git filter-branch --index-filter 'git rm -r
  --cached --ignore-unmatch codev/reviews/assets/spir-499' -- 2de6acd9..HEAD`). `git diff
  d5c9617a 9bafddf7` is exactly the 145 image deletions; the `apps/` tree hash is identical;
  no image object is reachable from the rewritten commits. Commits through `2de6acd9` (spec,
  plan, gates, phase 1) kept their SHAs; porch's status records no SHAs. Phase commits named
  earlier in this thread (`10bf56b0`, `29745974`, `18f105f7`, `d5c9617a` and porch's own) are
  the pre-rewrite SHAs, reachable on the evidence branch.
- **Standing rule from here on:** no screenshot or other image is committed to a branch that
  merges. Evidence goes to scratch and to never-merged `review/499-…` branches, linked by pinned
  commit.

## Phase 5: language choice (2026-12-19)

What it delivers: the language in force at start, the saved choice, the offering gate, the
review tooling and the selector. Production looks the same: `offered.json` is `{"en": {}}`.

- **Resolution** (`lib/i18n/resolve.ts`, pure): saved `ansari-language` → legacy `ac-language`
  (mapped `tur`→`tr`, `tml`→`ta`, `in`→`id`) → first offered device language → English. An
  unusable stored value is ignored and kept. The legacy value is copied under the new key only
  when the new key was read and is empty, so a failed read never lets it overwrite a choice.
  `boot.ts` runs it behind the splash/font gate (`useLanguageBoot` in `_layout.tsx`); it never
  throws.
- **Native modules load lazily.** `expo-localization` is read with `import()` (added to
  `tests/native-lazy-imports.test.ts`, lazy count 3 → 4), and so is `expo-updates` for the
  channel. JavaScript that reaches a binary without them starts in English.
- **The draft switch**, as agreed (fail closed, no variable): `lib/i18n/drafts-rule.ts`. Native:
  `__DEV__` or channel `development`/`preview`. Web: bundle built against the staging API host,
  or a localhost page. `STAGING_API_HOST` sits beside `PRODUCTION_API_HOSTS` in
  `scripts/check-web-env.mjs`, pinned equal to the app's (host of `DEFAULT_API_URL`). Negative
  tests: production hosts, unknown host, staging look-alike, empty/missing/unknown/`Preview`
  channel. `tests/no-test-switch.test.ts` now lists `lib/i18n/drafts.ts`'s `__DEV__` with its
  reason. Spec and plan wording updated (the plan's `EXPO_PUBLIC_I18N_ALL_LANGUAGES` is gone).
- **Staleness on a language change:** thread list and threads are invalidated
  (`lib/i18n/stale.ts`, tested on a real QueryClient). Found while doing it: two render-time
  `t` calls through the module-level `t` (ThinkingLine's spoken label, AnswerProse's link hint)
  would be memoized by the React Compiler and stay in the old language; both now use the
  component's `t`.
- **Catalogue rules** in `scripts/i18n-catalogue-lib.mjs`, run by `tests/i18n-catalogue.test.ts`
  over the real tree (308 English keys) and over fixtures. Negative tests fail with exact messages:
  an offered draft, a placeholder mismatch, a lost `<0>` tag, a later key missing and not listed
  for review (the listed near miss passes), a missing baseline key, an edited legacy value,
  stray or missing provenance, unparseable JSON, `offered.json` off schema.
- **Hand-run scripts.** `import-legacy-locales.mjs <lang> [--check]` with `legacy-map.json`
  (Appendix B, A and B rows minus `login.title`, plus the two `join` drafts), and
  `i18n-review.mjs <lang>`. Exercised on ar/ta/ur, then the generated files were deleted (Arabic
  is generated for real in phase 7): 28/27/26 legacy entries; Urdu `login.forgot*` missing →
  drafts; Tamil `common.authorizedFooterText` app/web disagreement → draft with both values; the
  checker passes over all three. `--check`: 0 differences; a tampered catalogue value and a
  tampered recorded value each give exit 1 naming the key; regenerating restores 0.
- **Selector:** `components/LanguageSheet.tsx` (radio list by endonym, `aria-checked` on the
  web, 360 px dialog on desktop), raised from a "Language · English" row above the rail's
  colophon (`sidebar-language`), shown only when more than one language is offered or drafts
  are shown. New keys `common:language`, `common:selectLanguage`.
- **Web check** (`expo export -p web`, served in place of staging by CDP, headless Chromium):
  - staging-built bundle, `localStorage['ac-language']='tur'` then reload: screen English,
    `ansari-language=tr`, `ac-language=tur` kept, row "Language English" shown, sheet lists
    `language-en` checked; choosing English saves `en`; phone drawer shows the row.
  - production-built bundle (prod hosts blocked in the browser): same migration, **no Language
    row**.
  Screens in scratch only (`~/.cache/spir-499-scratch/shots/p5/`), none committed.
- **Release note:** RELEASE.md "The interface language release": a store build first from here
  on (new native module and config plugin change the fingerprint).
- **For phase 7:** the `expo-localization` plugin with `supportsRTL: false` also writes
  `android:supportsRtl="false"` into the manifest, so phase 7's plugin must set it back to
  `true`. The `cantChangeLanguage*` map rows join `legacy-map.json` with their keys in phase 7.
  The simulator profile goes in its own commit on the conditions the architect relayed.

Checks: `tsc` clean; frontend vitest 1326/1326 in 104 files; ESLint: no warnings in the 31 files
this phase touches.

## Phase 6: answers pin their own layout direction (2026-12-19)

- **Answer root.** `AnswerProse` wraps its blocks in a View (`answer-root`) carrying
  `direction: answerDirection(content)` (native layout) and `dir` (web). On the web this matters
  more than it looks: react-native-web compiles a logical style to a physical side by its locale
  context, and only an element with `dir` (or `lang`) opens a new context
  (`createElement` wraps it in a `LocaleProvider`). So the root's `dir` is what makes `paddingStart`
  inside the answer resolve by the answer's direction, not the page's.
- **Hand flips retired.** `quote`/`quoteRtl` → one `quote` (`borderStartWidth`, `paddingStart`,
  `borderStartColor`); `listRowRtl` (`row-reverse`) and `listMarkerRtl` gone. The marker column
  is now a View (`minWidth 17`, `marginEnd 9`, `alignItems: 'flex-end'`) around the marker text,
  not a physical `textAlign`: the platforms disagree on whether a physical `textAlign` follows a
  subtree's direction (iOS Fabric maps Left/Right to NSTextAlignmentLeft/Right as is; Android's
  `getTextAlignment` swaps by `isRTL`), and Yoga's `flex-end` follows direction on all three.
  Also logical: the scripture pill row (`start/end: 12`), table cell gap and stacked-field label
  (`paddingEnd`). Code blocks keep `dir="ltr"`.
- **`lib/pin-direction.ts`** (new): `pinDirection` moved out of `AnswerProse`, plus
  `pinTextDirection(text)` for the reader's own words: `dir="auto"` on the web, the text's
  `answerDirection` as `writingDirection` on iOS and as the leading mark on Android. Used by
  `AskedQuestion` and the sidebar thread titles. On the web both already got `dir="auto"` from
  react-native-web, so nothing changes there.
- `AnswerMessage`, `CitationChip`, `FootnoteGroup`: no physical sites beyond symmetric hit
  areas, which the scan does not flag; nothing to convert. The answer's footer (sources, Copy,
  Share) stays interface chrome and follows the interface.
- **Scan:** the `AnswerProse.tsx` whole-file exemption is removed; 2 exemptions left (brass glint,
  edge-swipe strip).
- **Tests:** `AnswerProse.test.tsx` "layout direction (#499 phase 6)": Arabic answer → root
  `dir`/`direction` rtl, quote rule and padding on the right from logical classes
  (`r-borderInlineStartWidth`, `r-paddingInlineStart`), marker gap on the left from
  `r-marginInlineEnd`, `align-items: flex-end`, list row `row`, no `*-reverse` anywhere; English
  the mirror; the Arabic answer gives the same layout under an rtl and an ltr ancestor; an
  English answer stays ltr under an rtl ancestor; code stays ltr. Mutation-checked: dropping the
  root pin fails all four layout cases; putting the quote/marker back to physical fails them and
  the scan. `lib/pin-direction.test.ts`: per-platform pins. The block helper in the test now
  skips the root (`[dir]:not([data-testid="answer-root"])`).
- **Web before/after** (English interface): phase 5 export vs phase 6 export, a real staging
  thread's messages replaced in the browser by a fixture (Arabic answer with quote, heading and
  numbered list; English answer with a scripture box, bullets and a quote; Arabic thread title),
  desktop 1440 and phone 390. 5 pairs, **0 differing pixels** each (ImageMagick AE, no fuzz).
  Images in scratch only (`~/.cache/spir-499-scratch/out-p6-{before,after}/`), none committed.
- **Owed:** the iOS Simulator and native iOS/Android images for this phase; asked of the
  architect with the stage 2 native runs.

Checks: `tsc` clean; frontend vitest 1337/1337 in 105 files.

## Phase 7: the right-to-left interface and the Arabic catalogue (2026-12-19)

**Separate commit first:** `dea0555c`, the `preview-simulator` EAS profile under main's five
conditions (own commit, new profile only, `preview` Environment, pin test
`apps/repo-scans/tests/eas-profiles.test.ts`, RELEASE.md row). Main reviewed it, no findings.
Note for the PR and every dispatch: always `platform=ios` with that profile (`all` builds a
duplicate Android preview).

**What landed:**
- **Native config.** `app.config.ts` gains `withAndroidSupportsRtl`: expo-localization's plugin
  with `supportsRTL: false` writes `android:supportsRtl="false"`, and Android then mirrors
  nothing, `forceRTL` included. Expo runs the most recently registered mod first, so a mod
  registered in `app.config.ts` (before app.json's plugins are applied) runs after
  expo-localization's. Two real-prebuild pins in `app.config.test.ts`; the Android one,
  negative-tested by dropping the plugin, fails on exactly `android:supportsRtl="false"`.
- **expo-localization's native side** (read, `LocalizationModule.swift` / `.kt`): with no
  `forcesRTL` in the config it applies `forceRTL(false)` ONCE, on the very first launch, then
  leaves the direction to the app. Compatible with the cold-start reconciliation below.
- **Direction runtime.** `lib/i18n/direction.ts` (native: `I18nManager`, `forceRTL` then
  `Updates.reloadAsync`, else "next launch"; the cold-start reconciliation guarded by
  `ansari-direction-reload`) and `direction.web.ts` (live: `<html lang dir>` on every change).
  `lib/i18n/flip.ts`: `towardEnd`, `startSide`, `backChevron`. Each language's direction now
  lives in `languages.ts` (`DIRECTIONS`, test-checked against i18next's list).
- **Web root.** `app/_layout.tsx` puts `dir`/`lang` on the GestureHandlerRootView (an RNW View
  on the web) so react-native-web resolves logical styles in the right direction (phase 6's
  finding).
- **Selector.** `chooseLanguage` + `pickLanguage` (LanguageSheet): a direction change on native
  is refused while an answer streams (`lib/i18n/busy.ts`, published by the chat screen), asks
  ("Ansari will restart to switch to ⁨العربية⁩."), refuses if the save fails, and only then
  `forceRTL` + restart; a failed restart says "Applies the next time you open Ansari."
- **Flips:** drawer, edge swipe (hit slop side + sign), chat back swipe, row reveal, source
  panel slide, the three back chevrons. Physical-direction scan: EdgeSwipe's exemption now
  covers `left: 0` and `right: 0` (chosen by `startSide`).
- **Legal body** pinned `dir="ltr" lang="en"` / `direction: 'ltr'`; bar and back follow the UI.
- **Google button** `locale: i18n.language`. **iOS** `accessibilityLanguage` on the focused
  screen root (`useScreenLandmark`) and `+not-found`. The `AppleLanguages` fallback is NOT
  added: only if VoiceOver ignores the prop on the device.
- **Pre-paint script** in `public/index.html` (first script in the page): MAP literal of the
  OFFERED languages only (`{ en: 'ltr' }` today); saved → legacy → browser languages, as
  `resolve.ts`. `tests/prepaint-languages.test.ts` pins MAP to `offered.json` + `DIRECTIONS`
  (negative fixtures) and runs the script in jsdom (injection values change nothing);
  mutation (accept any code) caught.
- **No server sees the language:** `tests/no-language-sync.test.ts` (AST: `/preferences`
  literals; `language|lang|locale|lng|interfaceLanguage` in a sent object), planted-line
  negatives and near misses. `context.test.tsx`: sign-in/out and guest provisioning leave the
  stored language and the language in force alone.
- **Arabic catalogue:** `locales/ar/` — 30 legacy entries, 316 drafts (written by me, all
  `draft`), `locales/review/ar.md`. `import-legacy-locales.mjs ar --check`:
  `ar: 30 legacy entries checked, 0 differences`. Not offered (`offered.json` is `{"en":{}}`);
  a test offers it in a copy of the tree and shows every draft fails the gate.
  - **Plurals:** the importer and review list now key plurals by the TARGET language's CLDR
    forms (Arabic: zero one two few many other), and the catalogue rule requires exactly those
    forms (fixtures: French lacking `many`, or carrying `two`, fail). Unit test: 0/1/2/5/11/100.
  - New English keys in `common`: `cantChangeLanguageWhileAnsariWritingAlert{Title,Message}`
    (legacy-map table A rows added; the English message is re-worded to match the reviewed
    Arabic, legacy's English was broken), `restartToSwitch`, `restart`, `appliesNextLaunch`,
    `languageNotSaved` (new, a draft in every language).
- **Adjacent bug fixed:** the home screen passed `useListSuggestedQuestions` its own query key
  without the language (phase 2), so after a live switch the suggested questions stayed
  English. The hook's language-keyed key now wins; `lib/api/suggested-questions-language.test.tsx`
  (mutation-checked).
- **Security's three wordings** are drafts in `ar` and stay unoffered: they go past the
  security architect before the Arabic offering commit.
- **`APPLE_CHOICE_COPY`**: not touched in this phase, so left as is.

**Checks:** `tsc` clean; frontend vitest 1402/1402 (110 files) before the suggested-questions
fix, rerun by porch; no new ESLint warnings beyond the suite's own `import/first` pattern for
tests that mock before importing.

**Web, desktop Chrome (headless, staging export `dist-p7`, Arabic as a draft):** live switch
from the sheet → `<html lang="ar" dir="rtl">` and the app root `rtl:ar`; Arabic text and Arabic
suggested questions; rail on the right (Language row x 1340–1425 of 1440); sources panel at the
end (x 0–380 in Arabic, 1060–1440 in English) with the column indented from it; Terms body
`dir=ltr lang=en`, computed `ltr`; reload keeps `ar`; phone drawer enters from the right
(x 290–375 of 390 for the Language row); back chevron points right; English answer stays LTR;
back to English live → `ltr`. **First paint** on a local verification copy whose MAP includes
`ar` (not committed): with the bundle held, `<html dir="rtl" lang="ar">` while `#root` is
empty. Screenshots in `~/.cache/spir-499-scratch/out-p7/` (not committed; evidence branch
later).

**Owed (needs the Mac Tower / devices, via the architect):** iOS Simulator Safari + idb runs,
native iOS and Android builds (restart flow, refused mid-stream, mirrored gestures, VoiceOver /
TalkBack in Arabic, cold start with stored `ac-language=ar`, the five `textStart`/`textEnd`
sites, Hermes plurals), and the one session on the owner's iPhone.

## Phase 7 native builds (2026-12-18, architect's order: before phase 8)

Dispatched from `builder/spir-499` at `cd180a26` (= `42db8fe6` + porch's status.yaml only):
- iOS `preview-simulator`: GitHub run 50386073370 → EAS workflow
  https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28aee-a907-7ecd-b139-2055b4c5166c
- Android `preview`: GitHub run 50386086886 → EAS workflow
  https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28aee-cec5-75e4-a8ca-27039bcac741

Build ids are on those pages (no EAS login on this machine). The Mac Tower runs the screen list;
results to be recorded here when they come back.

## Phase 8: the Arabic interface typeface (2026-12-19)

- **Native:** `constants/colors.ts` `fontsFor(rtl)`; `fonts` is chosen once at module load by
  `I18nManager.isRTL` (never on the web). RTL: body roles → Noto Sans Arabic 400/500/600/700,
  display roles → Noto Naskh Arabic 600/500 (`displayItalic` → Naskh 500, which has no
  italic). `prose*`, `arabic`, `mono` unchanged. `hooks/useAppFonts.ts` registers the six Noto
  faces only when `isRTL` (test pins the registration block to the names the map uses;
  mutation caught after tightening the check off the import line).
- **Web:** `hooks/useAppFonts.web.ts` injects `<style id="ansari-arabic-type">` while the
  interface is RTL: `@font-face` under the interface faces' own family names with an Arabic
  `unicode-range`, removed when the language changes away. `scripts/build-web-fonts.mjs`
  (`pnpm build:fonts`, `--check`, deterministic; stale-file negative test exits 1) writes
  `public/fonts/Noto*.woff2`, Arabic-subset: 43–51 KB each, 283,636 bytes for six.
- **Deviation (web only):** `Literata_500Medium` is both `displayMedium` (interface) and
  `proseSemiBold` (answers). Aliasing it means a bold Arabic word inside an answer is set in
  Naskh 500, not the system fallback, while the interface is Arabic. Native has no such
  overlap (roles, not families). Recorded for the review.
- **Network log (headless Chrome, staging export `dist-p8`):** English with an Arabic thread
  title in the rail (thread list rewritten to «سورة العصر وقيمة الوقت»): no `/fonts/Noto*`
  request, no injected rule. Arabic: `NotoSansArabic_400/500/600` fetched, rule present (Naskh
  is fetched only where a display role sets Arabic glyphs). Back to English: rule removed.
- **Sizes:** web export +285,441 bytes (the six WOFF2, fetched only in Arabic); JS bundle
  +1,729 bytes (+443 gzip). Native: the six TTFs are 1,177,236 bytes uncompressed, under the
  ~1.5 MB line, so the Naskh display weight stays. The real IPA/APK delta comes with the next
  native build.
- **English unchanged:** pixel diff against the phase 7 export on the p7 scene's English
  screens: 0 px, except the first home shot (292 px, the ambient video's frame; the same screen
  later in the run is 0).
- **Fixed on the way (phase 4 missed them, seen in the Arabic drawer):**
  - the rail row's hover fade was a physical CSS mask (`to right`, parked off the right): in
    RTL it hid the first word of an Arabic title. Now chosen by direction (`TITLE_FADE`).
  - the colophon links ran off the rail in Arabic: they wrap now (`flexWrap`, `columnGap`).
    English still fits on one line (0 px diff).
- **Known, not fixed here:** a thread title in the OTHER script (an English title in the
  Arabic rail, an Arabic title in the English rail) has its first characters under the hover
  fade and the action button, because the button sits at the interface's end and the text
  starts there. True before this phase for Arabic titles in English; a follow-up candidate.
- Checks: `tsc` clean, frontend vitest 1410/1410 (113 files), no new lint warnings,
  `build-web-fonts.mjs --check` 0 stale.
- Screenshots: `~/.cache/spir-499-scratch/out-p8`, `out-p8b` (not committed).

## Stage 2 device-run findings (2026-12-19)

The Mac Tower ran `42db8fe6` on iOS Simulator native, Android emulator native and Simulator Safari
(issue 499, last two comments; screenshots on `review/499-stage2-rtl-screenshots`). The mechanics
passed. The architect's disposition: fix 1, 2, 3, 4, 6; assess 5. Done in this commit:

1. **Drawer "···" over a title's first letter** (title in the other script). The row now holds a
   gutter on the button's side for such a title (`rowTitleClear`, `runsAgainst`) instead of fading
   its head under the button; same-script titles keep the fade. Text still runs and now aligns by
   its own script (see 6).
2. **Composer left-to-right in Arabic** (iOS, web). `pinFieldDirection`: empty → interface
   direction, typed → the words' script. Web via `dir` (RNW's default `dir="auto"` reads an empty
   textarea as LTR). iOS via `writingDirection` plus a PHYSICAL `textAlign`: RN 0.88 passes the
   layout direction into a TextInput's measuring (`BaseTextInputShadowNode`) but not into its text
   attributes, so `RCTResolveTextAlignment` sees LTR and natural → left. Android untouched
   (EditText already started at the right; typed case owed to the re-run).
3. **Android Sources heading lost its count** ("المصادر ·"). The cause is NOT confirmed: no
   Android toolchain here, and RN's `TextLayoutManager` width path (desiredWidth, no boring layout
   for RTL) shows no obvious clip. Removed the trigger instead: title, dot and count are three
   texts in a header row (mirrors by itself; no paragraph mixes an RTL word with a digit run in a
   nested span). Accessible name `answer:sourcesHeading` ("Sources, 3"). Re-run must confirm.
4. **"OK" in the Arabic refusal dialog.** `showNotice` passes `[{ text: t('ok') }]`; new
   `common:ok` (ar draft "حسنًا"). Only `lib/notice.ts` raises `Alert.alert`. The literal scan now
   reads `Alert.alert` (title, message, each button's `text`), `confirmAction`, and flags an
   `Alert.alert` with no buttons array (mutation: removing the buttons from `showNotice` → 1 hit).
5. **Restart dialog buttons not mirrored.** Assessed, left: it is the OS's alert. `forceRTL` only
   stores a preference RN's own layout reads (`RCTI18nUtil`, Android `I18nUtil.forceRTL` →
   SharedPreferences); `RCTAlertController` and `AlertFragment` set no direction, so UIKit and
   Android lay the dialog out by the phone's language (English on the test phones).
6. **English in the Arabic interface right-aligned on native, left on web.** Platforms now agree
   on the web's rule: non-interface text aligns by its own script. `pinTextDirection` adds
   `textAlign: 'right'` on native when the text runs against the interface: RN swaps left/right
   under RTL (iOS `RCTResolveTextAlignment`, Android `getTextAlignment`), so `'right'` is the
   interface's end = the other script's start. Applied to: asked question, drawer title, source
   folio reference/title/grades/translation, Sources header excerpt (quotes now
   `answer:quotedExcerpt`), About's published titles. Rule stated once in arch.md ("Whose
   direction a text takes").

Side note for the review: `constants/text-align.ts` assumes native does NOT swap
(`textStart` = `'right'` under RTL). The source says it does, so `textEnd` renders at the physical
right in Arabic. The device run saw the five sites "at the start as expected", which fits the swap.
Not changed here; flagged for the architect.

Checks: `tsc` clean; frontend vitest 1422/1422 (113 files); no new lint warnings; mutation of the
heading test (old nested heading → 2 fail) and of the alert scan (above).

## Stage 2 re-run builds (2026-12-19)

Dispatched at `a93d4699` for the Mac's re-run of findings 1–4, 6 and the phase 8 typeface:
- iOS `preview-simulator`: GitHub run 50396529977 → https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28b28-03fa-76dd-b017-e982d703d701
- Android `preview`: GitHub run 50396543575 → https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28b28-292a-7f57-a717-8d661b6e5c5d

Architect: leave `constants/text-align.ts` unchanged until the Mac reports on the five
`textStart`/`textEnd` sites in Arabic. Then on to phase 9.

## Phase 9: Urdu, Tamil, Turkish, Bosnian, Indonesian, French (2026-12-19)

- **Catalogues.** `import-legacy-locales.mjs` for `ur ta tr bs id fr` (legacy `ur tml tur bs id
  fr`): 28–30 legacy entries each, the rest drafts (279–295 per language; plural keys in each
  language's own CLDR forms: bs one/few/other, fr one/many/other, id other only). Draft notes from
  the import: Urdu lacks `login.forgotMessage` and `login.forgotYourPassword`; Tamil app/web
  disagree on two keys (drafted to the current English); every language has the two joined auth
  links. Drafts were written per language in parallel, then checked by script: every key present,
  placeholders and `<n>` tags equal to English, Western digits. `--check` 0 differences for all
  seven languages; `locales/review/<lang>.md` generated for each.
- **Fixed in the drafts after a phone-width check:** the home screen's suggestion chips clamp at
  two lines, and 11 draft questions were cut off (ta 5, id 3, fr 2, tr 1). Each was shortened to a
  wording measured to fit the live chip at 390 px in its own face, and carries a reviewer note.
  The Tamil "Select text" hints quote the legacy button label verbatim (its typo, a doubled ய்,
  noted for the reviewer) so the hint names the button the reader sees.
- **Faces.** Urdu: the Arabic faces unchanged (native role map by `isRTL`; web rules key on
  direction, so `ur` is covered). Coverage checked with harfbuzz: Noto Sans Arabic and Noto Naskh
  Arabic carry every Urdu letter in the legacy Urdu JSON plus ٹ ڈ ڑ ں ے ہ ھ ۓ ۂ. Tamil web:
  `@expo-google-fonts/noto-sans-tamil`, 400–700 subset to U+0B80–0BFF + ZWNJ/ZWJ by
  `build-web-fonts.mjs` (4 WOFF2, 56,064 bytes, fetched only in Tamil); the display roles take
  the sans at the same weight (no Tamil serif). `hooks/useAppFonts.web.ts` now holds one style
  element (`ansari-interface-type`) whose rules are chosen per language and replaced on a switch
  (ar → ta → ur never stacks). Tamil native: the system face by fallback, as the plan said.
- **Tests.** Catalogue test: every language complete, none offered, and offering any one of them
  fails while it holds drafts. New `lib/i18n/boot-offered.test.ts` mocks `offered.json` to offer
  all eight and boots on the real catalogues: `tr-TR`, `ta-IN`, `in-ID`, `id-ID`, `bs-BA`, `fr-CA`
  each start in their language; stored `tml`/`tur` resolve. Plural spot checks for bs (1, 3, 5,
  21), fr (0, 2, 1,000,000) and id. Web faces: Arabic for ar and ur, Tamil for ta, none for the
  Latin languages. Literal scan: "Bahasa Indonesia" exempted as an endonym. Mutations: deleting a
  French key fails the completeness test; breaking the Tamil branch fails 3 font tests.
- **Web check** (staging-built export, headless Chromium, 390×844, drafts shown by the staging
  rule): ta, ur, tr, bs, id, fr each on home, drawer, sign-in sheet and a thread; ta and ur also
  desktop home and About. Urdu: `dir=rtl`, drawer from the right, sheet mirrored, Arabic faces
  fetched. Tamil: Noto Sans Tamil fetched, no clipping on the sheet, drawer or home apart from the
  chips above (fixed). Bosnian and Turkish otherwise clean. Native (iOS, Android) per language is
  owed to the Mac: no toolchain here.
- **Sizes.** Web JS bundle +249,432 bytes (+45,067 gzip) for the six catalogues (export with and
  without their registration). Web fonts +56,064 bytes, Tamil only. Native: no new font files;
  the catalogues ride in the JS bundle.
- Checks: `tsc` clean; frontend vitest 1465/1465 (114 files); no lint findings on the touched
  files; `build-web-fonts.mjs --check` 0 stale. Screens in `~/.cache/spir-499-scratch/out-p9`
  (not committed).

## Stage 2 re-run at a93d4699: the three points and text-align.ts (2026-12-19)

The Mac's re-run (issue 499, last two comments) found all five fixes holding. The architect's
disposition: fix a, b and c, and make `constants/text-align.ts` truthful.

- **a. Drawer footer wrapped in Arabic** (trailing dot, Privacy alone on a second line). Now the
  links sit on one line when the whole line fits, otherwise one link per line with no separators
  (`lib/colophon-layout.ts`, measured from the row's own `onLayout`). They never wrap by
  `flexWrap`. Web check (390 px, staging export): English is one line; Arabic, Urdu, Tamil,
  Turkish, Bosnian, Indonesian and French are stacked, each aligned to the start edge, 0 dots, no
  overflow. Turkish alone needs 247 px of the 226 px row, so every language but English stacks at
  phone width.
- **b. A mixed-script reference ("القرآن Al-Fatihah 1:1") at the left on native.** The rule for
  every text that is not an answer is now the FIRST strong character
  (`lib/script.ts` `firstStrongDirection`), which is what the web's `dir="auto"` applies: the
  question, thread title, source reference/title/excerpt/grades/translation, About's titles and
  the composer's typed words. Native used `answerDirection` (majority of letters, which gives
  "ltr" for that string). Answers keep the majority rule, because they are long and may open with
  a Latin citation. Tests use the exact string, and putting the majority rule back fails 3.
- **c. Restart dialog instead of the refusal, ~13 s after a follow-up.** Examined, and two
  windows are real:
  1. `isPending` turns false when the last chunk ARRIVES, while `useRevealedText` is still writing
     the rest onto the page ("hurried out"). The selector read idle with answer text still
     appearing. This fits the Mac's report.
  2. Between the tap and the render that sees `isPending` (the mutation's notification is
     batched), busy was still false.

  Now the chat screen publishes `answerBusy(pending || sendStarted, streamingText, revealedText)`.
  It is busy until the reveal has caught up, and it is set synchronously in `send()`;
  `sendStarted` is cleared by the call's own `onSettled`, so coalesced notices cannot leave it
  stuck. `chooseLanguage` also re-checks busy after the restart question is answered. Mutations:
  dropping the reveal term fails `busy.test.ts`, and dropping the re-check fails the new
  LanguageSheet case.
- **text-align.ts.** React Native's source resolves a native `'left'`/`'right'` against the text
  node's OWN layout direction: iOS `RCTResolveTextAlignment` (RCTAttributedTextUtils.mm) and
  Android `TextLayoutManager.getTextAlignment` (normal/opposite against the paragraph). So native
  `'left'` already is the start. The module swapped them again under RTL, so every `textEnd` sat
  at the START in Arabic. The device run looked right because the one site that wants the
  physical right (the source folio's Arabic verse) was right by that double swap, and the other
  two sites (About's year column, the legal list markers) are a few pixels from their
  alternative. There are three sites, not five: all are `textEnd`, and `textStart` is unused.
  Fixed: native `textStart`/`textEnd` = `'left'`/`'right'` in both directions; new
  `alignTo(textDirection, layoutDirection)` for the verse, which aligns by its own script. Web
  check: the verse was at the LEFT in the Arabic interface on the web (RNW resolves `end` by the
  page's `dir`), and is now at the right in both languages. The React Native source lines are
  pinned in `constants/text-align.test.ts`, so an upgrade that changes them fails there.
- **Porch's phase 9 test check** failed once on #508 (`apps/auth/tests/limits.test.ts` list-walk
  timeout under machine load; the branch changes nothing in apps/auth). It was re-run after the
  quiet window, with no override.
- Checks: `tsc` clean; frontend vitest 1501/1501 (117 files); no new lint warnings (`chat/[id].tsx`
  has the same 6 as HEAD). Screens in `~/.cache/spir-499-scratch/out-p9fix` (not committed).

## Final build pair (2026-12-19)

Porch's phase 9 checks passed on the re-run after the quiet window (build 5.7 s, tests 580 s,
#508 green). Recorded as `c660bf31`. The one final pair, dispatched at `fec0983f` for the Mac's
last run (per-language native screens and the re-run re-checks; list sent to the architect):
- iOS `preview-simulator`: GitHub run 50406620243 → https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28b63-dbbc-755f-a82f-d6e0f37eb6d8
- Android `preview`: GitHub run 50406624879 → https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28b63-d791-7b37-9925-7d5aa217ee70

## Review artifacts (2026-12-19)

- Written: `codev/reviews/499-apps-frontend-multi-language-s.md`; arch.md "Interface language and
  direction (#499)" plus two corrections (the first-strong rule for non-answer text, the #228
  quote rule's side); `lessons-learned.md` "Interface languages and right-to-left" (10 lessons,
  cold); the arch-critical and lessons-critical map lines; README "Interface languages (#499)".
- **PR not opened yet**, on the architect's standing order: it waits for the Mac's run on the
  final pair at `fec0983f`. The review's stage 3 native item and the VoiceOver/TalkBack item are
  marked pending until then.

## PR #509: integration review round 1 (2026-12-19)

The architect's review at `c799d367` (seven points, two lanes plus security) and porch's PR
consultation (Codex REQUEST_CHANGES, Claude COMMENT, Gemini skipped) all addressed in one commit:
- **Offering gate:** reads each language's own plural forms; `offered.json` holds `pending` (keys
  an offered language may hold as drafts, named; the offering commit writes `[]`) instead of
  `baseline`, whose omissions passed. Mutation back to English's keys fails 6 tests.
- **Drafts never registered** in a build that does not show them (`reviewedResources`,
  `registerDrafts` at boot); a pending key reads in English. Mutation caught.
- **`scripts/i18n-sync.mjs`** drafts a new English key in all seven languages, keeps `pending`,
  regenerates review lists; idempotent on the real tree; README/arch.md/plan agree with the test.
- **Web fonts** installed inside `changeLanguage` (`languageChanged`), before the gate opens.
  Mutation caught.
- Google button redraws on a language switch (mutation caught); "no Ansari server"; scan called a
  tripwire; one `Direction` type; pre-paint falls back to `navigator.language`; comments in
  `direction.ts` (Codex's stale-RTL-flag case, pinned in `boot.test.ts`) and `constants/colors.ts`;
  Claude's Sidebar comment placement and endonym props.
- Checks: `tsc` clean; frontend vitest 1521/1521 (118 files).
- **Still owed:** the Mac's final run at `fec0983f`; the IPA/APK delta (needs the EAS build
  pages; no EAS login here).

## Mac final run at fec0983f: round 2 (2026-12-19, written in a machine-quiet window)

Disposition is the architect's comment on PR #509; details in the review file. Edited, NOT yet
tested (no tests in the quiet window; tsc and vitest owed at "resume"):
- 1 footer stacked in fr/tr/bs/id: the rule working. HarfBuzz widths (Inter Medium 12 px): en 140,
  tr 274, id 284, bs 284, fr 363 px against a 226 px row.
- 2 disclaimer: measured height instead of a fixed one-line 15.
- 3 Safari Urdu drawer left: root View passed `lang` with `dir`; RNW takes direction from `lang`
  via `Intl.Locale(lang).maximize().script`, and `Aran` (Nastaliq) is not on its RTL list. Root
  now `dir` only; `tests/web-root-locale.test.ts`.
- 4 Android Urdu title blank: cause NOT found (glyphs present in both faces, same component and
  draft handling as Arabic). Diagnostic proposed for the next Android build.
- 5 field sides: `pinFieldDirection` gives Android a physical `textAlign` (RN → Gravity LEFT/RIGHT;
  Android forces password fields LTR); applied to AuthField and SearchField;
  `tests/field-direction.test.ts`.
- 7 restart at 1200/1209: the stream is compared with markers stripped; persisted answer adds them
  back. Tests at 1200 and 1208 of the streamed text.
- Sizes: the 13 new TTFs (2,548,904 B) are both Arabic packages' every weight, pulled in by their
  index; 6 are used (1,177,236 B). Every face now imported from its own folder; same fix drops
  ~8.6 MB of unused Inter/Literata/Amiri weights (pre-existing). `tests/font-imports.test.ts`.
  Display weight stays.
- **Split on the architect's word (00:24):** the round is two commits. The first has the fixes and
  the Arabic faces; the second, on its own because it changes what every English build ships, has
  Inter/Literata/Amiri one face per import plus `tests/font-imports.test.ts`, which also requires
  every font role (both maps) and every face named in app code to be registered, and every
  registered face to be used. The single commit `5ba95dcb` was replaced by these two
  (force-with-lease; nothing else had landed on the branch).

## The last builds (2026-12-19)

On the architect's "dispatch" (CI green on all 8 jobs at `9d4687b5`), at `9d4687b5`:
- iOS `preview-simulator`: GitHub run 50426952547 → https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28bf7-ba74-7b76-bf78-5f3e527e03cd
- Android `preview`: GitHub run 50426962914 → https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28bf7-dd6c-70d8-b9ee-0b85ebbfac02
- iOS `preview` (device build, the owner's iPhone): GitHub run 50426972531 → https://expo.dev/accounts/ansari-project/projects/ansari-chat/workflows/01a28bf7-91b2-7697-80a5-de2bd12ff272

Local checks at `9d4687b5`: `tsc` clean; frontend vitest 1533/1533 (121 files); monorepo build green.
A first monorepo test run stopped at `apps/whatsapp` `metaApiService.test.ts` "sends the whole of an
answer that splits into more than ten messages" (5.42 s against the 5 s limit, load ~15 on 4 cores;
0.94 s alone, 3/3 passes); this branch does not touch apps/whatsapp. My first re-run was invoked
wrongly (turbo directly, without the root script's `--filter=!ansari-mcp` and `--maxWorkers=4`) and
was stopped; the correct re-run is recorded below when it ends.
- **Sequential re-run of the five failing packages** (`--concurrency=1`, load 1.6 at start,
  19m52s): repo-scans 22/22 and frontend 1533/1533 green (their failures were load); `@ansari/auth`
  479/480 and ansari-auth 1018/1022 (30 s timeouts on 100-request loops, the #508 kind, plus two
  `service-verify.test.ts` environment-label cases); ansari-api 1984/2204, 215 failures that are NOT
  load: `Environment validation failed: ENVIRONMENT` in `getPool`, with several api test files writing
  `process.env.ENVIRONMENT` directly. This branch touches none of those apps; CI green at `9d4687b5`.

## Last device check at 9d4687b5 (2026-12-19)

All passed except the Android sign-in title (clipped to "Welcome" on reopening, blank once; English
too). Pre-existing: unchanged since #262 apart from `paddingStart` and `t()`. Mechanism from RN
0.88's source: prepared text layout draws the layout made at measure time, and
`ParagraphShadowNode::findUsableLayout` matches cached layouts by size only, so a title sized to its
own text can be drawn with a layout wrapped at a narrower measure pass. Fix: `alignSelf: 'stretch'`
on the title (layout only; exact-width measures). Pinned by `components/AuthSheet.title.test.ts`.
Frontend vitest 1535/1535 (122 files), tsc clean. The Türkçe "Link" in idb: rows identical in code.


## Verify: the PR's head running (2026-12-19)

Not `afx dev`: on the architect's word, the Mac Tower's device checks are the head running. What ran,
and at which commit:
- **`8053763c` (the head's app code):** the Android preview build (EAS `d22728e8`, APK 122,962,125
  bytes) on the Android emulator: the sign-in sheet in English (a fresh launch, then 7 openings in one
  session, with animations on and again with "Remove animations"), in Urdu and Arabic, and the
  register face; the title whole every time, centred, the same size as before.
  https://github.com/iaser-ai/ansari/pull/509#issuecomment-7860403533
- **`9d4687b5` (the full last check):** the iOS Simulator app (`preview-simulator`), the Android app
  (`preview`) and Simulator Safari (`expo export -p web`, against staging): disclaimers, the Urdu
  drawer, field sides, footers, English type on both native builds, all eight languages listed;
  everything passed except the Android sign-in title, which `8053763c` fixes.
  https://github.com/iaser-ai/ansari/pull/509#issuecomment-7859620675
- **`9d4687b5` and `8053763c` differ in app code by one style:** the sign-in title's
  `alignSelf: 'stretch'` in `components/AuthSheet.tsx` (`git diff 9d4687b5 8053763c`: that line and
  its comment, its pin test `components/AuthSheet.title.test.ts`, the review file and this thread).
- No human verify is asked through porch: the owner's own use is the iPhone session, raised as a
  task after the merge.
- **The approved head is `5d3967ed`, one commit past `8053763c`:** the legal page's
  `direction: 'ltr'` now applies on native only (`components/LegalPage.tsx`) and gains a test. The
  owner saw react-native-web's dev console error, `Invalid style property of "direction"`, on the
  Terms/Privacy page. On the web, react-native-web was already dropping that style (the `dir="ltr"`
  attribute keeps the text left to right), and on native the style is the same object as before. So
  nothing renders differently on any platform, and no build was run of `5d3967ed`. Checks there:
  tsc clean; frontend 1536/1536 (122 files); the new test fails with the old style.
- Owner approved PR #509 at `5d3967ed` (2026-12-19 20:44 UTC, relayed by the architect).
