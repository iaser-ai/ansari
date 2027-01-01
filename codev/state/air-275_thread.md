# air-275: the ambient video, split into a phone file and a browser file

- Checked against develop `ec135099`: `components/AmbientVideo.tsx` had the shape the issue describes (870 lines, 16 `Platform.OS`).
- Shape chosen: `components/AmbientLayer.tsx` holds what both share and asks nothing about the platform. It is the layer (fade, drift, day/night treatment) plus the hooks a player is built from (`useClipPlayer`, `useClipArrival`, `useKeepPlaying`, `ClipView`). `AmbientVideo.tsx` (phones) and `AmbientVideo.web.tsx` each build their own player from them. Order of effects in the browser's player is the order it had in the one file.
- The existing tests were all tests of the browser path (vitest runs on react-native-web), so they now import `AmbientVideo.web`; no case moved or changed. The phone path had no tests; it has six now.
