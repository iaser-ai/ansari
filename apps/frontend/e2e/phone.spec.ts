import { ask } from './flows/ask';
import { AT_ONCE, FOOT, HELD, INSIDE, makeRoom, openFromDrawer, signInAboveKeyboard, tapUnderAnswer } from './flows/phone';
import { fakeKeyboard, withMouse, withoutShellFrame } from './keyboard';
import { test } from './test';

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
