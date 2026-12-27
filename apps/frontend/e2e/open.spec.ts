import { AUTH } from './addresses.mjs';
import { ONLY_CHECK, open } from './flows/open';
import { test } from './test';

test('a first visit opens on the question box and makes no account', ({ app }) => open(app));

test('fault: an account made at launch is seen', async ({ app }) => {
  await app.page.addInitScript((auth) => {
    void fetch(`${auth}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'unasked@example.com', password: 'unasked', first_name: 'Un', last_name: 'Asked' }),
    });
  }, AUTH);
  await app.stopsAt(ONLY_CHECK, open);
});
