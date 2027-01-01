// What every mail of this service shares: the sender, the delivery and the
// page around the text. Nothing here logs an address, a link, a code or the
// Resend key.
import { Resend } from 'resend';

/** The same sender as apps/api/lib/email.ts. */
export const EMAIL_FROM = 'Ansari <feedback@askansari.ai>';

export type EmailMessage = { from: string; to: string; subject: string; html: string };

/** Delivers one message; rejects on failure. Injectable so tests capture mail. */
export type Mailer = (message: EmailMessage) => Promise<void>;

/** Resend, keyed by RESEND_API_KEY. A Resend error rejects with its name only. */
export function resendMailer(apiKey: string): Mailer {
  const resend = new Resend(apiKey);
  return async (message) => {
    const { error } = await resend.emails.send(message);
    if (error) throw new Error(`Resend refused the message (${error.name})`);
  };
}

/**
 * Hands `message` to `mailer` without waiting, so an address that gets a mail
 * answers as fast as one that does not. A failure logs `what` and its error name.
 */
export function sendInBackground(mailer: Mailer, message: EmailMessage, what: string): void {
  void mailer(message).catch((err: unknown) => {
    console.error(`${what} failed:`, err instanceof Error ? err.name : 'unknown');
  });
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** One paragraph. `html` is markup: escape what goes into it. */
export function paragraph(html: string): string {
  return `<p style="font-size:14px;line-height:24px;margin:16px 0">${html}</p>`;
}

/**
 * The legacy template's page, as static HTML (no React renderer in this
 * service). `preview` is the line a mailbox shows beside the subject; all
 * three are markup.
 */
export function emailPage({ preview, heading, body }: { preview: string; heading: string; body: string[] }): string {
  return [
    '<!DOCTYPE html><html lang="en"><head>',
    '<meta content="text/html; charset=UTF-8" http-equiv="Content-Type"/></head>',
    '<body style="font-family:Arial, sans-serif;background-color:#f6f6f6;padding:20px">',
    '<div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0">',
    `${preview}</div>`,
    '<table align="center" width="100%" role="presentation" cellspacing="0" cellpadding="0" border="0"',
    ' style="max-width:600px;background-color:#ffffff;padding:30px;border-radius:5px"><tbody><tr><td>',
    `<h2>${heading}</h2>`,
    ...body,
    '</td></tr></tbody></table></body></html>',
  ].join('');
}
