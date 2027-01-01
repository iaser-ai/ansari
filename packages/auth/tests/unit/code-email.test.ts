// The email that carries a one-time code (#483): what it says, and that a slow
// or failing mail service changes nothing for the caller.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CODE_EMAIL_FROM, CODE_EMAIL_SUBJECT, codeEmailHtml, sendCodeEmail } from '../../src/code-email';
import type { EmailMessage } from '../../src/email';

afterEach(() => {
  vi.restoreAllMocks();
});

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('the code email', () => {
  it('says what the code is for, that it is secret, and what to do if nobody asked', () => {
    const said = text(codeEmailHtml('012345', 10));
    expect(said).toContain('This code confirms this email address for an Ansari account: 012345');
    expect(said).toContain('for 10 minutes');
    expect(said).toContain('Never share this code');
    expect(said).toContain('If you did not ask for this code, ignore this email.');
    expect(said).toContain('choose Forgot password in Ansari to take it back');
  });

  it('tells people on an old client where to go', () => {
    expect(text(codeEmailHtml('012345', 10))).toContain(
      'If you started in an older Ansari app or on the old website, open the new Ansari app and log in there.'
    );
  });

  it('holds no link, and the subject no code', () => {
    expect(codeEmailHtml('012345', 10)).not.toMatch(/href|https?:/);
    expect(CODE_EMAIL_SUBJECT).not.toMatch(/\d/);
  });

  it('goes to the address, from the sender of the reset email', () => {
    const sent: EmailMessage[] = [];
    sendCodeEmail(async (m) => void sent.push(m), 'user@example.com', '012345', 10);
    expect(sent).toEqual([
      { from: CODE_EMAIL_FROM, to: 'user@example.com', subject: CODE_EMAIL_SUBJECT, html: codeEmailHtml('012345', 10) },
    ]);
    expect(CODE_EMAIL_FROM).toBe('Ansari <feedback@askansari.ai>');
  });

  it('a failed mail is logged by the name of its error only', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    sendCodeEmail(async () => Promise.reject(new TypeError('no route for user@example.com, 012345')), 'user@example.com', '012345', 10);
    await vi.waitFor(() => expect(errors).toHaveBeenCalled());
    expect(errors.mock.calls).toEqual([['Confirmation code email failed:', 'TypeError']]);
  });
});
