import type { Locator } from '@playwright/test';
import type { App } from '../test';

/** Every language with a catalogue: a page served from localhost shows them all (`lib/i18n/drafts-rule.ts`). */
const LANGUAGES = ['en', 'ar', 'ur', 'ta', 'tr', 'bs', 'id', 'fr'];

/** The narrowest phone the app is laid out for. */
const NARROWEST = { width: 320, height: 640 };

export const WHOLE = 'the disclaimer is whole, under the question box';
export const ONE_FORM = 'the footer links are one line, or one link per line';

/** Opens the home screen in a language, as a reader who chose it before. */
async function openIn(app: App, language: string): Promise<void> {
  const { page } = app;
  // WebKit reports a request cut off by the reload as an error in the page.
  await page.waitForLoadState('networkidle');
  await page.evaluate((code) => localStorage.setItem('ansari-language', code), language);
  await page.reload();
  await app.check(`the app is in ${language}`, page.locator(`html[lang="${language}"]`)).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
}

/** What of a text's lines cannot be read: past the window, cut by its own box or one around it, or over the question box. */
const hiddenLines = (disclaimer: Locator) =>
  disclaimer.evaluate((text) => {
    const range = document.createRange();
    range.selectNodeContents(text);
    const lines = [...range.getClientRects()];
    if (!lines.length) return ['no text'];
    const boxes = [new DOMRect(0, 0, window.innerWidth, window.innerHeight)];
    for (let box: Element | null = text; box; box = box.parentElement) {
      if (getComputedStyle(box).overflow !== 'visible') boxes.push(box.getBoundingClientRect());
    }
    const field = document.querySelector('[data-testid="chat-input"]')!.getBoundingClientRect();
    // A pixel, for widths and heights that are fractions.
    return lines
      .filter(
        (line) =>
          line.top < field.bottom - 1 ||
          boxes.some(
            (box) =>
              line.left < box.left - 1 || line.right > box.right + 1 || line.top < box.top - 1 || line.bottom > box.bottom + 1,
          ),
      )
      .map((line) => `${line.left},${line.top} to ${line.right},${line.bottom}`);
  });

/** The disclaimer under the question box can be read in every language on the narrowest phone (#591). */
export async function readDisclaimers(app: App): Promise<void> {
  const { page } = app;
  await page.setViewportSize(NARROWEST);
  await page.goto('/');
  for (const language of LANGUAGES) {
    await openIn(app, language);
    const disclaimer = page.getByTestId('home-disclaimer');
    await app.check('the disclaimer shows', disclaimer).toBeVisible();
    await app.poll(WHOLE, async () => ({ language, hidden: await hiddenLines(disclaimer) })).toEqual({ language, hidden: [] });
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
