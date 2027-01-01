// The password-reset email (spec 300). After the cutover apps/auth sends it,
// with the link, sender and wording apps/api sends today (lib/email.ts and
// emails/password-reset.tsx), so a link in an inbox keeps working across the
// cutover and the frontend's /reset-password page reads the same `?token=`.
//
// Nothing here logs the address, the link, the token or the Resend key.
import { EMAIL_FROM, emailPage, escapeHtml, paragraph, sendInBackground, type Mailer } from './email';
import { isReservedAddress } from './reserved';

export const RESET_EMAIL_FROM = EMAIL_FROM;
export const RESET_EMAIL_SUBJECT = 'Ansari Password Reset';

/** The legacy link shape: `${FRONTEND_URL}/reset-password?token=<token>`. */
export function resetLink(frontendUrl: string, token: string): string {
  return `${frontendUrl.replace(/\/+$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
}

/** The legacy template's content. */
export function resetEmailHtml(resetUrl: string): string {
  const url = escapeHtml(resetUrl);
  return emailPage({
    preview: 'Reset your Ansari password',
    heading: 'Reset your Ansari Password',
    body: [
      paragraph('Click the link below to reset your password for Ansari.'),
      paragraph('If you did not request a reset of your Ansari password, you can safely ignore this.'),
      paragraph(
        `Click on <a href="${url}" style="color:#067df7;text-decoration:none">this link</a> to reset your password.`
      ),
      paragraph('Or paste this link into your browser:'),
      paragraph(url),
    ],
  });
}

/**
 * better-auth's `sendResetPassword`. A reserved address never receives mail. A
 * system address has no auth row, so better-auth never calls this for one; a
 * non-interactive address (a WhatsApp or service user, spec 329) does have a
 * row, so it is skipped here, and the caller gets the same response as for an
 * unknown address. The send is not awaited, as in apps/api today, so a
 * known email answers as fast as an unknown one; a failure logs its error name.
 */
export function createResetPasswordSender(frontendUrl: string, mailer: Mailer) {
  return async ({ user, token }: { user: { email: string }; token: string }): Promise<void> => {
    if (isReservedAddress(user.email)) return;
    const html = resetEmailHtml(resetLink(frontendUrl, token));
    sendInBackground(
      mailer,
      { from: RESET_EMAIL_FROM, to: user.email, subject: RESET_EMAIL_SUBJECT, html },
      'Password reset email'
    );
  };
}
