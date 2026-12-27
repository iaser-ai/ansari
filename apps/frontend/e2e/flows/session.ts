import { PAST, PERSON, QUESTION, REPLY } from '../fixtures/content';
import type { Account } from '../servers/backend';
import type { App } from '../test';
import { composer, nextAnswer, send } from './ask';

export const NAMED = 'the account is named';
export const SAME_GUEST = "the next question goes from the device's first guest";

const NAME = `${PERSON.firstName} ${PERSON.lastName}`;

/** Someone with an account, who has agreed to the terms, and one conversation. */
export function addReader(app: App): Account {
  const reader = app.backend.addAccount(PERSON);
  app.backend.addThread(reader, PAST.title, PAST.question, PAST.reply);
  return reader;
}

/** Fills in the sign-in sheet, which is open. */
export async function fillSignIn({ page }: App): Promise<void> {
  await page.getByTestId('email-input').fill(PERSON.email);
  await page.getByTestId('password-input').fill(PERSON.password);
  await page.getByTestId('auth-submit').click();
}

export const pastThread = ({ page }: App) => page.getByRole('button', { name: PAST.title, exact: true });

/** Logs in from the corner, on a desktop. */
export async function logIn(app: App): Promise<void> {
  await app.page.getByTestId('login-button').click();
  await fillSignIn(app);
  await app.check(NAMED, app.page.getByText(NAME).first()).toBeVisible();
  await app.check('the sheet goes', app.page.getByTestId('auth-submit')).toHaveCount(0);
  await app.check("the account's questions are listed", pastThread(app)).toBeVisible();
}

/** A guest asks, logs in, logs out and asks again: from the same guest, with no second sign-up (#484, #535). */
export async function logInAndOut(app: App): Promise<void> {
  const { page, backend } = app;
  addReader(app);
  await page.goto('/');
  await send(app, QUESTION);
  await page.getByTestId('terms-agree').click();
  const first = await nextAnswer(app, 0);
  first.say(REPLY.text);
  first.finish(REPLY);
  await app.check("the guest's question is listed", page.getByRole('button', { name: QUESTION, exact: true })).toBeVisible();

  // Home first. Signing in over the guest's own open question leaves that question
  // in the rail, from the address, until the reader goes elsewhere: a bug in the
  // app (#583). When it is mended, take this step out.
  await page.getByTestId('new-chat-button').click();
  await logIn(app);
  await app.check("the guest's question is not the account's", page.getByRole('button', { name: QUESTION, exact: true })).toHaveCount(0);

  // Logging out also goes home, which puts a new page up, with an empty question box.
  const before = await composer(app).elementHandle();
  await page.getByTestId('logout-button').click();
  await app.check('log in is offered again', page.getByTestId('login-button')).toBeVisible();
  await app.check("the account's questions are gone", pastThread(app)).toHaveCount(0);
  await app.poll('the page it leaves you on is a new one', () => before!.evaluate((box) => box.isConnected)).toBe(false);

  await send(app, QUESTION);
  await app.poll(SAME_GUEST, () => backend.answers.map(({ account }) => account.id)).toEqual([first.account.id, first.account.id]);
  await app.check('with no card', page.getByTestId('terms-card')).toHaveCount(0);
  await app.poll('no second guest was made', () => backend.signUps.length).toBe(1);
}
