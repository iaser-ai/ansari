import { FROM_CORNER, FROM_LOGIN, openSignIn } from './flows/sign-in-sheet';
import { test } from './test';

test('the sign-in sheet opens from the corner and from /login', ({ app }) => openSignIn(app));

test('fault: a corner that does nothing is seen', async ({ app }) => {
  await app.page.addInitScript(() => {
    window.addEventListener(
      'click',
      (event) => {
        if ((event.target as Element).closest('[data-testid="login-button"]')) event.stopImmediatePropagation();
      },
      true,
    );
  });
  await app.stopsAt(FROM_CORNER, openSignIn);
});

test('fault: /login that is not served is seen', ({ app }) => {
  app.site.missing.add('/login');
  return app.stopsAt(FROM_LOGIN, openSignIn);
});
