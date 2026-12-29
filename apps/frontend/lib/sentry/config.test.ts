import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import appJson from '@/app.json';
import easJson from '@/eas.json';
import { ENVIRONMENTS, phoneConfig, reportingConfig, resolveConfig, webRelease } from './config';

const DSN = 'https://0123456789abcdef0123456789abcdef@o1.ingest.us.sentry.io/42';
const good = { dsn: DSN, environment: 'staging', commit: undefined, dev: false };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('resolveConfig', () => {
  it('knows exactly three environments, the same as the backend', () => {
    expect(ENVIRONMENTS).toEqual(['development', 'staging', 'production']);
    for (const environment of ENVIRONMENTS) expect(resolveConfig({ ...good, environment })?.environment).toBe(environment);
  });

  it('gives the three labels', () => {
    expect(resolveConfig({ ...good, dsn: ` ${DSN}\n`, commit: '0123456789abcdef0123456789abcdef01234567' })).toEqual({
      dsn: DSN,
      environment: 'staging',
      release: `ansari-web@${appJson.expo.version}+0123456789ab`,
    });
  });

  it.each([
    ['no DSN', { dsn: undefined }],
    ['a blank DSN', { dsn: '  ' }],
    ['a DSN without a key', { dsn: 'https://o1.ingest.sentry.io/42' }],
    ['a DSN without a project', { dsn: 'https://abc@o1.ingest.sentry.io/' }],
    ['plain http to another machine', { dsn: 'http://abc@sentry.example/42' }],
    ['a DSN with a query', { dsn: `${DSN}?x=1` }],
    ['a port that is too high', { dsn: 'https://abc@sentry.example:99999/42' }],
    ['the first port that is too high', { dsn: 'https://abc@sentry.example:65536/42' }],
    ['port 0', { dsn: 'https://abc@sentry.example:0/42' }],
    ['a port with no digits', { dsn: 'https://abc@sentry.example:/42' }],
    ['a port that is too high on this machine', { dsn: 'http://abc@localhost:99999/42' }],
    ['a host with an empty part', { dsn: 'https://abc@sentry..example/42' }],
    ['a host that begins with a dot', { dsn: 'https://abc@.example/42' }],
    ['a host that ends in a hyphen', { dsn: 'https://abc@sentry-.example/42' }],
    ['a host with a part of 64 characters', { dsn: `https://abc@${'a'.repeat(64)}.example/42` }],
    ['a number that is no address', { dsn: 'https://abc@999.1.1.1/42' }],
    ['no environment', { environment: undefined }],
    ["EAS's name for staging", { environment: 'preview' }],
    ['a development bundle', { dev: true }],
  ])('is off with %s', (_label, change) => {
    expect(resolveConfig({ ...good, ...change })).toBeNull();
  });

  it.each(['http://abc@127.0.0.1:9000/1', 'http://abc@localhost/1', 'http://abc@localhost:65535/1', 'https://abc@10.0.0.7:1/7', 'https://abc@sentry.example:8443/base/7'])(
    'takes %s',
    (dsn) => {
      expect(resolveConfig({ ...good, dsn })?.dsn).toBe(dsn);
      expect(() => new URL(dsn)).not.toThrow();
    },
  );
});

describe('webRelease', () => {
  it.each([undefined, '', '  ', 'main', '012345', '${{UNEXPANDED_REFERENCE}}', 'g'.repeat(40)])(
    'leaves out a commit that is not one: %j',
    (commit) => expect(webRelease('4.0.0', commit)).toBe('ansari-web@4.0.0'),
  );
});

describe('reportingConfig', () => {
  it('reads the three variables of the bundle', () => {
    vi.stubGlobal('__DEV__', false);
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN', DSN);
    vi.stubEnv('EXPO_PUBLIC_ENVIRONMENT', 'production');
    vi.stubEnv('EXPO_PUBLIC_RELEASE', 'abcdef0');
    expect(reportingConfig()).toEqual({
      dsn: DSN,
      environment: 'production',
      release: `ansari-web@${appJson.expo.version}+abcdef0`,
    });
    vi.stubGlobal('__DEV__', true);
    expect(reportingConfig()).toBeNull();
  });
});

