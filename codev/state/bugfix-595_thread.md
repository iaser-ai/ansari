# bugfix-595: the home screen at the largest text sizes

## Investigate, 2026-12-29 UTC

- **Reproduced on develop** at `cc49ea5b`, after #594, #597 and #598: an iPhone SE Simulator (375 x 667 points, iOS 27.3), and the web
  in headless Chromium.
- **On iOS everything fits up to a text scale of 1.79.** At 2.64 the emblem is under the status bar and a suggestion ends in
  "…". At 3.57, the largest, most of the greeting is lost behind the suggestions and off the side ("Welcom", "e, seeker o"), and
  the question box's own words are cut to "Ask". A longer language is worse: Indonesian shows "Selamat d".
- **On the web** the text setting changes nothing, since type is set in pixels, and 320 x 568 fits in English, Arabic, Tamil and
  Indonesian. At 160 x 284, which is that phone at 200% zoom, the greeting is cut and in Tamil and Indonesian the disclaimer
  runs past the window.
- **Cause.** In `app/index.tsx` the hero takes what height the block under it leaves, and hides what does not fit. That block
  (suggestions, question box, disclaimer) has its natural height, which grows with the text. Nothing scrolls. Two limits of
  their own cut text too: two lines for a suggestion, and 110 points for the question box's field.
- **Trap: a new text size reaches the app only when it is started again.** Changing it under a running app moved the
  question box and nothing else, so a first set of pictures was worthless.
- **How it was run.** An older development build with this branch's JavaScript. It lacks one native module (`expo-application`),
  which a Metro config outside the repository stood in for.
- **Not seen:** iOS at 320 points (the Simulator ignores Display Zoom), Android, a real phone.

## The design, and the fix on the web, 2026-12-29 UTC

- **The architect chose:** the emblem, greeting and suggestions scroll; the question box and the disclaimer stay at the foot, the
  disclaimer with its limit of 1.5. The disclaimer inside the scroll, at the reader's full size, is put to the owner with the PR.
- **A phone's page scrolls only where it is taller than its room.** Above a text scale of 1.5, or under 240 px wide (a phone's
  browser zoomed to 200%; the web reports no text scale), suggestions are whole and may take the page's width, and the
  menu button scrolls away with the page: with no emblem above it, the greeting ran under the button and could not be freed.
- **The question box's field** may grow to two lines of large text. The thread uses the same box.
- **Nothing moves at the default size on the web**, against develop: no box in 8 languages at 375 x 667, 1280 x 800 and
  1920 x 1080 (a greeting set 1 px lower moves 31, so the check can see it). By pixels, at five phone sizes, nothing differs
  by more than 7 of 255: text is smoothed a little differently inside a scroll.
- **On desktop some marks under the greeting are now drawn**, in Arabic, Urdu and Tamil. The hero hid what passed its edge, which
  cut the kasra in the Urdu greeting. No box moved.
- **Two traps.** A new test that looks for a new test id fails on the old code for the wrong reason; this one now finds the
  suggestions by their words. And a check for cut text passed while the menu button covered a word: what lies over it counts too.

## On an iPhone SE Simulator (375 x 667 points, iOS 27.3), 2026-12-29 UTC

- **Default size: the home screen is the same picture as develop's in all 8 languages, byte for byte.** So is the thread with
  the keyboard up, English and Arabic. Tamil varies by a pixel or two from one start to the next, on develop too.
- **iOS draws a fade of its own over a scroller that reaches under the status bar**, even at rest. It changed the top of the page
  at the default size, so the scroller begins under the status bar. Only the comparison on a Simulator could show it.
- **Largest size (3.57):** the greeting's words are whole in the languages in Latin script, once it takes the compact phones'
  setting; all 7 suggestions can be scrolled into view, and the question box can be used with the keyboard up.
- **The question box's own words** need up to three lines, so an empty field may be that tall. Still cut: the last word in Tamil
  at the two largest sizes and in Urdu at the largest. A taller field would leave the page no room.
- **"Latest" in the thread** stood at a guessed height that ignored the keyboard, and hid behind it. A taller question box
  brought it out on top of the words. It now stands at the foot of the list, so it is seen over a raised keyboard at every size.
