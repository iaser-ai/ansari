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
    expect(renders[0]?.options).toMatchObject({ type: 'standard', theme: 'filled_black', text: 'continue_with' });
    expect(prompt).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it("a credential is handed on with that attempt's nonce; the next attempt has a new one", async () => {
    mount();
    await answerScript(true);
    const firstNonce = inits[0]?.nonce;
    act(() => lastCallback()?.({ credential: 'google.token.one' }));
    expect(onCredential).toHaveBeenLastCalledWith({ token: 'google.token.one', nonce: firstNonce });
    // Re-initialised with a new nonce before the button can be used again.
    expect(inits).toHaveLength(2);
    const secondNonce = inits[1]?.nonce;
    expect(secondNonce).not.toBe(firstNonce);
    act(() => lastCallback()?.({ credential: 'google.token.two' }));
    expect(onCredential).toHaveBeenLastCalledWith({ token: 'google.token.two', nonce: secondNonce });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('a callback with no credential hands nothing on', async () => {
    mount();
    await answerScript(true);
    act(() => lastCallback()?.({}));
    expect(onCredential).not.toHaveBeenCalled();
  });

  it('a callback that arrives after the sheet unmounted is ignored', async () => {
    const view = mount();
    await answerScript(true);
    const callback = lastCallback();
    view.unmount();
    callback?.({ credential: 'late.token' });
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
