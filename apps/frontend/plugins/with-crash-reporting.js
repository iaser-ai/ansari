// The native half of crash reporting (#534): writes the Swift and Kotlin files
// in crash-reporting/ into the generated projects and starts them at launch.
// app.config.ts adds this plugin only with a DSN, and checks the values.
//
// A start that cannot be put in place fails the build. The SDK's own plugin
// only warns then.
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const {
  AndroidConfig,
  IOSConfig,
  withAppDelegate,
  withDangerousMod,
  withMainApplication,
  withXcodeProject,
} = require('expo/config-plugins');

const SOURCES = join(__dirname, 'crash-reporting');
const SWIFT = ['CrashReporting.swift'];
const KOTLIN = ['CrashReporting.kt'];
/** Everything the generated native code is made from. */
const INPUTS = [
  __filename,
  ...[...SWIFT, ...KOTLIN].map((file) => join(SOURCES, file)),
  join(__dirname, '..', 'lib', 'sentry', 'names.json'),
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

function writeFiles(files, folder, values) {
  mkdirSync(folder, { recursive: true });
  for (const file of files) {
    writeFileSync(join(folder, file), fill(readFileSync(join(SOURCES, file), 'utf8'), values));
  }
}

function withCrashReporting(config, { dsn, environment }) {
  const values = { DSN: dsn, ENVIRONMENT: environment };

  config = withDangerousMod(config, [
    'ios',
    (mod) => {
      writeFiles(SWIFT, join(mod.modRequest.platformProjectRoot, mod.modRequest.projectName), values);
      return mod;
    },
  ]);
  config = withXcodeProject(config, (mod) => {
    const group = mod.modRequest.projectName;
    for (const file of SWIFT) {
      mod.modResults = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath: `${group}/${file}`,
        groupName: group,
        project: mod.modResults,
      });
    }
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
      writeFiles(KOTLIN, folder, { ...values, PACKAGE: name });
      return mod;
    },
  ]);
  return withMainApplication(config, (mod) => {
    mod.modResults.contents = insertLine(mod.modResults.contents, ANDROID_START, 'MainApplication');
    return mod;
  });
}

module.exports = withCrashReporting;
module.exports.ANDROID_START = ANDROID_START;
module.exports.IOS_START = IOS_START;
module.exports.fill = fill;
module.exports.insertLine = insertLine;
module.exports.sourcesHash = sourcesHash;
