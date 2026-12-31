# Spec 484, specify, round 2 (Amendment 1): answers

All three asked for changes. Every point was taken except those marked **Kept**.

## Raised by more than one reviewer

- **The original text still described the old behaviour** (Codex, Claude, Gemini). Changed where it stands: the desired
  state, when the step is checked and shown, log out, the guarantees, three criteria, scenario 9 and the risk row. D2 and D3 keep their wording as
  the record of what was decided, and the note at the top says so.
- **What becomes of the waiting question** (all three). A table now gives every ending. A second failed recording sends
  it. The Terms and the Privacy Policy keep it waiting.

## Codex

- **Resolve A1 and A2 before approval.** **Kept open**: they are the owner's, and are decided at this gate. The spec is written
  as recommended.
- **"Welcome Guest".** Accepted as an exception and stated in the criterion, with a test. Such an account is still asked
  before its next question.
- **A status that arrives late.** It counts for the next question only.
- **Cut the history.** Partly: contradictions are gone, the decision record stays.

## Gemini

- **A follow-up, then "Log in" to another account.** Not sent; the app goes home with it in the composer.
- **The rail and corner on the Terms and Privacy pages.** Signing in there sends nothing.
- **"The next one asks again".** The very next question, in the same visit.
- **Late sign-ups.** A retry waits for the one in flight; it is given up after 30 seconds; a late answer never replaces
  a saved guest.
- **Cut the wait read from the answer.** **Kept**, simplified: one minute, or less if the answer says so. Security asked for it and
  the header is already exposed.
- **Resuming a guest at a send.** Up to 10 seconds; refused credentials bring the card for that same question; no
  connection gives the existing notice.
- **Another tab signed in to a real account.** Its own check comes first.
- **A guest's session that ends mid-conversation.** The message may fail with "Try again"; the conversation stays.
- **Storage errors and new wording.** Fixed text for any failed save; both new strings are listed.
- **"Forgot password" keeps the question.** Cut, as suggested.
- **Rename A1 and A2.** **Kept**: they have gone to the owner under these names.

## Claude

- **A stored guest still being signed in.** The send waits for it, and no card shows before the app knows.
- **The signed-in card can be got round by logging out.** Stated under the guarantees. Making that card dismissible too was
  not taken: the owner approved it as it is, and the user's direction does not change it.
- **Two tabs at the same instant.** The cost is now named: one guest's questions can no longer be reached.
- **"Continue as guest", if kept.** It needs another label; A2 says so.
- **Two PRs instead of one.** For the architect and the owner, not the spec.
