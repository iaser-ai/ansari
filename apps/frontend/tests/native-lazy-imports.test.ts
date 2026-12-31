import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The native sign-in modules are reached only through `import()` (#466,
 * spec section 3). Metro bundles a module named in `import()` but evaluates
 * it when the call runs, so JavaScript delivered over the air to a binary
 * without the native side fails soft on the first tap instead of crashing
 * at launch (components/AuthSheet.lazy-native.test.tsx runs that case). A
 * static `import … from`, an `export … from` or a `require` would evaluate
 * the module at load, so each is a hit. `import type` and `typeof import()`
 * are erased and allowed.
 */

const ROOT = resolve(__dirname, '..');
const SHIPPED = ['app', 'components', 'constants', 'hooks', 'lib', 'src', 'vendor', 'index.ts'];
export const NATIVE_PACKAGES = [
  'expo-apple-authentication',
  'expo-application',
  'expo-crypto',
  'expo-localization',
  'react-native-nitro-google-signin',
  'react-native-nitro-modules',
];

const quoted = (pkg: string) => `['"]${pkg.replace(/[-/]/g, '\\$&')}['"]`;

/** Each line that loads a native package eagerly. */
export function eagerLoads(source: string): string[] {
  const hits: string[] = [];
  for (const line of source.split('\n')) {
    for (const pkg of NATIVE_PACKAGES) {
      const q = quoted(pkg);
      const staticImport = new RegExp(`^\\s*import\\s+(?!type\\b)[^;]*?from\\s*${q}|^\\s*import\\s*${q}`);
      const reExport = new RegExp(`^\\s*export\\s+(?!type\\b)[^;]*?from\\s*${q}`);
      const required = new RegExp(`\\brequire\\s*\\(\\s*${q}\\s*\\)`);
      if (staticImport.test(line) || reExport.test(line) || required.test(line)) hits.push(line.trim());
    }
  }
  return hits;
}

function shippedFiles(): string[] {
  const out: string[] = [];
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path)) if (entry !== 'node_modules') walk(join(path, entry));
    } else if (/\.(ts|tsx|js|jsx)$/.test(path) && !/\.test\.(ts|tsx|js|jsx)$/.test(path)) {
      out.push(path);
    }
  };
  for (const entry of SHIPPED) walk(join(ROOT, entry));
  return out;
}

describe('native sign-in modules are loaded lazily', () => {
  it('no shipped file loads one eagerly; the lazy loads are there', () => {
    const hits: string[] = [];
    let lazy = 0;
    for (const path of shippedFiles()) {
      const source = readFileSync(path, 'utf8');
      for (const hit of eagerLoads(source)) hits.push(`${relative(ROOT, path)}: ${hit}`);
      lazy += (source.match(/await import\(\s*['"](expo-apple-authentication|expo-application|expo-crypto|expo-localization|react-native-nitro-google-signin)['"]\s*\)/g) ?? []).length;
    }
    expect(hits).toEqual([]);
    // Not vacuous: Apple, crypto, Google, the device's locales (#499) and
    // the binary's build number (#530) are each loaded with import().
    expect(lazy).toBe(5);
  });

  it.each([
    ["import * as Apple from 'expo-apple-authentication';"],
    ["import { getRandomValues } from 'expo-crypto';"],
    ["import { getLocales } from 'expo-localization';"],
    ["import 'react-native-nitro-google-signin';"],
    ["export { GoogleOneTapSignIn } from 'react-native-nitro-google-signin';"],
    ["const g = require('react-native-nitro-google-signin');"],
    ["import { NitroModules } from \"react-native-nitro-modules\";"],
  ])('finds a planted eager load: %s', (line) => {
    expect(eagerLoads(line)).toEqual([line]);
  });

  it.each([
    ["type GoogleModule = typeof import('react-native-nitro-google-signin');"],
    ["return await import('expo-apple-authentication');"],
    ["import type { OneTapResponse } from 'react-native-nitro-google-signin';"],
    ["import { CryptoDigestAlgorithm } from 'expo-crypto-extra';"],
  ])('passes a near miss: %s', (line) => {
    expect(eagerLoads(line)).toEqual([]);
  });
});
