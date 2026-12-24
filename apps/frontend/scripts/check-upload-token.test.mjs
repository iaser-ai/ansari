import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const DSN = 'https://abc@sentry.example/1';
const TOKEN = 'dummy-upload-token-468-not-a-secret';
const script = fileURLToPath(new URL('./check-upload-token.mjs', import.meta.url));
const run = (env) =>
  spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

describe('check-upload-token', () => {
  it.each([undefined, '', '  '])('fails with a DSN and the token %j', (token) => {
    const result = run({ EXPO_PUBLIC_SENTRY_DSN: DSN, ...(token === undefined ? {} : { SENTRY_AUTH_TOKEN: token }) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('check-upload-token: SENTRY_AUTH_TOKEN is unset or empty');
  });

  it.each([
    ['a DSN and a token', { EXPO_PUBLIC_SENTRY_DSN: DSN, SENTRY_AUTH_TOKEN: TOKEN }],
    ['neither', {}],
    ['a blank DSN', { EXPO_PUBLIC_SENTRY_DSN: ' ' }],
    ['a token alone', { SENTRY_AUTH_TOKEN: TOKEN }],
  ])('passes with %s, and never prints the token', (_label, env) => {
    const result = run(env);
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toBe('check-upload-token: ok\n');
  });
});
