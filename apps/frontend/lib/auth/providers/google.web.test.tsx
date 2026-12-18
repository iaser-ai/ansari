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

function mount(props: Partial<GoogleRenderedButtonProps> = {}) {
  const { googleSignIn } = mod;
  if (googleSignIn.kind !== 'rendered') throw new Error('expected the rendered button');
  const Button = googleSignIn.Button;
  return render(
    <Button
      clientId="web.apps.googleusercontent.com"
      dark={false}
      disabled={false}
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
    expect(gisScript()?.src).toBe(mod.GIS_URL);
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
    mount({ dark: true });
    await answerScript(true);
    expect(inits).toHaveLength(1);
    expect(inits[0]).toMatchObject({
      client_id: 'web.apps.googleusercontent.com',
      nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
      auto_select: false,
    });
    expect(renders).toHaveLength(1);
    expect(renders[0]?.options).toMatchObject({ type: 'standard', theme: 'filled_black', text: 'continue_with', locale: 'en' });
    expect(prompt).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "the element Google draws its iframe into is light whatever the page's scheme, so the iframe gets no white backdrop (dark: %s, #497)",
    async (dark) => {
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
      try {
        mount({ dark });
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
      mount({ dark: false });
      await answerScript(true);
      expect(renders[0]?.options).toMatchObject({ locale: 'ar' });
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('a language change with the button drawn redraws it in the new language, without re-initialising (#509 review)', async () => {
    const { i18n } = await import('@/lib/i18n');
    mount({ dark: false });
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

  it('a theme or width change redraws the button without re-initialising: the nonce in flight stays valid', async () => {
    const view = mount();
    await answerScript(true);
    const nonce = inits[0]?.nonce as string;
    const { googleSignIn } = mod;
    if (googleSignIn.kind !== 'rendered') throw new Error('expected the rendered button');
    const Button = googleSignIn.Button;
    view.rerender(
      <Button clientId="web.apps.googleusercontent.com" dark disabled={false} onCredential={onCredential} onUnavailable={onUnavailable} />,
    );
    expect(inits).toHaveLength(1);
    expect(renders).toHaveLength(2);
    expect(renders[1]?.options).toMatchObject({ theme: 'filled_black' });
    const token = credential(nonce, 'in-flight');
    act(() => lastCallback()?.({ credential: token }));
    expect(onCredential).toHaveBeenCalledWith({ token, nonce });
  });

  it('a new client id re-initialises', async () => {
    const view = mount();
    await answerScript(true);
    const { googleSignIn } = mod;
    if (googleSignIn.kind !== 'rendered') throw new Error('expected the rendered button');
    const Button = googleSignIn.Button;
    view.rerender(
      <Button clientId="other.apps.googleusercontent.com" dark={false} disabled={false} onCredential={onCredential} onUnavailable={onUnavailable} />,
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
