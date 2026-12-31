import { execFile } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { GOOGLE_SIGN_IN_PODS, GOOGLE_SIGN_IN_PODS_TAG } from './app.config';

/**
 * The app config (#466): `app.config.ts` over `app.json`, resolved by Expo's
 * own config resolution, and its iOS result introspected the way prebuild
 * computes it (no files written).
 */

const ROOT = resolve(__dirname);
const expoRequire = createRequire(require.resolve('expo/package.json', { paths: [ROOT] }));
const { getConfig } = expoRequire('@expo/config') as typeof import('expo/config');
const { getPrebuildConfigAsync } = expoRequire('@expo/prebuild-config') as {
  getPrebuildConfigAsync: (root: string, opts: { platforms: string[] }) => Promise<{ exp: Record<string, any> }>;
};
const { compileModsAsync } = expoRequire('@expo/config-plugins') as {
  compileModsAsync: (exp: Record<string, any>, opts: Record<string, unknown>) => Promise<Record<string, any>>;
};

const APP_JSON = JSON.parse(readFileSync(join(ROOT, 'app.json'), 'utf8')).expo as Record<string, any>;
const ENTITLEMENT = 'com.apple.developer.applesignin';
const IOS_ID = '000-test.apps.googleusercontent.com';

type Env = { ios?: string; apple?: string };

function setEnv({ ios, apple }: Env) {
  vi.stubEnv('EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID', ios ?? '');
  vi.stubEnv('EXPO_PUBLIC_APPLE_SIGN_IN', apple ?? '');
}

function resolved(env: Env): Record<string, any> {
  setEnv(env);
  return getConfig(ROOT, { skipSDKVersionRequirement: true }).exp as Record<string, any>;
}

/** The iOS config prebuild would write: entitlements and Info.plist. */
async function iosResult(root: string, env: Env = {}) {
  setEnv(env);
  const { exp } = await getPrebuildConfigAsync(root, { platforms: ['ios'] });
  const out = await compileModsAsync(exp, {
    projectRoot: root,
    platforms: ['ios'],
    introspect: true,
    assertMissingModProviders: false,
  });
  return {
    entitlements: (out.ios?.entitlements ?? {}) as Record<string, unknown>,
    urlSchemes: ((out.ios?.infoPlist?.CFBundleURLTypes ?? []) as { CFBundleURLSchemes?: string[] }[]).flatMap(
      (type) => type.CFBundleURLSchemes ?? [],
    ),
    plugins: Object.keys(out._internal?.pluginHistory ?? {}),
  };
}

const googlePlugin = (exp: Record<string, any>) =>
  (exp.plugins as unknown[]).find((p) => Array.isArray(p) && p[0] === 'react-native-nitro-google-signin') as
    | [string, { iosUrlScheme: string }]
    | undefined;

afterEach(() => vi.unstubAllEnvs());

/**
 * A throwaway project with app.json alone (no app.config.ts) that shares this
 * one's packages: what Expo resolves without this work's config.
 */
let bare: string;
beforeAll(() => {
  bare = mkdtempSync(join(tmpdir(), 'ansari-bare-config-'));
  writeFileSync(join(bare, 'app.json'), readFileSync(join(ROOT, 'app.json')));
  writeFileSync(join(bare, 'package.json'), readFileSync(join(ROOT, 'package.json')));
  symlinkSync(join(ROOT, 'node_modules'), join(bare, 'node_modules'), 'dir');
});
afterAll(() => {
  if (bare) rmSync(bare, { recursive: true, force: true });
});

describe('app.config.ts keeps app.json', () => {
  it.each<[string, Env]>([
    ['nothing set', {}],
    ['both set', { ios: IOS_ID, apple: 'true' }],
  ])('with %s, the config Expo resolves from app.json alone is unchanged, except the sign-in additions', (_label, env) => {
    const exp = resolved(env);
    const baseline = getConfig(bare, { skipSDKVersionRequirement: true }).exp as Record<string, any>;
    expect(Object.keys(exp).sort()).toEqual(Object.keys(baseline).sort());
    for (const [key, value] of Object.entries(baseline)) {
      if (key === 'plugins' || key === 'ios' || key === '_internal') continue;
      expect(exp[key], key).toEqual(value);
    }
    const { usesAppleSignIn, ...ios } = exp.ios;
    expect(ios).toEqual(baseline.ios);
    expect(APP_JSON.plugins).toEqual(baseline.plugins);
    expect(usesAppleSignIn).toBe(env.apple === 'true' ? true : undefined);
    const plugins = exp.plugins as unknown[];
    expect(plugins.slice(0, APP_JSON.plugins.length)).toEqual(APP_JSON.plugins);
    expect(plugins.slice(APP_JSON.plugins.length)).toEqual(
      env.apple === 'true'
        ? ['expo-apple-authentication', ['react-native-nitro-google-signin', { iosUrlScheme: 'com.googleusercontent.apps.000-test' }]]
        : [],
    );
  });

  it('pins the values a mismatch would break: scheme, slug, EAS project, updates, ids, runtime policy', () => {
    const exp = resolved({ ios: IOS_ID, apple: 'true' });
    expect(exp.scheme).toBe('ansarichat');
    expect(exp.slug).toBe(APP_JSON.slug);
    expect(exp.extra?.eas?.projectId).toBe(APP_JSON.extra.eas.projectId);
    expect(exp.updates?.url).toBe(APP_JSON.updates.url);
    expect(exp.ios.bundleIdentifier).toBe('chat.ansari.app');
    expect(exp.android.package).toBe('chat.ansari.app');
    expect(exp.runtimeVersion).toEqual({ policy: 'fingerprint' });
  });

  it("declares expo-localization with supportsRTL false: the app, not the device's language, decides the direction (#499)", () => {
    const entries = (resolved({}).plugins as unknown[]).filter(
      (p) => p === 'expo-localization' || (Array.isArray(p) && p[0] === 'expo-localization'),
    );
    expect(entries).toEqual([['expo-localization', { supportsRTL: false }]]);
  });
});

