# Plan 263, review round 1: answers

**`RELEASE.md` (all three).** Settled while the reviews ran: the main architect allows the one sentence, in the workflow's own commit with `CONTRIBUTING.md` and the test's list. Spec and plan say so, and the job's name is fixed in the plan.

**The 0.7 s limit was not shown (codex, claude).** Right: a viewport change replaces that timer. The test now waits until the page's own clock is 1 s past the focus, then reads the height. While writing it I found more: the app also follows a viewport change without a touch pointer, so "the height ends up right" does not show that it made room in time. The test now reads the height in the first frame after the touch, and that is what the mouse fault breaks. The sheet has a fault of its own.

**`gen:types` outside turbo (all three).** Added to the script, as `build:web` does.

**`keyboard.ts` underspecified (gemini, claude).** Written out in the plan.

**Turbo and workflow fields, action pinning, secret scan, the ordinary bundle check, loopback, app-check, terms version, faults of the static server (gemini, codex).** Added.

**ESLint's hooks rule (gemini).** The fixture's callback is not called `use`, so the rule has nothing to flag. Lint and `tsc` pass.

**`localhost` and IPv6 (gemini).** Servers listen on 127.0.0.1; both browsers reach it by `localhost`. CI shows whether Linux agrees.

**Assert the staging hosts are absent (gemini, claude).** Declined: they are always in the bundle, as the constants of `lib/api/config.ts`. The check asks for both dummy addresses, and any request elsewhere fails a test.

**Move CI to the end of phase 1 (claude).** Declined: the workflow runs on pull requests, the PR opens last, and the architect reads that commit first. Linux surprises are handled on the PR before review is asked for.
