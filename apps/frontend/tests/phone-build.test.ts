import { spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ANDROID_OFF } from '../plugins/crash-reporting/config';
import committed from '../plugins/crash-reporting/project.json';
import { failingSymbolStep, requireOnce, turnOff } from '../plugins/with-crash-reporting';
import { BLANK_ENV, copyProject, prebuild } from './fixtures/prebuild';

/**
 * The phones' builds with crash reporting (#534, P11, P12, P15): what
 * `expo prebuild` generates, with a DSN and without one. That it compiles and
 * runs is checked by hand: CI has neither toolchain.
 */
const ROOT = resolve(__dirname, '..');
const expoRequire = createRequire(require.resolve('expo/package.json', { paths: [ROOT] }));
const { getConfig } = expoRequire('@expo/config') as typeof import('expo/config');
const { createFingerprintAsync } = expoRequire('@expo/fingerprint') as {
  createFingerprintAsync: (root: string, options: { platforms: string[] }) => Promise<{ hash: string }>;
};

const DSN = `https://0123456789abcdef0123456789abcdef@${committed.ingest}/${committed.id}`;
/** Made up. It is set for the generated projects, so that one that holds it is found. */
const TOKEN = 'made-up-upload-token';
const ENV = { EXPO_PUBLIC_SENTRY_DSN_NATIVE: DSN, EXPO_PUBLIC_ENVIRONMENT: 'staging' };
const PLATFORMS = ['ios', 'android'] as const;
type Platform = (typeof PLATFORMS)[number];

/** Every text file of a generated project, by its path in it. */
function textFiles(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) for (const entry of readdirSync(path)) walk(join(path, entry));
    else if (!/\.(png|webp|jar|jpg|keystore)$/.test(path)) out[relative(folder, path)] = readFileSync(path, 'utf8');
  };
  walk(folder);
  return out;
}

/** Each line of code that starts a native Sentry SDK. */
const STARTS =
  /\b(?:RNSentrySDK\.(?:init|start)|RNSentryStart\.start|SentrySDK\.start|SentryAndroid\.init|Sentry\.init)\s*[({]|\[(?:RNSentrySDK|RNSentryStart|SentrySDK) start/;
const startsIn = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([file, source]) =>
    source
      .split('\n')
      .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line) && STARTS.test(line))
      .map((line) => `${file.split('/').pop()}: ${line.trim()}`),
  );

/** The native code of a generated project: all of it is the template's. */
const NATIVE_CODE = {
  ios: ['Ansari/AppDelegate.swift', 'Ansari/Ansari-Bridging-Header.h', 'Ansari/SceneDelegate.swift'],
  android: ['app/src/main/java/chat/ansari/app/MainActivity.kt', 'app/src/main/java/chat/ansari/app/MainApplication.kt'],
};
const nativeCode = (files: Record<string, string>) =>
  Object.keys(files).filter((file) => /\.(swift|kt|java|m|mm|h|c|cc|cpp)$/.test(file)).sort();

/** A crash on purpose whose text is not one fixed string, so that it could quote a person's. */
const BUILT_TEXT = /\b(?:fatalError|preconditionFailure|assertionFailure|precondition|error|check|require|(?:[A-Za-z]*(?:Exception|Error)))\s*\((?=[^)\n]*(?:\\\(|\$|\+|String\())/;
const builtTexts = (source: string) => source.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line) && BUILT_TEXT.test(line)).map((line) => line.trim());

/** The Sentry entries of the manifest, as they are in the file. */
const entriesIn = (files: Record<string, string>) =>
  [...files['app/src/main/AndroidManifest.xml'].matchAll(/<meta-data android:name="(io\.sentry[^"]*)" android:value="([^"]*)"/g)].map(([, name, value]) => `${name} ${value}`);

