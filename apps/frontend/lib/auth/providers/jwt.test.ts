import { afterEach, describe, expect, it, vi } from 'vitest';

import { nonceClaim } from './jwt';

const segment = (claims: unknown) => Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
const token = (claims: unknown) => `${segment({ alg: 'RS256' })}.${segment(claims)}.signature`;
const NONCE = 'ab'.repeat(32);

afterEach(() => vi.unstubAllGlobals());

describe('nonceClaim', () => {
  it('reads the nonce claim exactly', () => {
    expect(nonceClaim(token({ nonce: NONCE, sub: '1' }))).toBe(NONCE);
  });

  it('needs no atob: the native engine is not promised one', () => {
    vi.stubGlobal('atob', undefined);
    expect(nonceClaim(token({ nonce: NONCE }))).toBe(NONCE);
  });

  it('a payload with non-ASCII text elsewhere (a name) still gives the nonce', () => {
    expect(nonceClaim(token({ given_name: 'عائشة', family_name: 'Ünal', nonce: NONCE }))).toBe(NONCE);
  });

  it.each([1, 2, 3, 4, 5])('every padding length decodes (payload size %i mod 3)', (extra) => {
    expect(nonceClaim(token({ nonce: NONCE, pad: 'x'.repeat(extra) }))).toBe(NONCE);
  });

  it.each([
    ['no payload', 'header'],
    ['an empty payload', 'header..sig'],
    ['a payload that is not base64url', 'header.@@@@.sig'],
    ['a payload of impossible length', 'header.abcde.sig'],
    ['a payload that is not JSON', `header.${Buffer.from('not json').toString('base64url')}.sig`],
    ['no nonce claim', token({ sub: '1' })],
    ['a nonce that is not a string', token({ nonce: 42 })],
  ])('%s: null', (_label, value) => {
    expect(nonceClaim(value)).toBeNull();
  });
});
