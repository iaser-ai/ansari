import { LAST_WORDS, PAST } from '../fixtures/content';
import type { App } from '../test';
import { seeSources } from './ask';
import { addReader, logIn, pastThread } from './session';

export const LOADED = 'its answer shows';

/** The open conversation, as it was left. */
export async function seePastThread(app: App): Promise<void> {
  await app.check(LOADED, app.page.getByTestId('answer-root')).toContainText(LAST_WORDS);
  await app.check('its question shows', app.page.getByText(PAST.question)).toBeVisible();
  await seeSources(app);
}

export async function openPastThread(app: App): Promise<void> {
  addReader(app);
  await app.page.goto('/');
  await logIn(app);
  await pastThread(app).click();
  await seePastThread(app);
}
