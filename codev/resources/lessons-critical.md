# lessons-critical.md — Always-On Engineering Wisdom (HOT tier)

<!-- HOT tier: capped lessons + a bounded map of lessons-learned.md. Always injected into
every porch phase prompt and into CLAUDE.md/AGENTS.md. CAP: <=10 lessons, <=12 map topics,
<=35 lines. To add a lesson, DEMOTE a weaker one into lessons-learned.md (displacement).
MAINTAIN polices the cap and keeps the map in sync with lessons-learned.md's sections.
STARTER: a few universal lessons are seeded; add your project's as you learn them. -->

## Critical lessons (consult before deciding)
- Check for existing work (PRs, git history) before building from scratch.
- "It compiled" / "tests pass" is not "it works" — verify the real user path before calling it done. For anything visual or timing-sensitive, that means the real device, from the moment the symptom starts (not a Simulator, not steady state), judged blind when it is a matter of eye.
- When stuck (2 failed hypotheses or ~30 min), get an outside perspective instead of guessing.
- Test transactional/atomic behavior against a real DB (pglite), not mocks — a helper that ignores its `tx` executor passes every mocked test but commits nothing atomically.
- Never log a raw driver/DB error object — it can embed user content (email, query params, password hash). Log only `{name, code}`.
- Prefer failures that are loud over checks that are quiet — when a check can pass by not running (unresolved config, warm cache, empty glob, undeclared env, a filter matching no package), prove it fails when it should AND stops failing when restored.
- A verification pattern is code, and untested code is not evidence — negative-test every scan against a known-bad line and a known-good near-miss, then report hit counts rather than a verdict.
- Fix a documentation defect everywhere, not just where you are already editing — a partial fix turns one wrong doc into several that disagree, which is worse than the original error.
- Before attributing a production symptom to code you are reading, confirm the revision production actually runs — prod can be hundreds of commits behind your branch, with the bug already fixed or differently shaped there.
- A rule or failure that exists only in production needs a production-shaped test: run the service with `NODE_ENV=production` from a cold cache, and stop its database under the running process. A long-lived client that emits `'error'` needs a listener; a capped restart policy turns one blip into a permanent outage.

## Map of lessons-learned.md (consult when…)
- Auth hardening (spec 4) — consult when working on sessions/tokens, revocation races, anti-oracle responses, or drizzle/pg error handling.
- Gemini history fidelity (issue #70) + Thread history limits (issue #400) — consult when persisting replayed payloads, cutting streams mid-loop, changing the messages schema used by pglite test DDL, measuring a thread's size, sending a notice every client must show, running a mutation check, or overriding a porch check in a builder worktree.
- Tool-call persistence (spec 73) — consult when adding message columns, persisting on error paths, mocking modules routes import, or numbering migrations after a concurrent merge.
- Monorepo migration & verification discipline (spec 48) + prototype promotion (issue #262) + SDK 57 → 58 (issue #428) — consult when verifying build/cache/env changes, writing scan patterns, fixing docs across a monorepo, upgrading an Expo/RN SDK, or trusting a green check on code that only runs on native.
- Incremental streaming render / Paced streaming reveal — frontend (issues #65, #189) — consult when rendering a streamed response incrementally, swapping a synthetic in-progress element for a persisted one without flicker, or pacing/animating streamed text against a cursor over revisable text.
- Derived citable documents (spec 168) — consult when deriving a fact from stored records, writing type-level or source-scan tests, adding a bench/vitest config, or chasing a failure right after a load test.
- Citation mapping (issue #161) + Hadith grades & source pills (issue #194) — frontend — consult when matching model output to retrieved sources, joining a second endpoint's data onto a list, adding an auxiliary fetch to a screen, parsing a data shape known only from a symptom, or folding/collapsing a wrapping layout.
- Composer tap on mobile web (issue #202) + Sign-in sheet (issue #245) — frontend — consult when a field loses focus unexpectedly on the web, a list or modal must move in step with a keyboard/shell resize, testing a module that listens at import time, verifying anything on mobile web (iOS Simulator + idb for layout and input, not headless Chrome; smoothness needs a real device, #254), or a dev server seems to ignore your edits.
- Compact retrieval trace — frontend (issue #204) — consult when deriving a summary view over per-event records, giving one word of a line its own opacity, or a reviewer can't see a pushed fix in the dev server.
- New Ansari logo — frontend (issue #223) — consult when changing an SVG mark or its viewBox, regenerating icon rasters, adding a test in a new directory, or taking screenshots without the Chrome extension.
- Ambient shadow strength (issue #225) + jitter (issue #254) — frontend — consult when tuning a visual intensity constant (size it in ΔL*), turning a knob whose effect a solver may cancel, chasing a smoothness report from a phone, measuring on a real device without a cable, judging a visual change by eye (blind A/B), or changing a video's playback rate, loop encode or arrival.
- Scripture in answer prose — frontend (issue #228) — consult when mixing Arabic and English in one text block, classifying text by script, keeping an inline control on its word's line, balancing centred lines, or asserting react-native-web styles in jsdom.
- Better Auth migration (spec 300) + Service API keys / WhatsApp exchange (spec 329) + MCP key verify (spec 314) + Leaderboard service key (spec 441) — consult when gating a route on a remote key verify, answering a caller at a key's rate limit, rate-limiting in middleware or sharing a limiter store, deriving an account from a client id, testing a first-use race, listing turbo `inputs` for a test that reads outside its package, writing a removal scan, writing a per-environment release procedure, testing a production-only rule, writing psql guard/copy scripts, guarding a first-use insert against a concurrent delete, caching a remote JWKS, reading better-auth internals or its plugins, locking a parent row (`FOR NO KEY UPDATE`), calling the pool inside a transaction, testing what Sentry sends, bundling native modules, building a service image, or recording an infrastructure inference.