describe('the generated projects', () => {
  const copies = PLATFORMS.map((platform) => ({ platform, on: copyProject(), off: copyProject() }));
  const generated = {} as Record<Platform, { on: Record<string, string>; twice: Record<string, string>; off: Record<string, string> }>;

  beforeAll(async () => {
    await Promise.all(
      copies.map(async ({ platform, on, off }) => {
        const read = ({ project }: { project: string }) => textFiles(join(project, platform));
        const without = prebuild(off.project, platform);
        await prebuild(on.project, platform, { ...ENV, SENTRY_AUTH_TOKEN: TOKEN });
        const once = read(on);
        await prebuild(on.project, platform, ENV, { again: true });
        await without;
        generated[platform] = { on: once, twice: read(on), off: read(off) };
      }),
    );
  }, 300_000);
  afterAll(() => copies.forEach(({ on, off }) => [on, off].forEach(({ remove }) => remove())));

  it.each(PLATFORMS)('%s: no native code beyond the template, and nothing in it starts Sentry (P15)', (platform) => {
    expect(nativeCode(generated[platform].on)).toEqual([...NATIVE_CODE[platform]].sort());
    for (const file of NATIVE_CODE[platform]) {
      expect(generated[platform].on[file], file).toBe(generated[platform].off[file]);
      expect(builtTexts(generated[platform].on[file]), file).toEqual([]);
    }
    expect(startsIn(generated[platform].on)).toEqual([]);
  });

  it('Android: what JavaScript cannot turn off is off in the manifest, each once, and nothing else is there', () => {
    expect(entriesIn(generated.android.on).sort()).toEqual(
      [
        'io.sentry.anr.enable false',
        'io.sentry.auto-init false',
        'io.sentry.breadcrumbs.user-interaction false',
        'io.sentry.enable-root-check false',
        'io.sentry.enable-scope-persistence false',
        'io.sentry.memory-limiter.enable false',
        'io.sentry.metrics.enabled false',
        'io.sentry.send-modules false',
        'io.sentry.traces.frames-tracking false',
      ],
    );
  });

  it.each(PLATFORMS)('%s: the DSN is in no file: JavaScript holds it', (platform) => {
    const key = new URL(DSN).username;
    expect(Object.entries(generated[platform].on).filter(([, source]) => source.includes(key)).map(([file]) => file)).toEqual([]);
  });

  it.each(PLATFORMS)('%s: generating twice gives the same project', (platform) => {
    expect(generated[platform].twice).toEqual(generated[platform].on);
  });

  it.each(PLATFORMS)('%s: without a DSN there is no upload and no word of Sentry', (platform) => {
    const named = Object.entries(generated[platform].off).filter(([, source]) => /sentry|crash-reporting/i.test(source));
    expect(named.map(([file]) => file)).toEqual([]);
    // Not vacuous: with one, the upload steps are there.
    const step = { ios: 'sentry-xcode-debug-files.sh', android: 'sentry.gradle.kts' }[platform];
    expect(Object.values(generated[platform].on).some((source) => source.includes(step))).toBe(true);
  });

  /** The shell steps of the Xcode project, as they are run. The file may hold a line break or a tab as it is. */
  const xcodeSteps = (files: Record<string, string>) =>
    [...files['Ansari.xcodeproj/project.pbxproj'].matchAll(/shellScript = ("(?:[^"\\]|\\[^])*");/g)].map(
      ([, text]) => JSON.parse(text.replaceAll('\n', '\\n').replaceAll('\t', '\\t')) as string,
    );

  it('iOS: the source map is uploaded, and the symbol step is the one that can fail, once', () => {
    const steps = xcodeSteps(generated.ios.on);
    expect(steps.filter((step) => step.includes('/scripts/sentry-xcode.sh'))).toHaveLength(1);
    const symbols = steps.filter((step) => step.includes('sentry-xcode-debug-files.sh'));
    expect(symbols).toHaveLength(1);
    const own = symbols[0].split('\n').filter((line) => line.includes('sentry-xcode-debug-files.sh'));
    expect(symbols[0]).toBe(failingSymbolStep(own[0]));
    expect(xcodeSteps(generated.ios.off).join()).not.toMatch(/sentry/i);
  });

  it('Android: the source map, the mapping file and the native symbols are uploaded, without native sources', () => {
    const gradle = generated.android.on['app/build.gradle'];
    expect(gradle.match(/sentry\.gradle\.kts/g)).toHaveLength(1);
    expect(gradle.match(/\n {2}sentry \{[\s\S]*?\n {2}\}/g)?.map((block) => block.replace(/\s+/g, ' ').trim())).toEqual([
      'sentry { autoUploadProguardMapping = shouldSentryAutoUpload() includeProguardMapping = true dexguardEnabled = false ' +
        'uploadNativeSymbols = shouldSentryAutoUpload() autoUploadNativeSymbols = shouldSentryAutoUpload() includeNativeSources = false ' +
        'includeSourceContext = false tracingInstrumentation { enabled = false } autoInstallation { enabled = false } }',
    ]);
  });

  it.each(PLATFORMS)('%s: the uploads go to the project of the config, and no token is in a file', (platform) => {
    expect(generated[platform].on['sentry.properties']).toBe(
      'defaults.url=https://sentry.io/\ndefaults.org=ansari-project-llc\ndefaults.project=ansari-app\n# Using SENTRY_AUTH_TOKEN environment variable',
    );
    const holding = Object.entries(generated[platform].on).filter(([, source]) => source.includes(TOKEN));
    expect(holding.map(([file]) => file)).toEqual([]);
  });

  it('plain HTTP is not allowed beyond what the template has (P15)', () => {
    const plist = (files: Record<string, string>) =>
      /<key>NSAppTransportSecurity<\/key>\s*<dict>[\s\S]*?<\/dict>/.exec(files['Ansari/Info.plist'])?.[0];
    expect(plist(generated.ios.on)?.replace(/\s/g, '')).toBe(
      '<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><false/><key>NSAllowsLocalNetworking</key><true/></dict>',
    );
    expect(plist(generated.ios.off)).toBe(plist(generated.ios.on));
    const allowing = Object.entries(generated.android.on).filter(([, source]) =>
      /usesCleartextTraffic="true"|networkSecurityConfig|cleartextTrafficPermitted/.test(source),
    );
    // The template's debug builds reach the development server over HTTP.
    expect(allowing.map(([file]) => file).sort()).toEqual([
      'app/src/debug/AndroidManifest.xml',
      'app/src/debugOptimized/AndroidManifest.xml',
    ]);
  });
});

