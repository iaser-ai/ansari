// social/config.ts and the env contract it reads (#466, spec section 2).
import { afterEach, describe, expect, it } from 'vitest';

import { envSchema, getEnv, resetEnvCache } from '../../src/env';
import { resolveSocialConfig } from '../../src/social/config';
import { setAuthEnv } from '../helpers/auth-db';
import { BASE } from '../helpers/http';
import { clearSocialEnv } from './helpers';

const none = {
  GOOGLE_CLIENT_ID: undefined,
  GOOGLE_IOS_CLIENT_ID: [],
  GOOGLE_ANDROID_CLIENT_ID: [],
  APPLE_CLIENT_ID: undefined,
  APPLE_APP_BUNDLE_IDENTIFIER: [],
};

afterEach(() => {
  clearSocialEnv();
  resetEnvCache();
});

describe('the env contract', () => {
  function parsed(vars: Record<string, string>) {
    setAuthEnv(BASE);
    clearSocialEnv();
    Object.assign(process.env, vars);
    resetEnvCache();
    return getEnv();
  }

  it('declares the five variables, all optional', () => {
    const keys = Object.keys(envSchema.shape);
    for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_IOS_CLIENT_ID', 'GOOGLE_ANDROID_CLIENT_ID', 'APPLE_CLIENT_ID', 'APPLE_APP_BUNDLE_IDENTIFIER']) {
      expect(keys).toContain(name);
    }
    const env = parsed({});
    expect({
      GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
      GOOGLE_IOS_CLIENT_ID: env.GOOGLE_IOS_CLIENT_ID,
      GOOGLE_ANDROID_CLIENT_ID: env.GOOGLE_ANDROID_CLIENT_ID,
      APPLE_CLIENT_ID: env.APPLE_CLIENT_ID,
      APPLE_APP_BUNDLE_IDENTIFIER: env.APPLE_APP_BUNDLE_IDENTIFIER,
    }).toEqual(none);
  });

  it('trims single values, and a blank one is unset', () => {
    const env = parsed({ GOOGLE_CLIENT_ID: '  web.apps  ', APPLE_CLIENT_ID: '   ' });
    expect([env.GOOGLE_CLIENT_ID, env.APPLE_CLIENT_ID]).toEqual(['web.apps', undefined]);
  });

  it('trims lists, drops blanks and duplicates, and keeps their order', () => {
    expect(
      parsed({
        GOOGLE_IOS_CLIENT_ID: ' b , a,, b ,',
        GOOGLE_ANDROID_CLIENT_ID: ' , ',
        APPLE_APP_BUNDLE_IDENTIFIER: 'chat.ansari.app, chat.ansari.app ,chat.ansari.dev',
      })
    ).toMatchObject({
      GOOGLE_IOS_CLIENT_ID: ['b', 'a'],
      GOOGLE_ANDROID_CLIENT_ID: [],
      APPLE_APP_BUNDLE_IDENTIFIER: ['chat.ansari.app', 'chat.ansari.dev'],
    });
  });
});

describe('resolveSocialConfig', () => {
  it('with nothing set, offers no provider and warns about nothing', () => {
    expect(resolveSocialConfig(none)).toEqual({ google: null, apple: null, warnings: [] });
  });

  it('Google: web first, then iOS, then Android, with no duplicates, and each id has its role', () => {
    const { google } = resolveSocialConfig({
      ...none,
      GOOGLE_CLIENT_ID: 'web',
      GOOGLE_IOS_CLIENT_ID: ['ios1', 'ios2'],
      GOOGLE_ANDROID_CLIENT_ID: ['and1', 'web', 'ios1', 'and2'],
    });
    expect(google?.webClientId).toBe('web');
    expect(google?.audiences).toEqual(['web', 'ios1', 'ios2', 'and1', 'and2']);
    expect([...(google?.roles ?? [])]).toEqual([
      ['web', 'web'],
      ['ios1', 'ios'],
      ['ios2', 'ios'],
      ['and1', 'android'],
      ['and2', 'android'],
    ]);
  });

  it('Google with only the web id is offered, for the web alone', () => {
    expect(resolveSocialConfig({ ...none, GOOGLE_CLIENT_ID: 'web' }).google?.audiences).toEqual(['web']);
  });

  it('a native Google id without the web id is half configured: off, one warning naming only the variable', () => {
    for (const env of [
      { ...none, GOOGLE_IOS_CLIENT_ID: ['ios-secret-looking-id'] },
      { ...none, GOOGLE_ANDROID_CLIENT_ID: ['and-id'] },
      { ...none, GOOGLE_IOS_CLIENT_ID: ['ios-id'], GOOGLE_ANDROID_CLIENT_ID: ['and-id'] },
    ]) {
      const config = resolveSocialConfig(env);
      expect(config.google).toBeNull();
      expect(config.warnings).toEqual(['Google sign-in is off: GOOGLE_CLIENT_ID is not set.']);
      expect(config.warnings.join()).not.toMatch(/ios-|and-/);
    }
  });

  it('Apple: bundle ids, then the Services ID, with no duplicates', () => {
    expect(
      resolveSocialConfig({ ...none, APPLE_CLIENT_ID: 'svc', APPLE_APP_BUNDLE_IDENTIFIER: ['b1', 'svc', 'b2'] }).apple
    ).toEqual({ audiences: ['b1', 'svc', 'b2'] });
    expect(resolveSocialConfig({ ...none, APPLE_CLIENT_ID: 'svc' }).apple).toEqual({ audiences: ['svc'] });
    expect(resolveSocialConfig({ ...none, APPLE_APP_BUNDLE_IDENTIFIER: ['b1'] }).apple).toEqual({ audiences: ['b1'] });
  });

  it('the two providers are independent', () => {
    const config = resolveSocialConfig({ ...none, APPLE_CLIENT_ID: 'svc', GOOGLE_IOS_CLIENT_ID: ['ios'] });
    expect(config.google).toBeNull();
    expect(config.apple).toEqual({ audiences: ['svc'] });
    expect(config.warnings).toHaveLength(1);
  });
});
