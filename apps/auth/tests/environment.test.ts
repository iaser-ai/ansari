// ENVIRONMENT (#314 Amendment 3, owner 2026-11-12): the deployment label, the
// Sentry environment and the service-key prefix's environment. Under
// NODE_ENV=production it is required and must be staging or production, so a
// deployed apps/auth without it refuses to boot (src/index.ts calls getEnv()
// before anything else) and names the variable, never a value. It has no
// default (owner, 2026-11-12): every process sets it. Nothing reads it at build time: the
// image build runs tsc/tsdown, which never executes getEnv().
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { envSchema, getEnv, resetEnvCache } from '@ansari/auth/env';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { restartService, send, signUpTokens, startService, tokenStatus } from './helpers/service';

const COMPLETE = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/auth',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  BETTER_AUTH_URL: 'https://auth.example.test',
  CORS_ORIGIN: 'https://app.example.test',
  AUTH_LAYER_ORIGIN: 'https://api.example.test',
  AUTH_JWT_ISSUER: 'https://auth.example.test',
  AUTH_JWT_AUDIENCE: 'ansari-api',
  RESEND_API_KEY: 'r'.repeat(20),
  FRONTEND_URL: 'https://app.example.test',
  EMAIL_VERIFICATION_REQUIRED: 'false',
};

const issuesOf = (env: Record<string, string | undefined>) => {
  const result = envSchema.safeParse(env);
  return result.success ? [] : result.error.issues.map((i) => String(i.path[0]));
};

describe('ENVIRONMENT in the schema', () => {
  it.each([[undefined], ['development'], ['prod'], ['test']])(
    'NODE_ENV=production with ENVIRONMENT %j is refused, on ENVIRONMENT only',
    (environment) => {
      expect(issuesOf({ ...COMPLETE, NODE_ENV: 'production', ENVIRONMENT: environment })).toEqual(['ENVIRONMENT']);
    }
  );

  it.each([['staging'], ['production']])('NODE_ENV=production with ENVIRONMENT=%s parses', (environment) => {
    const result = envSchema.safeParse({ ...COMPLETE, NODE_ENV: 'production', ENVIRONMENT: environment });
    expect(result.success && result.data.ENVIRONMENT).toBe(environment);
  });

  it.each([['development'], ['test'], [undefined]])(
    'NODE_ENV=%s without ENVIRONMENT is refused too: no default anywhere (owner, 2026-11-12)',
    (nodeEnv) => {
      expect(issuesOf({ ...COMPLETE, NODE_ENV: nodeEnv })).toEqual(['ENVIRONMENT']);
    }
  );

  it.each([['development'], ['staging'], ['production']])('NODE_ENV=development with ENVIRONMENT=%s parses', (environment) => {
    const result = envSchema.safeParse({ ...COMPLETE, NODE_ENV: 'development', ENVIRONMENT: environment });
    expect(result.success && result.data.ENVIRONMENT).toBe(environment);
  });
});

describe('the boot path (getEnv, first call in src/index.ts)', () => {
  let saved: NodeJS.ProcessEnv;
  beforeEach(() => {
    saved = { ...process.env };
    resetEnvCache();
  });
  afterEach(() => {
    process.env = saved;
    resetEnvCache();
  });

  it('refuses a production boot without ENVIRONMENT, naming it and no value', () => {
    process.env = { ...process.env, ...COMPLETE, NODE_ENV: 'production' };
    delete process.env.ENVIRONMENT;
    expect(() => getEnv()).toThrow(/env validation failed for: ENVIRONMENT\./);
    try {
      getEnv();
    } catch (err) {
      expect(String(err)).not.toContain(COMPLETE.BETTER_AUTH_SECRET);
    }
  });

  it('boots with ENVIRONMENT=staging, and the value reaches Sentry init', () => {
    process.env = { ...process.env, ...COMPLETE, NODE_ENV: 'production', ENVIRONMENT: 'staging' };
    expect(getEnv().ENVIRONMENT).toBe('staging');
    const index = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'utf8');
    expect(index).toContain('initSentry(env.SENTRY_DSN, env.ENVIRONMENT);');
  });
});

describe('EMAIL_VERIFICATION_REQUIRED (#483)', () => {
  const NAME = 'EMAIL_VERIFICATION_REQUIRED';
  const PRODUCTION = { ...COMPLETE, NODE_ENV: 'production', ENVIRONMENT: 'production' };
  const DEVELOPMENT = { ...COMPLETE, NODE_ENV: 'development', ENVIRONMENT: 'development' };

  let saved: NodeJS.ProcessEnv;
  beforeEach(() => {
    saved = process.env;
    resetEnvCache();
  });
  afterEach(() => {
    process.env = saved;
    resetEnvCache();
  });

  /** getEnv() over exactly `env`, as src/index.ts calls it at start. */
  const boot = (env: Record<string, string>, value: string | undefined) => {
    process.env = { ...env } as NodeJS.ProcessEnv;
    if (value === undefined) delete process.env[NAME];
    else process.env[NAME] = value;
    resetEnvCache();
    return getEnv();
  };

  describe.each([
    ['production', PRODUCTION],
    ['development', DEVELOPMENT],
  ])('NODE_ENV=%s', (_name, env) => {
    it.each([
      ['true', true],
      ['false', false],
    ])('%s is read as the boolean', (value, expected) => {
      expect(boot(env, value).EMAIL_VERIFICATION_REQUIRED).toBe(expected);
    });

    it.each([[''], ['True'], ['FALSE'], ['1'], ['0'], ['yes'], [' true']])('%j is refused, on this variable only', (value) => {
      expect(issuesOf({ ...env, [NAME]: value })).toEqual([NAME]);
      expect(() => boot(env, value)).toThrow(/env validation failed for: EMAIL_VERIFICATION_REQUIRED\./);
    });

    it('the error does not carry the value', () => {
      const value = 'a-mistyped-value';
      let message = '';
      try {
        boot(env, value);
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain(NAME);
      expect(message).not.toContain(value);
    });
  });

  it('missing is refused in production, so the rule is never off by oversight', () => {
    expect(issuesOf({ ...PRODUCTION, [NAME]: undefined })).toEqual([NAME]);
    expect(() => boot(PRODUCTION, undefined)).toThrow(/env validation failed for: EMAIL_VERIFICATION_REQUIRED\./);
  });

  it.each([['development'], ['test']])('missing means false under NODE_ENV=%s', (nodeEnv) => {
    expect(boot({ ...DEVELOPMENT, NODE_ENV: nodeEnv }, undefined).EMAIL_VERIFICATION_REQUIRED).toBe(false);
  });

  it('the service logs its state at start', () => {
    const index = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'utf8');
    expect(index).toContain('console.log(`email verification required to sign in: ${env.EMAIL_VERIFICATION_REQUIRED}`);');
  });
});

describe('the test service', () => {
  it('has the rule off unless asked, and restarts over the same database with the rule it is given', async () => {
    const first = await startService();
    expect(getEnv().EMAIL_VERIFICATION_REQUIRED).toBe(false);
    const { sessionToken } = await signUpTokens(first, 'restart-483@example.com');

    const second = await restartService(first, { emailVerificationRequired: true });
    try {
      expect(getEnv().EMAIL_VERIFICATION_REQUIRED).toBe(true);
      expect(second.auth).not.toBe(first.auth);
      await expect(send(first.publicUrl, '/health')).rejects.toThrow();
      expect(await tokenStatus(second, sessionToken)).toBe(200);
    } finally {
      await second.close();
    }
  });
});
