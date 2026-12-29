import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Sign in with Apple on iPhone (#466; carried over from PR #406 with the
 * spec's section 7 changes): the three results, Apple's cancel code only,
 * the hashed nonce to Apple and the raw one back, the cleaned name, and a
 * lazy load that fails soft. `expo-apple-authentication` and `expo-crypto`
 * are stood in for at their module boundaries.
 */

const apple = vi.hoisted(() => ({
  isAvailableAsync: vi.fn(async () => true),
  signInAsync: vi.fn(),
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
}));
const expoCrypto = vi.hoisted(() => ({
  getRandomValues: (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 13 + 7) % 256;
    return bytes;
  },
  // A real SHA-256, so the test can check what Apple was given.
  digestStringAsync: async (_algorithm: string, value: string) => {
    const { createHash: hash } = await import('node:crypto');
    return hash('sha256').update(value).digest('hex');
  },
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { HEX: 'hex' },
}));

const IDS = { googleWebClientId: null, googleIosClientId: null, appleServicesId: null, appleSignIn: true };

let mod: typeof import('./apple.ios');

async function load(options: { apple?: 'missing'; crypto?: 'missing' } = {}) {
  vi.resetModules();
  vi.doMock('expo-apple-authentication', () => {
    if (options.apple === 'missing') throw new Error('Cannot find native module ExpoAppleAuthentication');
    return apple;
  });
  vi.doMock('expo-crypto', () => {
    if (options.crypto === 'missing') throw new Error('Cannot find native module ExpoCrypto');
    return expoCrypto;
  });
  mod = await import('./apple.ios');
}

beforeEach(async () => {
  apple.signInAsync.mockResolvedValue({
    identityToken: 'apple.id.token',
    fullName: { givenName: null, familyName: null },
  });
  await load();
});

afterEach(() => {
  vi.clearAllMocks();
  apple.isAvailableAsync.mockResolvedValue(true);
});

describe('a token', () => {
  it('asks for name and email with the SHA-256 of a fresh nonce, and returns the raw nonce', async () => {
    const result = await mod.startAppleSignIn(IDS);
    expect(result.kind).toBe('token');
    if (result.kind !== 'token') return;
    expect(result.token).toBe('apple.id.token');
    expect(result.nonce).toMatch(/^[0-9a-f]{64}$/);
    const request = apple.signInAsync.mock.calls[0]?.[0];
    expect(request).toEqual({
      requestedScopes: [apple.AppleAuthenticationScope.FULL_NAME, apple.AppleAuthenticationScope.EMAIL],
      nonce: createHash('sha256').update(result.nonce).digest('hex'),
    });
    expect(result).not.toHaveProperty('user');
  });

  it('the name only when Apple returns one, each part trimmed; blank or over 100 characters dropped', async () => {
    apple.signInAsync.mockResolvedValueOnce({
      identityToken: 't',
      fullName: { givenName: '  Amina ', familyName: ' ', middleName: 'X' },
    });
    expect(await mod.startAppleSignIn(IDS)).toMatchObject({ user: { name: { firstName: 'Amina' } } });
    apple.signInAsync.mockResolvedValueOnce({
      identityToken: 't',
      fullName: { givenName: 'a'.repeat(101), familyName: 'Yusuf' },
    });
    const result = await mod.startAppleSignIn(IDS);
    expect(result.kind === 'token' && result.user).toEqual({ name: { lastName: 'Yusuf' } });
  });
});

describe('a cancel is Apple’s own code only', () => {
  it.each(['ERR_REQUEST_CANCELED', 1001, '1001'])('code %j is canceled', async (code) => {
    apple.signInAsync.mockRejectedValueOnce(Object.assign(new Error('x'), { code }));
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'canceled' });
  });

  it.each([
    ['an error whose text says cancel', Object.assign(new Error('The user canceled the request'), { code: 'ERR_REQUEST_FAILED' })],
    ['a cancel message with no code', new Error('canceled')],
    ['a near-miss code', Object.assign(new Error('x'), { code: 'ERR_REQUEST_CANCELLED' })],
    ['a bare string', 'ERR_REQUEST_CANCELED'],
  ])('%s is unavailable', async (_label, error) => {
    apple.signInAsync.mockRejectedValueOnce(error);
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
  });
});

describe('every other failure before a token is unavailable, and nothing is thrown', () => {
  it('the module cannot be loaded (an older binary)', async () => {
    await load({ apple: 'missing' });
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('Apple sign-in is not available on this device', async () => {
    apple.isAvailableAsync.mockResolvedValueOnce(false);
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
    expect(apple.signInAsync).not.toHaveBeenCalled();
  });

  it('the availability check itself throws', async () => {
    apple.isAvailableAsync.mockRejectedValueOnce(new Error('boom'));
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
  });

  it('no nonce (expo-crypto missing): Apple is never asked', async () => {
    await load({ crypto: 'missing' });
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
    expect(apple.signInAsync).not.toHaveBeenCalled();
  });

  it('no identity token in the answer', async () => {
    apple.signInAsync.mockResolvedValueOnce({ identityToken: null });
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
    apple.signInAsync.mockResolvedValueOnce(undefined);
    expect(await mod.startAppleSignIn(IDS)).toEqual({ kind: 'unavailable' });
  });
});
