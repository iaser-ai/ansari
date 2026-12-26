// The native half of crash reporting (#534): writes the Swift and Kotlin files
// in crash-reporting/ into the generated projects and starts them at launch.
// app.config.ts adds this plugin only with a DSN, and checks the values.
//
// A start that cannot be put in place fails the build, and so does an upload
// step that the SDK's own plugin left out: it only warns. This plugin is listed
// before that one, because Expo runs the last one's changes first.
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const {
  AndroidConfig,
  IOSConfig,
  withAppBuildGradle,
  withAppDelegate,
  withDangerousMod,
  withMainApplication,
  withProjectBuildGradle,
  withXcodeProject,
} = require('expo/config-plugins');

const SOURCES = join(__dirname, 'crash-reporting');
const NAMES = join(__dirname, '..', 'lib', 'sentry', 'names.json');
/** The native files, with the values that go into each. */
const SWIFT = { 'CrashReporting.swift': ['DSN', 'ENVIRONMENT'], 'EventScrub.swift': ['NAMES'] };
const KOTLIN = { 'CrashReporting.kt': ['PACKAGE', 'DSN', 'ENVIRONMENT'], 'EventScrub.kt': ['PACKAGE', 'NAMES'] };
/** Everything the generated native code is made from. */
const INPUTS = [
  __filename,
  ...Object.keys({ ...SWIFT, ...KOTLIN }).map((file) => join(SOURCES, file)),
  NAMES,
];

/**
 * One hash over those files. It is one of the plugin's properties, and so part
 * of the fingerprint: an update never reaches a build with other native rules.
 */
function sourcesHash() {
  const hash = createHash('sha256');
  for (const file of INPUTS) hash.update(createHash('sha256').update(readFileSync(file)).digest());
  return hash.digest('hex');
}

/**
 * What scripts/check-native-scrub.mjs compared when it wrote checked.json, as
 * it is now: the hash of each file, and the version of the SDK.
 */
function checkedNow() {
  const app = join(__dirname, '..');
  const files = [
    ...Object.keys({ ...SWIFT, ...KOTLIN }).map((file) => `plugins/crash-reporting/${file}`),
    'lib/sentry/names.json',
    'tests/fixtures/scrub-cases.json',
  ];
  const hash = (file) => createHash('sha256').update(readFileSync(join(app, file))).digest('hex');
  const sdk = JSON.parse(readFileSync(join(app, 'node_modules/@sentry/react-native/package.json'), 'utf8'));
  return { sdk: sdk.version, files: Object.fromEntries(files.map((file) => [file, hash(file)])) };
}

/** The source with each `__NAME__` replaced; each must be in it exactly once. */
function fill(source, values) {
  let out = source;
  for (const [name, value] of Object.entries(values)) {
    const parts = out.split(`__${name}__`);
    if (parts.length !== 2) throw new Error(`Crash reporting: __${name}__ is in the native file ${parts.length - 1} times, not once.`);
    out = parts.join(value);
  }
  return out;
}

/** `line` on its own line after `anchor`, or before it. Does nothing the second time. */
function insertLine(source, { anchor, line, before = false }, where) {
  const count = (text) => source.split('\n').filter((one) => one === text).length;
  if (count(anchor) !== 1) {
    throw new Error(`Crash reporting: "${anchor.trim()}" is in ${where} ${count(anchor)} times, not once. The native start was not added.`);
  }
  if (count(line) > 1) throw new Error(`Crash reporting: ${where} starts it ${count(line)} times.`);
  if (count(line) === 1) return source;
  const pair = before ? [line, anchor] : [anchor, line];
  return source.split('\n').flatMap((one) => (one === anchor ? pair : [one])).join('\n');
}

const IOS_START = {
  anchor: '    let delegate = ReactNativeDelegate()',
  line: '    CrashReporting.start()',
  before: true,
};
const ANDROID_START = { anchor: '    super.onCreate()', line: '    CrashReporting.start(this)' };

/** `text` must be in `source` exactly once: the SDK's plugin only warns when it could not add it. */
function requireOnce(source, text, where) {
  const count = source.split(text).length - 1;
  if (count !== 1) throw new Error(`Crash reporting: "${text}" is in ${where} ${count} times, not once. Its uploads are not in place.`);
}

const SYMBOL_STEP = 'sentry-xcode-debug-files.sh';

/**
 * The SDK's step for the iOS symbols prints a refused upload and then ends as
 * if it had worked. This one succeeds only when that step says that it
 * uploaded, or that this build has nothing to upload.
 */
function failingSymbolStep(step) {
  return `sdk_step() {
${step}
}
output=$(sdk_step 2>&1)
status=$?
printf '%s\\n' "$output"
[ $status -eq 0 ] || exit $status
if printf '%s\\n' "$output" | grep -q 'Found 0 debug information files'; then
  echo "error: crash reporting: no debug symbols were found to upload"
  exit 1
fi
printf '%s\\n' "$output" | grep -qE '^(output: sentry-cli - |Skipping debug files upload for |SENTRY_DISABLE_AUTO_UPLOAD=true, )' && exit 0
echo "error: crash reporting: the debug symbols were not uploaded"
exit 1`;
}

