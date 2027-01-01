# Answers to the pull request's reviews (iteration 1)

Verdicts: Gemini APPROVE, Codex REQUEST_CHANGES, Claude APPROVE.

## Codex

1. **A code can outlive its account and prove a new one at the same address.** True, and kept; the test's title claimed otherwise, and that is corrected. A code belongs to an address. It was mailed to that mailbox, so within its ten minutes it proves the same thing for whichever account holds the address: that whoever types it has seen that mailbox's mail. It gives nobody a way in, since it signs nobody in and the log-in needs the new account's own password. Someone who registers the address and talks its owner out of a code is the case the spec accepts already, and a fresh code would serve them equally.
   Dropping the code at a deletion would do harm: within a minute of the last code no other is sent, so the new account would have none that works. A new test pins what happens: deleted, made again within the minute, no second mail, the code works, no cookie, the old password is refused, the new one signs in.
2. **The check on real phones with a real mailbox.** Right that it is open, and the pull request says so near its top. It needs two phones and a mail key from the owner, and is with the owner through the architect. Whether the merge waits for it is the owner's decision at the `pr` gate. The switch stays `false` in production either way.

## Gemini

1. **The `abort` listener in `context.tsx` is not removed.** Left. Each signal belongs to one opening of the sheet and goes with it, and the listener does nothing once the attempt is settled.

## Claude

1. **Two tests pin wording.** Left. Each holds a statement that a person relies on: the retry count against the host's setting, and the line that shows the switch's state at start.
2. **The loser of the last place of an IP also loses its minute.** The comment says so now.
3. **The resend timer starts at 60 s even if no mail was sent.** Left, as the review says: the service does not tell the app.
4. **An empty `EMAIL_VERIFICATION_REQUIRED=` is refused everywhere.** Deliberate. `.env.example` says so now.
5. **Commit messages and a clean merge.** Checked: every commit has the project's form, and GitHub reports the pull request as mergeable.

## Found by CI, not by a reviewer

The secret scan reported two made-up test passwords. The security architect ruled both false positives on 2027-01-01, and `.gitleaksignore` pins exactly those two.
