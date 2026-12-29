import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config, getEnv, resetEnvCache } from '@/lib/config';

/** Mistral's six variables (#605): defaults, bounds, the URL rule, and the three places each is declared. */

const NAMES = [
  'MISTRAL_API_KEY',
  'MISTRAL_MODEL',
  'MISTRAL_BASE_URL',
  'MISTRAL_MAX_TOKENS',
  'MISTRAL_TIMEOUT_MS',
  'MISTRAL_REASONING_EFFORT',
] as const;

const REQUIRED_ENV: Record<string, string> = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  KALEMAT_API_KEY: 'placeholder-key',
  USUL_API_TOKEN: 'placeholder-token',
  ENVIRONMENT: 'development',
};

let savedEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  savedEnv = { ...process.env };
  for (const name of NAMES) delete process.env[name];
  delete process.env.PRIMARY_BACKEND;
  Object.assign(process.env, REQUIRED_ENV);
  resetEnvCache();
});

afterEach(() => {
  process.env = savedEnv;
  resetEnvCache();
});

function mistralWith(env: Partial<Record<(typeof NAMES)[number], string>>) {
  Object.assign(process.env, env);
  resetEnvCache();
  return config.mistral;
}

describe('config.mistral', () => {
  it('has the documented defaults, and no key', () => {
    expect(config.mistral).toEqual({
      apiKey: undefined,
      baseUrl: 'https://api.mistral.ai/v1/chat/completions',
      model: 'mistral-5-flash',
      maxTokens: 32768,
      timeoutMs: 180000,
      reasoningEffort: 'high',
    });
  });

  it('takes every value from the environment', () => {
    expect(
      mistralWith({
        MISTRAL_API_KEY: 'test-mistral-key',
        MISTRAL_MODEL: 'mistral-5-0-flash',
        MISTRAL_BASE_URL: 'https://mistral.example.com/v1/chat/completions',
        MISTRAL_MAX_TOKENS: '65536',
        MISTRAL_TIMEOUT_MS: '90000',
        MISTRAL_REASONING_EFFORT: 'low',
      })
    ).toEqual({
      apiKey: 'test-mistral-key',
      baseUrl: 'https://mistral.example.com/v1/chat/completions',
      model: 'mistral-5-0-flash',
      maxTokens: 65536,
      timeoutMs: 90000,
      reasoningEffort: 'low',
    });
  });

  it.each(['low', 'high', 'max'])('accepts the effort %s', (effort) => {
    expect(mistralWith({ MISTRAL_REASONING_EFFORT: effort }).reasoningEffort).toBe(effort);
  });

  it.each([
    ['MISTRAL_MAX_TOKENS', '8192'],
    ['MISTRAL_MAX_TOKENS', '256000'],
    ['MISTRAL_TIMEOUT_MS', '30000'],
    ['MISTRAL_TIMEOUT_MS', '600000'],
  ] as const)('accepts %s=%s, a bound', (name, value) => {
    const mistral = mistralWith({ [name]: value });
    expect(name === 'MISTRAL_MAX_TOKENS' ? mistral.maxTokens : mistral.timeoutMs).toBe(Number(value));
  });

  it.each([
    ['MISTRAL_MAX_TOKENS', '8191'],
    ['MISTRAL_MAX_TOKENS', '256001'],
    ['MISTRAL_MAX_TOKENS', '10000.5'],
    ['MISTRAL_MAX_TOKENS', 'many'],
    ['MISTRAL_TIMEOUT_MS', '29999'],
    ['MISTRAL_TIMEOUT_MS', '600001'],
    ['MISTRAL_TIMEOUT_MS', '45000.5'],
    ['MISTRAL_TIMEOUT_MS', 'long'],
    ['MISTRAL_REASONING_EFFORT', 'medium'],
    ['MISTRAL_REASONING_EFFORT', ''],
    ['MISTRAL_API_KEY', ''],
    ['MISTRAL_MODEL', ''],
  ] as const)('refuses %s="%s" and names the variable', (name, value) => {
    expect(() => mistralWith({ [name]: value })).toThrow(new RegExp(`Environment validation failed[\\s\\S]*${name}`));
  });
});

describe('MISTRAL_BASE_URL', () => {
  it.each([
    'https://mistral.example.com/v1/chat/completions',
    'http://localhost:8000/v1/chat/completions',
    'http://127.0.0.1/v1/chat/completions',
    'http://127.8.9.10:8000/v1/chat/completions',
  ])('accepts %s', (url) => {
    expect(mistralWith({ MISTRAL_BASE_URL: url }).baseUrl).toBe(url);
  });

  it.each([
    'http://example.com/v1/chat/completions',
    'http://localhost.example.com/v1/chat/completions',
    'http://127.0.0.1.example.com/v1/chat/completions',
    'ftp://localhost/v1/chat/completions',
    'not a url',
    '',
  ])('refuses "%s" with a validation issue', (url) => {
    expect(() => mistralWith({ MISTRAL_BASE_URL: url })).toThrow(
      /Environment validation failed[\s\S]*MISTRAL_BASE_URL must be a full https URL/
    );
  });
});

describe('PRIMARY_BACKEND', () => {
  it('does not accept mistral, even with a key', () => {
    process.env.PRIMARY_BACKEND = 'mistral';
    process.env.MISTRAL_API_KEY = 'test-mistral-key';
    resetEnvCache();
    expect(() => getEnv()).toThrow(/Environment validation failed[\s\S]*PRIMARY_BACKEND/);
  });
});

describe('where each variable is declared', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');

  /** The names in `globalEnv`. turbo.json has comments, one with a `]` in it, so they go first. */
  function globalEnvNames(turboJson: string): string[] {
    const text = turboJson
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    const open = text.indexOf('[', text.indexOf('"globalEnv"'));
    return [...text.slice(open, text.indexOf(']', open)).matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  }

  it('the globalEnv reader ignores a name that is only in a comment', () => {
    const sample = '{ "globalEnv": [\n  "LISTED",\n  // "COMMENTED", read as process.env[name]\n  "LAST"\n] }';
    expect(globalEnvNames(sample)).toEqual(['LISTED', 'LAST']);
  });

  it.each(NAMES)('%s is in turbo.json, .env.example and the self-hosting tables', (name) => {
    expect(globalEnvNames(read('../../../turbo.json'))).toContain(name);
    // Commented out: a placeholder key would read as configured.
    expect(read('../.env.example')).toMatch(new RegExp(`^# ${name}=`, 'm'));
    expect(read('../.env.example')).not.toMatch(new RegExp(`^${name}=`, 'm'));
    expect(read('../../../docs/self-hosting.md')).toMatch(new RegExp(`^\\| \`${name}\` \\|`, 'm'));
  });
});
