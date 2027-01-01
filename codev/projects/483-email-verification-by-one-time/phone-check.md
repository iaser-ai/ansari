# Checking the code step on two phones, with a real mailbox

About the confirmation code for email sign-ups and log-ins (#483). It runs against
services on the Mac, with the rule on and a throwaway database, so nothing touches
staging or production.

## Before

- **The mail key.** A send-only key in `apps/auth/.env`, as `RESEND_API_KEY`. The mail
  is sent from Ansari's own address, so the key must belong to the mail account where
  that domain is verified. A key of another account is refused, and no code arrives.
- **The app on both phones.** A development build made on 26 December 2026 or later.
  An older one stops at start with "Cannot find native module 'ExpoApplication'".
- **The Mac and both phones on the same Wi-Fi.** The builder starts the services and
  gives the address to open. On Android a USB cable works as well, without Wi-Fi.
- **In the phone's browser** the page must come over https (or, on Android by cable,
  from `localhost`). The existing tunnel script does that, if the owner wants it used;
  it makes the local services reachable from outside while it runs.

Use an address whose mail opens on the phone. Each try below needs one that has no
Ansari account on the Mac: `name+1@…`, `name+2@…` and so on work with most providers.

## On each phone

1. **Sign-up.** Menu, Log in, Create an account. After the form the card says "Confirm
   your email", and a mail with six digits arrives. Is it in the inbox or in spam?
2. **Autofill and paste.** Tap the field. Does the keyboard offer the code? Then copy the
   code from the mail and paste it. All six digits should be there.
3. **A wrong code.** Type six other digits and confirm. It says the code isn't right, and
   "Forgot password?" can be tapped.
4. **The right code.** Confirm. The card goes, and the agreement card comes.
5. **Log-in.** Log out, sign up with a second address, and close the card at the code.
   Nobody is signed in. Log in with that address: the code step comes back, and says that
   Ansari now confirms addresses.
6. **A new code.** Wait until "Send a new code" can be tapped, and tap it. A second mail
   arrives, its code works, and the first one does not.
7. **Expiry.** With a third address, wait eleven minutes before typing the code. It says the
   code has expired.
8. **Away and back.** At the step, open the mail app and return: the step is still there.
   Close the app fully and open it: the step is gone, and nobody is signed in.
9. **Right to left.** Choose Arabic in the menu (the app restarts), then log in with an
   unconfirmed address. The card is mirrored, and the digits run from left to right.
10. **Largest text.** Set the phone's text to its largest size, then repeat step 1. Everything
    can be scrolled to, and nothing is cut, also with the keyboard up.

In the phone's browser, steps 1, 2, 4 and 8 are enough. In step 8, reload the page.

Write down the phone, the system version, and for each step: fine, or what was seen.
