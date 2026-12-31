// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

import type { GoogleRenderedButtonProps } from './types';

/**
 * Google's rendered button on the web (#466, spec section 4), against a
 * stand-in for Google Identity Services on `window.google.accounts.id`.
 */

type InitConfig = {
  client_id: string;
  nonce: string;
  callback: (response: { credential?: unknown }) => void;
  auto_select: boolean;
};

let inits: InitConfig[];
let renders: { parent: HTMLElement; options: Record<string, unknown> }[];
let prompt: ReturnType<typeof vi.fn>;
let initialize: (config: InitConfig) => void;

function installGis() {
  (window as unknown as { google: unknown }).google = {
    accounts: {
      id: {
        initialize: (config: InitConfig) => initialize(config),
        renderButton: (parent: HTMLElement, options: Record<string, unknown>) =>
          renders.push({ parent, options }),
        prompt,
      },
    },
  };
}

function gisScript(): HTMLScriptElement | null {
  return document.head.querySelector('script[src*="accounts.google.com"]');
}

async function answerScript(ok: boolean) {
  const script = gisScript();
  if (!script) throw new Error('no GIS script requested');
  await act(async () => {
    if (ok) {
      installGis();
      script.onload?.(new Event('load'));
    } else {
      script.onerror?.(new Event('error'));
    }
  });
}

let mod: typeof import('./google.web');
const onCredential = vi.fn();
const onUnavailable = vi.fn();
const onAttemptStart = vi.fn();
const onAttemptEnd = vi.fn();

function mount(props: Partial<GoogleRenderedButtonProps> = {}) {
  const { googleSignIn } = mod;
  if (googleSignIn.kind !== 'rendered') throw new Error('expected the rendered button');
  const Button = googleSignIn.Button;
  return render(
    <Button
      clientId="web.apps.googleusercontent.com"
      disabled={false}
      onAttemptStart={onAttemptStart}
      onAttemptEnd={onAttemptEnd}
      onCredential={onCredential}
      onUnavailable={onUnavailable}
      {...props}
    />,
  );
}

const lastCallback = () => inits[inits.length - 1]?.callback;

/** An ID-token-shaped credential whose payload carries `nonce`. */
function credential(nonce: string | undefined, label = 'x'): string {
  const payload = btoa(JSON.stringify({ nonce, label }))
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `header.${payload}.sig-${label}`;
}

