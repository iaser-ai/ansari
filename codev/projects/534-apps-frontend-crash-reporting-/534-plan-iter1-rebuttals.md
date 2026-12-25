# Answers to the plan review, round 1

The plan was revised once, with these and the security architect's five additions. The JavaScript part is now the first phase, since it does not touch the files of PR #552.

## Codex (REQUEST_CHANGES)

- **Debug ids in the received events: agreed**, Phase 6, the mapping file and native symbols included.
- **Token visibility: agreed.** No change of visibility before the architects and the owner agree, and nothing goes to production.
- **P14 isolation: agreed.** Two DSNs, the leftovers shown before the upgrade, a fresh event after it, and a control for each leftover.
- **`no-test-switch.test.ts` per phase: agreed.**
- **The cap of 20, development builds, `web-image.test.ts`: agreed**, added.
- **Cut the byte comparison of the whole web export: agreed.** The sent bytes, the bundle checks and the image tests stay.

## Gemini (REQUEST_CHANGES)

- **The mapping file's `uuid`: agreed**, checked in the source. Without it no Android stack could be read.
- **`archs`: agreed**, allowed beside `arch`.
- **`ota_updates` for native crashes: already so.** `expoContextIntegration` writes it to the native scope when the client has started; it is on the list of integrations. The plan says it now, and Phase 6 tests it before and after JavaScript starts.
- **Overrides for self-hosters, and the count of reads per phase: agreed.**
- **Stacks cleared between failures: agreed**, they are not cleared.
- **Path alias, prebuild helpers, order of the plugins, `route` on the web only, version gate, handler in every case, `bmgr`, markers per kind: agreed**, all in the plan.
- **The Mac library for the scrub check: answered.** The download holds a macOS part.
- **Cuts: none taken.** The security architect asked for every crash kind.

## Claude (COMMENT)

- **A second native start: agreed as a check.** The SDK's plugin inserts one only with `useNativeInit`, which we do not set; the prototype held only ours. A test now holds exactly one, with a planted second.
- **Eager or lazy: agreed.** Loaded at once, and only with a DSN.
- **#552 rated too low: agreed.** It holds everything after Phase 1. The architect asked not to work around it.
- **Scope of P12's search: agreed.**
- **Refusals step by step: agreed**, with one full build per system.
- **Split Phase 3: agreed**, into start and scrub.
- **Smaller notes: agreed**: capture without a native start, CI time, header names that *may* appear, and which script checks the token.
