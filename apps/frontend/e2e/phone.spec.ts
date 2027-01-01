import type { Page } from '@playwright/test';
import { ask } from './flows/ask';
import { LEGIBLE, readTheStep, stepAboveKeyboard } from './flows/code-step';
import { ONE_FORM, REACHED, reachTheHomeScreen, readDisclaimers, readFooters, WHOLE } from './flows/languages';
import { AT_ONCE, FOOT, HELD, INSIDE, makeRoom, openFromDrawer, signInAboveKeyboard, tapUnderAnswer } from './flows/phone';
import { fakeKeyboard, withMouse, withoutShellFrame } from './keyboard';
import { test } from './test';

/** Adds a style to every page the test opens. */
const styled = (page: Page, css: string) =>
  page.addInitScript((text) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.head.appendChild(document.createElement('style')).textContent = text;
    });
  }, css);

/**
 * Desktop WebKit at an iPhone's size, with touch and a faked keyboard. These guard
 * our own code. They are not Safari on a phone: a change to the composer, the
 * keyboard or a sheet still needs the Simulator, and a device for how it feels.
 */

test('a first question, from the card to its source', ({ app }) => ask(app));

test('a past conversation opens from the drawer', ({ app }) => openFromDrawer(app));

test('touching the question box makes room, until it is left', async ({ app }) => {
  await fakeKeyboard(app.page);
  await makeRoom(app);
});

test('touching the composer keeps the field and the last line in view', async ({ app }) => {
  await fakeKeyboard(app.page);
  await tapUnderAnswer(app);
});

test('the sign-in sheet stands above the keyboard', async ({ app }) => {
  await fakeKeyboard(app.page);
  await signInAboveKeyboard(app);
});

test('the code step stands above the keyboard', async ({ app }) => {
  await fakeKeyboard(app.page);
  await stepAboveKeyboard(app);
});

test('every word and control of the code step can be reached on a narrow and a zoomed phone in every language', ({ app }) => {
  test.setTimeout(120_000);
  return readTheStep(app);
});

test('the home disclaimer is whole in every language', ({ app }) => readDisclaimers(app));

test('the greeting, suggestions and disclaimer can be read on a zoomed phone in every language', ({ app }) => reachTheHomeScreen(app));

test('the footer links are one line or one per line in every language', ({ app }) => readFooters(app));

test('fault: an app that makes room late is seen', async ({ app }) => {
  await withMouse(app.page);
  await fakeKeyboard(app.page);
  await app.stopsAt(AT_ONCE, makeRoom);
});

test('fault: a sheet left under the keyboard is seen', async ({ app }) => {
  await withoutShellFrame(app.page);
  await fakeKeyboard(app.page);
  await app.stopsAt(INSIDE, signInAboveKeyboard);
});

test('fault: a code step left under the keyboard is seen', async ({ app }) => {
  await withoutShellFrame(app.page);
  await fakeKeyboard(app.page);
  await app.stopsAt(INSIDE, stepAboveKeyboard);
});

test('fault: a code step that is cut is seen', async ({ app }) => {
  await styled(app.page, '[data-testid="auth-code-step"] { max-height: 120px; overflow: hidden; }');
  await app.stopsAt(LEGIBLE, readTheStep);
});

test('fault: a field that loses focus is seen', async ({ app }) => {
  await fakeKeyboard(app.page);
  await app.page.addInitScript(() => {
    window.addEventListener('focusin', (event) => {
      const field = event.target as HTMLElement;
      // At once, inside the focus itself: a timer could end after the flow has looked.
      if (field.dataset.testid === 'chat-input') field.blur();
    });
  });
  await app.stopsAt(HELD, tapUnderAnswer);
});

test('fault: an answer scrolled away is seen', async ({ app }) => {
  await fakeKeyboard(app.page);
  await app.page.addInitScript(() => {
    window.addEventListener('focusin', (event) => {
      // Only the composer's: opening the drawer moves the focus too, and too early.
      if ((event.target as HTMLElement).dataset.testid !== 'chat-input') return;
      setTimeout(() => {
        let above = document.querySelector('[data-testid="answer-root"]')?.parentElement ?? null;
        for (; above; above = above.parentElement) above.scrollTop = 0;
      }, 800);
    });
  });
  await app.stopsAt(FOOT, tapUnderAnswer);
});

test('fault: a disclaimer on one long line is seen', async ({ app }) => {
  await styled(app.page, '[data-testid="home-disclaimer"] { white-space: nowrap !important; }');
  await app.stopsAt(WHOLE, readDisclaimers);
});

test('fault: a disclaimer cut to the height of one line is seen', async ({ app }) => {
  await styled(
    app.page,
    'div:has(> div > [data-testid="home-disclaimer"]) { height: 15px !important; overflow: hidden !important; }',
  );
  await app.stopsAt(WHOLE, readDisclaimers);
});

test('fault: a home screen that cannot scroll is seen', async ({ app }) => {
  await styled(app.page, '[data-testid="home-scroll"] { overflow: hidden !important; }');
  await app.stopsAt(REACHED, reachTheHomeScreen);
});

test('fault: a suggestion cut to two lines is seen', async ({ app }) => {
  await styled(app.page, '[data-testid="home-scroll"] [role="button"] div[dir] { max-height: 40px; overflow: hidden; }');
  await app.stopsAt(REACHED, reachTheHomeScreen);
});

test('fault: footer links left to wrap are seen', async ({ app }) => {
  await styled(
    app.page,
    '[data-testid="colophon-links-stacked"] { flex-direction: row !important; flex-wrap: wrap !important; }',
  );
  await app.stopsAt(ONE_FORM, readFooters);
});
