// Pin for issue #514: a plain local `pnpm test` gets the dummy env in .env.ci from
// vitest.config.ts. CI exports that file before the run, so a test that only looked
// at process.env would pass there with the loading removed. These load the config
// itself, with the variables unset and set.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ciEnv = { ...parseEnv(readFileSync(path.resolve(__dirname, '../.env.ci'), 'utf8')) };

async function configuredEnv() {
  vi.resetModules();
  return (await import('../vitest.config')).default.test?.env;
}

describe('the env vitest.config.ts gives the tests', () => {
  beforeEach(() => {
    for (const name of Object.keys(ciEnv)) vi.stubEnv(name, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is all of .env.ci when the shell has set none of it', async () => {
    expect(Object.keys(ciEnv)).toEqual(expect.arrayContaining(['DATABASE_URL', 'ENVIRONMENT']));
    expect(await configuredEnv()).toEqual(ciEnv);
  });

  it.each(['staging', ''])('leaves out a variable the shell has set to %j', async (value) => {
    vi.stubEnv('ENVIRONMENT', value);
    const { ENVIRONMENT: _set, ...rest } = ciEnv;
    expect(await configuredEnv()).toEqual(rest);
  });

  it('is empty when the shell has set all of it, as in CI', async () => {
    for (const [name, value] of Object.entries(ciEnv)) vi.stubEnv(name, value);
    expect(await configuredEnv()).toEqual({});
  });
});