describe('the checks of native code', () => {
  it.each([
    'fatalError("no \\(question)")',
    'throw IllegalStateException("no $question")',
    'error("no " + question)',
    'preconditionFailure(String(describing: error))',
  ])('find a crash with a text built from data: %s', (line) => {
    expect(builtTexts(`  ${line}`)).toEqual([line]);
  });

  it.each(['fatalError("no window")', '// fatalError("\\(a)")', 'val a = b + c', 'throw IllegalStateException("fixed")'])('leave alone: %s', (line) => {
    expect(builtTexts(line)).toEqual([]);
  });

  it.each([
    'RNSentrySDK.start()',
    'RNSentrySDK.init(this)',
    'SentrySDK.start { options in }',
    'SentryAndroid.init(this) { }',
    '[RNSentrySDK start];',
  ])('finds a planted second one: %s', (line) => {
    expect(startsIn({ 'a/AppDelegate.swift': `func x() {\n    ${line}\n}` })).toEqual([`AppDelegate.swift: ${line}`]);
  });

  it('leaves a comment and another name alone', () => {
    expect(startsIn({ a: '// RNSentrySDK.start()\n/// RNSentrySDK.start(\nMyRNSentrySDKX.starting()' })).toEqual([]);
  });
});

describe('what cannot be put in place', () => {
  const NAME = 'io.sentry.auto-init';
  const manifest = (...values: string[]) =>
    ({ manifest: { application: [{ $: { 'android:name': '.MainApplication' }, 'meta-data': values.map((value) => ({ $: { 'android:name': NAME, 'android:value': value } })) }] } }) as never;
  const entries = (value: unknown) => JSON.stringify(value).split(NAME).length - 1;

  it('a manifest entry goes in once, however often', () => {
    const once = turnOff(manifest(), [NAME]);
    expect(entries(once)).toBe(1);
    expect(turnOff(once, [NAME])).toEqual(manifest('false'));
  });

  it.each([
    ['with another value', ['true']],
    ['twice', ['false', 'false']],
  ])('one that is there %s fails', (_label, values) => {
    expect(() => turnOff(manifest(...values), [NAME])).toThrow(/io\.sentry\.auto-init is in the Android manifest already/);
  });

  it('a manifest without an application fails', () => {
    expect(() => turnOff({ manifest: {} } as never, [NAME])).toThrow();
  });

  it('an upload step that the SDK did not add, or added twice, fails', () => {
    expect(() => requireOnce('a step b', 'step', 'it')).not.toThrow();
    expect(() => requireOnce('a b', 'step', 'it')).toThrow(/"step" is in it 0 times, not once/);
    expect(() => requireOnce('step step', 'step', 'it')).toThrow(/2 times/);
  });

  it.each([
    ['ios', /0 times, not once\. Its uploads are not in place/],
    ['android', /0 times, not once\. Its uploads are not in place/],
  ] as const)("%s: our plugin after the SDK's, whose changes then come too late, fails the prebuild", async (platform, error) => {
    const { project, remove } = copyProject();
    try {
      const config = join(project, 'plugins', 'crash-reporting', 'config.js');
      const source = readFileSync(config, 'utf8');
      const reversed = source.replace(/( {2}return \[\n[\s\S]*\n {2}\]);/, '$1.reverse();');
      expect(reversed).not.toBe(source);
      writeFileSync(config, reversed);
      await expect(prebuild(project, platform, ENV)).rejects.toThrow(error);
    } finally {
      remove();
    }
  }, 180_000);
});

