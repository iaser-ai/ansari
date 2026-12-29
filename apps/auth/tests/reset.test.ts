// Password reset through apps/auth (spec 300 acceptance, "Password reset";
// plan phase 5): the emailed link has the legacy shape, an unknown email gets
// the identical answer and no mail, a reset kills every session, and the
// strength check runs before the password changes.
import { randomUUID } from 'node:crypto';

import { RESET_EMAIL_FROM, RESET_EMAIL_SUBJECT, resetEmailHtml, resetLink } from '@ansari/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isBlockedPath } from '../src/middleware/blocked-paths';
import {
  send,
  signIn,
  signUpTokens,
  startService,
  STRONG_PASSWORD,
  tokenStatus,
  type Service,
} from './helpers/service';

const NEW_PASSWORD = 'Another-Strong-Passphrase-42';
const FRONTEND_URL = 'http://localhost:8081';

let service: Service;
let seq = 0;
const nextEmail = (label: string) => `${label}-${++seq}@example.com`;

beforeAll(async () => {
  service = await startService();
});
afterAll(async () => {
  await service.close();
});

const requestReset = (email: string) =>
  send(service.publicUrl, '/api/auth/request-password-reset', { body: { email } });

/** The token in the one reset email sent to `email`. */
function tokenMailedTo(email: string): string {
  const sent = service.mail.filter((m) => m.to === email);
  expect(sent).toHaveLength(1);
  const match = /reset-password\?token=([A-Za-z0-9_-]+)"/.exec(sent[0]?.html ?? '');
  expect(match).not.toBeNull();
  return match?.[1] ?? '';
}

describe('the reset email', () => {
  it('has the legacy link shape, sender and subject', async () => {
    const email = nextEmail('link');
    await signUpTokens(service, email);
    expect((await requestReset(email)).status).toBe(200);

    const [message] = service.mail.filter((m) => m.to === email);
    const token = tokenMailedTo(email);
    expect(message?.from).toBe(RESET_EMAIL_FROM);
    expect(message?.subject).toBe(RESET_EMAIL_SUBJECT);
    expect(message?.html).toBe(resetEmailHtml(`${FRONTEND_URL}/reset-password?token=${token}`));
    // Never better-auth's own callback URL.
    expect(message?.html).not.toContain('/api/auth/reset-password/');
  });

  it('an unknown email gets the identical response and no mail', async () => {
    const known = nextEmail('known');
    await signUpTokens(service, known);
    const unknown = nextEmail('unknown');
    const before = service.mail.length;

    const a = await requestReset(known);
    const b = await requestReset(unknown);
    expect(b.status).toBe(a.status);
    expect(await b.json()).toEqual(await a.json());
    expect(service.mail.slice(before).map((m) => m.to)).toEqual([known]);
  });

  it('an existing noreply user gets the response an unknown address gets, and no email (spec 329)', async () => {
    const id = randomUUID();
    const noreply = `whatsapp-${id}@noreply.askansari.ai`;
    await service.client.query(`INSERT INTO auth.users (id, name, email) VALUES ($1, 'WhatsApp user', $2)`, [
      id,
      noreply,
    ]);
    const unknown = nextEmail('unknown-noreply-pair');
    const before = service.mail.length;

    const a = await requestReset(noreply);
    const b = await requestReset(unknown);
    expect(a.status).toBe(b.status);
    expect(await a.json()).toEqual(await b.json());
    expect(service.mail.length).toBe(before);
  });

  it('a system address receives no email', async () => {
    const before = service.mail.length;
    expect((await requestReset('ai-skill@system.ansari.chat')).status).toBe(200);
    expect(service.mail.length).toBe(before);
  });

  it('builds the link from FRONTEND_URL with the token encoded, and escapes it in the HTML', () => {
    expect(resetLink('https://askansari.ai/', 'a b&c')).toBe(
      'https://askansari.ai/reset-password?token=a%20b%26c'
    );
    const html = resetEmailHtml('https://x.example/reset-password?token=a"><script>');
    expect(html).not.toContain('"><script>');
    expect(html).toContain('&quot;&gt;&lt;script&gt;');
  });
});

describe('consuming the reset token', () => {
  it('a weak new password is refused and the token still works for a strong one', async () => {
    const email = nextEmail('weak');
    await signUpTokens(service, email);
    await requestReset(email);
    const token = tokenMailedTo(email);

    const weak = await send(service.publicUrl, '/api/auth/reset-password', {
      body: { token, newPassword: 'password1' },
    });
    expect(weak.status).toBe(400);
    expect(((await weak.json()) as { code: string }).code).toBe('PASSWORD_TOO_WEAK');

    const strong = await send(service.publicUrl, '/api/auth/reset-password', {
      body: { token, newPassword: NEW_PASSWORD },
    });
    expect(strong.status).toBe(200);
  });

  it('a reset kills every session and only the new password signs in', async () => {
    const email = nextEmail('kill');
    const { sessionToken } = await signUpTokens(service, email);
    const second = (
      (await (await signIn(service, email, STRONG_PASSWORD)).json()) as { token: string }
    ).token;
    await requestReset(email);
    const token = tokenMailedTo(email);

    const res = await send(service.publicUrl, '/api/auth/reset-password', {
      body: { token, newPassword: NEW_PASSWORD },
    });
    expect(res.status).toBe(200);
    expect(await tokenStatus(service, sessionToken)).toBe(401);
    expect(await tokenStatus(service, second)).toBe(401);
    expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(401);
    expect((await signIn(service, email, NEW_PASSWORD)).status).toBe(200);

    // The token is single-use.
    const again = await send(service.publicUrl, '/api/auth/reset-password', {
      body: { token, newPassword: 'Yet-Another-Passphrase-77' },
    });
    expect(again.status).toBe(400);
  });
});

