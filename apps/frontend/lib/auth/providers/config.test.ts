import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildProviderEnv, offeredProviders, providerIds, trimmedId } from './config';

/** The sheet's button table (spec section 5), every platform and configuration. */

const ALL = {
  googleWebClientId: 'web.apps.googleusercontent.com',
  googleIosClientId: 'ios.apps.googleusercontent.com',
  appleServicesId: 'chat.ansari.web',
  appleSignIn: 'true',
};

const offered = (env: Parameters<typeof providerIds>[0], os: string, protocol?: string) =>
  offeredProviders(providerIds(env), { os, protocol });

afterEach(() => vi.unstubAllEnvs());

describe('trimmedId', () => {
  it('trims; blank or unset is null', () => {
    expect(trimmedId('  id  ')).toBe('id');
    expect(trimmedId('   ')).toBeNull();
    expect(trimmedId('')).toBeNull();
    expect(trimmedId(undefined)).toBeNull();
  });
});

describe('providerIds', () => {
  it('reads the four EXPO_PUBLIC_* variables, trimmed', () => {
    vi.stubEnv('EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID', ' web ');
    vi.stubEnv('EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID', '\tios\n');
    vi.stubEnv('EXPO_PUBLIC_APPLE_SERVICES_ID', ' svc ');
    vi.stubEnv('EXPO_PUBLIC_APPLE_SIGN_IN', ' true ');
    expect(providerIds(buildProviderEnv())).toEqual({
      googleWebClientId: 'web',
      googleIosClientId: 'ios',
      appleServicesId: 'svc',
      appleSignIn: true,
    });
  });

  it('APPLE_SIGN_IN is on only for exactly `true`', () => {
    for (const value of ['1', 'TRUE', 'yes', '', 'false']) {
      expect(providerIds({ appleSignIn: value }).appleSignIn).toBe(false);
    }
  });
});

describe('the web', () => {
  it('Apple needs the Services ID AND an https page', () => {
    expect(offered(ALL, 'web', 'https:').apple).toBe(true);
    expect(offered(ALL, 'web', 'http:').apple).toBe(false);
    expect(offered({ ...ALL, appleServicesId: '  ' }, 'web', 'https:').apple).toBe(false);
  });

  it('Google needs the web client id only', () => {
    expect(offered({ googleWebClientId: 'w' }, 'web', 'http:')).toEqual({ apple: false, google: true });
    expect(offered({ ...ALL, googleWebClientId: ' ' }, 'web', 'https:').google).toBe(false);
  });

  it('nothing configured: no button', () => {
    expect(offered({}, 'web', 'https:')).toEqual({ apple: false, google: false });
  });
});

describe('iOS', () => {
  it('Apple is APPLE_SIGN_IN = true; Google needs both ids AND Apple (Guideline 4.8)', () => {
    expect(offered(ALL, 'ios')).toEqual({ apple: true, google: true });
    expect(offered({ ...ALL, appleSignIn: undefined }, 'ios')).toEqual({ apple: false, google: false });
    expect(offered({ ...ALL, googleIosClientId: '  ' }, 'ios')).toEqual({ apple: true, google: false });
    expect(offered({ ...ALL, googleWebClientId: undefined }, 'ios')).toEqual({ apple: true, google: false });
    expect(offered({ appleSignIn: 'true' }, 'ios')).toEqual({ apple: true, google: false });
  });
});

describe('Android', () => {
  it('never Apple; Google with the web client id', () => {
    expect(offered(ALL, 'android')).toEqual({ apple: false, google: true });
    expect(offered({ ...ALL, googleWebClientId: '' }, 'android')).toEqual({ apple: false, google: false });
  });
});

describe('any other platform', () => {
  it('offers nothing', () => {
    expect(offered(ALL, 'windows')).toEqual({ apple: false, google: false });
  });
});
