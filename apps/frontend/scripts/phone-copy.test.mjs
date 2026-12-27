import { afterEach, expect, it, vi } from 'vitest';

import { run } from './phone-copy.mjs';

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
