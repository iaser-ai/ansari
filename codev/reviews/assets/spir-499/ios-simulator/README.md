# Issue 499 stage 1: iOS Simulator before | after (Mobile Safari)

- **Before** `d94b1919` (`builder/spir-499-before`), **after** `d5c9617a` (PR #502 head after the
  review fixes). An earlier run against `6149eca3` gave the same result.
- iPhone 18 Pro Simulator, iOS 27.2, Mobile Safari, Reduce Motion on, real taps and keys through idb.
- 23 scenes, one `<scene>-before.jpg` and one `<scene>-after.jpg` each. Names follow the web set in
  `../phase-4/` where the scene is the same.
- The comparison was made on the lossless PNG screenshots, over the page area (Safari's own bottom
  toolbar left out: its back button differs with tab history, not with the build). The JPGs here
  are for viewing.

## Result: no visible change

| Scene | Differing pixels, page area |
|---|---|
| home, drawer-empty, sidebar, sidebar-delete-confirm | 0 |
| chat-top, chat-sources, sources-panel, toast | 0 |
| about-phone-1 to about-phone-6, terms, privacy, not-found, share-missing | 0 |
| chat-scripture | 0 once the two scroll positions are aligned (the swipes landed 133 px apart) |
| about-phone-0 | 35, all inside the Ansari mark, at most 2/255 per channel |
| auth-login-empty, auth-login-submit-empty, auth-register | 159, 18 and 4, at the sheet's top edge, at most 1/255 per channel |

The pairs with differing pixels are not a difference between the builds: one build differs from
itself by as much between two loads (measured on the first run: after vs after again 224 px on
auth-login-empty and 32 px on about-phone-0; before vs before again 19 px on about-phone-0).

The home pair was shot again. In the first pass the BEFORE shot was the first page load after a
cold Simulator boot, and its palm shadow sat on a different frame; a second BEFORE load matched
AFTER exactly.

## How it was run

- `expo export -p web` of each commit, served one at a time from the same local address, so both
  builds read the same guest session and the same staging thread
  (`20d26a3f-f0a6-4dc4-b466-85b5f82d2ad7`, one guest question, 9 sources).
- Staging's auth service refuses any origin but `https://staging.askansari.ai`, so a page on
  `localhost` cannot sign a guest in against the default hosts. Both builds were therefore built
  with `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_AUTH_URL` naming a pass-through on the same local
  server, which forwards every call unchanged to `api-staging` and `auth-staging`. The two builds
  were built and served identically.
- The signed-out scenes (home, drawer-empty, the sign-in sheet) were loaded from `127.0.0.1`, a
  separate origin with empty storage, in both builds.
- idb's `text` typed "Surah" as "Syrah" in the question; the thread is the same one in both builds.
- Scrolling inside About uses the Space key, which lands on the same position every time. Swipes
  do not.
- The chat-scripture pair is shown as shot, 133 px apart.

## Not covered

- The sheet mid-drag: the sheet is not draggable while Reduce Motion is on, and Reduce Motion is
  what keeps these screenshots still. The mid-drag pair is in `../android-emulator/`.
- The software keyboard: it did not rise in this Simulator session.
- Signed-in scenes (account, delete account), forgot/reset password, and a "not delivered" message.
- A share page of a real thread (only the not-found share page is here).
- Tablet sizes.
