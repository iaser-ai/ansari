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
 * for web, iOS and Android (JavaScript only, so it runs on Linux;
 * `--no-bytecode` keeps the phones' bundles as text).
 *
 * The native modules arrive with native sign-in (plan phase 6). Until a
 * module is a dependency, its marker cannot be in any bundle; once it is,
 * the iOS bundle must carry the marker, so the web check is never vacuous.
 *
 * The same exports show that each platform carries its own Sentry SDK only
 * (#534): the web's is on major 11, the phones' on 10. Read from the source
 * maps, which name every file of a bundle.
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

/** The Sentry packages among a bundle's files, each with its major version. */
export function sentryPackages(sources: string[]): string[] {
  const found = sources.flatMap((file) => {
    const [, name, major] = /\/@sentry\+([a-z-]+)@(\d+)\./.exec(file) ?? [];
    return name ? [`${name}@${major}`] : [];
  });
  return [...new Set(found)].sort();
}

function sourcesIn(dir: string): string[] {
  interface SourceMap {
    sources?: string[];
    sections?: { map: SourceMap }[];
  }
  const names = (map: SourceMap): string[] => map.sources ?? (map.sections ?? []).flatMap((section) => names(section.map));
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.map'))
    .flatMap((file) => names(JSON.parse(readFileSync(join(dir, file), 'utf8')) as SourceMap));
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
let android = '';

async function exportFor(platform: 'web' | 'ios' | 'android'): Promise<string> {
  const dir = join(out, platform);
  await run(
    'npx',
    ['expo', 'export', '--platform', platform, '--output-dir', dir, '--no-bytecode', '--source-maps', 'external'],
    { cwd: ROOT, env: { ...process.env, EXPO_NO_TELEMETRY: '1', CI: '1' }, maxBuffer: 64 * 1024 * 1024 },
  );
  return bundleText(dir);
}

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'ansari-bundles-'));
  [web, ios, android] = await Promise.all([exportFor('web'), exportFor('ios'), exportFor('android')]);
}, 600_000);

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true });
});

describe('the exported bundles (expo export)', () => {
  it('the bundles were produced and read', () => {
    expect(web.length).toBeGreaterThan(100_000);
    expect(ios.length).toBeGreaterThan(100_000);
    expect(android.length).toBeGreaterThan(100_000);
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

describe("each platform's own Sentry SDK", () => {
  const packages = (platform: string) => sentryPackages(sourcesIn(join(out, platform)));
  const major = (name: string) => Number(name.split('@')[1]);
  /** `conventions` has versions of its own; it is a list of names. */
  const versioned = (names: string[]) => names.filter((name) => !name.startsWith('conventions@'));

  it('the web carries major 11 and nothing of the phones', () => {
    const names = versioned(packages('web'));
    expect(names).toContain('browser@11');
    expect(names.filter((name) => major(name) !== 11)).toEqual([]);
  });

  it.each(['ios', 'android'])('%s carries the phone SDK on major 10, without replay or the feedback widget', (platform) => {
    const names = versioned(packages(platform));
    expect(names).toEqual(expect.arrayContaining(['react-native@8', 'core@10']));
    expect(names.filter((name) => name !== 'react-native@8' && major(name) !== 10)).toEqual([]);
    expect(names.filter((name) => /^(?:replay|replay-canvas|feedback)@/.test(name))).toEqual([]);
  });

  it("the phones' bundles put their map's debug id on a report; the web's gets it later", () => {
    for (const [platform, text] of [['ios', ios], ['android', android]]) {
      const comment = /\/\/# debugId=([0-9a-f-]{36})/.exec(text)?.[1];
      expect(comment, platform).toBeDefined();
      expect(/sentry-dbid-([0-9a-f-]{36})/.exec(text)?.[1], platform).toBe(comment);
    }
    expect(web).not.toContain('sentry-dbid-');
  });

  it('the reading itself: package and major, once each, and no near miss', () => {
    const store = '/node_modules/.pnpm';
    expect(
      sentryPackages([
        `${store}/@sentry+core@10.75.2/node_modules/@sentry/core/a.js`,
        `${store}/@sentry+core@10.75.2/node_modules/@sentry/core/b.js`,
        `${store}/@sentry+react-native@8.28.1_expo@58/node_modules/@sentry/react-native/a.js`,
        '/lib/sentry/scrub.ts',
      ]),
    ).toEqual(['core@10', 'react-native@8']);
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
