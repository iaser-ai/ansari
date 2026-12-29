import { afterEach, describe, expect, it, vi } from 'vitest';

import appJson from '@/app.json';
import { ENVIRONMENTS, reportingConfig, resolveConfig, webRelease } from './config';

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
