# Spec 499, iteration 1: answers to review

Gemini's lane was skipped (agy CLI not found). Codex and Claude both returned REQUEST_CHANGES.
All but one point is accepted and changed in the spec. That one is the proposed cut of the
account sync, which is left to the architect (see below).

## Codex

| Point | Answer |
|---|---|
| The drawer should enter from the start, not the end | **Agreed, fixed.** The drawer enters from the start side, which is left in LTR as today, and sits on the same side as the edge swipe. |
| Storage write failure vs a native direction reload | **Agreed, fixed.** If the device save fails, a direction-changing switch on native is refused with a note. A same-direction switch still applies for the session. Test scenario 19 is updated. |
| The endpoint is `/api/v2/preferences` | **Agreed, fixed** throughout. The note that a PUT merges keys is added to Current State. |
| Web-font criterion is untestable; native loading doesn't cut binary size | **Agreed, fixed.** The criterion now reads: no language font is fetched or registered while English is active (network log). Native faces ship in the binary for everyone and are registered only when active. The binary delta is measured, with a budget (new Open Question 9). |
| A present but unknown or unoffered server value | **Agreed, fixed.** It is ignored and left in place, and not overwritten until the reader chooses on this device. |
| Cut the account sync | **Not cut.** The issue names it ("when signed in, in `/v2/preferences`"). The spec now says the rules are written to come out as one unit if the architect cuts them. |

## Claude

| Point | Answer |
|---|---|
| `AnswerProse` already hand-flips by the answer's direction; double-flip risk | **Agreed, fixed.** Current State now describes `quoteRtl`, `listMarkerRtl`/`row-reverse` and the rule-colour ternary. The stage 2 answer pin replaces them in the same change. |
| Stage 1 can change Arabic answers in the English interface | **Agreed, fixed.** Answer-internal styles are exempt from stage 1 and are converted in stage 2 together with the pin. A new criterion adds before/after images of answers in the English interface (an Arabic answer with a quote and a list, and an English answer with a scripture box) on all three platforms. |
| Class A reuse is unreviewed; `login.title` is wrong in ar/ur | **Agreed, fixed.** Both tables, A and B, are reviewed, and reused entries count as drafts for the offering rule until they are confirmed. "Welcome back" is removed from table A and is a draft in every language. |
| `authorizedFooterText` length; no Arabic clipping check | **Agreed, fixed.** The Arabic web criterion now requires no clipped or truncated text at phone width across the screen set. A risk row is added. |
| One later English string de-offers every language | **Agreed, fixed.** A language is gated only when it is first offered. After that, a missing or draft key falls back to English for that key alone, and a test requires it to be listed in the language's review list. A stored code that is not offered is kept, not overwritten. |
| What the Language control shows with only English offered | **Agreed, fixed.** It is hidden in production and shown under the development flag. |
| Pre-paint script hardening | **Agreed, fixed.** The script accepts only a code from a literal list inside it. |
| Criterion 16 wording | Fixed: "not fetched or registered". |
| Native binary bloat | Fixed: the delta is measured and reported, with a budget of about 1.5 MB (Open Question 9). |
| Search case-folding | **Agreed.** It is Open Question 8, with the recommendation to make it locale-invariant (`toLowerCase()`). That is what an English host does today, so nothing changes in English. |
| `accessibilityLanguage` should be important | **Agreed, promoted** to Open Question 7, with a recommendation. A VoiceOver/TalkBack check is added to the native Arabic criterion. |
| Cut the account sync | Same answer as for Codex: kept, because the issue asks for it; the architect's call. |
