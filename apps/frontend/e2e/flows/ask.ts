import { FIRST_WORDS, LAST_WORDS, QUESTION, REPLY, VERSE } from '../fixtures/content';
import type { Answer } from '../servers/backend';
import type { App } from '../test';

export const FINISHED = 'the answer is finished';
export const AS_ASKED = 'the question arrives as it was written';
export const AGREED = 'the agreement was recorded before the question arrived';
export const CITED = 'the answer carries its citation';

/** The composer on screen. The ask stays mounted under a thread, with one of its own. */
export const composer = (app: App) => app.page.getByTestId('chat-input').filter({ visible: true });

export async function send(app: App, question: string): Promise<void> {
  await composer(app).fill(question);
  await app.page.getByTestId('chat-send').filter({ visible: true }).click();
}

/** The next question to reach the mock, its stream open and nothing said yet. */
export async function nextAnswer(app: App, before: number): Promise<Answer> {
  await app.poll('the question reaches the API', () => app.backend.answers.length).toBe(before + 1);
  return app.backend.answers[before]!;
}

/** An answer with its citation in the text and its source underneath. */
export async function seeSources(app: App): Promise<void> {
  await app.check(CITED, app.page.getByTestId('citation-chip-1')).toBeVisible();
  await app.check('its source is listed under it', app.page.getByTestId('footnote-1')).toContainText(VERSE.reference);
}

/** A first question, from the agreement card to the open source (#484). `end` is how the stream ends. */
export async function ask(app: App, end = (answer: Answer) => answer.finish(REPLY)): Promise<void> {
  const { page, backend } = app;
  await page.goto('/');
  await send(app, QUESTION);
  await app.check('the first question brings the agreement card', page.getByTestId('terms-card')).toBeVisible();
  await page.getByTestId('terms-not-now').click();
  await app.check('the card goes', page.getByTestId('terms-card')).toHaveCount(0);
  await app.check('"Not now" keeps the question', composer(app)).toHaveValue(QUESTION);

  await page.getByTestId('chat-send').filter({ visible: true }).click();
  await app.check('sending again brings the card again', page.getByTestId('terms-agree')).toBeVisible();
  await app.poll('"Not now" makes no account', () => backend.routes()).toEqual([]);
  await page.getByTestId('terms-agree').click();
  const answer = await nextAnswer(app, 0);
  await app.poll(AS_ASKED, () => answer.question).toBe(QUESTION);
  await app.poll(AGREED, () => answer.agreed).toBe(true);
  answer.search('prayer');
  answer.say(FIRST_WORDS);
  await app.check('the first words show while the answer is still being written', page.getByText(FIRST_WORDS)).toBeVisible();
  await app.poll('the stream is still open', () => answer.open).toBe(true);

  answer.say(REPLY.text.slice(FIRST_WORDS.length));
  end(answer);
  await app.check(FINISHED, page.getByRole('button', { name: /^Copy answer/ })).toBeVisible();
  await app.check('its last words show', page.getByText(LAST_WORDS)).toBeVisible();
  await seeSources(app);

  await page.getByTestId('citation-chip-1').click();
  await app.check('a citation opens its source', page.getByTestId('source-folio-1')).toContainText(VERSE.translation);
  await app.poll('the question was sent once', () => backend.answers.length).toBe(1);
  await app.poll('one guest was made, and asked it', () => backend.signUps.map(({ id }) => id)).toEqual([answer.account.id]);
}