beforeEach(async () => {
  vi.resetModules();
  document.head.innerHTML = '';
  delete (window as unknown as { google?: unknown }).google;
  inits = [];
  renders = [];
  prompt = vi.fn();
  initialize = (config) => inits.push(config);
  mod = await import('./google.web');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('the script', () => {
  it('importing the module requests nothing; the button requests GIS from Google when it mounts', async () => {
    expect(gisScript()).toBeNull();
    mount();
    expect(gisScript()?.src).toBe(`${mod.GIS_URL}?hl=en`);
    expect(new URL(mod.GIS_URL).origin).toBe('https://accounts.google.com');
  });

  it('a script that fails to load: unavailable', async () => {
    mount();
    await answerScript(false);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(inits).toHaveLength(0);
  });

  it('initialisation that throws: unavailable', async () => {
    initialize = () => {
      throw new Error('bad client');
    };
    mount();
    await answerScript(true);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('no nonce generator: unavailable, and GIS is never initialised', async () => {
    vi.stubGlobal('crypto', undefined);
    mount();
    await answerScript(true);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(inits).toHaveLength(0);
  });
});

describe('the button', () => {
  it('initialises with the web client id and a fresh nonce, renders the button, and never calls prompt()', async () => {
    mount();
    await answerScript(true);
    expect(inits).toHaveLength(1);
    expect(inits[0]).toMatchObject({
      client_id: 'web.apps.googleusercontent.com',
      nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
      auto_select: false,
    });
    expect(renders).toHaveLength(1);
    expect(renders[0]?.options).toMatchObject({
      type: 'standard',
      // The size at which Google never shows its personalised form, in white (#532).
      size: 'medium',
      theme: 'outline',
      shape: 'pill',
      text: 'continue_with',
      locale: 'en',
    });
    expect(prompt).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "the element Google draws its iframe into is light whatever the page's scheme, so the iframe gets no white backdrop (dark: %s, #497)",
    async (dark) => {
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
      try {
        mount();
        await answerScript(true);
        expect(renders).toHaveLength(1);
        expect(renders[0]?.parent.style.colorScheme).toBe('light');
      } finally {
        document.documentElement.style.colorScheme = '';
      }
    },
  );

  it("a credential is handed on with that attempt's nonce; the next attempt has a new one", async () => {
    mount();
    await answerScript(true);
    const firstNonce = inits[0]?.nonce as string;
    const one = credential(firstNonce, 'one');
    act(() => lastCallback()?.({ credential: one }));
    expect(onCredential).toHaveBeenLastCalledWith({ token: one, nonce: firstNonce });
    // Re-initialised with a new nonce before the button can be used again.
    expect(inits).toHaveLength(2);
    const secondNonce = inits[1]?.nonce as string;
    expect(secondNonce).not.toBe(firstNonce);
    const two = credential(secondNonce, 'two');
    act(() => lastCallback()?.({ credential: two }));
    expect(onCredential).toHaveBeenLastCalledWith({ token: two, nonce: secondNonce });
    expect(onCredential).toHaveBeenCalledTimes(2);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('a credential minted for another nonce (an earlier initialisation) is dropped', async () => {
    mount();
    await answerScript(true);
    const firstNonce = inits[0]?.nonce as string;
    act(() => lastCallback()?.({ credential: credential(firstNonce, 'one') }));
    expect(onCredential).toHaveBeenCalledTimes(1);
    // The same popup's nonce again, a stranger's, none, and a non-JWT.
    for (const stale of [credential(firstNonce, 'again'), credential('n'.repeat(64)), credential(undefined), 'not-a-jwt']) {
      act(() => lastCallback()?.({ credential: stale }));
    }
    expect(onCredential).toHaveBeenCalledTimes(1);
    expect(inits).toHaveLength(2);
  });

  it("draws Google's words in the interface language (#499)", async () => {
    const { i18n } = await import('@/lib/i18n');
    await i18n.changeLanguage('ar');
    try {
      mount();
      await answerScript(true);
      expect(renders[0]?.options).toMatchObject({ locale: 'ar' });
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('a language change with the button drawn redraws it in the new language, without re-initialising (#509 review)', async () => {
    const { i18n } = await import('@/lib/i18n');
    mount();
    await answerScript(true);
    expect(renders).toHaveLength(1);
    try {
      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      expect(renders).toHaveLength(2);
      expect(renders[1]?.options).toMatchObject({ locale: 'ar' });
      expect(inits).toHaveLength(1);
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('a new client id re-initialises', async () => {
    const view = mount();
    await answerScript(true);
    const { googleSignIn } = mod;
    if (googleSignIn.kind !== 'rendered') throw new Error('expected the rendered button');
    const Button = googleSignIn.Button;
    view.rerender(
      <Button clientId="other.apps.googleusercontent.com" disabled={false} onAttemptStart={onAttemptStart} onAttemptEnd={onAttemptEnd} onCredential={onCredential} onUnavailable={onUnavailable} />,
    );
    await act(async () => {});
    expect(inits.map((init) => init.client_id)).toEqual([
      'web.apps.googleusercontent.com',
      'other.apps.googleusercontent.com',
    ]);
  });

  it('if the fresh nonce cannot be had after a credential: the credential still goes, the button says unavailable, and the old nonce is never reused', async () => {
    mount();
    await answerScript(true);
    const nonce = inits[0]?.nonce as string;
    vi.stubGlobal('crypto', undefined);
    act(() => lastCallback()?.({ credential: credential(nonce, 'one') }));
    expect(onCredential).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    act(() => lastCallback()?.({ credential: credential(nonce, 'two') }));
    expect(onCredential).toHaveBeenCalledTimes(1);
  });

  it('a callback with no credential hands nothing on', async () => {
    mount();
    await answerScript(true);
    act(() => lastCallback()?.({}));
    act(() => lastCallback()?.({ credential: 42 }));
    expect(onCredential).not.toHaveBeenCalled();
  });

  it('a callback that arrives after the sheet unmounted is ignored', async () => {
    const view = mount();
    await answerScript(true);
    const callback = lastCallback();
    view.unmount();
    callback?.({ credential: credential(inits[0]?.nonce, 'late') });
    expect(onCredential).not.toHaveBeenCalled();
    expect(inits).toHaveLength(1);
  });

  it('a script that loads after the sheet unmounted initialises nothing', async () => {
    const view = mount();
    view.unmount();
    await answerScript(true);
    expect(inits).toHaveLength(0);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('disabled: the button takes no clicks', async () => {
    const view = mount({ disabled: true });
    await answerScript(true);
    const frame = view.getByTestId('auth-google-web');
    expect(frame.getAttribute('aria-disabled')).toBe('true');
    expect(getComputedStyle(frame).pointerEvents).toBe('none');
  });

  it('disabled: the keyboard cannot reach it either; enabled again, it can (#532)', async () => {
    const view = mount({ disabled: true });
    await answerScript(true);
    const host = renders[0]?.parent as HTMLElement;
    expect(host.hasAttribute('inert')).toBe(true);
    const { googleSignIn } = mod;
    if (googleSignIn.kind !== 'rendered') throw new Error('expected the rendered button');
    view.rerender(
      <googleSignIn.Button clientId="web.apps.googleusercontent.com" disabled={false} onAttemptStart={onAttemptStart} onAttemptEnd={onAttemptEnd} onCredential={onCredential} onUnavailable={onUnavailable} />,
    );
    expect(host.hasAttribute('inert')).toBe(false);
  });
});

describe('the language GIS is loaded in (#532)', () => {
  it.each(['en', 'ar', 'ur', 'ta', 'tr', 'bs', 'id', 'fr'])('%s is added; nothing else of the address changes', (code) => {
    const url = new URL(mod.gisUrl(code));
    expect(`${url.origin}${url.pathname}`).toBe(mod.GIS_URL);
    expect([...url.searchParams]).toEqual([['hl', code]]);
  });

  it.each(['de', '', 'en-US', 'en&client_id=x', '../evil'])('an unknown value %j adds no parameter', (code) => {
    expect(mod.gisUrl(code)).toBe(mod.GIS_URL);
  });

  it('a language change, and the button mounted again after it, never add a second copy', async () => {
    const { i18n } = await import('@/lib/i18n');
    const copies = () => document.head.querySelectorAll('script[src*="accounts.google.com"]').length;
    const first = mount();
    await answerScript(true);
    try {
      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      expect(copies()).toBe(1);
      first.unmount();
      mount();
      await act(async () => {});
      expect(copies()).toBe(1);
      expect(gisScript()?.src).toBe(`${mod.GIS_URL}?hl=en`);
      expect(renders.at(-1)?.options).toMatchObject({ locale: 'ar' });
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('after a failed load, the next try uses the language of that moment', async () => {
    const { i18n } = await import('@/lib/i18n');
    const first = mount();
    await answerScript(false);
    first.unmount();
    await i18n.changeLanguage('ar');
    try {
      mount();
      expect(gisScript()?.src).toBe(`${mod.GIS_URL}?hl=ar`);
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });
});

describe('an attempt (#532)', () => {
  let focused: boolean;
  beforeEach(() => {
    focused = true;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Google's own click: its window is asked for, then the listener runs. */
  const click = () => act(() => (renders.at(-1)?.options.click_listener as () => void)());
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  async function drawn() {
    const view = mount();
    await answerScript(true);
    vi.useFakeTimers();
    return view;
  }

  it('starts with the click, before any credential', async () => {
    await drawn();
    expect(onAttemptStart).not.toHaveBeenCalled();
    click();
    expect(onAttemptStart).toHaveBeenCalledTimes(1);
    expect(onAttemptEnd).not.toHaveBeenCalled();
  });

  it('its end re-initialises and redraws nothing, and a credential with the same nonce still counts', async () => {
    await drawn();
    click();
    focused = false;
    wait(5000);
    focused = true;
    wait(2000);
    expect(onAttemptEnd.mock.calls).toEqual([['returned']]);
    expect(inits).toHaveLength(1);
    expect(renders).toHaveLength(1);
    const token = credential(inits[0]?.nonce);
    act(() => lastCallback()?.({ credential: token }));
    expect(onCredential).toHaveBeenCalledWith({ token, nonce: inits[0]?.nonce });
  });

  it('the limit and a blocked window re-initialise nothing either', async () => {
    await drawn();
    click();
    wait(3000);
    click();
    focused = false;
    wait(61_000);
    expect(onAttemptEnd.mock.calls).toEqual([['not-opened'], ['limit']]);
    expect(inits).toHaveLength(1);
  });

  it('a redraw while waiting (a language change) keeps the nonce and the wait', async () => {
    const { i18n } = await import('@/lib/i18n');
    await drawn();
    click();
    focused = false;
    wait(1000);
    try {
      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      expect(renders).toHaveLength(2);
      expect(inits).toHaveLength(1);
      focused = true;
      wait(2000);
      expect(onAttemptEnd.mock.calls).toEqual([['returned']]);
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('a credential ends the wait: no end is reported after it', async () => {
    await drawn();
    click();
    act(() => lastCallback()?.({ credential: credential(inits[0]?.nonce) }));
    wait(70_000);
    expect(onCredential).toHaveBeenCalledTimes(1);
    expect(onAttemptEnd).not.toHaveBeenCalled();
  });

  it('a second click starts one new wait, not two', async () => {
    await drawn();
    click();
    wait(1000);
    click();
    wait(70_000);
    expect(onAttemptStart).toHaveBeenCalledTimes(2);
    expect(onAttemptEnd).toHaveBeenCalledTimes(1);
  });

  it('unmounted (the card closed), it reports nothing, and a late click starts nothing', async () => {
    const view = await drawn();
    click();
    view.unmount();
    wait(70_000);
    expect(onAttemptEnd).not.toHaveBeenCalled();
    click();
    expect(onAttemptStart).toHaveBeenCalledTimes(1);
  });
});

describe('the native placeholder (google.ts)', () => {
  it('is promise-shaped and unavailable until native sign-in lands', async () => {
    const native = await import('./google');
    expect(native.googleSignIn.kind).toBe('promise');
    if (native.googleSignIn.kind !== 'promise') return;
    expect(await native.googleSignIn.start({} as never)).toEqual({ kind: 'unavailable' });
    expect(gisScript()).toBeNull();
  });
});

describe('the space the button takes (#532)', () => {
  // react-native-web makes one observer for every `onLayout` and keeps it, so
  // the stand-in outlives each case.
  const observers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];
  class StandInObserver {
    private targets = new Set<Element>();
    constructor(callback: ResizeObserverCallback) {
      observers.push({ callback, targets: this.targets });
    }
    observe(target: Element) {
      this.targets.add(target);
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
    }
  }

  /** Tells every observer that its elements may have a new size. */
  const measure = () =>
    act(async () => {
      for (const { callback, targets } of observers)
        callback(
          [...targets].map((target) => ({ target }) as unknown as ResizeObserverEntry),
          {} as ResizeObserver,
        );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

  it.each([
    ['a label that fits: the shared height', 190, 46],
    ['a label too long: as low as the button was made', 250, 32 * (278 / 250)],
  ])('%s', async (_name, drawn, height) => {
    vi.stubGlobal('ResizeObserver', StandInObserver);
    const offsetWidth = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.dataset.testid === 'auth-google-web' ? 278 : drawn;
      });
    try {
      const { getByTestId } = mount();
      await answerScript(true);
      await measure();
      // The widths were really read: Google was asked for this one.
      expect(renders.at(-1)?.options.width).toBe(193);
      expect(parseFloat(getByTestId('auth-google-web').style.height)).toBeCloseTo(height, 3);
    } finally {
      offsetWidth.mockRestore();
    }
  });

  it('a width change redraws the button without re-initialising: the nonce in flight stays valid', async () => {
    vi.stubGlobal('ResizeObserver', StandInObserver);
    let room = 278;
    const offsetWidth = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.dataset.testid === 'auth-google-web' ? room : 190;
      });
    try {
      mount();
      await answerScript(true);
      await measure();
      const before = renders.length;
      const nonce = inits[0]?.nonce as string;
      expect(renders.at(-1)?.options.width).toBe(193);
      room = 362;
      await measure();
      expect(renders).toHaveLength(before + 1);
      expect(renders.at(-1)?.options.width).toBe(251);
      expect(inits).toHaveLength(1);
      const token = credential(nonce, 'in-flight');
      act(() => lastCallback()?.({ credential: token }));
      expect(onCredential).toHaveBeenCalledWith({ token, nonce });
    } finally {
      offsetWidth.mockRestore();
    }
  });

  describe('while Google swaps its stand-in for its iframe (#586)', () => {
    // As Google's library lays them out: one wrapper, the stand-in, then the
    // iframe below it, larger than its button by negative margins.
    const plant = (host: HTMLElement, { standIn, iframe, spacing = 0 }: { standIn: number; iframe: number; spacing?: number }) => {
      host.dataset.spacing = String(spacing);
      host.innerHTML =
        `<div>${standIn ? `<div data-h="${standIn}"></div>` : ''}` +
        `<iframe data-h="${iframe && iframe + 12}" style="margin: ${iframe ? '-6px -10px' : '0'}"></iframe></div>`;
    };
    let offsets: ReturnType<typeof vi.spyOn>[];
    beforeEach(() => {
      vi.stubGlobal('ResizeObserver', StandInObserver);
      offsets = [
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
          return this.dataset.testid === 'auth-google-web' ? 278 : 190;
        }),
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
          if (this.dataset.h) return Number(this.dataset.h);
          // The host: its buttons stacked, an iframe without its overhang.
          return [...this.querySelectorAll<HTMLElement>('[data-h]')].reduce(
            (sum, el) => sum + Math.max(0, Number(el.dataset.h) - (el.tagName === 'IFRAME' ? 12 : 0)),
            Number(this.dataset.spacing ?? 0),
          );
        }),
      ];
    });
    afterEach(() => offsets.forEach((spy) => spy.mockRestore()));

    // react-native-web's class for a justification: the name is a hash of the
    // value, and this file empties the style sheets the rule itself was in.
    const justification = (element: Element) =>
      [...element.classList].find((name) => name.startsWith('r-justifyContent-'));
    async function classFor(justifyContent: 'flex-start' | 'center') {
      const { StyleSheet, View } = await import('react-native');
      const { box } = StyleSheet.create({ box: { justifyContent } });
      const view = render(<View testID="reference" style={box} />);
      const name = justification(view.getByTestId('reference'));
      view.unmount();
      return name;
    }

    async function drawn() {
      const { getByTestId } = mount();
      await answerScript(true);
      await measure();
      const frame = getByTestId('auth-google-web');
      const host = renders.at(-1)?.parent as HTMLElement;
      return { frame, host };
    }

    it.each([
      ['the plain form', 32, 32],
      ['a taller final button', 32, 44],
    ])('%s: the first stays put, the second is cut off, and nothing is cut once it is alone', async (_name, standIn, iframe) => {
      const { frame, host } = await drawn();
      // Placed and scaled from the top: what is added below moves nothing above.
      expect(await classFor('flex-start')).toBeTruthy();
      expect(justification(frame)).toBe(await classFor('flex-start'));
      expect(host.style.transformOrigin).toMatch(/^(center )?top/);

      plant(host, { standIn, iframe: 0 });
      await measure();
      expect(host.style.clipPath).toBe('none');
      expect(parseFloat(frame.style.height)).toBeCloseTo(46, 3);

      plant(host, { standIn, iframe });
      await measure();
      // All of the second one, from below, and nothing of the first.
      expect(host.style.clipPath).toBe(`inset(-100vmax -100vmax ${iframe}px)`);
      expect(parseFloat(frame.style.height)).toBeCloseTo(46, 3);

      plant(host, { standIn: 0, iframe });
      await measure();
      // Google's focus ring reaches outside its button, so no clip is left.
      expect(host.style.clipPath).toBe('none');
      expect(parseFloat(frame.style.height)).toBeCloseTo((iframe * 46) / 32, 3);
    });

    it('a little spacing around the final button is not a second button: full height, nothing cut', async () => {
      const { frame, host } = await drawn();
      plant(host, { standIn: 0, iframe: 32, spacing: 2 });
      await measure();
      expect(host.offsetHeight).toBe(34);
      expect(host.style.clipPath).toBe('none');
      expect(parseFloat(frame.style.height)).toBeCloseTo((34 * 46) / 32, 3);
    });

    it('until Google has drawn something its place is a flat tint, which offers nothing to press', async () => {
      const { getByTestId } = mount();
      const frame = getByTestId('auth-google-web');
      const tint = frame.style.backgroundColor;
      expect(tint).toBe('rgba(28, 25, 23, 0.03)');
      // The frame's own background: no element, words, border, role or focus of ours.
      expect(frame.children).toHaveLength(1);
      expect(frame.textContent).toBe('');
      expect(frame.firstElementChild?.children).toHaveLength(0);
      expect(frame.style.borderWidth).toBe('');
      for (const name of ['role', 'tabindex', 'aria-label']) expect(frame.hasAttribute(name)).toBe(false);
      // Nothing answers a pointer: no hand, no hover or press look.
      expect(frame.style.cursor).toBe('');
      expect([...frame.classList].filter((name) => name.includes('cursor'))).toEqual([]);
      for (const type of ['pointerover', 'mouseover', 'pointerdown', 'mousedown']) {
        fireEvent(frame, new MouseEvent(type, { bubbles: true }));
        expect(frame.style.backgroundColor).toBe(tint);
        expect(frame.style.opacity).toBe('');
      }

      await answerScript(true);
      const host = renders.at(-1)?.parent as HTMLElement;
      plant(host, { standIn: 32, iframe: 0 });
      for (const { callback, targets } of observers) {
        if (targets.has(host)) callback([], {} as ResizeObserver);
      }
      // Gone with the size of Google's first button, before a paint.
      expect(frame.style.backgroundColor).toBe('');
    });

    it('the clip is there before the browser paints: at once, not in a later update', async () => {
      const { host } = await drawn();
      plant(host, { standIn: 32, iframe: 32 });
      for (const { callback, targets } of observers) {
        if (targets.has(host)) callback([], {} as ResizeObserver);
      }
      expect(host.style.clipPath).toBe('inset(-100vmax -100vmax 32px)');
    });

    it('a callback that changes neither the clip nor the tint flushes nothing, a new width included', async () => {
      const flushes = vi.fn();
      vi.doMock('react-dom', async (original) => {
        const real = await original<typeof import('react-dom')>();
        return { ...real, flushSync: (run: () => void) => (flushes(), real.flushSync(run)) };
      });
      try {
        vi.resetModules();
        mod = await import('./google.web');
        const { host } = await drawn();
        plant(host, { standIn: 32, iframe: 0 });
        await measure();
        // The tint went.
        expect(flushes).toHaveBeenCalledTimes(1);
        await measure();
        offsets[0]?.mockImplementation(function (this: HTMLElement) {
          return this.dataset.testid === 'auth-google-web' ? 278 : 250;
        });
        await measure();
        // The width did arrive, by a plain update.
        expect(host.style.transform).toBe(`scale(${278 / 250})`);
        expect(flushes).toHaveBeenCalledTimes(1);
        // The clip comes, and goes.
        plant(host, { standIn: 32, iframe: 32 });
        await measure();
        expect(flushes).toHaveBeenCalledTimes(2);
        plant(host, { standIn: 0, iframe: 32 });
        await measure();
        expect(flushes).toHaveBeenCalledTimes(3);
      } finally {
        vi.doUnmock('react-dom');
      }
    });

    it('a size never changes inside the observer: the browser would report a loop on the page', async () => {
      const { frame, host } = await drawn();
      plant(host, { standIn: 0, iframe: 44 });
      const [height, transform] = [frame.style.height, host.style.transform];
      await act(async () => {
        for (const { callback, targets } of observers) {
          if (targets.has(host)) callback([], {} as ResizeObserver);
        }
        expect([frame.style.height, host.style.transform]).toEqual([height, transform]);
      });
      expect(parseFloat(frame.style.height)).toBeCloseTo((44 * 46) / 32, 3);
    });
  });
});
