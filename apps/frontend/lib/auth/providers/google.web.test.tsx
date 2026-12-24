// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';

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
});