describe("Google's iOS URL scheme: the same trimmed variable as the JavaScript", () => {
  it('a padded id gives the reversed id as the scheme', async () => {
    expect(googlePlugin(resolved({ ios: `  ${IOS_ID}\n`, apple: 'true' }))?.[1]).toEqual({
      iosUrlScheme: 'com.googleusercontent.apps.000-test',
    });
    expect((await iosResult(ROOT, { ios: `  ${IOS_ID}\n`, apple: 'true' })).urlSchemes).toContain(
      'com.googleusercontent.apps.000-test',
    );
  });

  it('a blank or unset id: no Google plugin and no scheme', async () => {
    for (const ios of ['', '   ']) {
      expect(googlePlugin(resolved({ ios, apple: 'true' }))).toBeUndefined();
      const { urlSchemes } = await iosResult(ROOT, { ios, apple: 'true' });
      expect(urlSchemes.filter((s) => s.startsWith('com.googleusercontent.apps.'))).toEqual([]);
    }
  });

  it('a value that is not a Google client id fails the build', () => {
    expect(() => resolved({ ios: 'not-a-client-id', apple: 'true' })).toThrow(/not a Google client id/);
    expect(() => resolved({ ios: '.apps.googleusercontent.com', apple: 'true' })).toThrow(/not a Google client id/);
  });
});

describe('Guideline 4.8: no Google on iOS without Apple', () => {
  it.each(['', 'false', 'TRUE', '1'])('the Google iOS id with EXPO_PUBLIC_APPLE_SIGN_IN=%j fails the build', (apple) => {
    expect(() => resolved({ ios: IOS_ID, apple })).toThrow(/Guideline 4\.8/);
  });
});

describe('the Sign in with Apple entitlement', () => {
  it.each(['', 'false', 'TRUE', '1'])('is absent with EXPO_PUBLIC_APPLE_SIGN_IN=%j', async (apple) => {
    const { entitlements, plugins } = await iosResult(ROOT, { apple });
    expect(entitlements).not.toHaveProperty(ENTITLEMENT);
    // Not vacuous: the package's plugin ran, and its entitlement was removed.
    expect(plugins).toContain('expo-apple-authentication');
  });

  it.each(['true', ' true '])('is present with EXPO_PUBLIC_APPLE_SIGN_IN=%j', async (apple) => {
    expect((await iosResult(ROOT, { apple })).entitlements[ENTITLEMENT]).toEqual(['Default']);
  });

  it("the reason the removal exists: Expo applies the package's plugin by itself, and it adds the entitlement", async () => {
    // app.json alone, without app.config.ts. If a later Expo stops
    // auto-applying the plugin, this fails, and the removal in app.config.ts
    // can be reconsidered.
    const { entitlements, plugins } = await iosResult(bare);
    expect(plugins).toContain('expo-apple-authentication');
    expect(entitlements[ENTITLEMENT]).toEqual(['Default']);
  });
});

