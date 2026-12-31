import { addReader, logIn, logInAndOut, NAMED, SAME_GUEST } from './flows/session';
import { test } from './test';

test('logging in shows the account, and logging out goes back to the first guest', ({ app }) => logInAndOut(app));

test('fault: a refused sign-in is not an account', async ({ app }) => {
  addReader(app);
  app.backend.faults.signIn = 'refuse-all';
  await app.page.goto('/');
  await app.stopsAt(NAMED, logIn);
});

test('fault: a guest that is lost is seen', ({ app }) => {
  app.backend.faults.signIn = 'refuse-new';
  return app.stopsAt(SAME_GUEST, logInAndOut);
});
