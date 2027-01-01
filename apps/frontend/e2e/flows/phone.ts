import type { Locator } from '@playwright/test';
import { LAST_WORDS } from '../fixtures/content';
import { ROOM, roomMadeAtOnce, sinceFocus } from '../keyboard';
import type { App } from '../test';
import { composer } from './ask';
import { LOADED, seePastThread } from './past-thread';
import { addReader, fillSignIn, pastThread } from './session';

export const AT_ONCE = 'the app makes room in the first frame';
export const HELD = 'the field keeps focus';
export const FOOT = 'the last line stays in view above the composer';
export const INSIDE = 'the sheet stands inside the shorter app';

/** Later than the app's own limit for a keyboard that never comes (`GRACE`, 700 ms). */
const PAST_THE_LIMIT = 1_000;

/** The app's height: the body, which the keyboard shim shortens. */
const shell = ({ page }: App) => page.evaluate(() => document.body.offsetHeight);

export const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  return found ? { top: found.y, bottom: found.y + found.height } : { top: NaN, bottom: NaN };
};

/** The app is at the keyboard's height, and still is once the limit has passed. */
export async function staysShort(app: App): Promise<void> {
  await app.poll(AT_ONCE, () => roomMadeAtOnce(app.page)).toBe(true);
  await app.poll('the app takes the height the keyboard leaves', () => shell(app)).toBe(ROOM);
  await app.poll('the limit has passed', () => sinceFocus(app.page)).toBeGreaterThan(PAST_THE_LIMIT);
  await app.poll('the app is still short after it', () => shell(app)).toBe(ROOM);
}

/** Touching the question box makes room for a keyboard; only leaving it gives the room back (#202). */
export async function makeRoom(app: App): Promise<void> {
  const { page } = app;
  await page.goto('/');
  await app.check('the question box shows', composer(app)).toBeVisible();
  const whole = await shell(app);
  expectTaller(whole);
  await composer(app).tap();
  await staysShort(app);
  await app.check(HELD, composer(app)).toBeFocused();
  await composer(app).blur();
  await app.poll('leaving the field gives the room back', () => shell(app)).toBe(whole);
}

function expectTaller(whole: number): void {
  if (whole <= ROOM) throw new Error(`The page is ${whole} points tall, no more than the ${ROOM} a keyboard leaves.`);
}

/** Opens the past conversation from the drawer, signed in from there too. */
export async function openFromDrawer(app: App): Promise<void> {
  const { page } = app;
  const menu = page.getByTestId('menu-button').filter({ visible: true });
  addReader(app);
  await page.goto('/');
  await menu.tap();
  await page.getByTestId('sidebar-login-button').tap();
  await fillSignIn(app);
  await app.check('the sheet goes', page.getByTestId('auth-submit')).toHaveCount(0);
  await menu.tap();
  await pastThread(app).tap();
  await seePastThread(app);
}

/** Touching the composer under a long answer keeps the field, and the line being read (#202). */
export async function tapUnderAnswer(app: App): Promise<void> {
  const { page } = app;
  await openFromDrawer(app);
  const last = page.getByTestId('answer-root').getByText(LAST_WORDS);
  const sources = page.getByTestId('footnote-1');
  await sources.scrollIntoViewIfNeeded();
  await app.check(LOADED, last).toBeInViewport();
  await composer(app).tap();
  await app.check(HELD, composer(app)).toBeFocused();
  await staysShort(app);
  await app.check('the field still has it', composer(app)).toBeFocused();
  await app.poll(FOOT, async () => {
    const [line, field] = [await box(last), await box(composer(app))];
    return line.top >= 0 && line.bottom <= field.top && field.bottom <= ROOM;
  }).toBe(true);
}

/** The sign-in sheet, with the keyboard up for one of its fields, is all on screen (`fitToShell`, #245). */
export async function signInAboveKeyboard(app: App): Promise<void> {
  const { page } = app;
  await page.goto('/login');
  const email = page.getByTestId('email-input');
  const sheet = page.locator('[aria-label="Welcome back"]');
  await app.check('the sheet opens', email).toBeVisible();
  await email.tap();
  await staysShort(app);
  await app.poll(INSIDE, async () => {
    const [card, field] = [await box(sheet), await box(email)];
    return card.top >= 0 && card.bottom <= ROOM && field.top >= card.top && field.bottom <= card.bottom;
  }).toBe(true);
  await app.check(HELD, email).toBeFocused();
}
