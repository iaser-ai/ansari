import type { App } from '../test';

const PAGES = [
  { path: '/about', heading: 'What Ansari is' },
  { path: '/terms', heading: 'Ansari Terms of Service' },
  { path: '/privacy', heading: 'Ansari Privacy Policy' },
];

export const shows = (path: string) => `${path} shows its text`;

/** Each opened by its own address, as a link from elsewhere would. */
export async function readPages(app: App): Promise<void> {
  for (const { path, heading } of PAGES) {
    await app.page.goto(path);
    await app.check(shows(path), app.page.getByRole('heading', { name: heading })).toBeVisible();
  }
}
