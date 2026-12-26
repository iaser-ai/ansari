import { expect, it } from 'vitest';

/** `tests/setup/digest.ts` stands in for SHA-256 in every test: FIPS 180-2's "abc". */
it('the digest every test gets is SHA-256', async () => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('abc'));
  expect(Buffer.from(digest).toString('hex')).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});