- **The drawer** opens by an edge swipe wherever the page is scrolled, but not by one that begins on the suggestions, which take a
  sideways drag for themselves. The default size does the same.
- **Trap: a development bundle takes its addresses from `.env.local` whatever is passed inline**, `EXPO_NO_DOTENV=1` included.
  Move the file aside, and look for the hosts in the bundle before the first launch.
- **Not seen:** iOS at 320 points, a real phone.

## Android, and "Latest" at the default size, 2026-12-29 UTC

- **Android, an emulator at its largest setting (2.0):** at 360 x 640 the whole home screen fits in English. At 320 wide it scrolls in
  Indonesian, with whole suggestions, and in Arabic it fits, with the question box above the keyboard.
- **The greeting's step at 1.5 cannot be met on the settings tried.** By the numbers its drawn size falls there from 33 to 28.5 points
  (from 36 on phones of 414 points and wider). iOS has no setting between 1.35 and 1.79, and on Android it grew from 1.5 to
  1.8 to 2.0 at 360 and 417 wide.
- **"Latest" at the default size, iOS, English and Arabic:** hidden behind the raised keyboard on develop, above the question box now. With the
  keyboard down the pictures are the same byte for byte. It is a commit of its own, so that the owner can refuse it.
- **Seen on Android, on develop too, and left:** from a text scale of 1.5 the greeting's last line loses the foot of its "g".
- **Not compared:** Android at the default size against develop.

## The review, 2026-12-30 UTC

- **Gemini and Claude approve, Codex comments, nothing blocking.** Taken: with the keyboard up at a large size the emblem closed and the
  greeting's first line touched the menu button, so its room is kept (seen on the Simulator in English); a pinch that begins on
  the suggestions zooms; the end-to-end check said "every word" and does not look at the question box's own, so it says what
  it looks at.
- **That gap measured:** at 160 x 284 the question box's own words are cut in Tamil and Urdu. This PR changes nothing about it on the web.
- **Not reviewed again:** the changes above are small, and the unit and end-to-end suites pass on them.
- **For the owner, each a commit:** "Latest" above the keyboard is on this branch and can be dropped. The disclaimer at the end of
  the page that scrolls is on `review/595-disclaimer-in-page`, tested the same way, and can be picked.

## The architect's points, 2026-12-30 UTC

- **A drag up that begins on a suggestion** moved nothing on the web when the page overflowed at the ordinary layout: the shelf took sideways
  drags only there. Seen with touch gestures in Chromium. It takes both now, always; where all fits nothing moves, since the document is fixed.
- **Back from a conversation the page stood 12 px down** at 160 x 284, the menu button partly out of view (the shelf folds as the question
  leaves, which takes most of the scroll away). It comes back at its top now.
- **With no suggestions the gap over the question box stayed**, which develop does not have. It belongs to the suggestions now. The list is
  static, so this could not be met today.
- **The home screen renders in jsdom after all**, at the phone's text sizes: `components/HomeLargeText.test.tsx`. Breaking the rules it covers
  one at a time fails it each time.
- **The menu button's return and the drawer** are checked in every language, not only the loop's last.
- **No touch test was added to the suite:** the phone project is WebKit, and the gesture used needs Chromium's own protocol.
- **Left:** at the largest size about 8 points of the next suggestion show, a weak hint that there are more.
- **The alternative for the disclaimer** was made again on this head: `review/595-disclaimer-in-page-2`. The first branch is out of date.

## The last look, and before the merge

- **iPhone SE Simulator, the final code, 2026-12-30 UTC:** at the default size the home screen and a conversation, with the keyboard down and up,
  are the same as develop's byte for byte in English and Arabic (6 of 6). At the largest size, in English, the home screen comes back at
  its top from a conversation, and the question box shows its own words and two typed lines whole.
- **The owner approved the `pr` gate on 2026-12-31, 08:28 UTC, as built:** the disclaimer stays under the question box, and "Latest" above the
  keyboard is kept. The alternative stays on its review branch, not merged.
- **Left for later work:** a clearer hint that more suggestions follow at the largest sizes; the question box's own words in Tamil and Urdu there;
  the foot of the greeting's "g" on Android from a text scale of 1.5, on develop too.
