# bugfix-583: signing in over an open guest conversation

**Investigate.** Reproduced on develop's tip by taking the marked step out of the
end-to-end session flow: the rail kept the guest's question and the page said "This
conversation didn't load". Two causes. The thread screen did not know whose
conversation it held, so after the sign-in it read it again as the new account and was
refused. The rail put a row up for any `?q=` in the address, whoever was signed in.

**Fix.** The thread remembers who it belongs to: home made it for them, or it was read
as them. With another account held it asks for nothing and goes home. The rail's
stand-in row shows only once the conversation has been read for the session held.
Nothing under `lib/auth` changed, and nothing is sent that was not sent before.

**Decisions.**
- A conversation never read here is still read after a sign-in. A guest can open a link
  to the account's own conversation, be refused, and log in to see it; sending that
  person home would have broken it.
- A follow-up on its way to the home composer already goes home by `TermsStepHost`. The
  new step stands aside for it: a second replace would mount a second home, and the
  question could be handed to the one that goes away.
- Whether a guest's conversations move to the account is #555, not decided here.

**Log-out, looked at and unchanged.** Both log-out buttons go home first, so an
account's open conversation has no such fault. A session ended from another tab leaves
the page asking for a log-in; another account logging in there now goes home too.

**A test trap.** With reanimated mocked, the desktop rail is dormant and role queries do
not see it: use `<Sidebar drawer />`, as the older tests do.

**Before the owner's decision.** develop merged in twice (#594, then #598): no conflicts,
and this change's own lines are the same as before. The unit tests and all 41 end-to-end
tests pass on the result. The end-to-end suite has fixed ports, so two builders cannot run
it at once: "Port 4730 is taken" on every test is a sibling's run, not a fault. Wait for it.

**Approved.** The owner approved the PR gate (2026-12-28, 22:44 UTC). CI was green on the
head with develop merged in. Merging by merge commit once the final record's checks pass.
