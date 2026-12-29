import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { resolveConfig } from '@/lib/sentry/config';
import { checkWebEnv } from './check-web-env.mjs';

const STAGING = {
  EXPO_PUBLIC_API_URL: 'https://api-staging.askansari.ai',
  EXPO_PUBLIC_AUTH_URL: 'https://auth-staging.askansari.ai',
};
const PRODUCTION = {
  EXPO_PUBLIC_API_URL: 'https://api.askansari.ai',
  EXPO_PUBLIC_AUTH_URL: 'https://auth.askansari.ai',
};

describe('checkWebEnv', () => {
  it('passes both staging values', () => {
    expect(checkWebEnv(STAGING)).toEqual([]);
  });

  it('passes both production values, with or without a trailing slash', () => {
    expect(checkWebEnv(PRODUCTION)).toEqual([]);
    expect(
      checkWebEnv({
        EXPO_PUBLIC_API_URL: 'https://api.askansari.ai/',
        EXPO_PUBLIC_AUTH_URL: 'https://auth.askansari.ai/',
      }),
    ).toEqual([]);
  });

  it('passes a local pair (neither is production)', () => {
    expect(
      checkWebEnv({
        EXPO_PUBLIC_API_URL: 'http://localhost:8000',
        EXPO_PUBLIC_AUTH_URL: 'http://localhost:3001',
      }),
    ).toEqual([]);
  });

  it.each(['EXPO_PUBLIC_API_URL', 'EXPO_PUBLIC_AUTH_URL'])(
    'fails when %s is unset, naming it',
    (name) => {
      for (const base of [STAGING, PRODUCTION]) {
        const env = { ...base };
        delete env[name];
        const errors = checkWebEnv(env);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatch(new RegExp(`^${name} is unset or empty`));
      }
    },
  );

  it.each(['', '   '])('fails when a value is empty (%j)', (empty) => {
    const errors = checkWebEnv({ ...STAGING, EXPO_PUBLIC_AUTH_URL: empty });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^EXPO_PUBLIC_AUTH_URL is unset or empty/);
  });

  it('names both variables when both are unset', () => {
    const errors = checkWebEnv({});
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/^EXPO_PUBLIC_API_URL/);
    expect(errors[1]).toMatch(/^EXPO_PUBLIC_AUTH_URL/);
  });

  it('fails a value that is not a URL', () => {
    const errors = checkWebEnv({ ...PRODUCTION, EXPO_PUBLIC_API_URL: 'api.askansari.ai' });
    expect(errors).toEqual([
      'EXPO_PUBLIC_API_URL is not an http(s) URL with a host: "api.askansari.ai"',
    ]);
  });

  // `new URL('api.askansari.ai:443')` parses: scheme `api.askansari.ai:`, empty host.
  it('fails a scheme-less host:port that would read as a non-production URL', () => {
    const errors = checkWebEnv({
      EXPO_PUBLIC_API_URL: 'api.askansari.ai:443',
      EXPO_PUBLIC_AUTH_URL: STAGING.EXPO_PUBLIC_AUTH_URL,
    });
    expect(errors).toEqual([
      'EXPO_PUBLIC_API_URL is not an http(s) URL with a host: "api.askansari.ai:443"',
    ]);
  });

  it('fails a pair of scheme-less host:port values, naming both', () => {
    const errors = checkWebEnv({
      EXPO_PUBLIC_API_URL: 'api.askansari.ai:443',
      EXPO_PUBLIC_AUTH_URL: 'auth.askansari.ai:443',
    });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/^EXPO_PUBLIC_API_URL is not an http\(s\) URL/);
    expect(errors[1]).toMatch(/^EXPO_PUBLIC_AUTH_URL is not an http\(s\) URL/);
  });

  it.each(['ftp://api.askansari.ai', 'file:///etc/hosts', 'mailto:a@b.c'])(
    'fails a non-http(s) URL (%s)',
    (value) => {
      const errors = checkWebEnv({ ...STAGING, EXPO_PUBLIC_API_URL: value });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^EXPO_PUBLIC_API_URL is not an http\(s\) URL/);
    },
  );

  it('treats api-35.ansari.chat as a production api host', () => {
    expect(
      checkWebEnv({ ...PRODUCTION, EXPO_PUBLIC_API_URL: 'https://api-35.ansari.chat' }),
    ).toEqual([]);
    const errors = checkWebEnv({
      EXPO_PUBLIC_API_URL: 'https://api-35.ansari.chat',
      EXPO_PUBLIC_AUTH_URL: STAGING.EXPO_PUBLIC_AUTH_URL,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('name different environments');
  });

  it('fails production api with staging auth, showing both values', () => {
    const errors = checkWebEnv({
      EXPO_PUBLIC_API_URL: PRODUCTION.EXPO_PUBLIC_API_URL,
      EXPO_PUBLIC_AUTH_URL: STAGING.EXPO_PUBLIC_AUTH_URL,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('name different environments');
    expect(errors[0]).toContain('EXPO_PUBLIC_API_URL=https://api.askansari.ai');
    expect(errors[0]).toContain('EXPO_PUBLIC_AUTH_URL=https://auth-staging.askansari.ai');
  });

  it('fails staging api with production auth, showing both values', () => {
    const errors = checkWebEnv({
      EXPO_PUBLIC_API_URL: STAGING.EXPO_PUBLIC_API_URL,
      EXPO_PUBLIC_AUTH_URL: PRODUCTION.EXPO_PUBLIC_AUTH_URL,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('EXPO_PUBLIC_API_URL=https://api-staging.askansari.ai');
    expect(errors[0]).toContain('EXPO_PUBLIC_AUTH_URL=https://auth.askansari.ai');
  });

  it('does not take a lookalike host for the production one', () => {
    const errors = checkWebEnv({
      EXPO_PUBLIC_API_URL: 'https://api.askansari.ai.example.com',
      EXPO_PUBLIC_AUTH_URL: PRODUCTION.EXPO_PUBLIC_AUTH_URL,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('name different environments');
  });
});

describe('the sign-in provider ids (#466) are optional', () => {
  const PROVIDERS = {
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: 'web.apps.googleusercontent.com',
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: 'ios.apps.googleusercontent.com',
    EXPO_PUBLIC_APPLE_SERVICES_ID: 'chat.ansari.web',
    EXPO_PUBLIC_APPLE_SIGN_IN: 'true',
  };

  it('the required set is still exactly the two URLs', () => {
    expect(checkWebEnv({})).toHaveLength(2);
    expect(checkWebEnv({}).join('\n')).not.toMatch(/GOOGLE|APPLE/);
  });

  it('a build without any provider id passes, and one with all four passes', () => {
    expect(checkWebEnv(STAGING)).toEqual([]);
    expect(checkWebEnv({ ...STAGING, ...PROVIDERS })).toEqual([]);
    expect(checkWebEnv({ ...PRODUCTION, ...PROVIDERS })).toEqual([]);
  });

  it('the production pairing rule is unchanged by them', () => {
    const mixed = { ...PROVIDERS, EXPO_PUBLIC_API_URL: PRODUCTION.EXPO_PUBLIC_API_URL, EXPO_PUBLIC_AUTH_URL: STAGING.EXPO_PUBLIC_AUTH_URL };
    expect(checkWebEnv(mixed)).toHaveLength(1);
    expect(checkWebEnv(mixed)[0]).toContain('name different environments');
  });
});

describe('error reporting (#468)', () => {
  const DSN = 'https://0123456789abcdef0123456789abcdef@o1.ingest.us.sentry.io/42';
  const reporting = { ...STAGING, EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_ENVIRONMENT: 'staging' };

  it('is optional: without a DSN no other value is looked at', () => {
    for (const dsn of [undefined, '', '  ']) {
      expect(checkWebEnv({ ...STAGING, EXPO_PUBLIC_SENTRY_DSN: dsn, EXPO_PUBLIC_ENVIRONMENT: 'nonsense' })).toEqual([]);
    }
  });

  it('passes a DSN with the matching environment', () => {
    expect(checkWebEnv(reporting)).toEqual([]);
    expect(checkWebEnv({ ...reporting, EXPO_PUBLIC_ENVIRONMENT: 'development' })).toEqual([]);
    expect(checkWebEnv({ ...reporting, ...PRODUCTION, EXPO_PUBLIC_ENVIRONMENT: 'production' })).toEqual([]);
  });

  it.each([undefined, '', 'preview', 'Production'])('fails with the environment %j, naming it', (environment) => {
    const errors = checkWebEnv({ ...reporting, EXPO_PUBLIC_ENVIRONMENT: environment });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^EXPO_PUBLIC_ENVIRONMENT must be one of development, staging, production/);
  });

  it('fails a malformed DSN without showing it', () => {
    const errors = checkWebEnv({ ...reporting, EXPO_PUBLIC_SENTRY_DSN: 'sntrys_pasted_by_mistake' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^EXPO_PUBLIC_SENTRY_DSN is not a Sentry DSN/);
    expect(errors[0]).not.toContain('pasted');
  });

  it.each([
    ['production', STAGING],
    ['staging', PRODUCTION],
    ['development', PRODUCTION],
  ])('fails %s with the other API host', (environment, urls) => {
    const errors = checkWebEnv({ ...reporting, ...urls, EXPO_PUBLIC_ENVIRONMENT: environment });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('EXPO_PUBLIC_ENVIRONMENT and EXPO_PUBLIC_API_URL name different environments');
  });

  // The guard runs before the install and cannot import the app's rules.
  it('refuses exactly what the app would stay silent on', () => {
    const dsns = [
      DSN,
      ` ${DSN}\n`,
      'https://abc@sentry.example:8443/base/7',
      'http://abc@127.0.0.1:9000/1',
      'http://abc@localhost/1',
      'http://abc@sentry.example/42',
      'http://abc@localhost.example/1',
      'https://o1.ingest.sentry.io/42',
      'https://abc@o1.ingest.sentry.io/',
      'https://abc@o1.ingest.sentry.io/project',
      'https://abc:def@o1.ingest.sentry.io/42',
      `${DSN}?x=1`,
      'nonsense',
    ];
    const environments = ['development', 'staging', ' staging ', 'production', 'preview', 'Staging', '', undefined];
    const seen = { on: 0, off: 0 };
    for (const dsn of dsns) {
      for (const environment of environments) {
        const urls = environment === 'production' ? PRODUCTION : STAGING;
        const guard = checkWebEnv({ ...urls, EXPO_PUBLIC_SENTRY_DSN: dsn, EXPO_PUBLIC_ENVIRONMENT: environment });
        const app = resolveConfig({ dsn, environment, commit: undefined, dev: false });
        expect(guard.length === 0, `${JSON.stringify(dsn)} with ${JSON.stringify(environment)}`).toBe(app !== null);
        seen[app ? 'on' : 'off'] += 1;
      }
    }
    expect(seen).toEqual({ on: 20, off: 84 });
  });
});

describe('check-web-env CLI', () => {
  const script = fileURLToPath(new URL('./check-web-env.mjs', import.meta.url));
  const run = (env) =>
    spawnSync(process.execPath, [script], {
      env: { PATH: process.env.PATH, ...env },
      encoding: 'utf8',
    });

  it('exits 1 and names the variable when one is missing', () => {
    const result = run({ EXPO_PUBLIC_API_URL: PRODUCTION.EXPO_PUBLIC_API_URL });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('check-web-env: EXPO_PUBLIC_AUTH_URL is unset or empty');
  });

  it('exits 1 for a DSN without an environment', () => {
    const result = run({ ...STAGING, EXPO_PUBLIC_SENTRY_DSN: 'https://abc@sentry.example/1' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('check-web-env: EXPO_PUBLIC_ENVIRONMENT must be one of');
  });

  it('exits 0 for a matching pair', () => {
    const result = run(PRODUCTION);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('check-web-env: ok');
  });
});
