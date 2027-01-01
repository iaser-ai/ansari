import { PERSON, QUESTION, REPLY } from '../fixtures/content';
import { ROOM } from '../keyboard';
import type { App } from '../test';
import { nextAnswer, send } from './ask';
import { LANGUAGES, NARROWEST, openIn, ZOOMED } from './languages';
import { box, HELD, INSIDE, staysShort } from './phone';
import { fillSignIn, NAMED } from './session';

export const ASKED = 'a code is asked for';
export const REFUSED = 'a wrong code is refused';
export const LEGIBLE = 'all of the step can be read and reached';

const NAME = `${PERSON.firstName} ${PERSON.lastName}`;

/** The newest code mailed to the person, once there are `count`. */
async function mailed(app: App, count: number): Promise<string> {
  const theirs = () => app.backend.codes.filter(({ email }) => email === PERSON.email);
  await app.poll(`code ${count} is mailed`, () => theirs().length).toBe(count);
  return theirs().at(-1)!.code;
}

/** Six digits that are not the code. */
const another = (code: string) => (code === '000000' ? '000001' : '000000');

async function stillTheGuest(app: App): Promise<void> {
  const { page } = app;
  await app.check('log in is still offered', page.getByTestId('login-button')).toBeVisible();
  await app.check("the guest's question is still listed", page.getByRole('button', { name: QUESTION, exact: true })).toBeVisible();
  await app.check('the step is gone', page.getByTestId('code-input')).toHaveCount(0);
  await app.check('nobody is named', page.getByText(NAME)).toHaveCount(0);
}

/**
 * A guest who has asked a question signs up while the service requires a proven
 * address (#483): a wrong code, Forgot password, leaving, reloading, and the right code.
 */
export async function proveAddress(app: App): Promise<void> {
  const { page, backend } = app;
  backend.codesRequired = true;
  await page.goto('/');
  await send(app, QUESTION);
  await page.getByTestId('terms-agree').click();
  const answer = await nextAnswer(app, 0);
  answer.say(REPLY.text);
  answer.finish(REPLY);
  await app.poll('a guest is mailed no code', () => backend.codes).toEqual([]);

  await page.getByTestId('login-button').click();
  await page.getByTestId('auth-switch').click();
  await page.getByTestId('first-name-input').fill(PERSON.firstName);
  await page.getByTestId('last-name-input').fill(PERSON.lastName);
  await fillSignIn(app);
  const field = page.getByTestId('code-input');
  await app.check(ASKED, field).toBeVisible();
  await app.check('the step names the address', page.getByTestId('auth-code-intro')).toContainText(PERSON.email);
  await app.check('the field is ready to type in', field).toBeFocused();

  const first = await mailed(app, 1);
  await field.fill(another(first));
  await page.getByTestId('auth-code-submit').click();
  await app.check(REFUSED, page.getByTestId('auth-code-error')).toBeVisible();
  await page.getByTestId('auth-code-forgot-password').click();
  await app.poll('Forgot password leads to its page', () => new URL(page.url()).pathname).toBe('/forgot-password');
  await page.goto('/');
  await stillTheGuest(app);

  // Closing at the step, then reloading at it.
  for (const leave of [() => page.getByTestId('auth-close').click(), () => page.reload()]) {
    const before = backend.codes.length;
    await page.getByTestId('login-button').click();
    await fillSignIn(app);
    await app.check('logging in brings the step back', field).toBeVisible();
    await mailed(app, before + 1);
    await leave();
    await stillTheGuest(app);
  }

  await page.getByTestId('login-button').click();
  await fillSignIn(app);
  await app.check('the step comes once more', field).toBeVisible();
  const newest = await mailed(app, 4);
  await field.fill(`${newest.slice(0, 3)} ${newest.slice(3)}`);
  await app.check('a space is dropped', field).toHaveValue(newest);
  await field.press('Enter');
  await app.check(NAMED, page.getByText(NAME).first()).toBeVisible();
  await app.check('the sheet goes', page.getByTestId('auth-code-step')).toHaveCount(0);
  await app.check('the agreement step follows', page.getByTestId('terms-card')).toBeVisible();
  await page.getByTestId('terms-agree').click();
  await app.check('and goes', page.getByTestId('terms-card')).toHaveCount(0);
  await app.poll('the guest and the person signed up once each', () => backend.signUps.length).toBe(2);
}

