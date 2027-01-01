import type { Locator } from '@playwright/test';
import type { App } from '../test';

/** Every language with a catalogue: a page served from localhost shows them all (`lib/i18n/drafts-rule.ts`). */
export const LANGUAGES = ['en', 'ar', 'ur', 'ta', 'tr', 'bs', 'id', 'fr'];

/** The narrowest phone the app is laid out for. */
export const NARROWEST = { width: 320, height: 640 };

/** A 320 by 568 phone whose browser is zoomed to 200%. */
export const ZOOMED = { width: 160, height: 284 };

export const WHOLE = 'the disclaimer is whole, under the question box';
export const REACHED = 'the greeting, the suggestions and the disclaimer can be read whole';
export const ONE_FORM = 'the footer links are one line, or one link per line';

/** Opens the home screen in a language, as a reader who chose it before. */
export async function openIn(app: App, language: string): Promise<void> {
  const { page } = app;
  // WebKit reports a request cut off by the reload as an error in the page.
  await page.waitForLoadState('networkidle');
  await page.evaluate((code) => localStorage.setItem('ansari-language', code), language);
  await page.reload();
  await app.check(`the app is in ${language}`, page.locator(`html[lang="${language}"]`)).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
}

/**
 * What of a text's lines cannot be read: past the window, cut by its own box or one around it, under the menu button, or
 * on the wrong side of the question box. A text over the box is scrolled to first, line by line, as a reader would.
 */
const hiddenLines = (text: Locator, place: 'over the box' | 'under the box') =>
  text.evaluate((element, side) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = () => [...range.getClientRects()];
    if (!lines().length) return ['no text'];
    const around: Element[] = [];
    for (let box: Element | null = element; box; box = box.parentElement) {
      if (getComputedStyle(box).overflow !== 'visible') around.push(box);
    }
    const scroll = document.querySelector('[data-testid="home-scroll"]');
    // A box that only hides can still be scrolled from here, but not by a reader.
    const page = scroll && /auto|scroll/.test(getComputedStyle(scroll).overflowY) ? scroll : null;
    const field = document.querySelector('[data-testid="chat-input"]')!;
    // One, or the look at what it covers could be at a hidden one, which covers nothing.
    const buttons = document.querySelectorAll('[data-testid="menu-button"]');
    if (buttons.length !== 1) return [`${buttons.length} menu buttons`];
    if (side === 'over the box') element.scrollIntoView({ block: 'nearest', inline: 'start' });
    return lines().flatMap((_line, index) => {
      if (side === 'over the box' && page) {
        page.scrollTop += lines()[index].top - page.getBoundingClientRect().top - 4;
      }
      const line = lines()[index];
      const box = field.getBoundingClientRect();
      const menu = buttons[0].getBoundingClientRect();
      const boxes = [new DOMRect(0, 0, window.innerWidth, window.innerHeight), ...around.map((one) => one.getBoundingClientRect())];
      // A pixel, for widths and heights that are fractions.
      const cut =
        (side === 'over the box' ? line.bottom > box.top + 1 : line.top < box.bottom - 1) ||
        (line.left < menu.right && line.right > menu.left && line.top < menu.bottom && line.bottom > menu.top) ||
        boxes.some(
          (one) =>
            line.left < one.left - 1 || line.right > one.right + 1 || line.top < one.top - 1 || line.bottom > one.bottom + 1,
        );
      return cut ? [`${line.left},${line.top} to ${line.right},${line.bottom}`] : [];
    });
  }, place);

/** The disclaimer under the question box can be read in every language on the narrowest phone (#591). */
export async function readDisclaimers(app: App): Promise<void> {
  const { page } = app;
  await page.setViewportSize(NARROWEST);
  await page.goto('/');
  for (const language of LANGUAGES) {
    await openIn(app, language);
    const disclaimer = page.getByTestId('home-disclaimer');
    await app.check('the disclaimer shows', disclaimer).toBeVisible();
    await app.poll(WHOLE, async () => ({ language, hidden: await hiddenLines(disclaimer, 'under the box') })).toEqual({ language, hidden: [] });
  }
}

/**
 * Where the home screen is taller than the window, its greeting, suggestions and disclaimer can still be read, in every
 * language (#595). The question box's own words are not looked at.
 */
export async function reachTheHomeScreen(app: App): Promise<void> {
  const { page } = app;
  await page.setViewportSize(ZOOMED);
  await page.goto('/');
  for (const language of LANGUAGES) {
    await openIn(app, language);
    // By their words: the menu button's icon is a text of one letter.
    const questions = page.getByRole('main').getByRole('button').locator('div[dir]').filter({ hasText: /.{4}/ });
    await app.check('the suggestions show', questions).toHaveCount(7);
    await app.poll(REACHED, async () => {
      const hidden = [
        ...(await hiddenLines(page.getByRole('heading', { level: 1 }), 'over the box')),
        ...(await hiddenLines(page.getByTestId('home-disclaimer'), 'under the box')),
      ];
      for (const question of await questions.all()) hidden.push(...(await hiddenLines(question, 'over the box')));
      return { language, hidden };
    }).toEqual({ language, hidden: [] });
    // The menu button scrolls away with the page here, and is back at its top: in part, where a long disclaimer leaves
    // the page less height than the button's.
    const menu = page.getByTestId('menu-button').filter({ visible: true });
    await app.check('the menu button has scrolled away', menu).not.toBeInViewport();
    await page.getByTestId('home-scroll').evaluate((scroll) => scroll.scrollTo(0, 0));
    await app.check('the menu button is back', menu).toBeInViewport({ ratio: 0.5 });
    await menu.tap();
    await app.check('it opens the drawer', page.getByTestId('new-chat-button')).toBeInViewport();
  }
}

/** How the drawer's footer links lie: `line`, `stack`, or what is wrong with them. */
const footerForm = (row: Locator) =>
  row.evaluate((element) => {
    const rail = element.getBoundingClientRect();
    const links = [...element.querySelectorAll('[role="button"]')].map((link) => link.getBoundingClientRect());
    const dots = (element.textContent ?? '').split('·').length - 1;
    if (links.length !== 3) return `${links.length} links`;
    if (links.some((link) => link.left < rail.left - 1 || link.right > rail.right + 1)) return 'a link is cut';
    const lines = new Set(links.map((link) => Math.round(link.top))).size;
    if (lines === 1 && dots === 2) return 'line';
    // Stacked only when a line of the three would not fit: four gaps of 5 and two dots, about 4 wide.
    const line = links.reduce((sum, link) => sum + link.width, 28);
    if (lines === 3 && dots === 0) return line > rail.width - 2 ? 'stack' : 'a stack that fits on one line';
    return `${lines} lines with ${dots} dots`;
  });

/** The drawer's footer links are one line where they fit, else one link per line, in every language (`lib/colophon-layout.ts`). */
export async function readFooters(app: App): Promise<void> {
  const { page } = app;
  await page.goto('/');
  for (const language of LANGUAGES) {
    await openIn(app, language);
    await page.getByTestId('menu-button').filter({ visible: true }).tap();
    const row = page.getByTestId(/^colophon-links/);
    await app.check('the footer shows', row).toBeInViewport();
    // The row starts as a line and is stacked once measured, so the form is polled.
    const forms = language === 'en' ? /^en: line$/ : /: (line|stack)$/;
    await app.poll(ONE_FORM, async () => `${language}: ${await footerForm(row)}`).toMatch(forms);
  }
}