describe('a failing mailer', () => {
  it('does not change the response, and logs the error name only', async () => {
    const failing = await startService({
      mailer: async () => {
        throw new TypeError('network down for re_test_key_at_least_20_chars');
      },
    });
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      const email = nextEmail('failing');
      const res = await send(failing.publicUrl, '/api/auth/sign-up/email', {
        body: { email, password: STRONG_PASSWORD, name: 'X' },
      });
      expect(res.status).toBe(200);
      const reset = await send(failing.publicUrl, '/api/auth/request-password-reset', {
        body: { email },
      });
      expect(reset.status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
      expect(errors).toContainEqual(['Password reset email failed:', 'TypeError']);
      expect(JSON.stringify(errors)).not.toContain('re_test_key');
      expect(JSON.stringify(errors)).not.toContain(email);
    } finally {
      console.error = original;
      await failing.close();
    }
  });
});

// #467 refuses Better Auth's `GET /reset-password/:token` callback by prefix
// (every path under /api/auth/reset-password/). The emailed link and the bare
// POST /reset-password every caller sends must not be under it.
describe('the reset-password prefix refusal (#467)', () => {
  /** A fresh account with a live reset token. */
  async function liveToken(label: string): Promise<{ email: string; token: string }> {
    const email = nextEmail(label);
    await signUpTokens(service, email);
    expect((await requestReset(email)).status).toBe(200);
    return { email, token: tokenMailedTo(email) };
  }

  it("the emailed link is the frontend's, never under /api/auth, and not refused", async () => {
    const { email, token } = await liveToken('prefix-link');
    const href = /href="([^"]+)"/.exec(service.mail.find((m) => m.to === email)?.html ?? '')?.[1] ?? '';
    const link = new URL(href.replace(/&amp;/g, '&'));
    expect(link.origin).toBe(new URL(FRONTEND_URL).origin);
    expect(link.origin).not.toBe(new URL(service.publicUrl).origin);
    expect(link.pathname).toBe('/reset-password');
    expect(link.pathname.startsWith('/api/auth/')).toBe(false);
    expect(link.searchParams.get('token')).toBe(token);
    expect(isBlockedPath(`${link.pathname}${link.search}`)).toBe(false);
    expect(isBlockedPath(`/api/auth/reset-password?token=${token}`)).toBe(false);
  });

  it.each([
    ['the token in the body (apps/frontend, apps/api legacy layer)', (token: string) => ({ path: '/api/auth/reset-password', body: { token, newPassword: NEW_PASSWORD } })],
    ['the token in the query', (token: string) => ({ path: `/api/auth/reset-password?token=${token}`, body: { newPassword: NEW_PASSWORD } })],
  ])('bare POST /reset-password works with %s', async (_name, shape) => {
    const { email, token } = await liveToken('prefix-bare');
    const { path, body } = shape(token);
    expect((await send(service.publicUrl, path, { body })).status).toBe(200);
    expect((await signIn(service, email, NEW_PASSWORD)).status).toBe(200);
    expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(401);
  });

  it('GET /reset-password/<token> and its variants get the block response, and the token stays unspent', async () => {
    const { email, token } = await liveToken('prefix-callback');
    const callback = `/api/auth/reset-password/${token}`;
    for (const path of [
      callback,
      `${callback}?callbackURL=${encodeURIComponent(FRONTEND_URL)}`,
      callback.toUpperCase(),
      `/api/auth/RESET-PASSWORD/${token}`,
      `${callback}/`,
      `${callback}//`,
      `/api/auth/%72eset-password/${token}`,
      `/api/auth/%2572eset-password/${token}`,
      `/api/auth/reset-password%2F${token}`,
      `/api/auth//reset-password/${token}`,
      `/api/auth/./reset-password/${token}`,
      `/api/auth/x/../reset-password/${token}`,
      `/api/auth\\reset-password\\${token}`,
    ]) {
      expect(isBlockedPath(path)).toBe(true);
      const res = await send(service.publicUrl, path);
      expect({ path, status: res.status, location: res.headers.get('location'), body: await res.text() }).toEqual({
        path,
        status: 404,
        location: null,
        body: '',
      });
    }
    const res = await send(service.publicUrl, '/api/auth/reset-password', { body: { token, newPassword: NEW_PASSWORD } });
    expect(res.status).toBe(200);
    expect((await signIn(service, email, NEW_PASSWORD)).status).toBe(200);
  });

  // These canonicalize to the bare path, so the middleware passes them; Better
  // Auth's router (better-call 1.4.0 and 1.4.6 alike, dist/router.mjs) answers
  // a trailing slash, a doubled slash or another case with an empty 404, as
  // before #467. The token is not spent and the password does not change.
  it.each([
    '/api/auth/reset-password/',
    '/api/auth/reset-password//',
    '/api/auth/RESET-PASSWORD',
    '/api/auth/Reset-Password/',
  ])('POST %s is not refused by the middleware; Better Auth answers an empty 404', async (path) => {
    const { email, token } = await liveToken('prefix-slash');
    expect(isBlockedPath(path)).toBe(false);
    const res = await send(service.publicUrl, path, { body: { token, newPassword: NEW_PASSWORD } });
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 404, body: '' });
    expect((await signIn(service, email, NEW_PASSWORD)).status).toBe(401);
    expect(
      (await send(service.publicUrl, '/api/auth/reset-password', { body: { token, newPassword: NEW_PASSWORD } })).status
    ).toBe(200);
  });

  it('a path that only starts like the prefix is not refused', () => {
    expect(isBlockedPath('/api/auth/reset-password-x')).toBe(false);
    expect(isBlockedPath('/api/auth/reset-passwordx/abc')).toBe(false);
  });
});
