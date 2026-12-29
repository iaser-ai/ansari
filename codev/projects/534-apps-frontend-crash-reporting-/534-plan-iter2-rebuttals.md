# Answers to the plan review, round 2

The plan was revised once with these. The security architect's five additions went in while the reviews ran, which is why two of them report a moved commit; nothing else changed under them.

## Codex (REQUEST_CHANGES)

- **The owner's decisions before the build: agreed.** Device details are named, with Android's system build. The words of the privacy page are used only in the last phase; whether the build may start without them is asked of the architect.
- **The control of P9: agreed.** A leak is no condition for going on. What arrives is recorded, once with two DSNs and once with the same one, and the folders are shown before and after.
- **Ids in the received events, the update's included, and the secret token: agreed**, both in the plan.
- **P15, the comparison after a change of settings: agreed.** The control of P2 stays, as they suggest.

## Gemini (REQUEST_CHANGES)

- **Device details, the token, a malformed DSN before an update, the paths of tests, the count of names, P15 in Phase 1: agreed.**
- **An early error waits for `onReady` before it is captured, not in the transport: agreed**, read in the SDK. So is what happens when the deletion fails.
- **Two more Android switches: agreed**, both exist and JavaScript cannot set them. Seven entries now.
- **The condition of the two update jobs, rules compared by meaning and not by id, a strict list for JavaScript events, a planted `error_code`, the channel of a local development build, the types of iOS switches: agreed.**

## Claude (REQUEST_CHANGES)

- **An early error is dropped without a word: agreed.** One correction: the SDK does give a sign when it is ready, `onReady`, and the plan uses it.
- **The source of the update jobs' condition, the token, `config.js`, `auto-init` and no DSN in the manifest, what goes and what stays in `scrub.ts`, comments in code: agreed.**
- **The versions for `apply.py`: agreed**, with a hash. It stays.
