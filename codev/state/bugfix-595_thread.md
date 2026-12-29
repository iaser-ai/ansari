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
