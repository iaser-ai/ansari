import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { BUILD_ENV, ownHome, run } from './phone-copy.mjs';

afterEach(() => vi.unstubAllEnvs());

/** The checks on phones make builds that upload and report (#534): never with a developer's own values. */
it("what a check starts has none of the developer's Sentry variables, only those it is given", async () => {
  const names = ['SENTRY_AUTH_TOKEN', 'SENTRY_URL', 'SENTRY_ORG', 'SENTRY_PROJECT', 'SENTRY_PROPERTIES', 'EXPO_PUBLIC_SENTRY_DSN', 'EXPO_PUBLIC_SENTRY_DSN_NATIVE', 'EXPO_PUBLIC_ENVIRONMENT'];
  for (const name of [...names, 'PLANTED_OTHER']) vi.stubEnv(name, 'from-the-shell');
  const { output } = await run('env', [], { env: { SENTRY_URL: 'http://127.0.0.1:1/' } });
  const found = output.split('\n').filter((line) => names.some((name) => line.startsWith(`${name}=`)));
  expect(found).toEqual(['SENTRY_URL=http://127.0.0.1:1/']);
  expect(output).toContain('PLANTED_OTHER=from-the-shell');
});

/** `sentry-cli` also reads a file in the home folder, which no variable turns off. */
it("the upload tool does not read a developer's .sentryclirc", async () => {
  const theirs = mkdtempSync(join(tmpdir(), 'ansari-their-home-'));
  try {
    writeFileSync(join(theirs, '.sentryclirc'), '[auth]\ntoken=made-up\n[defaults]\nurl=http://their.example/\n');
    vi.stubEnv('HOME', theirs);
    const cli = createRequire(createRequire(import.meta.url).resolve('@sentry/react-native/package.json')).resolve('@sentry/cli/bin/sentry-cli');
    const config = async (env) => {
      const { output } = await run(process.execPath, [cli, 'info', '--config-status-json'], { cwd: tmpdir(), env });
      const { config: found, auth } = JSON.parse(output.slice(output.indexOf('{')));
      return [found.url, auth.type];
    };
    // The control: with that home folder it is read.
    expect(await config({})).toEqual(['http://their.example', 'token']);
    for (const env of [BUILD_ENV, ownHome()]) expect(await config(env)).toEqual(['https://sentry.io', null]);
  } finally {
    rmSync(theirs, { recursive: true });
  }
});