/** Someone who has an account, and has not proven the address. */
function addUnproven(app: App): void {
  app.backend.codesRequired = true;
  app.backend.addAccount(PERSON).verified = false;
}

/** The step with the keyboard up for its field is all on screen, as the form is (`fitToShell`, #245). */
export async function stepAboveKeyboard(app: App): Promise<void> {
  const { page } = app;
  addUnproven(app);
  await page.goto('/login');
  await fillSignIn(app);
  const field = page.getByTestId('code-input');
  const sheet = page.locator('[aria-label="Confirm your email"]');
  await app.check(ASKED, field).toBeVisible();
  await field.tap();
  await staysShort(app);
  await app.poll(INSIDE, async () => {
    const [card, code] = [await box(sheet), await box(field)];
    return card.top >= 0 && card.bottom <= ROOM && code.top >= card.top && code.bottom <= card.bottom;
  }).toBe(true);
  await app.check(HELD, field).toBeFocused();
}

/** What of the step stays hidden when its card is scrolled to it: lines of text, and controls. */
const hidden = (app: App) =>
  app.page.getByTestId('auth-code-step').evaluate((step) => {
    const cut: string[] = [];
    const window_ = new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    const look = (element: Element, lines: () => DOMRect[], name: string) => {
      const around: Element[] = [];
      for (let one: Element | null = element; one; one = one.parentElement) {
        if (getComputedStyle(one).overflow !== 'visible') around.push(one);
      }
      const scroller = around.find((one) => /auto|scroll/.test(getComputedStyle(one).overflowY));
      lines().forEach((_line, index) => {
        if (scroller) scroller.scrollTop += lines()[index]!.top - scroller.getBoundingClientRect().top - 2;
        const line = lines()[index]!;
        const inside = [window_, ...around.map((one) => one.getBoundingClientRect())].every(
          (one) => line.left >= one.left - 1 && line.right <= one.right + 1 && line.top >= one.top - 1 && line.bottom <= one.bottom + 1,
        );
        if (!inside) cut.push(name);
      });
    };
    const texts = [...step.querySelectorAll('div[dir]')];
    if (texts.length < 6) cut.push(`only ${texts.length} texts`);
    for (const text of texts) {
      // Word by word: the blank at a line's end may hang over, and draws nothing.
      const words = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
      while (words.nextNode()) {
        const node = words.currentNode;
        for (const { index, 0: word } of (node.textContent ?? '').matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + word.length);
          look(text, () => [...range.getClientRects()], word);
        }
      }
    }
    const controls = [...step.querySelectorAll('input, [data-testid^="auth-code-"][tabindex], button')];
    if (controls.length < 5) cut.push(`only ${controls.length} controls`);
    for (const control of controls) look(control, () => [control.getBoundingClientRect()], `control ${control.getAttribute('data-testid')}`);
    return cut;
  });

/** Every word and control of the step can be reached, in every language, on a narrow phone and on a zoomed one. */
export async function readTheStep(app: App): Promise<void> {
  const { page } = app;
  addUnproven(app);
  await page.goto('/');
  for (const language of LANGUAGES) {
    await page.setViewportSize(NARROWEST);
    await openIn(app, language);
    await page.goto('/login');
    await fillSignIn(app);
    const field = page.getByTestId('code-input');
    await app.check(ASKED, field).toBeVisible();
    for (const size of [NARROWEST, ZOOMED]) {
      await page.setViewportSize(size);
      await app.poll(LEGIBLE, async () => ({ language, size, hidden: await hidden(app) })).toEqual({ language, size, hidden: [] });
    }
    await field.fill('٠١٢٣٤٥');
    await app.check(`a code runs left to right in ${language}`, field).toHaveAttribute('dir', 'ltr');
    await app.check('and is read as 0-9', field).toHaveValue('012345');
  }
}
