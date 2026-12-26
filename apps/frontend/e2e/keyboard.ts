import type { Page } from '@playwright/test';

/** What a keyboard leaves of an iPhone 15's page, in points. Under the 659 the page has. */
export const ROOM = 380;

/**
 * Fakes an on-screen keyboard, before the app loads. No browser on a computer has
 * one. `hooks/useKeyboard.web.ts` knows a keyboard only by the visible area
 * getting shorter, so that is what this does: a field takes focus, and two frames
 * later `visualViewport.height` is `ROOM` and says so; the field lets go, and it is
 * whole again. `innerHeight` stays, as on a phone.
 *
 * It shows what our own code does with those events. It does not show what iOS
 * does: when it decides to scroll the page, how it moves, or how it looks.
 */
export async function fakeKeyboard(page: Page): Promise<void> {
  await page.addInitScript((room) => {
    const whole = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height')!.get!;
    let up = false;
    Object.defineProperty(VisualViewport.prototype, 'height', {
      configurable: true,
      get(this: VisualViewport): number {
        return up ? room : (whole.call(this) as number);
      },
    });
    const field = (target: EventTarget | null) => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    const show = (next: boolean) => {
      up = next;
      window.visualViewport!.dispatchEvent(new Event('resize'));
    };
    window.addEventListener('focusin', (event) => {
      if (!field(event.target)) return;
      const page = window as { focusedAt?: number; roomMade?: boolean };
      page.focusedAt = performance.now();
      // Asked in the first frame, before any keyboard could have come.
      requestAnimationFrame(() => {
        page.roomMade = document.body.offsetHeight < window.innerHeight;
      });
      requestAnimationFrame(() => requestAnimationFrame(() => show(field(document.activeElement))));
    });
    window.addEventListener('focusout', () => requestAnimationFrame(() => field(document.activeElement) || show(false)));
  }, ROOM);
}

/** Milliseconds since a field last took focus. */
export const sinceFocus = (page: Page) =>
  page.evaluate(() => performance.now() - ((window as { focusedAt?: number }).focusedAt ?? Infinity));

/** Whether the app was already shorter in the first frame after the touch, which is what keeps iOS from scrolling it. */
export const roomMadeAtOnce = (page: Page) => page.evaluate(() => (window as { roomMade?: boolean }).roomMade);

/** A fault: a page read with a mouse, where the app does not get ready for a keyboard, and only follows it. */
export const withMouse = (page: Page) =>
  page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => real(query.includes('pointer: coarse') ? 'not all' : query);
  });

/** A fault: a sheet that is never told the app got shorter. */
export const withoutShellFrame = (page: Page) =>
  page.addInitScript(() => {
    const real = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      return this === document.body ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : real.call(this);
    };
  });
