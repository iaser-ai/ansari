# PR #509 (review iteration 1): answers to review

Gemini's lane was skipped (agy CLI not found). Codex returned REQUEST_CHANGES, Claude COMMENT.
The architect's integration review of the same head overlapped both and is answered in the same
commit, `f88c9f19`. Details: the review file, "PR Phase (Round 1)" and "PR #509 integration review".

## Codex

| Point | Answer |
|---|---|
| Device validation unfinished (VoiceOver/TalkBack, phase 9 native, IPA/APK delta) | **Not code: in flight.** The Mac's final run at `fec0983f` is out (the architect's order was to open the PR before it); the PR body says what it covers, and its findings land as commits on this PR. The IPA/APK delta needs the EAS build pages (no EAS login on this machine); asked of the architect. |
| Stale RTL flag in production, only English offered, restart unavailable → English in a mirrored layout | **Documented and pinned, behaviour kept.** Showing a draft right-to-left language would break the promise that no draft reaches a reader. `forceRTL(false)` is set, so the next start is left to right; the case needs a preview install replaced by a production one. `direction.ts` states it; `boot.test.ts` pins it. |
| Web font rules installed in a passive effect | **Fixed.** Installed from i18next's `languageChanged`, which fires inside `changeLanguage`, before the root layout's gate opens and before a live switch re-renders. Test with no hook rendered; mutation (listener removed) fails it. |

## Claude

| Point | Answer |
|---|---|
| Offering gate skips language-only plural forms | **Fixed.** The gate reads `languageKeys(english, lang)`; `offered.json` now names exceptions in `pending` rather than trusting a `baseline`. Regression test (French `_many` draft); mutation fails 6 tests. |
| Sidebar comments separated from their code | **Fixed.** Both moved back; `openLanguage` has its own comment. |
| Google button does not redraw on a language change | **Fixed.** `language` in the redraw effect's deps; test, mutation caught. |
| Rail endonym lacks direction/language props | **Fixed.** `writingDirection` and `accessibilityLanguage`, as the sheet's rows. |
