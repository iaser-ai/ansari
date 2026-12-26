# Answers to the specification reviews (round 1)

The "repository moved" warnings are from my own commits to the spec while the reviews ran (the switch's name, where a
reader lands, how often the web asks). No code changed.

## Codex (REQUEST_CHANGES)

1. **B7 resends reset tokens: agreed.** The page asks for `/`, never its own address (B7), removes the token from the
   address and history entry (B7b), and sends `Referrer-Policy: no-referrer` (B2). Scenario 8 covers both retries.
2. **Conflict with the cutover runbook: partly.** RELEASE.md will say that the web app follows the API's flag and that it
   goes off before the web app is tested (C1). The runbook's order belongs to its owner, who has been told; the architect
   asked for a note only.
3. **B4: agreed**, exact path with GET and HEAD. **B7: agreed**, only a 2xx reloads. **B3: agreed**, the staging proof is C3.
4. **Scope:** both switches stay, subject to the owner's decision. The language test stays, it is a few lines.

## Gemini (REQUEST_CHANGES)

1. **B7: agreed in full.** 2xx only, cache bypassed, 5-second limit, one request at a time, and an ask on becoming visible.
2. **A2: agreed.** A page loaded in the background waits until it is visible; the timer under the screen replaces the other.
3. **Reset token held at a takeover: agreed** (A6b).
4. **Router goes home by itself: agreed**, stated in A6 with a fallback.
5. **B2, B3, B5, B6 details: agreed.** Content type, HEAD, host with port and capitals, page unreachable when off, no favicon
   request.
6. **Docs: agreed**, `apps/frontend/README.md` is named. A self-hosting guide is not added; the README covers the image.
7. **Cutting the automatic return: no.** The page's own text promises that it closes by itself.

## Claude (APPROVE)

1. **Second barrier in `check.ts`:** added to Current State.
2. **B4 by block order, and RELEASE.md only added to:** both in Constraints, with the tests that pin them.
3. **All three switches, and runtime against build time:** C1.
4. **Open Question 2:** the RELEASE.md line is in C1; the runbook itself is left to its owner.
5. **A2, B6, B8 ambiguities:** settled. One timer at a time; the `common` texts; no subresources; wordmark inline.
6. **B3 can be spoofed:** stated as accepted. Not narrowed to `/`, because the health check's path is set in the dashboard.
7. **A6 fallback:** added.
8. **A plain timed refresh instead of a request: no.** It would load a platform error page and stay on it, resend the
   address, and make a screen reader start again each time.
9. **Fewer rows in scenario 7:** agreed, reduced.
