# bugfix-596: a question sits high in its bubble in the Arabic interface on iOS

## Investigate, 2026-12-29

- **Reproduced on develop** (iOS Simulator, iPhone 17e, iOS 27.3). In the Arabic and Urdu interfaces capitals sit 5.5 points above
  the middle of the bubble. Every script is raised, not only English: Urdu by 3.8, marked Arabic by 5.
- **Not the room the shared `Text` adds for Arabic marks**, as the issue guessed: its negative margin takes that back whole.
- **Cause: the face and the line height.** A right-to-left interface sets the question in Noto Sans Arabic, whose own line is 2.112
  of the font size: 31.7 points at 15. The bubble's line is 22. iOS stands the letters on the face's descent, and React Native
  centres only a line taller than its face. The same word in the same face, high by: 5.5 at a line of 22, 0.5 at 32 and at 40.
  In Inter at 22: 0.

## Fix, 2026-12-29

- **`AskedQuestion` lets its words down by half of what the line lacks**, scaled with the text, on iOS in a right-to-left interface
  only. That is the rule Android and CSS already use. `Text.tsx` is untouched and no other text moves.
- **After:** an English question is high by 1.2, Urdu low by 0.8, marked Arabic high by 0.3. Plain Arabic is low by 2.3, for its
  letters and dots reach far below the line; in the English interface it is low by 1.5 to 1.7.
- **English interface: 0 pixels differ** before and after, over nine questions in the real component on a Simulator, where a
  repeat of "before" also differs by 0. The served bundle was checked for the change each time.
- **Seen on the real shared-conversation screen** in Arabic, with every request answered in the app, and at the largest text size.
  The Simulator build was older than one native module (`expo-application`), which was swapped for a stand-in while testing.
- **Other texts have the same fault, and were left alone.** Measured in Noto: a suggestion chip's style is high by 6.0, a sign-in
  title's by 7.8. By a scan of the styles, 34 on the interface
  faces, these two among them, have a line shorter than the face asks for; the list and the method are in the PR. Best
  settled in one place, before Arabic or Urdu is offered.
- **Not checked:** a real iPhone; Android and the web on a device (the change does not reach them, which a test holds).

## Review, 2026-12-29

- **Gemini, Codex and Claude approve**, nothing blocking.
- **Taken from Claude's notes:** the style keeps its size and line height as plain numbers, since `tests/arabic-room.test.ts` reads
  only those, and named constants had hidden this style from its scan.
- **Open question from the same review, not tested:** a question in a third script (Tamil, Chinese) in the Arabic interface is set in a
  face of iOS's own, and the shift could leave it low by up to about 5 points.
- The code was tidied after the Simulator run; the values it gives the text are the same, which the tests hold.

## A second look, 2026-12-29

- **The final code on the two screens left:** the question lifted from the home screen, and a signed-in conversation. English is high by
  1.2, Arabic low by 2.3, Urdu low by 0.8, the same as before the tidying.
- **`EXPO_NO_DOTENV=1` does not keep `.env.local` out of a development bundle:** Expo compiles the file in as a module, and it wins over
  inline values. Move the file aside, clear Metro's cache, and search the bundle for hosts before the first launch.
- Do not swap the entry file under a running Metro: it failed with "Got unexpected undefined" until restarted.

## Before the merge

- The owner approved the `pr` gate on 2026-12-31, 08:31 UTC. The merge follows on the head porch names, once its checks pass.
- **Left for its own work, the owner's to decide:** 34 interface styles whose line is shorter than their face asks for in Arabic and Urdu
  on iOS. The list and the scan's method are in the PR.