describe('the iOS symbol step', () => {
  /** Runs our step around a stand-in for the SDK's, as Xcode does. */
  const run = (sdk: string) => {
    const env = { PATH: process.env.PATH, DWARF_DSYM_FILE_NAME: 'Ansari.app.dSYM' } as unknown as NodeJS.ProcessEnv;
    const { status, stdout, stderr } = spawnSync('/bin/sh', ['-c', failingSymbolStep(sdk)], { encoding: 'utf8', env });
    return { failed: status !== 0, output: stdout + stderr };
  };

  const FOUND = "echo 'output: sentry-cli - > Found 10 debug information files'";
  const READY = "echo 'Verified main app dSYM is complete: Ansari.app.dSYM'";
  const TIMEOUT = "echo 'warning: Timeout waiting for dSYM files after 10.5s (10 attempts)'";
  const uploaded = (path: string) => `echo 'output: sentry-cli -   UPLOADED e9c450a3-a13f-3121-ad2f-becea8f4e470 (${path}; arm64 debug companion)'`;
  const OWN = uploaded('Ansari.app.dSYM/Contents/Resources/DWARF/Ansari');
  const OTHER = uploaded('hermesvm.framework.dSYM/Contents/Resources/DWARF/hermesvm');
  const lines = (...all: string[]) => all.join('\n');

  it.each([
    ["an upload with the app's own symbols", lines(READY, FOUND, OTHER, OWN)],
    ['a build that was uploaded before', lines(READY, FOUND, "echo 'output: sentry-cli - > Nothing to upload, all files are on the server'")],
    ['a development build', "echo 'Skipping debug files upload for *Debug* configuration'"],
    ['uploads turned off', "echo 'SENTRY_DISABLE_AUTO_UPLOAD=true, skipping debug files upload'"],
  ])('%s succeeds', (_label, sdk) => {
    expect(run(sdk).failed).toBe(false);
  });

  it.each([
    ['a refused upload, which the SDK ends with success', "echo 'error: sentry-cli - error: API request failed'"],
    ['a refusal that the SDK was told to allow', "echo 'warning: sentry-cli - Debug files upload failed'"],
    ['no symbols, which sentry-cli takes for success', lines(READY, "echo 'output: sentry-cli - > Found 0 debug information files'")],
    ['a timeout, then an upload of other files', lines(TIMEOUT, FOUND, OTHER)],
    ["a timeout, then an upload that has the app's own, which may be half written", lines(TIMEOUT, FOUND, OTHER, OWN)],
    ['a wait that was turned off', lines("echo 'SENTRY_DSYM_WAIT_ENABLED=false, skipping dSYM wait check'", FOUND, OWN)],
    ["an upload without the app's own", lines(READY, FOUND, OTHER)],
    ['no symbols found, and so nothing to upload', lines(READY, "echo 'output: sentry-cli - > Found 0 debug information files'", "echo 'output: sentry-cli - > Nothing to upload, all files are on the server'")],
    ['a step that fails', 'echo before; exit 3'],
    ['a step that fails after its upload', lines(READY, FOUND, OWN, 'exit 3')],
    ['a step that says nothing', ':'],
    ['only the trace of the line that would say so', "echo \"+ echo 'Skipping debug files upload for *Debug* configuration'\""],
  ])('%s fails, and its output is shown', (_label, sdk) => {
    const { failed, output } = run(sdk);
    expect(failed).toBe(true);
    if (sdk !== ':') expect(output).toMatch(/sentry-cli|before|Skipping/);
  });

  it("the SDK's step still says what ours looks for", () => {
    const step = readFileSync(join(ROOT, 'node_modules/@sentry/react-native/scripts/sentry-xcode-debug-files.sh'), 'utf8');
    for (const line of [
      `awk '{print "output: sentry-cli - " $0}'`,
      'echo "Verified main app dSYM is complete: $dsym_file_name"',
      'echo "Skipping debug files upload for *Debug* configuration"',
      'echo "SENTRY_DISABLE_AUTO_UPLOAD=true, skipping debug files upload"',
    ]) {
      expect(step).toContain(line);
    }
  });
});

