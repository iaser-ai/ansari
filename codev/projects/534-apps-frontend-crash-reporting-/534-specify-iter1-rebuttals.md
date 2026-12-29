# Answers to the spec review, round 1

All three reviewers asked for changes. The spec was revised once, with these and the notes of the architect and the security architect.

## Codex

- **The old app's data on an upgraded phone: agreed.** Read in the source: waiting envelopes and replays are in a folder per DSN on both systems, but iOS crash records are not. The native scrub drops crashes of versions below 4.0.0, and P14 installs the new app over an old one with waiting reports.
- **When production gets its DSN: agreed.** The owner's list is in three stages now; production comes after P9.
- **An exact wire contract: agreed.** The table names every field, the envelope has a list of header names on which the check fails, and shared cases say which scrubs they apply to. File names get a shape, and private text inside allowed fields is tested.
- **Smaller points: agreed.** The EAS update exception, P2's timing, "no IP address" in P9, and a JavaScript-only change that must leave the fingerprint alone (P11).
- **Size and start time: agreed**, for information only.

## Gemini

- **Fields missing from the table: agreed**, all six added; update fields are named as tags and as context.
- **`name_withheld` as text: agreed.** One tag per event.
- **Production DSN, "with a DSN", EAS update without a DSN: agreed**, all corrected.
- **The location rule is not in `RELEASE.md`: agreed.** It comes with PR #552; the spec says so, and what happens if that does not merge.
- **Frames without a platform lose their addresses in `scrub.ts`: agreed**, a real defect. In the spec as a correction.
- **Plain HTTP, CI without a Mac, the count of environment reads, no native sources uploaded: agreed**, added (P15 and Constraints).
- **Cut `name_withheld`: not taken.** The architect asked for it on all platforms, with a byte-level test on the web.
- **Cut Android C and C++: not taken**, named under Open Questions as the piece to cut if time presses.

## Claude

- **A shared key defeats the rollback: agreed.** The phones get a second client key.
- **The iOS symbol step: agreed.** The spec says that we change it.
- **How P5 is run: agreed.** The native scrubs run on a Simulator and an emulator by a script run by hand. CI does not compile them, and the spec says so.
- **`EXPO_PUBLIC_ENVIRONMENT` changes the old app's sampling: agreed.** A different value is replaced only with the architect's agreement. A second name for it is not taken: the owner's note on the issue fixes this name.
- **"Supported" and "experimental": agreed**, reconciled.
- **Cutting the message on major 10: agreed**, in the rule and as a risk.
- **A route to the collector: agreed**, and P15 holds that no exception ships.
- **New header names under P3: partly.** A benign new name may be added, but only with the security architect's agreement; until then the check fails, as that architect asked.
- **Only the crashed thread: not taken.** The main thread shows what the app was doing. Named as a choice.
