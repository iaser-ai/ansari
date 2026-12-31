import type { App } from '../test';

export const FROM_CORNER = 'the corner opens the sign-in sheet';
export const FROM_LOGIN = '/login opens the sign-in sheet';

/** The two ways in to the one sheet (#245). */
export async function openSignIn(app: App): Promise<void> {
  const { page } = app;
  await page.goto('/');
  await page.getByTestId('login-button').click();
  await app.check(FROM_CORNER, page.getByTestId('auth-submit')).toBeVisible();
  await page.getByTestId('auth-close').click();
  await app.check('it closes', page.getByTestId('auth-submit')).toHaveCount(0);

  await page.goto('/login');
  await app.check(FROM_LOGIN, page.getByTestId('auth-submit')).toBeVisible();
  await app.poll('over the home page', () => new URL(page.url()).pathname).toBe('/');
}