describe('the values', () => {
  const plugins = (env: Record<string, string>) => {
    for (const [name, value] of Object.entries({ ...BLANK_ENV, ...env })) vi.stubEnv(name, value);
    const { exp } = getConfig(ROOT, { skipSDKVersionRequirement: true });
    return (exp.plugins as unknown[]).filter((one): one is [string, object] => Array.isArray(one) && /crash|sentry/.test(one[0]));
  };
  afterEach(() => vi.unstubAllEnvs());

  it('a padded DSN and environment are trimmed; a blank DSN is none, whatever the environment', () => {
    const found = plugins({ EXPO_PUBLIC_SENTRY_DSN_NATIVE: ` ${DSN}\n`, EXPO_PUBLIC_ENVIRONMENT: ' production ' });
    expect(found).toEqual([
      ['./plugins/with-crash-reporting', { off: ANDROID_OFF }],
      [
        '@sentry/react-native/expo',
        {
          organization: 'ansari-project-llc',
          project: 'ansari-app',
          url: 'https://sentry.io/',
          experimental_android: { enableAndroidGradlePlugin: true, includeNativeSources: false },
        },
      ],
    ]);
    expect(plugins({ EXPO_PUBLIC_SENTRY_DSN_NATIVE: '  ', EXPO_PUBLIC_ENVIRONMENT: 'nonsense' })).toEqual([]);
  });

  const OWN = {
    SENTRY_ORG: ' own-org ', SENTRY_PROJECT: 'own-app', SENTRY_URL: 'https://sentry.example.com/', SENTRY_DSN_PROJECT: 'sentry.example.com/7',
    EXPO_PUBLIC_SENTRY_DSN_NATIVE: 'https://abc@sentry.example.com/7',
  };

  it.each([
    ['a DSN of another project', { EXPO_PUBLIC_SENTRY_DSN_NATIVE: `https://abc@${committed.ingest}/42` }, /is of another Sentry project/],
    ['an address left from another app', { SENTRY_URL: 'https://old.example/' }, /go together/],
    ['an address without encryption', { ...OWN, SENTRY_URL: 'http://sentry.example.com/' }, /begins with https:/],
  ])('%s fails, and is not printed', (_name, change: Record<string, string>, said) => {
    const attempt = () => plugins({ ...ENV, ...change });
    expect(attempt).toThrow(said);
    try {
      attempt();
    } catch (error) {
      for (const value of Object.values(change)) expect(String((error as Error).stack)).not.toContain(value);
    }
  });

  it("a self-hoster's own Sentry project takes the uploads; a blank value is none", () => {
    expect(plugins({ ...ENV, ...OWN })[1][1]).toMatchObject({ organization: 'own-org', project: 'own-app', url: 'https://sentry.example.com/' });
    expect(plugins({ ...ENV, SENTRY_ORG: ' ', SENTRY_PROJECT: '', SENTRY_URL: ' ', SENTRY_DSN_PROJECT: '' })[1][1]).toMatchObject({
      organization: 'ansari-project-llc',
      project: 'ansari-app',
      url: 'https://sentry.io/',
    });
  });

  it('the plugins load in a Node that cannot take a module by require, as the oldest that a build may have', () => {
    const load = (file: string) =>
      spawnSync(process.execPath, ['--no-experimental-require-module', '-e', `require(${JSON.stringify(file)})`], { cwd: ROOT, encoding: 'utf8' });
    expect(load('./plugins/crash-reporting/config.js')).toMatchObject({ status: 0, stderr: '' });
    // The control: this one is a module.
    expect(load('./scripts/phone-copy.mjs').status).toBe(1);
  });

  it('the upload token is in no part of the config', () => {
    vi.stubEnv('SENTRY_AUTH_TOKEN', 'a-made-up-token');
    expect(plugins(ENV)).toHaveLength(2);
    expect(JSON.stringify(getConfig(ROOT, { skipSDKVersionRequirement: true }))).not.toContain('a-made-up-token');
  });

  it("the old app's DSN is not read", () => {
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN', DSN);
    expect(plugins({ EXPO_PUBLIC_ENVIRONMENT: 'production' })).toEqual([]);
  });

  it.each(['https://sentry.io/42', `${DSN}"; evil()`, 'http://0123456789abcdef@example.com/42'])(
    'a malformed DSN fails, and is not printed: %s',
    (dsn) => {
      const attempt = () => plugins({ ...ENV, EXPO_PUBLIC_SENTRY_DSN_NATIVE: dsn });
      expect(attempt).toThrow('EXPO_PUBLIC_SENTRY_DSN_NATIVE is not a Sentry DSN.');
      let text = '';
      try {
        attempt();
      } catch (error) {
        text = String((error as Error).stack ?? error);
      }
      expect(text).not.toContain(dsn);
    },
  );

  it.each(['', 'prod', 'Production'])('with a DSN, the environment %j fails', (environment) => {
    expect(() => plugins({ ...ENV, EXPO_PUBLIC_ENVIRONMENT: environment })).toThrow(
      /EXPO_PUBLIC_ENVIRONMENT must be one of: development, staging, production/,
    );
  });
});

