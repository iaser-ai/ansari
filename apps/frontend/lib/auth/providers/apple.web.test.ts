// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://ansari.test/chat"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProviderIds } from './config';

/**
 * Sign in with Apple on the web (#466, spec section 4), against a stand-in
 * for Apple JS on `window.AppleID`. The script tag is answered by hand: a
 * load or an error, exactly as the browser would fire them.
 */

const IDS: ProviderIds = {
  googleWebClientId: null,
  googleIosClientId: null,
  appleServicesId: 'chat.ansari.web',
  appleSignIn: false,
};

type Init = Record<string, unknown>;
let inits: Init[];
let signIn: ReturnType<typeof vi.fn>;

function installAppleJs() {
  (window as unknown as { AppleID: unknown }).AppleID = {
    auth: { init: (config: Init) => inits.push(config), signIn },
  };
}

function appleScript(): HTMLScriptElement | null {
  return document.head.querySelector('script[src*="appleid.cdn-apple.com"]');
}

/** Answers the pending script tag: loaded (Apple JS defined) or failed. */
function answerScript(ok: boolean) {
  const script = appleScript();
  if (!script) throw new Error('no Apple script requested');
  if (ok) {
    installAppleJs();
    script.onload?.(new Event('load'));
  } else {
    script.onerror?.(new Event('error'));
  }
}

let mod: typeof import('./apple.web');

beforeEach(async () => {
  vi.resetModules();
  document.head.innerHTML = '';
  delete (window as unknown as { AppleID?: unknown }).AppleID;
  inits = [];
  signIn = vi.fn(async () => ({
    authorization: { id_token: 'apple.id.token', code: 'c' },
  }));
  mod = await import('./apple.web');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loading Apple JS', () => {
  it('importing the module requests nothing; opening the sheet (prepare) requests Apple JS once', () => {
    expect(appleScript()).toBeNull();
    mod.prepareAppleSignIn();
    mod.prepareAppleSignIn();
    expect(document.head.querySelectorAll('script')).toHaveLength(1);
    expect(appleScript()?.src).toBe(mod.APPLE_JS_URL);
    expect(new URL(mod.APPLE_JS_URL).origin).toBe('https://appleid.cdn-apple.com');
  });

  it('a tap before the script has loaded: unavailable at once, never a popup after a wait; the next tap works', async () => {
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
    expect(signIn).not.toHaveBeenCalled();
    answerScript(true);
    expect((await mod.startAppleSignIn(IDS)).kind).toBe('token');
  });

  it('a script that fails to load: unavailable, and the next attempt asks for it again', async () => {
    mod.prepareAppleSignIn();
    answerScript(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(appleScript()).toBeNull();
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
    expect(appleScript()).not.toBeNull();
    answerScript(true);
    expect((await mod.startAppleSignIn(IDS)).kind).toBe('token');
  });

  it('with the script loaded, the popup is asked for in the same turn as the tap', async () => {
    installAppleJs();
    const attempt = mod.startAppleSignIn(IDS);
    expect(signIn).toHaveBeenCalledTimes(1);
    await attempt;
  });

});

describe('an attempt', () => {
  beforeEach(() => installAppleJs());

  it('popup mode, the Services ID, this page + /auth/apple, a fresh nonce; the token comes back with that nonce', async () => {
    const first = await mod.startAppleSignIn(IDS);
    const second = await mod.startAppleSignIn(IDS);
    expect(inits).toHaveLength(2);
    const [init] = inits;
    expect(init).toEqual({
      clientId: 'chat.ansari.web',
      scope: 'name email',
      redirectURI: 'https://ansari.test/auth/apple',
      usePopup: true,
      nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(first).toEqual({ kind: 'token', token: 'apple.id.token', nonce: init?.nonce });
    expect(second.kind === 'token' && second.nonce).toBe(inits[1]?.nonce);
    expect(inits[1]?.nonce).not.toBe(init?.nonce);
  });

  it("Apple's first-authorization name is forwarded cleaned; the email is never read", async () => {
    signIn.mockResolvedValueOnce({
      authorization: { id_token: 't' },
      user: { name: { firstName: ' Amina ', lastName: ' ' }, email: 'relay@privaterelay.appleid.com' },
    });
    const result = await mod.startAppleSignIn(IDS);
    expect(result).toEqual({
      kind: 'token',
      token: 't',
      nonce: inits[0]?.nonce,
      user: { name: { firstName: 'Amina' } },
    });
  });

  it("the one cancel is Apple JS's popup_closed_by_user value", async () => {
    signIn.mockRejectedValueOnce({ error: 'popup_closed_by_user' });
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'canceled' });
  });

  it.each([
    ['a blocked popup', { error: 'popup_blocked_by_browser' }],
    ['an error whose text says cancel', new Error('user cancelled the request')],
    ['an error value that says cancel', { error: 'user_cancelled' }],
    ['a bare string', 'popup_closed_by_user'],
    ['nothing at all', undefined],
  ])('%s is unavailable, never canceled', async (_label, rejection) => {
    signIn.mockRejectedValueOnce(rejection);
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('an answer without an ID token is unavailable', async () => {
    signIn.mockResolvedValueOnce({ authorization: { code: 'c' } });
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
    signIn.mockResolvedValueOnce(undefined);
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('init throwing is unavailable', async () => {
    (window as unknown as { AppleID: { auth: { init: () => void } } }).AppleID.auth.init = () => {
      throw new Error('bad config');
    };
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('no Services ID, or no nonce generator: unavailable, and Apple is never asked', async () => {
    expect(await mod.startAppleSignIn({ ...IDS, appleServicesId: null })).toEqual({ kind: 'unavailable' });
    vi.stubGlobal('crypto', undefined);
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
    expect(signIn).not.toHaveBeenCalled();
  });
});

describe('the native placeholder (apple.ts)', () => {
  it('is unavailable until native sign-in lands', async () => {
    const native = await import('./apple');
    native.prepareAppleSignIn();
    expect(appleScript()).toBeNull();
    expect(await native.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
  });
});
