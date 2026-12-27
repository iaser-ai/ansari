import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import appJson from '@/app.json';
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
    ['no environment', { environment: undefined }],
    ["EAS's name for staging", { environment: 'preview' }],
    ['a development bundle', { dev: true }],
  ])('is off with %s', (_label, change) => {
    expect(resolveConfig({ ...good, ...change })).toBeNull();
  });

  it.each(['http://abc@127.0.0.1:9000/1', 'http://abc@localhost/1', 'https://abc@sentry.example:8443/base/7'])(
    'takes %s',
    (dsn) => expect(resolveConfig({ ...good, dsn })?.dsn).toBe(dsn),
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

  it('reads the DSN by the name of its own, and has no release', () => {
    vi.stubGlobal('__DEV__', false);
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN', LEGACY);
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN_NATIVE', ` ${DSN}\n`);
    vi.stubEnv('EXPO_PUBLIC_ENVIRONMENT', 'staging');
    expect(phoneConfig(() => 'preview')).toEqual({ dsn: DSN, environment: 'staging' });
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
    const channel = vi.fn(() => 'preview');
    expect(phoneConfig(channel)).toBeNull();
    // The update module is not loaded for nothing.
    expect(channel).not.toHaveBeenCalled();
  });

  describe('with a good configuration in a release bundle', () => {
    beforeEach(() => {
      vi.stubGlobal('__DEV__', false);
      vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN_NATIVE', DSN);
      vi.stubEnv('EXPO_PUBLIC_ENVIRONMENT', 'staging');
    });

    it('is off on the channel of development builds, which can run a published update', () => {
      expect(phoneConfig(() => 'development')).toBeNull();
    });

    it.each(['preview', 'production', '', null])('is on on the channel %j', (channel) => {
      expect(phoneConfig(() => channel)).toEqual({ dsn: DSN, environment: 'staging' });
    });

    it('is off with the switch in the code', () => {
      expect(phoneConfig(() => 'production', false)).toBeNull();
    });
  });
});
