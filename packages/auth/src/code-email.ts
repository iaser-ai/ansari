// The email that carries a one-time code (#483). In English, as the reset
// email. It holds no link: a code is typed where it was asked for.
//
// Nothing here logs the address or the code.
import { EMAIL_FROM, emailPage, escapeHtml, paragraph, sendInBackground, type Mailer } from './email';

export const CODE_EMAIL_FROM = EMAIL_FROM;
/** Without the code, which a mail service and a locked phone would show. */
export const CODE_EMAIL_SUBJECT = 'Your Ansari confirmation code';

export function codeEmailHtml(code: string, minutes: number): string {
  return emailPage({
    preview: 'Confirm your email address for Ansari',
    heading: 'Confirm your email address',
    body: [
      paragraph('This code confirms this email address for an Ansari account:'),
      `<p style="font-size:28px;line-height:36px;letter-spacing:4px;font-weight:bold;margin:16px 0">${escapeHtml(code)}</p>`,
      paragraph(`It works once, for ${minutes} minutes. A newer code replaces it.`),
      paragraph('Never share this code with anyone.'),
      // Every mail says it: the service cannot tell which client asked.
      paragraph(
        'If you started in an older Ansari app or on the old website, open the new Ansari app and log in there.'
      ),
      paragraph(
        'If you did not ask for this code, ignore this email. If somebody else used your address for an account, ' +
          'choose Forgot password in Ansari to take it back.'
      ),
    ],
  });
}

/** Mails `code` to `email`, without waiting for delivery. */
export function sendCodeEmail(mailer: Mailer, email: string, code: string, minutes: number): void {
  sendInBackground(
    mailer,
    { from: CODE_EMAIL_FROM, to: email, subject: CODE_EMAIL_SUBJECT, html: codeEmailHtml(code, minutes) },
    'Confirmation code email'
  );
}