describe('phoneConfig', () => {
  const LEGACY = 'https://abc@o1.ingest.us.sentry.io/7';
  interface Profile { channel?: string; developmentClient?: boolean; extends?: string }
  const PROFILES: Record<string, Profile> = easJson.build;
  /** With what it takes from the profile it extends. */
  const profile = (name: string): Profile => {
    const own = PROFILES[name];
    return own.extends ? { ...profile(own.extends), ...own } : own;
  };
  /** What `expo-updates` says of a build. */
  const build = (channel: string | null, isEnabled = true) => () => ({ channel, isEnabled });

  it('reads the DSN by the name of its own, and has no release', () => {
    vi.stubGlobal('__DEV__', false);
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN', LEGACY);
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN_NATIVE', ` ${DSN}\n`);
    vi.stubEnv('EXPO_PUBLIC_ENVIRONMENT', 'staging');
    expect(phoneConfig(build('preview'))).toEqual({ dsn: DSN, environment: 'staging' });
    expect(reportingConfig()?.dsn).toBe(LEGACY);
  });

  it.each([
    ["with the legacy app's DSN alone", { EXPO_PUBLIC_SENTRY_DSN_NATIVE: '' }, false],
    ['with a malformed DSN', { EXPO_PUBLIC_SENTRY_DSN_NATIVE: 'https://sentry.example/42' }, false],
    ['with an unknown environment', { EXPO_PUBLIC_ENVIRONMENT: 'preview' }, false],
    ['in a development bundle', {}, true],
  ])('is off %s', (_label, change, dev) => {
    vi.stubGlobal('__DEV__', dev);
    const env = { EXPO_PUBLIC_SENTRY_DSN: LEGACY, EXPO_PUBLIC_SENTRY_DSN_NATIVE: DSN, EXPO_PUBLIC_ENVIRONMENT: 'staging', ...change };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const updates = vi.fn(build('preview'));
    expect(phoneConfig(updates)).toBeNull();
    // The update module is not loaded for nothing.
    expect(updates).not.toHaveBeenCalled();
  });

  describe('with a good configuration in a release bundle', () => {
    beforeEach(() => {
      vi.stubGlobal('__DEV__', false);
      vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN_NATIVE', DSN);
      vi.stubEnv('EXPO_PUBLIC_ENVIRONMENT', 'staging');
    });

    it.each([
      ['on the channel of development builds', 'development'],
      ['without a channel: so it is in a development build that runs a published update', ''],
      ['without a channel, as documented', null],
    ])('is off %s', (_label, channel) => {
      expect(phoneConfig(build(channel))).toBeNull();
    });

    // A profile without a channel would make builds that report nothing.
    it.each(Object.keys(PROFILES))('is as it should be in a build of the EAS profile %s', (name) => {
      const { channel, developmentClient } = profile(name);
      expect(channel).toBeTruthy();
      expect(phoneConfig(build(channel ?? ''))).toEqual(developmentClient ? null : { dsn: DSN, environment: 'staging' });
    });

    it('those profiles are the ones for testers and the stores, and one for development', () => {
      const reporting = Object.keys(PROFILES).filter((name) => phoneConfig(build(profile(name).channel ?? '')));
      expect(reporting).toEqual(['preview', 'preview-simulator', 'production-internal', 'production']);
    });

    it('is on where the update module could not start, which then has no channel', () => {
      expect(phoneConfig(build('', false))).toEqual({ dsn: DSN, environment: 'staging' });
      expect(phoneConfig(build('development', false))).toBeNull();
    });

    it('is off with the switch in the code', () => {
      expect(phoneConfig(build('production'), false)).toBeNull();
    });
  });
});
