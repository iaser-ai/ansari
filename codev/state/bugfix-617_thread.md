# bugfix-617 thread

## Investigate
- Reproduced with `next build`, then `next start` with `NODE_ENV=production`, no cache, a dead database and a local collector as the DSN. `GET /api/health` (503) sent its event with type, frames, tag and `suppressed`, and no value.
- Ground confirmed: more than one instance of `lib/report/index.ts`. There are three, not two: the routes' chunk, `middleware.js` and `instrumentation.js`. The backstop runs in the last one. The proof is in the same run: the one event built inside `instrumentation.js` (`uncaught <route>`) kept its value, every other lost it.
- Same ground, second symptom: `onRequestError` did not know an error the route wrapper had already reported, so an error that escaped a handler was reported twice, the second time as `uncaught <route>`.
- apps/auth: not affected. It has no backstop (`beforeSend` scrubs the request only). Its built server, run the same way, sent `health (code ECONNREFUSED)`. apps/whatsapp: not affected. It does not use `packages/server-errors`, has no backstop, and builds to one file (read, not run).

## Fix
- The two WeakSets are made once per process, on `globalThis` under a symbol, non-writable, non-configurable, non-enumerable. Membership is by object identity and nothing is written on the error.
- Considered and rejected: a property or symbol on the error (it can be copied), and recognising the value by its form (a look-alike passes).
- The regression test builds and starts a copy of the app with a probe route. On the old code the three place-and-code cases fail with `undefined`, and so does the "not reported again" case.

## Left as it is
- The Sentry SDK's own route wrapper also captures an error that escapes a handler, untagged and outside the floor. That event was there before; it now carries the place and code too, since it is the module's scrubbed error.
- After a middleware failure Next logs `ERR_HTTP_HEADERS_SENT` of its own, reported as `uncaught /_not-found/page`. Not from this change.

## Checks
- Porch's build and full test checks passed. This workspace's test check runs one apps/auth case (#512, macOS) without gating on it; CI decides that one.

## Review
- Gemini, Codex and Claude: APPROVE, no blocker. Mended from their notes: two comments in `lib/report/index.ts`, and the test (a hung build is stopped, a larger time budget, the key check no longer waits for the build, the property's attributes are pinned, Windows variables passed on).
- Left: no check that the value under the symbol has the right form. Only code in the process that sets it on purpose could make it wrong.
- Asked by the architect: on develop the health failure's type arrives as `f`; with `experimental.serverMinification: false` (#495) it is `DrizzleQueryError`. The value is missing in both, so the two faults are separate. The flag is not in this PR.
- Security review, relayed by the architect: yes to the process-wide registry, with one hardening. If the key already holds anything but two WeakSets, the module fails closed: no error counts as built or reported, every message is stripped, nothing throws, and one line is logged as each copy of the module loads (so up to three in a process). This replaces the "Left" note above. `tests/report/marks.test.ts` covers seven wrong values and fails on the version without the check.
- While the gate was pending, develop moved (up to `45f5de77`) and was merged in, without conflicts. The full apps/api suite, the repository scans, typecheck and lint pass on the result.
