// The native side of crash reporting (#534). No native code of ours: JavaScript
// starts Sentry (lib/sentry/phone-client.ts). This plugin writes into Android's
// manifest what JavaScript cannot turn off, and holds the upload steps.
// app.config.ts adds it only with a DSN.
//
// An entry that cannot be put in place fails the build, and so does an upload
// step that the SDK's own plugin left out: it only warns. This plugin is listed
// before that one, because Expo runs the last one's changes first.
const { AndroidConfig, withAndroidManifest, withAppBuildGradle, withProjectBuildGradle, withXcodeProject } = require('expo/config-plugins');

/**
 * Sets each of `names` to false on the application, once. One that is there
 * already with another value, or twice, was put there by something else.
 */
function turnOff(manifest, names) {
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  const entries = (application['meta-data'] ??= []);
  for (const name of names) {
    const found = entries.filter((entry) => entry.$['android:name'] === name);
    if (found.length === 0) entries.push({ $: { 'android:name': name, 'android:value': 'false' } });
    else if (found.length > 1 || found[0].$['android:value'] !== 'false') {
      throw new Error(`Crash reporting: ${name} is in the Android manifest already, and not once with the value false.`);
    }
  }
  return manifest;
}

/** `text` must be in `source` exactly once: the SDK's plugin only warns when it could not add it. */
function requireOnce(source, text, where) {
  const count = source.split(text).length - 1;
  if (count !== 1) throw new Error(`Crash reporting: "${text}" is in ${where} ${count} times, not once. Its uploads are not in place.`);
}

const SYMBOL_STEP = 'sentry-xcode-debug-files.sh';

/**
 * The SDK's step for the iOS symbols prints a refused upload and then ends as
 * if it had worked, and after a wait it uploads whatever symbols are there. This
 * one succeeds only when the app's own symbols were complete before the upload
 * and are among the files that Sentry took or had, or when this build has
 * nothing to upload.
 */
function failingSymbolStep(step) {
  return `sdk_step() {
${step}
}
output=$(sdk_step 2>&1)
status=$?
printf '%s\\n' "$output"
[ $status -eq 0 ] || exit $status
says() { printf '%s\\n' "$output" | grep -qE "$1"; }
says '^(Skipping debug files upload for |SENTRY_DISABLE_AUTO_UPLOAD=true, )' && exit 0
if ! says '^output: sentry-cli - ' || says 'Found 0 debug information files'; then
  echo "error: crash reporting: the debug symbols were not uploaded"
  exit 1
fi
if ! says '^Verified main app dSYM is complete: '; then
  echo "error: crash reporting: the app's own debug symbols were not ready for the upload"
  exit 1
fi
says '^output: sentry-cli - > Nothing to upload, all files are on the server' && exit 0
printf '%s\\n' "$output" | grep '^output: sentry-cli -   UPLOADED ' | grep -qF "($DWARF_DSYM_FILE_NAME/" && exit 0
echo "error: crash reporting: the app's own debug symbols are not among the uploaded files"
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

/** `off`: the manifest entries. A property, and so part of the fingerprint. */
function withCrashReporting(config, { off }) {
  config = withXcodeProject(config, (mod) => {
    changeXcodeSteps(mod.modResults);
    return mod;
  });
  config = withAndroidManifest(config, (mod) => {
    turnOff(mod.modResults, off);
    return mod;
  });
  const checked = (kind, where) => (mod) => {
    for (const text of GRADLE_STEPS[kind]) requireOnce(mod.modResults.contents, text, where);
    return mod;
  };
  config = withAppBuildGradle(config, checked('app', 'android/app/build.gradle'));
  return withProjectBuildGradle(config, checked('project', 'android/build.gradle'));
}

module.exports = withCrashReporting;
module.exports.failingSymbolStep = failingSymbolStep;
module.exports.requireOnce = requireOnce;
module.exports.turnOff = turnOff;
