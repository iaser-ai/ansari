import { describe, expect, it } from 'vitest';

import { jwtSub } from '@/lib/auth/jwt-sub';

const segment = (claims: unknown) => Buffer.from(JSON.stringify(claims)).toString('base64url');
const token = (claims: unknown) => `${segment({ alg: 'EdDSA' })}.${segment(claims)}.signature`;

describe('jwtSub', () => {
  it('reads the account of an apps/auth token', () => {
    const sub = '0b0e7a52-9a3e-4f55-8a53-0d6f7a1f3c11';
    expect(jwtSub(token({ sub, sid: 's1', exp: 1 }))).toBe(sub);
  });

  it.each([
    ['not a JWT', 'jwt-for-someone'],
    ['a payload that is not JSON', 'a.b.c'],
    ['no sub', token({ sid: 's1' })],
    ['an empty sub', token({ sub: '' })],
    ['a sub that is not a string', token({ sub: 7 })],
  ])('%s: null', (_label, value) => {
    expect(jwtSub(value)).toBeNull();
  });
});
