import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Spec 300 phase 9: the admin bootstrap check left apps/api for apps/auth, and
// with it the only thing that read `config` at production boot. The boot env
// check keeps the fail-fast: a production server missing apps/auth's settings
// refuses to start instead of failing its first authenticated request.

const h = vi.hoisted(() => ({ validate: vi.fn() }));

vi.mock('../sentry.server.config', () => ({}));

import { resetEnvCache } from '@/lib/config';
import { shouldValidateEnvAtBoot, validateEnvAtBoot } from '@/lib/boot-check';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  KALEMAT_API_KEY: 'placeholder',
  USUL_API_TOKEN: 'placeholder',
  ENVIRONMENT: 'development',
};
const AUTH_ENV = {
  AUTH_URL: 'https://auth.askansari.ai',
  AUTH_JWT_ISSUER: 'https://auth.askansari.ai',
  AUTH_JWT_AUDIENCE: 'ansari-api-boot-check-value',
  AUTH_LAYER_ORIGIN: 'https://api.askansari.ai',
  FRONTEND_URL: 'https://askansari.ai',
};
const SERVER = { NODE_ENV: 'production', NEXT_RUNTIME: 'nodejs', ENVIRONMENT: 'production' } as const;

let saved: NodeJS.ProcessEnv;
beforeEach(() => {
  saved = { ...process.env };
  resetEnvCache();
});
afterEach(() => {
  process.env = saved;
  resetEnvCache();
  vi.doUnmock('@/lib/boot-check');
});

describe('shouldValidateEnvAtBoot', () => {
  it('runs only in a production Node server', () => {
    expect(shouldValidateEnvAtBoot({ ...SERVER })).toBe(true);
  });

  it('does not run during next build, in development or test, or on edge', () => {
    expect(shouldValidateEnvAtBoot({ ...SERVER, NEXT_PHASE: 'phase-production-build' })).toBe(false);
    expect(shouldValidateEnvAtBoot({ ...SERVER, NODE_ENV: 'development' })).toBe(false);
    expect(shouldValidateEnvAtBoot({ ...SERVER, NODE_ENV: 'test' })).toBe(false);
    expect(shouldValidateEnvAtBoot({ ...SERVER, NEXT_RUNTIME: 'edge' })).toBe(false);
  });
});

describe('validateEnvAtBoot', () => {
  it('a production boot missing an apps/auth setting throws, naming it and no value', () => {
    process.env = { ...process.env, ...BASE_ENV, ...AUTH_ENV, ...SERVER };
    delete process.env.AUTH_URL;
    expect(() => validateEnvAtBoot()).toThrow(/AUTH_URL is required in production/);
    try {
      validateEnvAtBoot();
    } catch (err) {
      expect(String(err)).not.toContain(AUTH_ENV.AUTH_JWT_AUDIENCE);
    }
  });

  it.each([
    ['unset', undefined, /FRONTEND_URL is required in production/],
    ['given a path', 'https://askansari.ai/share', /FRONTEND_URL must be an http\(s\) origin/],
  ])('a production boot with FRONTEND_URL %s throws, naming it (#319)', (_label, value, message) => {
    process.env = { ...process.env, ...BASE_ENV, ...AUTH_ENV, ...SERVER };
    if (value === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = value;
    expect(() => validateEnvAtBoot()).toThrow(message);
  });

  it('a complete production env boots', () => {
    process.env = { ...process.env, ...BASE_ENV, ...AUTH_ENV, ...SERVER };
    expect(() => validateEnvAtBoot()).not.toThrow();
  });

  it.each([
    ['absent', undefined],
    ['still set (not deleted yet)', 'an-old-static-leaderboard-secret-0123456789'],
    ['still set to a value the old schema refused', 'short'],
  ])('a production boot with LEADERBOARD_API_KEY %s boots (#441)', (_label, value) => {
    process.env = { ...process.env, ...BASE_ENV, ...AUTH_ENV, ...SERVER };
    if (value === undefined) delete process.env.LEADERBOARD_API_KEY;
    else process.env.LEADERBOARD_API_KEY = value;
    expect(() => validateEnvAtBoot()).not.toThrow();
  });

  it('a production boot with a bad MCP_COMPLETE_KEY_MODE throws, naming it (#314)', () => {
    process.env = { ...process.env, ...BASE_ENV, ...AUTH_ENV, ...SERVER, MCP_COMPLETE_KEY_MODE: 'log_only' };
    expect(() => validateEnvAtBoot()).toThrow(/MCP_COMPLETE_KEY_MODE/);
    resetEnvCache();
    process.env.MCP_COMPLETE_KEY_MODE = 'log-only';
    expect(() => validateEnvAtBoot()).not.toThrow();
  });

  it('a production boot without ENVIRONMENT, or labelled development, throws naming it (#314 Amendment 3)', () => {
    for (const environment of [undefined, 'development', 'prod', 'test']) {
      resetEnvCache();
      process.env = { ...process.env, ...BASE_ENV, ...AUTH_ENV, ...SERVER };
      if (environment === undefined) delete process.env.ENVIRONMENT;
      else process.env.ENVIRONMENT = environment;
      expect(() => validateEnvAtBoot(), String(environment)).toThrow(/ENVIRONMENT/);
    }
  });

  it.each(['staging', 'production'])('a production boot with ENVIRONMENT=%s boots', (environment) => {
    process.env = { ...process.env, ...BASE_ENV, ...AUTH_ENV, ...SERVER, ENVIRONMENT: environment };
    expect(() => validateEnvAtBoot()).not.toThrow();
  });

  it('next build never parses the env; outside a build ENVIRONMENT is required, with no default (owner, 2026-11-12)', async () => {
    process.env = { ...process.env, ...SERVER, NEXT_PHASE: 'phase-production-build' };
    delete process.env.ENVIRONMENT;
    expect(() => validateEnvAtBoot()).not.toThrow();
    process.env = { ...process.env, ...BASE_ENV, NODE_ENV: 'development' };
    delete process.env.NEXT_PHASE; // absent, not the string 'undefined'
    resetEnvCache();
    const { getEnv } = await import('@/lib/config');
    expect(getEnv().ENVIRONMENT).toBe('development');
    // Absent in a dev process: the first config access fails, naming it.
    delete process.env.ENVIRONMENT;
    resetEnvCache();
    expect(() => getEnv()).toThrow(/ENVIRONMENT/);
  });

  it('a build or a dev server never parses the env', () => {
    process.env = { ...process.env, ...SERVER, NEXT_PHASE: 'phase-production-build' };
    delete process.env.DATABASE_URL;
    expect(() => validateEnvAtBoot()).not.toThrow();
    process.env = { ...process.env, NODE_ENV: 'development' };
    delete process.env.NEXT_PHASE; // absent, not the string 'undefined'
    expect(() => validateEnvAtBoot()).not.toThrow();
  });
});

describe('instrumentation', () => {
  it('runs the boot check when the Node server registers', async () => {
    vi.resetModules();
    vi.doMock('@/lib/boot-check', () => ({ validateEnvAtBoot: h.validate }));
    process.env.NEXT_RUNTIME = 'nodejs';
    const { register } = await import('../src/instrumentation');
    await register();
    expect(h.validate).toHaveBeenCalledTimes(1);
  });
});
