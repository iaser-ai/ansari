// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { appleCodeOffered, requestAppleCode } from './apple-code.web';

describe('requestAppleCode on a plain-http page', () => {
  it('Apple JS cannot run there: not offered, and the account is deleted as today', async () => {
    expect(window.location.protocol).toBe('http:');
    const ids = { googleWebClientId: null, googleIosClientId: null, appleServicesId: 'chat.ansari.web', appleSignIn: false };
    expect(appleCodeOffered(ids)).toBe(false);
    expect(await requestAppleCode(ids)).toEqual({ kind: 'not-offered' });
  });
});
