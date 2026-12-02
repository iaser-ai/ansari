import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // The scans read the whole tracked tree and run the TypeScript printer over
    // a few hundred files; on a loaded machine that can cross vitest's 5 s default.
    testTimeout: 30_000,
  },
});
