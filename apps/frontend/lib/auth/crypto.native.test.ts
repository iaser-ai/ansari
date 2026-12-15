import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The sign-in nonce on iOS and Android (#466, spec sections 3 and 7):
 * `expo-crypto`'s native generator and digest, loaded lazily, never
 * `Math.random` and never the engine's Web Crypto; `unavailable` instead of a
 * throw. `expo-crypto` is stood in for at its module boundary.
 */

const expoCrypto = vi.hoisted(() => ({
  getRandomValues: vi.fn((bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 37 + 11) % 256;
    return bytes;
  }),
  digestStringAsync: vi.fn(async () => 'ABCDEF0123456789'.repeat(4)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { HEX: 'hex' },
}));
vi.mock('expo-crypto', () => expoCrypto);

let native: typeof import('./crypto.native');

beforeEach(async () => {
  vi.resetModules();
  vi.doMock('expo-crypto', () => expoCrypto);
  native = await import('./crypto.native');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('generateNonce (native)', () => {
  it("is 32 bytes from expo-crypto's generator, as 64 hex characters", async () => {
    const random = vi.spyOn(Math, 'random');
    const webCrypto = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const result = await native.generateNonce();
    expect(result.kind).toBe('nonce');
    if (result.kind !== 'nonce') return;
    expect(result.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(expoCrypto.getRandomValues).toHaveBeenCalledTimes(1);
    expect((expoCrypto.getRandomValues.mock.calls[0]?.[0] as Uint8Array).length).toBe(32);
    expect(random).not.toHaveBeenCalled();
    expect(webCrypto).not.toHaveBeenCalled();
  });

  it('expo-crypto that cannot be loaded (an older binary): unavailable, nothing thrown, no fallback', async () => {
    const random = vi.spyOn(Math, 'random');
    const webCrypto = vi.spyOn(globalThis.crypto, 'getRandomValues');
    vi.resetModules();
    vi.doMock('expo-crypto', () => {
      throw new Error('Cannot find native module ExpoCrypto');
    });
    native = await import('./crypto.native');
    expect(await native.generateNonce()).toEqual({ kind: 'unavailable' });
    expect(await native.sha256Hex('hello')).toEqual({ kind: 'unavailable' });
    expect(random).not.toHaveBeenCalled();
    expect(webCrypto).not.toHaveBeenCalled();
  });

  it('a generator that throws: unavailable', async () => {
    expoCrypto.getRandomValues.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    expect(await native.generateNonce()).toEqual({ kind: 'unavailable' });
  });
});

describe('sha256Hex (native)', () => {
  it("is expo-crypto's SHA-256 hex digest, lower-cased", async () => {
    expect(await native.sha256Hex('hello')).toEqual({ kind: 'digest', hex: 'abcdef0123456789'.repeat(4) });
    expect(expoCrypto.digestStringAsync).toHaveBeenCalledWith('SHA-256', 'hello', { encoding: 'hex' });
  });

  it('a digest that fails or is not 64 hex characters: unavailable', async () => {
    expoCrypto.digestStringAsync.mockRejectedValueOnce(new Error('boom'));
    expect(await native.sha256Hex('hello')).toEqual({ kind: 'unavailable' });
    expoCrypto.digestStringAsync.mockResolvedValueOnce('abc');
    expect(await native.sha256Hex('hello')).toEqual({ kind: 'unavailable' });
  });
});
