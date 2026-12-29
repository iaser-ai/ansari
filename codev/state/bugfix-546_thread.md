# bugfix-546 thread: the ambient video's interrupted play() (issue #546)

## 2026-12-25, investigate

- Two causes. (1) `components/AmbientVideo.tsx` called `player.play()`; expo-video's web player calls
  the element's `play()` and drops its promise. The rewind pauses the clip at the next 200 ms look at
  the buffer, and when playback has not begun the promise is rejected with nobody listening.
  (2) A `DOMException` without a stack is called `Error` by the Sentry SDK, which puts the real name
  only in the message; the scrub drops the message.
- CPU slowdown alone (8, 14 and 20 times) did not lose the race on this machine. A local server
  answers at once, so the clip is decoded long before the first look. Holding the clip back by
  180 to 198 ms, as a network does, reproduces it.
- Two traps in the probe: a server without a length and byte ranges never lets the clip count as
  buffered, so the pause never comes; and a probe that adds a handler to the promise hides the
  very rejection it looks for.

## Fix

- The element is asked to play directly and the promise is settled. No pause was moved, so the
  arrival, the fade and their timing are as before. This also covers a dismissal during a pending
  play, which delaying the pause would not.
- Names are a fixed list (security architect's preference), not a shape. It replaces a pattern that
  let any `…Error` or `…Exception` word through.
- `scripts/check-sentry-web.mjs` no longer ran on develop: since #530 the export has more than two
  script files. The entry is now the file that the page names.
- An error object that the SDK has captured once is skipped the second time. A control that reuses
  one passes or fails for the wrong reason.

## Measured, 40 cold loads each, CPU slowed 8 times, clip held back 180 to 198 ms

| | paused before playback began | unhandled | reports |
|---|---|---|---|
| before | 19 | 11 | 11 |
| after | 10 | 0 | 0 |

Same calls (play, pause, play) and the same intervals in both.

## PR #552, review

- gemini, codex and claude approve. Taken from them: the slow loads also assert that nothing is left
  unhandled, and a `setTimeout` tidy. Left: a class of ours that sets no `name` is reported as
  `Error`, as before.
- Asked for by the security architect, each now a test on the bytes sent: the name rule at each cause
  with a control, the pairing of the last exception with the thrown error (one that lists others, and
  a chain longer than `MAX_EXCEPTIONS`; both fail when the pairing is changed), and thrown values
  that are not errors. The SDK puts linked errors in front of the thrown one and the scrub cuts from
  the front, so the pairing holds.
- Acceptance run: ten cold loads, CPU slowed 8 times, 0 reports. A provoked `DOMException` arrives
  under its name, without its message.

## Integration review

- Wording only, in comments and in the PR's description; no behaviour changed.
- Checked before writing it down: the pairing of names does not depend on `MAX_EXCEPTIONS` being the
  SDK's own limit. With 3 and with 9 only the number of exceptions changed. It depends on the SDK
  putting the thrown error last and its causes directly before it, which the tests on the bytes sent
  would show changing.
- Left for #534: native names, and a mark on a report whose name was dropped.
- 2026-12-26: the browser names were written from knowledge, and the comment claimed more than had been
  checked. Compared with the Web IDL specification: every name in its table is on the list. Other
  standards define more (WebGPU, WebRTC, WebTransport), which the app does not use. Only the comment
  changed.

## Merge

- 2026-12-26, 01:03 UTC: the owner approved the `pr` gate. Merged from porch's merge task, last.
