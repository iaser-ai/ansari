# Answers to the review of the pull request, round 1

The changes are in one commit, "A message counts on a stack only where it ends its line, and EAS refuses uploads that are turned off".

## Codex (REQUEST_CHANGES)

- **Message text can stay in a stack: agreed, and closed but for one case.** `framesOf` took a message that it found anywhere on the first line. Now the message must end its line, or no frames are sent. Tests in `fields.test.ts`, and one in `phone-client.test.ts` that reads the sent bytes; all fail on the old code. The example in the review is the case that stays: a message cut exactly at the end of a line, with a next line in the form of a frame. That text is the same as a real frame, so no parser can refuse it without refusing all frames. The scrub still holds the name to the form of a function's name, without spaces, and the file to its last component. The app itself changes no message after an error was made in this way. The limit is stated in the code, the review file and the pull request.
- **Uploads can be turned off by a variable: agreed.** `check-phone-env.mjs`, which runs before every build and update on EAS, refuses `SENTRY_ALLOW_FAILURE` and the three `SENTRY_DISABLE_…` switches when the DSN is set. A test compares the list with what the installed SDK reads. A build on someone's own computer can still turn uploads off; the check on phones needs that.
- **CI is said to hold more than it does: agreed.** The pull request and `RELEASE.md` now say what CI compares, and that it does not notice that the check on phones was not run again. The JavaScript scrub is not in the record because CI runs the shared cases through it.

## Gemini (APPROVE)

- **Android again on the final head: agreed**, before the merge.
- **The timer after a fatal error: not changed.** The app is closing, and the timer does nothing by then.
- **A message inside a name of several lines:** mostly covered by the first change above.

## Claude (COMMENT)

- **Android's evidence: agreed**, as above; the review file's results are updated with that run.
- **`turbo.json`, `dsn.js`, the two imports: agreed**, stated in the review file, the file's comment and `arch.md`.
- **`flush` and its timeout: agreed**, changed.
- **The new app's report lost after a deletion that failed half way: not changed**, stated in the review file. Nothing leaks.
