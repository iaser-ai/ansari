# bugfix-567: two tabs of a first-time visitor, one guest

**2026-12-26, investigate.** Reproduced in `lib/auth/tabs.test.tsx`: two copies of the app over one
`localStorage`, with each sign-up answer and each token held separately. `saveGuest` kept the first
guest and told nobody, so the tab whose guest lost went on with a guest stored nowhere. If its token
came first, both tabs ended on that guest.

**Fix.** `saveGuest` answers the guest the device kept. A tab whose guest lost ends that guest's
session at apps/auth and signs in to the kept one. The rule covers both ways a new guest is made: the
sign-up, and a retry after its answer was lost. If the kept guest is refused at that moment it is
forgotten, the tap fails with the usual "could not reach" text, and the next tap makes a new guest.

**Left alone.** The losing account stays at apps/auth, empty, as every abandoned guest does. A
browser that already ended up on an unstored guest before this fix is not repaired: nothing on the
device knows that guest's password.

**A trap in the tests.** The fake JWT's account is the part of the session token before `:`. With
another separator the two sessions of one guest look like two accounts and the winner's tap answers
null.

**In a real browser.** The exported web build in headless Chrome, two tabs with a throwaway profile,
over a local stub of apps/auth and apps/api that holds each answer. The other tab's token was let go
first. With the fix: sign-in to the first guest, sign-out of the second, and the stored session is the
stored guest's. With the comparison in `keepNewGuest` patched out of the served bundle: the issue as
reported. Chrome queues two identical cacheable `GET`s, so a stub that holds one `/token` answer holds
the other tab's too, unless the cache is off.

**Review.** Gemini and Claude approved; Codex asked for changes, and was right. In a browser without
the Web Lock both tabs could look before either wrote, and the second save went over the first. The
save in `store.ts` now looks again in the turn it writes in, as the session's save does. The tests now
also let both sign-ups answer at once, hold the replacement guest's token too, and check the fault a
tap is given.

**Second review.** Gemini approved. Codex asked for two more things. Taken: the look in the same turn
is best effort between browser processes, and the comment, the architecture note and the PR now say so.
Not taken: a first guest that apps/auth refuses while its own token is still on its way. A refusal of
an account made a moment ago means that the account is gone, and its session with it, so that token
request is refused too and nothing is put in place.

**2026-12-26, approved.** The owner approved the PR gate at 21:28 UTC. CI passed on the reviewed head.
Still open: the fix has not run against a real apps/auth, nor in Safari or Firefox.
