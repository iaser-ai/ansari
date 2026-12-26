import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ANDROID_START, failingSymbolStep, fill, insertLine, IOS_START, requireOnce } from '../plugins/with-crash-reporting';
import { BLANK_ENV, copyProject, prebuild } from './fixtures/prebuild';

/**
 * The native start of crash reporting (#534, P6, P11, P15): what
 * `expo prebuild` generates, with a DSN and without one. That the Swift and
 * Kotlin compile and run is checked by hand: CI has neither toolchain.
 */
const ROOT = resolve(__dirname, '..');
const expoRequire = createRequire(require.resolve('expo/package.json', { paths: [ROOT] }));
const { getConfig } = expoRequire('@expo/config') as typeof import('expo/config');
const { createFingerprintAsync } = expoRequire('@expo/fingerprint') as {
  createFingerprintAsync: (root: string, options: { platforms: string[] }) => Promise<{ hash: string }>;
};

const DSN = 'https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42';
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

/** Each line of code that starts a native Sentry SDK, or calls our start. */
const STARTS =
  /\b(?:RNSentrySDK\.(?:init|start)|RNSentryStart\.start|SentrySDK\.start|SentryAndroid\.init|Sentry\.init|CrashReporting\.start)\s*[({]|\[(?:RNSentrySDK|RNSentryStart|SentrySDK) start/;
const startsIn = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([file, source]) =>
    source
      .split('\n')
      .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line) && STARTS.test(line))
      .map((line) => `${file.split('/').pop()}: ${line.trim()}`),
  );

const SWIFT = 'Ansari/CrashReporting.swift';
const KOTLIN = 'app/src/main/java/chat/ansari/app/CrashReporting.kt';
const OUR_START = {
  ios: ['AppDelegate.swift: CrashReporting.start()', 'CrashReporting.swift: RNSentryStart.start(options: options)'],
  android: [
    'CrashReporting.kt: RNSentrySDK.init(context) { options -> configure(options) }',
    'MainApplication.kt: CrashReporting.start(this)',
  ],
};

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

  it.each(PLATFORMS)('%s: exactly one native start, and it is ours', (platform) => {
    expect(startsIn(generated[platform].on).sort()).toEqual(OUR_START[platform]);
  });

  it('it runs before React Native is created', () => {
    expect(generated.ios.on['Ansari/AppDelegate.swift']).toMatch(
      /\) -> Bool \{\n {4}CrashReporting\.start\(\)\n {4}let delegate = ReactNativeDelegate\(\)\n/,
    );
    expect(generated.android.on['app/src/main/java/chat/ansari/app/MainApplication.kt']).toMatch(
      /super\.onCreate\(\)\n {4}CrashReporting\.start\(this\)\n[\s\S]*loadReactNative\(this\)/,
    );
  });

  it.each(['CrashReporting', 'EventScrub'])('%s.swift is compiled: the project lists it once in its sources', (file) => {
    const project = generated.ios.on['Ansari.xcodeproj/project.pbxproj'];
    expect(project.match(new RegExp(`${file}\\.swift in Sources \\*/,`, 'g'))).toHaveLength(1);
  });

  it.each([
    ['ios', SWIFT, 'options.beforeSend = { event in EventScrub.scrub(event) }'],
    ['android', KOTLIN, 'options.setBeforeSend { event, _ -> EventScrub.scrub(event) }'],
  ] as const)('%s: every event goes through the scrub, which is there', (platform, file, line) => {
    expect(generated[platform].on[file].match(/beforeSend\w*/gi)).toHaveLength(1);
    expect(generated[platform].on[file]).toContain(`    ${line}\n`);
    const scrub = generated[platform].on[file.replace('CrashReporting.', 'EventScrub.')];
    expect(scrub).toContain('"SIGSEGV",');
    expect(scrub).not.toMatch(/__[A-Z]+__/);
  });

  it.each([
    ['ios', SWIFT],
    ['android', KOTLIN],
  ] as const)('%s: the native file has the DSN and the environment, and nothing left to fill in', (platform, file) => {
    const source = generated[platform].on[file];
    expect(source).toContain(`options.dsn = "${DSN}"`);
    expect(source).toContain('options.environment = "staging"');
    expect(source).not.toMatch(/__[A-Z]+__/);
  });

  it('Android: the file is in the package of the app', () => {
    expect(generated.android.on[KOTLIN]).toMatch(/^package chat\.ansari\.app\n/);
  });

  it.each(PLATFORMS)('%s: generating twice gives the same project', (platform) => {
    expect(generated[platform].twice).toEqual(generated[platform].on);
  });

  it.each(PLATFORMS)('%s: without a DSN there is no start, no upload and no word of Sentry', (platform) => {
    expect(startsIn(generated[platform].off)).toEqual([]);
    const named = Object.entries(generated[platform].off).filter(([, source]) => /sentry|CrashReporting|EventScrub/i.test(source));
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

describe('the check for native starts', () => {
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
    expect(startsIn({ a: '// RNSentrySDK.start()\n/// RNSentrySDK.start(\nMyCrashReportingX.starting()' })).toEqual([]);
  });
});