describe('the documents', () => {
  const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
  /** Every variable that a file in plugins/ reads, and anything it reads that has no plain name. */
  const environmentReads = (source: string) =>
    [...source.matchAll(/process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\b[^\n]{0,20})/g)].map(([text, name]) => name ?? text);
  const inPlugins = () => Object.values(textFiles(join(ROOT, 'plugins'))).flatMap(environmentReads);

  it('name every variable that the config plugins read', () => {
    const names = [...new Set(inPlugins())];
    expect(names).toContain('EXPO_PUBLIC_SENTRY_DSN_NATIVE');
    const documents = ['../../docs/self-hosting.md', '../../RELEASE.md', '.env.local.example'];
    const missing = names.flatMap((name) =>
      documents.filter((path) => !new RegExp(path.endsWith('.md') ? `\`${name}\`` : `^# ${name}=`, 'm').test(read(path))).map((path) => `${name}: ${path}`),
    );
    expect(missing).toEqual([]);
  });

  it.each([
    ['process.env.SOME_NAME ?? x', ['SOME_NAME']],
    ["process.env['SOME_NAME']", ["process.env['SOME_NAME']"]],
    ['const { A } = process.env;', ['process.env;']],
    ['processing.environment', []],
  ])('the scan reads %s', (line, found) => {
    expect(environmentReads(line)).toEqual(found);
  });
});

describe('the fingerprint (P12)', () => {
  const copy = copyProject();
  afterAll(copy.remove);

  /** The two hashes with `env`, after `change`, which is undone. */
  async function hashes(env: Record<string, string>, change?: { file: string; from: string; to: string }) {
    const path = change && join(copy.project, change.file);
    const before = path && readFileSync(path, 'utf8');
    if (path && before) {
      expect(before.split(change.from)).toHaveLength(2);
      writeFileSync(path, before.replace(change.from, change.to));
    }
    // The config is read in a process of its own, which inherits these.
    for (const [name, value] of Object.entries({ ...BLANK_ENV, ...env })) vi.stubEnv(name, value);
    try {
      const both = await Promise.all(PLATFORMS.map((one) => createFingerprintAsync(copy.project, { platforms: [one] })));
      return both.map(({ hash }) => hash);
    } finally {
      vi.unstubAllEnvs();
      if (path && before) writeFileSync(path, before);
    }
  }

  it('changes with whether there is a DSN and with a manifest entry; not with their values, nor with the switch', async () => {
    // The switch is JavaScript. It is in the copy, so that this would see it if it counted.
    copyFileSync(join(ROOT, 'lib/sentry/config.ts'), join(copy.project, 'lib/sentry/config.ts'));
    const base = await hashes(ENV);
    const differ = async (env: Record<string, string>, change?: { file: string; from: string; to: string }) => {
      const now = await hashes(env, change);
      return now.map((hash, index) => hash !== base[index]);
    };
    expect(await differ({})).toEqual([true, true]);
    expect(await differ(ENV, { file: 'plugins/crash-reporting/config.js', from: "  'send-modules',\n", to: '' })).toEqual([true, true]);
    expect(await differ({ ...ENV, EXPO_PUBLIC_SENTRY_DSN_NATIVE: DSN.replace('0123', '3210') })).toEqual([false, false]);
    expect(await differ({ ...ENV, EXPO_PUBLIC_ENVIRONMENT: 'production' })).toEqual([false, false]);
    expect(await differ(ENV, { file: 'lib/sentry/config.ts', from: 'PHONES_REPORT = true', to: 'PHONES_REPORT = false' })).toEqual([false, false]);
    expect(await hashes(ENV)).toEqual(base);
  }, 300_000);
});
