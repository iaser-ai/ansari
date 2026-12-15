import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProviderIds } from './providers/config';

/** A fresh Apple code on iPhone for deletion (#466, S10), with Apple's module stood in for. */

const apple = vi.hoisted(() => ({
  isAvailableAsync: vi.fn(async () => true),
  signInAsync: vi.fn(),
}));
const IDS: ProviderIds = { googleWebClientId: null, googleIosClientId: null, appleServicesId: null, appleSignIn: true };
let mod: typeof import('./apple-code.ios');

async function load(missing = false) {
  vi.resetModules();
  vi.doMock('expo-apple-authentication', () => {
    if (missing) throw new Error("Cannot find native module 'ExpoAppleAuthentication'");
    return apple;
  });
  mod = await import('./apple-code.ios');
}

beforeEach(async () => {
  vi.clearAllMocks();
  apple.isAvailableAsync.mockResolvedValue(true);
  apple.signInAsync.mockResolvedValue({ authorizationCode: 'fresh-code', identityToken: 't' });
  await load();
});

describe('requestAppleCode (iOS)', () => {
  it("Apple's sheet with no scopes; the authorization code back", async () => {
    expect(mod.APPLE_REVOKE_CLIENT).toBe('ios');
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'code', code: 'fresh-code' });
    expect(apple.signInAsync).toHaveBeenCalledWith({ requestedScopes: [] });
  });

  it.each(['ERR_REQUEST_CANCELED', 1001, '1001'])("Apple's cancel code %j is canceled", async (code) => {
    apple.signInAsync.mockRejectedValueOnce(Object.assign(new Error('x'), { code }));
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'canceled' });
  });

  it.each([
    ['an error whose text says cancel', new Error('The user canceled')],
    ['another code', Object.assign(new Error('x'), { code: 'ERR_REQUEST_FAILED' })],
  ])('%s is unavailable', async (_label, error) => {
    apple.signInAsync.mockRejectedValueOnce(error);
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('no code in the answer, Apple not available, or the module missing: unavailable', async () => {
    apple.signInAsync.mockResolvedValueOnce({ authorizationCode: null });
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
    apple.isAvailableAsync.mockResolvedValueOnce(false);
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
    await load(true);
    expect(await mod.requestAppleCode(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('a build without Sign in with Apple: not offered, and Apple is never asked', async () => {
    expect(mod.appleCodeOffered({ ...IDS, appleSignIn: false })).toBe(false);
    expect(await mod.requestAppleCode({ ...IDS, appleSignIn: false })).toEqual({ kind: 'not-offered' });
    expect(apple.signInAsync).not.toHaveBeenCalled();
  });
});

describe('Android and every other platform (apple-code.ts)', () => {
  it('no Apple sheet: not offered', async () => {
    const other = await import('./apple-code');
    expect(other.APPLE_REVOKE_CLIENT).toBeNull();
    other.prepareAppleCode();
    expect(other.appleCodeOffered(IDS)).toBe(false);
    expect(await other.requestAppleCode(IDS)).toEqual({ kind: 'not-offered' });
  });
});