describe("the Google library's Podfile lines, in every iOS build", () => {
  const run = promisify(execFile);

  /** The generated block in ios/Podfile after a real prebuild in a copy of this project. */
  async function podfileBlock(env: Record<string, string>): Promise<string[]> {
    const project = mkdtempSync(join(tmpdir(), 'ansari-prebuild-'));
    try {
      for (const file of ['app.json', 'app.config.ts', 'package.json']) copyFileSync(join(ROOT, file), join(project, file));
      symlinkSync(join(ROOT, 'node_modules'), join(project, 'node_modules'), 'dir');
      symlinkSync(join(ROOT, 'assets'), join(project, 'assets'), 'dir');
      await run('npx', ['expo', 'prebuild', '--no-install', '--platform', 'ios'], {
        cwd: project,
        env: {
          ...process.env,
          EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: '',
          EXPO_PUBLIC_APPLE_SIGN_IN: '',
          ...env,
          EXPO_NO_TELEMETRY: '1',
          CI: '1',
        },
        maxBuffer: 32 * 1024 * 1024,
      });
      const podfile = readFileSync(join(project, 'ios', 'Podfile'), 'utf8');
      const begin = `# @generated begin ${GOOGLE_SIGN_IN_PODS_TAG}`;
      return podfile.split(begin).slice(1).map((rest) => begin + rest.split(`# @generated end ${GOOGLE_SIGN_IN_PODS_TAG}`)[0]);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }

  it('the same block, exactly once, with no ids, with Apple only, and with Google (the library\'s own plugin)', async () => {
    const none = await podfileBlock({});
    const appleOnly = await podfileBlock({ EXPO_PUBLIC_APPLE_SIGN_IN: 'true' });
    const both = await podfileBlock({ EXPO_PUBLIC_APPLE_SIGN_IN: 'true', EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: IOS_ID });
    for (const blocks of [none, appleOnly, both]) {
      expect(blocks).toHaveLength(1);
      expect(blocks[0]).toContain(GOOGLE_SIGN_IN_PODS);
    }
    expect(none).toEqual(both);
    expect(appleOnly).toEqual(both);
  }, 180_000);

  it("the tag and the lines are the installed plugin's own", () => {
    const pluginDir = dirname(expoRequire.resolve('react-native-nitro-google-signin/package.json', { paths: [ROOT] }));
    const plugin = readFileSync(join(pluginDir, 'plugin', 'withNitroGoogleSignIn.js'), 'utf8');
    expect(plugin).toContain(`const GOOGLE_SIGN_IN_PODFILE_TAG = '${GOOGLE_SIGN_IN_PODS_TAG}'`);
    expect(plugin).toContain(`const GOOGLE_SIGN_IN_PODFILE_PODS = \`${GOOGLE_SIGN_IN_PODS}\``);
    expect(plugin).toContain('anchor: /use_native_modules/');
    expect(plugin).toContain("require('@expo/config-plugins/build/utils/generateCode')");
  });
});

describe('right-to-left: the app, not the device, decides the direction (#499)', () => {
  const run = promisify(execFile);

  /** The named files after a real prebuild of `platform` in a copy of this project. */
  async function prebuilt(platform: 'ios' | 'android', files: string[]): Promise<string[]> {
    const project = mkdtempSync(join(tmpdir(), 'ansari-prebuild-'));
    try {
      for (const file of ['app.json', 'app.config.ts', 'package.json']) copyFileSync(join(ROOT, file), join(project, file));
      symlinkSync(join(ROOT, 'node_modules'), join(project, 'node_modules'), 'dir');
      symlinkSync(join(ROOT, 'assets'), join(project, 'assets'), 'dir');
      await run('npx', ['expo', 'prebuild', '--no-install', '--platform', platform], {
        cwd: project,
        env: {
          ...process.env,
          EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: '',
          EXPO_PUBLIC_APPLE_SIGN_IN: '',
          EXPO_NO_TELEMETRY: '1',
          CI: '1',
        },
        maxBuffer: 32 * 1024 * 1024,
      });
      return files.map((file) => readFileSync(join(project, file), 'utf8'));
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }

  it('Android: expo-localization\'s supportsRTL false is in the strings, and the application still supports RTL', async () => {
    const [manifest, strings] = await prebuilt('android', [
      'android/app/src/main/AndroidManifest.xml',
      'android/app/src/main/res/values/strings.xml',
    ]);
    expect(strings).toMatch(/<string name="ExpoLocalization_supportsRTL"[^>]*>false<\/string>/);
    expect(strings).not.toContain('ExpoLocalization_forcesRTL');
    const application = /<application\b[^>]*>/.exec(manifest)?.[0] ?? '';
    expect(application).toContain('android:supportsRtl="true"');
    expect(application).not.toContain('android:supportsRtl="false"');
    // expo-application (#530) brings Google Play's install-referrer library, whose permission the app
    // has no use for. This line makes Gradle's manifest merge drop it.
    const referrer = manifest.match(/<uses-permission\b[^>]*BIND_GET_INSTALL_REFERRER_SERVICE[^>]*>/g) ?? [];
    expect(referrer).toHaveLength(1);
    expect(referrer[0]).toContain('tools:node="remove"');
  }, 180_000);

  it('iOS: Info.plist carries ExpoLocalization_supportsRTL false and no forcesRTL', async () => {
    const [plist] = await prebuilt('ios', ['ios/Ansari/Info.plist']);
    expect(plist).toMatch(/<key>ExpoLocalization_supportsRTL<\/key>\s*<false\/>/);
    expect(plist).not.toContain('ExpoLocalization_forcesRTL');
  }, 180_000);
});
