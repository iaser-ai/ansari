import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { APPLE_JS_URL } from '../lib/auth/providers/apple.web';
import { GIS_URL } from '../lib/auth/providers/google.web';

/**
 * Platform files keep each platform's sign-in code in its own bundle (#466,
 * spec section 4): the web bundle carries no native sign-in module, and the
 * native bundle no provider script. Checked on real `expo export` output
 * for web and iOS (JavaScript only, so it runs on Linux; `--no-bytecode`
 * keeps the iOS bundle as text).
 *
 * The native modules arrive with native sign-in (plan phase 6). Until a
 * module is a dependency, its marker cannot be in any bundle; once it is,
 * the iOS bundle must carry the marker, so the web check is never vacuous.
 */

const ROOT = resolve(__dirname, '..');
const run = promisify(execFile);

/** Each native sign-in module, and a string its JavaScript carries. */
// Each marker is the name its JavaScript asks the native side for, a string
// a minified bundle keeps (package paths are not kept).
export const NATIVE_MODULES: { pkg: string; marker: string }[] = [
  { pkg: 'expo-apple-authentication', marker: 'ExpoAppleAuthentication' },
  { pkg: 'expo-crypto', marker: 'ExpoCrypto' },
  { pkg: 'react-native-nitro-google-signin', marker: 'NitroGoogleSignin' },
];

/** The provider scripts the web loads. */
export const PROVIDER_SCRIPTS = [GIS_URL, APPLE_JS_URL];

/** The needles found in a bundle's text. */
export function found(bundle: string, needles: string[]): string[] {
  return needles.filter((needle) => bundle.includes(needle));
}

function bundleText(dir: string): string {
  const parts: string[] = [];
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path)) walk(join(path, entry));
    } else if (/\.(js|hbc)$/.test(path)) {
      parts.push(readFileSync(path, 'latin1'));
    }
  };
  walk(join(dir, '_expo'));
  return parts.join('\n');
}

const installed = (pkg: string): boolean => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  return pkg in (manifest.dependencies ?? {});
};

let out: string;
let web = '';
let ios = '';

async function exportFor(platform: 'web' | 'ios'): Promise<string> {
  const dir = join(out, platform);
  await run(
    'npx',
    ['expo', 'export', '--platform', platform, '--output-dir', dir, '--no-bytecode'],
    { cwd: ROOT, env: { ...process.env, EXPO_NO_TELEMETRY: '1', CI: '1' }, maxBuffer: 64 * 1024 * 1024 },
  );
  return bundleText(dir);
}

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'ansari-bundles-'));
  [web, ios] = await Promise.all([exportFor('web'), exportFor('ios')]);
}, 600_000);

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true });
});

describe('the exported bundles (expo export)', () => {
  it('both bundles were produced and read', () => {
    expect(web.length).toBeGreaterThan(100_000);
    expect(ios.length).toBeGreaterThan(100_000);
  });

  it('the web bundle loads both provider scripts (so the next check is not vacuous)', () => {
    expect(found(web, PROVIDER_SCRIPTS)).toEqual(PROVIDER_SCRIPTS);
  });

  it('the native bundle names no provider script', () => {
    expect(found(ios, PROVIDER_SCRIPTS)).toEqual([]);
  });

  it('the web bundle names no native sign-in module', () => {
    expect(found(web, NATIVE_MODULES.map((m) => m.marker))).toEqual([]);
  });

  it('each native sign-in module that is installed is in the native bundle, by its marker', () => {
    const expected = NATIVE_MODULES.filter((m) => installed(m.pkg)).map((m) => m.marker);
    expect(found(ios, NATIVE_MODULES.map((m) => m.marker))).toEqual(expected);
  });
});

describe('the check itself', () => {
  it('finds a planted string, and passes over a near miss', () => {
    const planted = `var a="${GIS_URL}";require("expo-apple-authentication");NativeModules.ExpoAppleAuthentication`;
    expect(found(planted, PROVIDER_SCRIPTS)).toEqual([GIS_URL]);
    expect(found(planted, NATIVE_MODULES.map((m) => m.marker))).toEqual(['ExpoAppleAuthentication']);
    const nearMiss = 'var a="https://accounts.google.com/gsi/style";var b="ExpoAppleAuth";var c="NitroGoogle";';
    expect(found(nearMiss, PROVIDER_SCRIPTS)).toEqual([]);
    expect(found(nearMiss, NATIVE_MODULES.map((m) => m.marker))).toEqual([]);
  });
});
