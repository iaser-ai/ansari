import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';
import path from 'path';
import { parseEnv } from 'node:util';

// #514: Vitest does not load `.env` into process.env, so a run from a plain
// shell had none of the variables lib/config.ts requires. The committed dummy
// env supplies the ones the shell has not set. `test.env` overrides
// process.env, so a variable the shell did set (even to '') is left out.
const ciEnv = parseEnv(readFileSync(path.resolve(__dirname, '.env.ci'), 'utf8'));
const missingEnv = Object.fromEntries(Object.entries(ciEnv).filter(([name]) => process.env[name] === undefined));

export default defineConfig({
  test: {
    environment: 'node',
    env: missingEnv,
    include: ['**/*.test.ts', '**/*.test.tsx'],
    // The bare 'node_modules' matches only the top level, so a leftover CORS
    // copy (tests/cors/next-server.ts, #449) would collect its linked dependencies.
    exclude: ['node_modules', '.next', '.next-cors-*/**'],
    // #479: fails a test in which a wrapped handler answered a 5xx without the
    // reporting helper. It loads lib/report/unreported.ts only (see the file).
    // #558: pglite's clock moves in whole milliseconds; the second file keeps
    // rows written one after the other in that order, as PostgreSQL does.
    setupFiles: ['./tests/setup/unreported-guard.ts', './tests/setup/pglite-clock.ts'],
    // Issues #292/#290: vitest's defaults (5 s per test, 10 s per hook) are a
    // load-dependent coin flip for CPU-bound work this suite does on purpose —
    // a pglite WASM cold start per file (plus every migration in the parity
    // test), the cold ESLint config load and whole-tree lint, real bcrypt
    // (cost 12). Under a loaded machine those bodies and hooks cross 5 s and
    // whole files go red; on an idle machine they finish in well under 5 s.
    // A hang still fails, just at 30 s instead of 5 s.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  resolve: {
    alias: [
      { find: '@/lib', replacement: path.resolve(__dirname, './lib') },
      { find: '@/db', replacement: path.resolve(__dirname, './db') },
      { find: '@', replacement: path.resolve(__dirname, './src') },
    ],
  },
});
