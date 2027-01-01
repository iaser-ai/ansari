import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Production builds of `apps/api` must keep error class names intact in
 * `.next/server` (#495). `safeErrorMeta` logs and reports `error.constructor.name`,
 * so server minification turns both service-defined classes (e.g.
 * `AuthServiceUnavailableError`) and library classes (e.g. `DrizzleQueryError`)
 * into single-letter identifiers.
 *
 * CI runs `next build` before `test:coverage`, so this always runs in CI (and
 * fails loudly if `.next/server` is missing when `CI` is set). Locally it runs
 * whenever `.next/server` exists.
 */
const apiDir = path.resolve(__dirname, '..');
const serverDir = path.join(apiDir, '.next', 'server');
const libDir = path.join(apiDir, 'lib');
const hasServerBuild = existsSync(serverDir);

function walkFiles(dir: string, ext: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walkFiles(full, ext);
    return entry.name.endsWith(ext) ? [full] : [];
  });
}

function sourceErrorClasses(dir: string): string[] {
  const found = new Set<string>();
  const re = /\bclass\s+([A-Z][A-Za-z0-9_]*)\s+extends\s+Error\b/g;
  for (const file of walkFiles(dir, '.ts')) {
    const src = readFileSync(file, 'utf8');
    for (const match of src.matchAll(re)) {
      found.add(match[1]);
    }
  }
  return [...found].sort();
}

const LIBRARY_ERROR_CLASSES = ['DrizzleQueryError'];

describe.skipIf(!hasServerBuild && !process.env.CI)(
  'production server build keeps error class names (#495)',
  () => {
    it('finds compiled server bundles', () => {
      expect(hasServerBuild, 'apps/api/.next/server is missing; run next build first').toBe(true);
      expect(walkFiles(serverDir, '.js').length).toBeGreaterThan(0);
    });

    it('preserves every service-defined and key library Error subclass name', () => {
      const expected = [...new Set([...sourceErrorClasses(libDir), ...LIBRARY_ERROR_CLASSES])].sort();
      expect(expected.length).toBeGreaterThan(0);

      const bundleSources = walkFiles(serverDir, '.js').map((file) => readFileSync(file, 'utf8'));
      const missing = expected.filter((name) => {
        const decl = new RegExp(`\\bclass\\s+${name}\\b`);
        return !bundleSources.some((src) => decl.test(src));
      });

      expect(
        missing,
        `Error class names missing or minified in apps/api/.next/server: ${missing.join(', ')}`
      ).toEqual([]);
    });
  }
);
