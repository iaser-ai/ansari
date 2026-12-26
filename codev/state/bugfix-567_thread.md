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
