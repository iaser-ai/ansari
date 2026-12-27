import type { App } from '../test';

export const ONLY_CHECK = 'opening the app sends nothing that needs or makes an account';

/** A first visit: the question box, nothing over it, and no account made or needed (#484). */
export async function open(app: App): Promise<void> {
  await app.page.goto('/');
  await app.check('the question box shows', app.page.getByTestId('chat-input')).toBeVisible();
  await app.check('log in is offered', app.page.getByTestId('login-button')).toBeVisible();
  await app.check('no agreement card', app.page.getByTestId('terms-card')).toHaveCount(0);
  await app.check('no sign-in sheet', app.page.getByTestId('auth-submit')).toHaveCount(0);
  // Its launch is over once nothing has been on the network for half a second.
  await app.page.waitForLoadState('networkidle');
  await app.poll('the app asks whether it is under maintenance', () => app.backend.asked.map(({ route }) => route)).toContain('POST /api/v2/app-check');
  await app.poll(ONLY_CHECK, () => app.backend.routes()).toEqual([]);
}
