# bugfix-576: Arabic text clipped on iOS where the line height is tight

## Investigate, 2026-12-26

- **Reproduced** on an iOS Simulator (iPhone 17e, iOS 27.3), with each text style drawn as shipped beside
  the same text with ample padding.
- **Cause.** React Native on iOS draws a text into a layer the size of its own box. A line height below the
  face's own (Noto Naskh needs 1.70 of the font size, Noto Sans 2.11; ours are 1.2 to 1.5) moves the
  letters up past the top of that box, and what is outside is not drawn. Only the first and last lines
  lose anything: lines inside one text do not cut each other.
- **Wider than the issue.** The bottom is cut too, where the style's face has no Arabic and iOS falls back
  to a system one: Arabic titles and answers in the English interface lose a kasra under a descender
  today. Styles with no line height lose stacked marks as well.
- **The terms card's 8 points do not grow with the text size**, so they are too few at the large sizes.
- **Plan.** One `Text` for the app that gives the room on iOS, scaled with the text, in place of a fix per
  style. Android and the web keep React Native's own `Text`.

## Fix, 2026-12-26

- **`components/Text.tsx` is the app's `Text`**, and a scan in `tests/arabic-room.test.ts` refuses React
  Native's own anywhere else. On iOS it adds 1.1 of the font size above and 0.55 below as padding, takes it
  back as margin, scales it with the text size, and shrinks the touch area by the same amount.
- **The disclaimer under the home composer had a second clip**: its wrapper cut it to its height at rest. It
  now cuts only while it collapses.
- **Android clips too.** I read React Native's source as saying it does not, took out the terms card's own
  padding, and the emulator showed "أمر" without its hamza. The padding is back in the card and the blocking
  screen, so Android is as it was. The general fix cannot go there: Android's text views take every touch
  in their box, and one link's room would take the taps of the link above. Reported to the architect.
- **Checked** on an iOS Simulator at the default and the largest text size, Arabic and English, before and
  after; English differs only where an Arabic mark that was cut is now whole. Android and the web compared
  pixel by pixel. No real iPhone.
- **Found, not fixed:** at the largest text size the drawer's fixed-height rows cut "Ask Ansari" and overlap,
  in English as well.
- For whoever tests against a mock: `expo start` puts `.env.local` over the shell's variables in a development
  bundle, and `EXPO_NO_DOTENV` does not stop it. Check the addresses in the bundle first.

## Review, 2026-12-26

- **Codex found a real fault: padding above a text moves its links' taps on iOS.** React Native looks a touch
  up in the text without taking off the padding. In the reviewed version neither link of the English terms
  card opened when tapped where it is drawn. My first check missed it, because the accessibility tree reports
  the frame where a tap lands and not where the link is. A text with a link now gets no room above; in a
  right-to-left interface its line height is raised. Tapped on the Simulator: both links, English at the default
  size, Arabic at the default and the largest. The terms card's own 8 points had the same fault, smaller.
- **Gemini found another:** the share sheet's address draws a border, which the padding would stretch in Arabic.
  A text that draws a box or has a fixed height is left alone.
- **Claude approved**, with notes: the baseline caveat is in `Text.tsx`, and the scan now reads every folder.

- **Second round.** Codex: with no room above, an answer's heading or verse that holds a link was still cut. A
  taller line would have loosened English answers that quote Arabic, so the room above such a text is now a
  blank first line inside it, which iOS counts when it looks a tap up. No line height changes any more. On
  the Simulator: four links in a heading, a two-line paragraph and a verse each opened their own address (read
  from the mock's log), and the terms card's links again in both languages. Copying such a text also copies the
  blank line.
- **Final verdicts:** Gemini and Claude approve, Codex comments, nothing blocking. CI is green on that head. Known
  limits, none live today: an `Animated.Text` that holds a link gets no room above, and a wrapper with
  `overflow: 'hidden'` sized to a text cuts the marks again, as the home disclaimer's did.
- Waiting at the `pr` gate for the owner's approval.

## The architect's review, 2026-12-26

- **Changed:** the hook for `Animated.Text` takes a plain string and can no longer return the link form; a run
  inside a text returns before any work; the blocking screen's own padding is off on iOS; `Text.tsx` names what
  it rests on. A test lists the files that both clip and draw a text.
- **Clips looked at:** the notice card (its clip is gone, nothing reaches the corners), the sources' fold (clips
  only while folded, at the next row's ring), the drawer's rows (`SwipeToReveal`, taller by the room), the home
  screen, the drawer, the error screen's details.
- **Taps on the final code**, Arabic, default and largest size, each at the edge nearest its neighbour: terms and
  privacy links, "I agree", both password pages' buttons and links, three source numbers. All landed. The
  drawer's rows and swipe at the default size only.
- **English before and after:** ten screens and a notice, the same but for an Arabic name, now whole.
- **Found, there before:** at the largest text size a source number's disc is empty (fixed 17 points, scaled figure).

## Before the merge

- **The web, production exports of develop and of the head:** no difference in the sources' fold, the notices and the
  drawer, at phone and desktop width. The swipe is for the phone apps only, so `SwipeToReveal` never mounts on the web.
  The page's paper has up to 2 levels of noise, so a pixel count needs develop against itself as its floor.
- **Android was not looked at again** after the last changes.
- The owner approved the `pr` gate on 2026-12-26, 21:37 UTC. This merges last of three, after #577 and #579. Develop
  came in with no conflicts; the scan for React Native's own `Text` passes over the merged code.
- **Left for their own work:** Android's cut first line (before Arabic is switched on), and at the largest text size the
  drawer's fixed rows and the empty source discs.
