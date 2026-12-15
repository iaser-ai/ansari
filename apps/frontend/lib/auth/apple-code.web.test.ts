// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://ansari.test/delete-account"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProviderIds } from './providers/config';

/** A fresh Apple code on the web for deletion (#466, S10), against a stand-in Apple JS. */

const IDS: ProviderIds = { googleWebClientId: null, googleIosClientId: null, appleServicesId: 'chat.ansari.web', appleSignIn: false };
let inits: Record<string, unknown>[];
let signIn: ReturnType<typeof vi.fn>;
let mod: typeof import('./apple-code.web');

beforeEach(async () => {
  vi.resetModules();
  inits = [];
  signIn = vi.fn(async () => ({ authorization: { code: 'fresh-code', id_token: 't' } }));
  (window as unknown as { AppleID: unknown }).AppleID = { auth: { init: (c: Record<string, unknown>) => inits.push(c), signIn } };
  mod = await import('./apple-code.web');
});

afterEach(() => {
  delete (window as unknown as { AppleID?: unknown }).AppleID;
});

describe('requestAppleCode (web)', () => {
  it('the popup with the Services ID and this page + /auth/apple; no scope and no nonce; the code back', async () => {
    expect(mod.APPLE_REVOKE_CLIENT).toBe('web');
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'code', code: 'fresh-code' });
    expect(inits).toEqual([{ clientId: 'chat.ansari.web', redirectURI: 'https://ansari.test/auth/apple', usePopup: true }]);
  });

  it("a cancel is Apple JS's popup_closed_by_user only", async () => {
    signIn.mockRejectedValueOnce({ error: 'popup_closed_by_user' });
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'canceled' });
    signIn.mockRejectedValueOnce(new Error('the user cancelled'));
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
    signIn.mockRejectedValueOnce({ error: 'popup_blocked_by_browser' });
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('an answer without a code is unavailable', async () => {
    signIn.mockResolvedValueOnce({ authorization: { id_token: 't' } });
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('no Services ID: not offered, and Apple is never asked', async () => {
    expect(mod.appleCodeOffered({ ...IDS, appleServicesId: null })).toBe(false);
    expect(await mod.requestAppleCode({ ...IDS, appleServicesId: null })).toEqual({ kind: 'not-offered' });
    expect(signIn).not.toHaveBeenCalled();
  });
});

describe('Apple JS loading (web)', () => {
  const appleScript = () => document.head.querySelector('script[src*="appleid.cdn-apple.com"]') as HTMLScriptElement | null;

  beforeEach(() => {
    delete (window as unknown as { AppleID?: unknown }).AppleID;
    document.head.innerHTML = '';
  });

  it('prepareAppleCode requests Apple JS before any tap', () => {
    expect(appleScript()).toBeNull();
    mod.prepareAppleCode();
    expect(appleScript()).not.toBeNull();
  });

  it('not loaded at the tap: unavailable at once (the popup is never opened after a wait), and the script is requested', async () => {
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
    expect(signIn).not.toHaveBeenCalled();
    const script = appleScript();
    expect(script).not.toBeNull();
    // Once it has loaded, the next tap opens the popup.
    (window as unknown as { AppleID: unknown }).AppleID = { auth: { init: (c: Record<string, unknown>) => inits.push(c), signIn } };
    script?.onload?.(new Event('load'));
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'code', code: 'fresh-code' });
  });

  it('the tap never awaits anything before signIn: init and signIn run in the same turn', async () => {
    (window as unknown as { AppleID: unknown }).AppleID = { auth: { init: (c: Record<string, unknown>) => inits.push(c), signIn } };
    const attempt = mod.requestAppleCode(IDS);
    // Synchronously, before any microtask: the popup was already asked for.
    expect(signIn).toHaveBeenCalledTimes(1);
    await attempt;
  });

  it('a script that fails to load: unavailable, and Apple is never asked', async () => {
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
    appleScript()?.onerror?.(new Event('error'));
    expect(signIn).not.toHaveBeenCalled();
  });

});
