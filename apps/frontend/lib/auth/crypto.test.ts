import { afterEach, describe, expect, it, vi } from 'vitest';

import { generateNonce, sha256Hex } from './crypto';
import * as native from './crypto.native';

/**
 * The sign-in nonce helper (#466; carried over from PR #406 with the spec's
 * section 7 changes): no length argument, Web Crypto on the web, never
 * `Math.random`, and `unavailable` instead of a throw.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('generateNonce (web)', () => {
  it('is 32 random bytes as 64 lower-case hex characters, new every time', () => {
    const first = generateNonce();
    const second = generateNonce();
    expect(first.kind).toBe('nonce');
    expect(second.kind).toBe('nonce');
    if (first.kind !== 'nonce' || second.kind !== 'nonce') return;
    expect(first.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(second.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(first.nonce).not.toBe(second.nonce);
  });

  it('draws from crypto.getRandomValues and never from Math.random', () => {
    const random = vi.spyOn(Math, 'random');
    const draw = vi.spyOn(globalThis.crypto, 'getRandomValues');
    generateNonce();
    expect(draw).toHaveBeenCalledTimes(1);
    expect((draw.mock.calls[0]?.[0] as Uint8Array).length).toBe(32);
    expect(random).not.toHaveBeenCalled();
  });

  it('with no generator: unavailable, and Math.random is not the fallback', () => {
    const random = vi.spyOn(Math, 'random');
    vi.stubGlobal('crypto', undefined);
    expect(generateNonce()).toEqual({ kind: 'unavailable' });
    vi.stubGlobal('crypto', {});
    expect(generateNonce()).toEqual({ kind: 'unavailable' });
    expect(random).not.toHaveBeenCalled();
  });

  it('a generator that throws: unavailable, never the raw error', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: () => {
        throw new Error('boom');
      },
    });
    expect(generateNonce()).toEqual({ kind: 'unavailable' });
  });
});

describe('sha256Hex (web)', () => {
  it('equals the published SHA-256 of known inputs, lower-case hex', async () => {
    expect(await sha256Hex('hello')).toEqual({
      kind: 'digest',
      hex: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    });
    // FIPS 180-2's "abc" vector.
    expect(await sha256Hex('abc')).toEqual({
      kind: 'digest',
      hex: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    });
  });

  it('with no digest, or one that rejects: unavailable', async () => {
    vi.stubGlobal('crypto', {});
    expect(await sha256Hex('hello')).toEqual({ kind: 'unavailable' });
    vi.stubGlobal('crypto', { subtle: { digest: () => Promise.reject(new Error('boom')) } });
    expect(await sha256Hex('hello')).toEqual({ kind: 'unavailable' });
  });
});

describe('iOS and Android until native sign-in (crypto.native.ts)', () => {
  it('has no generator and no digest: both unavailable, even with Web Crypto present', async () => {
    const random = vi.spyOn(Math, 'random');
    expect(typeof globalThis.crypto.getRandomValues).toBe('function');
    expect(native.generateNonce()).toEqual({ kind: 'unavailable' });
    expect(await native.sha256Hex('hello')).toEqual({ kind: 'unavailable' });
    expect(random).not.toHaveBeenCalled();
  });
});