describe('a start that cannot be put in place', () => {
  const app = 'open {\n    super.onCreate()\n    more()\n}\n';

  it('goes in once, however often', () => {
    const once = insertLine(app, ANDROID_START, 'it');
    expect(once).toBe('open {\n    super.onCreate()\n    CrashReporting.start(this)\n    more()\n}\n');
    expect(insertLine(once, ANDROID_START, 'it')).toBe(once);
  });

  it.each([
    ['no anchor', 'open {\n}\n', /0 times, not once/],
    ['two anchors', app + app, /2 times, not once/],
    ['an anchor that only begins the same', 'open {\n    super.onCreate() // changed\n}\n', /0 times, not once/],
    ['two starts already', app.replace('more()', 'CrashReporting.start(this)\n    CrashReporting.start(this)'), /starts it 2 times/],
  ])('%s fails', (_label, source, error) => {
    expect(() => insertLine(source, ANDROID_START, 'it')).toThrow(error);
  });

  it('the anchors are not the same line as another start', () => {
    expect(() => insertLine(app, IOS_START, 'it')).toThrow(/let delegate = ReactNativeDelegate\(\)" is in it 0 times/);
  });

  it('a value with no place in the native file, or two, fails', () => {
    expect(fill('a __DSN__ b', { DSN: "$&$'" })).toBe("a $&$' b");
    expect(() => fill('a b', { DSN: 'x' })).toThrow(/0 times, not once/);
    expect(() => fill('__DSN__ __DSN__', { DSN: 'x' })).toThrow(/2 times, not once/);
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

  it('a changed template fails the prebuild itself, not only a warning', async () => {
    const { project, remove } = copyProject();
    try {
      const plugin = join(project, 'plugins', 'with-crash-reporting.js');
      const source = readFileSync(plugin, 'utf8');
      expect(source).toContain('let delegate = ReactNativeDelegate()');
      writeFileSync(plugin, source.replace('let delegate = ReactNativeDelegate()', 'let other = ReactNativeDelegate()'));
      await expect(prebuild(project, 'ios', ENV)).rejects.toThrow(/The native start was not added/);
    } finally {
      remove();
    }
  }, 180_000);
});

describe('the iOS symbol step', () => {
  /** Runs our step around a stand-in for the SDK's, as Xcode does. */
  const run = (sdk: string) => {
    const { status, stdout, stderr } = spawnSync('/bin/sh', ['-c', failingSymbolStep(sdk)], { encoding: 'utf8' });
    return { failed: status !== 0, output: stdout + stderr };
  };

  it.each([
    ['an upload', "echo 'output: sentry-cli - > Found 61 debug information files'"],
    ['an upload of ten files', "echo 'output: sentry-cli - > Found 10 debug information files'"],
    ['a development build', "echo 'Skipping debug files upload for *Debug* configuration'"],
    ['uploads turned off', "echo 'SENTRY_DISABLE_AUTO_UPLOAD=true, skipping debug files upload'"],
  ])('%s succeeds', (_label, sdk) => {
    expect(run(sdk).failed).toBe(false);
  });

  it.each([
    ['a refused upload, which the SDK ends with success', "echo 'error: sentry-cli - error: API request failed'"],
    ['a refusal that the SDK was told to allow', "echo 'warning: sentry-cli - Debug files upload failed'"],
    ['no symbols, which sentry-cli takes for success', "echo 'output: sentry-cli - > Found 0 debug information files'"],
    ['a step that fails', 'echo before; exit 3'],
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
      ['./plugins/with-crash-reporting', { dsn: DSN, environment: 'production', sources: expect.stringMatching(/^[0-9a-f]{64}$/) }],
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

  it("a self-hoster's own Sentry project takes the uploads; a blank value is none", () => {
    const own = { SENTRY_ORG: ' own-org ', SENTRY_PROJECT: 'own-app', SENTRY_URL: 'https://sentry.example.com/' };
    expect(plugins({ ...ENV, ...own })[1][1]).toMatchObject({ organization: 'own-org', project: 'own-app', url: 'https://sentry.example.com/' });
    expect(plugins({ ...ENV, SENTRY_ORG: ' ', SENTRY_PROJECT: '', SENTRY_URL: ' ' })[1][1]).toMatchObject({
      organization: 'ansari-project-llc',
      project: 'ansari-app',
      url: 'https://sentry.io/',
    });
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

describe('the switches', () => {
  const swift = readFileSync(join(ROOT, 'plugins/crash-reporting/CrashReporting.swift'), 'utf8');
  const kotlin = readFileSync(join(ROOT, 'plugins/crash-reporting/CrashReporting.kt'), 'utf8');
  const lines = (names: string[], value: string) => names.map((name) => `options.${name} = ${value}`);

  it('iOS: everything the spec turns off is turned off by name', () => {
    const off = [
      'sendDefaultPii', 'enableAutoSessionTracking', 'sendClientReports', 'enableLogs', 'enableMetrics', 'enableMetricKit',
      'enableAppHangTracking', 'enableWatchdogTerminationTracking', 'attachScreenshot', 'attachViewHierarchy',
      'enableAutoPerformanceTracing', 'enableUserInteractionTracing', 'enableAutoBreadcrumbTracking', 'enableNetworkBreadcrumbs',
      'enableNetworkTracking', 'enableCaptureFailedRequests', 'enableSwizzling',
    ];
    const zero = ['sessionReplay.sessionSampleRate', 'sessionReplay.onErrorSampleRate', 'maxBreadcrumbs'];
    const none = ['configureProfiling', 'tracesSampleRate', 'tracesSampler'];
    const wanted = [...lines(off, 'false'), ...lines(zero, '0'), ...lines(none, 'nil')];
    expect(wanted.filter((line) => !swift.includes(`    ${line}\n`))).toEqual([]);
  });

  it('Android: the same', () => {
    const off = [
      'isSendDefaultPii', 'isEnableAutoSessionTracking', 'isSendClientReports', 'logs.isEnabled', 'metrics.isEnabled', 'isAnrEnabled',
      'isReportHistoricalAnrs', 'isEnableNdkAppHangTracking', 'isTombstoneEnabled', 'isReportHistoricalTombstones',
      'isAttachScreenshot', 'isAttachViewHierarchy', 'isEnableAutoActivityLifecycleTracing', 'isEnableUserInteractionTracing',
      'isEnableActivityLifecycleBreadcrumbs', 'isEnableAppLifecycleBreadcrumbs', 'isEnableAppComponentBreadcrumbs',
      'isEnableSystemEventBreadcrumbs', 'isEnableNetworkEventBreadcrumbs', 'isEnableUserInteractionBreadcrumbs',
    ];
    const none = [
      'sessionReplay.sessionSampleRate', 'sessionReplay.onErrorSampleRate', 'profilesSampleRate', 'profileSessionSampleRate',
      'tracesSampleRate', 'tracesSampler',
    ];
    const wanted = [...lines(off, 'false'), ...lines(none, 'null'), ...lines(['maxBreadcrumbs'], '0')];
    expect(wanted.filter((line) => !kotlin.includes(`    ${line}\n`))).toEqual([]);
  });

  it('Android: the DSN is the last option, so options that were set only in part do not start the SDK', () => {
    expect(kotlin).toMatch(/options\.dsn = "__DSN__"\n {2}\}\n/);
  });

  it('the guard counts by the native build number, after the deletion and around the start alone', () => {
    const order = (source: string, steps: string[]) => steps.map((step) => source.indexOf(step));
    for (const [source, steps] of [
      [swift, ['removeOldAppFiles(', '"CFBundleVersion"', '>= maxUnfinishedStarts { return }', 'write("\\(unfinished + 1)', '    startSentry()\n', 'removeItem(at: counter)']],
      [kotlin, ['removeOldAppFiles(', 'BuildConfig.VERSION_CODE', '>= MAX_UNFINISHED_STARTS) return', 'write(counter,', 'RNSentrySDK.init(', 'counter.delete()']],
    ] as const) {
      const found = order(source, [...steps]);
      expect(found).not.toContain(-1);
      expect(found).toEqual([...found].sort((a, b) => a - b));
      expect(source).not.toMatch(/updateId|EXUpdates|expo\.modules\.updates/);
    }
  });
});

describe('the fingerprint (P11)', () => {
  const copy = copyProject();
  afterAll(copy.remove);

  /** The two hashes with `env`, after `change`, which is undone. */
  async function hashes(env: Record<string, string>, change?: { file: string; text: string }) {
    const path = change && join(copy.project, change.file);
    const before = path && existsSync(path) ? readFileSync(path) : undefined;
    if (path) appendFileSync(path, change.text);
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

  it('changes with the DSN, the environment, and each native file and list; not with JavaScript', async () => {
    const base = await hashes(ENV);
    expect(await hashes(ENV)).toEqual(base);
    const differ = async (env: Record<string, string>, change?: { file: string; text: string }) => {
      const now = await hashes(env, change);
      return now.map((hash, index) => hash !== base[index]);
    };
    expect(await differ({})).toEqual([true, true]);
    expect(await differ({ ...ENV, EXPO_PUBLIC_SENTRY_DSN_NATIVE: DSN.replace('42', '43') })).toEqual([true, true]);
    expect(await differ({ ...ENV, EXPO_PUBLIC_ENVIRONMENT: 'production' })).toEqual([true, true]);
    for (const file of [
      'crash-reporting/CrashReporting.swift',
      'crash-reporting/CrashReporting.kt',
      'crash-reporting/EventScrub.swift',
      'crash-reporting/EventScrub.kt',
      'with-crash-reporting.js',
    ]) {
      expect(await differ(ENV, { file: `plugins/${file}`, text: '\n' }), file).toEqual([true, true]);
    }
    expect(await differ(ENV, { file: 'lib/sentry/names.json', text: '\n' })).toEqual([true, true]);
    expect(await differ(ENV, { file: 'index.ts', text: '// changed\n' })).toEqual([false, false]);
    expect(await hashes(ENV)).toEqual(base);
  }, 300_000);
});
