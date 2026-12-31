# Plan 535: answers to the review

## Gemini
1. **A provider's storage failure shows the wrong text:** agreed, Phase 2.
2. **Applying after a step was given up on:** agreed, stated in Phase 1 and tested in Phase 2.
3. **The third #306 case:** it stays unedited. A change of account during the mint still ends as "nothing was sent"; "session ended" is for a change before the call. The parameter is optional, a shared deletion is per session, and `checkSession` is bound too (Phase 5).
- Notes: all taken (revoke at the 60 seconds, no React Native in `api.ts`, a name entry that cannot be parsed, `loadSession` in the scan, revival in the same turn, both checks at the retry, the holder on both cards).

## Codex
1. **Upgrade from a record without a checksum:** agreed. The name entry is written first, so an interrupted save never reads as a session.
2. **Settlement:** agreed. A save or a clear answers only when all its writes have settled.
3. **One notice hiding another:** agreed. The entry holds the last 20.
4. Promise outcomes, the exact retry token, the late answer apart from the stopped service, and security's read before the merge: all taken. Safari stays, because the lock and `keepalive` are the browser's own.

## Claude
1. **Tokens with no name entry:** agreed, read as no session.
2. **The log-out's condition on screen:** agreed, restated.
3 to 5. **The lock double, the scan's exemption, `store.native.test.ts`:** named.
6. **Phase 4 too large:** split into three.
7. **The follow-up:** tested in `SignedOut.test.tsx`, which mounts the thread.
8. **A refresh whose save fails:** used on screen and for requests alike.