/** Puts it in place of the SDK's, and checks that the bundle step uploads the source map. */
function changeXcodeSteps(project) {
  const phases = Object.values(project.hash.project.objects.PBXShellScriptBuildPhase ?? {}).filter((one) => one.shellScript);
  requireOnce(phases.map((one) => one.shellScript).join('\n'), '/scripts/sentry-xcode.sh', 'the Xcode project');
  const steps = phases.filter((one) => one.shellScript.includes(SYMBOL_STEP));
  if (steps.length !== 1) {
    throw new Error(`Crash reporting: the Xcode project has ${steps.length} steps with ${SYMBOL_STEP}, not one. A failed upload would go unnoticed.`);
  }
  steps[0].shellScript = JSON.stringify(failingSymbolStep(JSON.parse(steps[0].shellScript)));
}

/** What the SDK's plugin adds to the two Gradle files: the source map, the mapping file and the native symbols. */
const GRADLE_STEPS = {
  app: ['sentry.gradle.kts"', 'apply plugin: "io.sentry.android.gradle"', 'autoUploadProguardMapping = shouldSentryAutoUpload()', 'uploadNativeSymbols = shouldSentryAutoUpload()', 'includeNativeSources = false'],
  project: ['io.sentry:sentry-android-gradle-plugin:'],
};

/** The one list of names, as the lines of a Swift or Kotlin list. */
function nameLines() {
  const names = JSON.parse(readFileSync(NAMES, 'utf8')).flatMap((group) => group.names);
  // Kotlin reads a dollar sign in a string; Swift does not know it escaped.
  const wrong = names.filter((name) => !/^[A-Za-z0-9_$+ ]+$/.test(name));
  if (names.length === 0 || wrong.length > 0) throw new Error(`Crash reporting: names.json has names that cannot be written: ${wrong.join(', ')}`);
  return { swift: names.map((name) => `"${name}",`).join('\n    '), kotlin: names.map((name) => `"${name.replaceAll('$', '\\$')}",`).join('\n    ') };
}

function writeFiles(files, folder, values) {
  mkdirSync(folder, { recursive: true });
  for (const [file, names] of Object.entries(files)) {
    const own = Object.fromEntries(names.map((name) => [name, values[name]]));
    writeFileSync(join(folder, file), fill(readFileSync(join(SOURCES, file), 'utf8'), own));
  }
}

const writeSwift = (folder, values) => writeFiles(SWIFT, folder, { ...values, NAMES: nameLines().swift });
const writeKotlin = (folder, values) => writeFiles(KOTLIN, folder, { ...values, NAMES: nameLines().kotlin });

function withCrashReporting(config, { dsn, environment }) {
  const values = { DSN: dsn, ENVIRONMENT: environment };

  config = withDangerousMod(config, [
    'ios',
    (mod) => {
      writeSwift(join(mod.modRequest.platformProjectRoot, mod.modRequest.projectName), values);
      return mod;
    },
  ]);
  config = withXcodeProject(config, (mod) => {
    const group = mod.modRequest.projectName;
    for (const file of Object.keys(SWIFT)) {
      mod.modResults = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath: `${group}/${file}`,
        groupName: group,
        project: mod.modResults,
      });
    }
    changeXcodeSteps(mod.modResults);
    return mod;
  });
  config = withAppDelegate(config, (mod) => {
    mod.modResults.contents = insertLine(mod.modResults.contents, IOS_START, 'the app delegate');
    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    (mod) => {
      const name = AndroidConfig.Package.getPackage(mod);
      if (!name) throw new Error('Crash reporting: the app config has no android.package.');
      const folder = join(mod.modRequest.platformProjectRoot, 'app/src/main/java', ...name.split('.'));
      writeKotlin(folder, { ...values, PACKAGE: name });
      return mod;
    },
  ]);
  const checked = (kind, where) => (mod) => {
    for (const text of GRADLE_STEPS[kind]) requireOnce(mod.modResults.contents, text, where);
    return mod;
  };
  config = withAppBuildGradle(config, checked('app', 'android/app/build.gradle'));
  config = withProjectBuildGradle(config, checked('project', 'android/build.gradle'));
  return withMainApplication(config, (mod) => {
    mod.modResults.contents = insertLine(mod.modResults.contents, ANDROID_START, 'MainApplication');
    return mod;
  });
}

module.exports = withCrashReporting;
module.exports.ANDROID_START = ANDROID_START;
module.exports.IOS_START = IOS_START;
module.exports.checkedNow = checkedNow;
module.exports.failingSymbolStep = failingSymbolStep;
module.exports.fill = fill;
module.exports.insertLine = insertLine;
module.exports.requireOnce = requireOnce;
module.exports.sourcesHash = sourcesHash;
module.exports.writeKotlin = writeKotlin;
module.exports.writeSwift = writeSwift;
