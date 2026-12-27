/**
 * A throwaway copy of this repository in which the phones' release builds are
 * made (#534), so that no generated project, planted failure or build output
 * is ever in the working tree. Used by the checks that are run by hand on a
 * Mac: check-phone-uploads.mjs and check-sentry-phone.mjs.
 *
 * The copy stays, so that the next run builds only what changed. It takes this
 * app's files as they are now, committed or not; the rest is the last commit.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = join(APP, '..', '..');
const MARK = '.ansari-phone-copy';

/**
 * This process' environment without what a developer may have set for Sentry:
 * no build or tool started here may reach the real one, or take its settings.
 */
export function cleanEnv() {
  const own = /^SENTRY_|^EXPO_PUBLIC_SENTRY_|^EXPO_PUBLIC_ENVIRONMENT$/;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !own.test(name)));
}

/** Runs a program to its end: `{ status, output }`, with both streams in `output`. An undefined variable is unset. */
export function run(command, args, { cwd, env = {}, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...cleanEnv(), ...env }, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, output: Buffer.concat(chunks).toString('utf8') }));
    if (input !== undefined) child.stdin.end(input);
  });
}

/** The same, for a step that has to work. */
export async function must(command, args, options) {
  const result = await run(command, args, options);
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(' ')} failed:\n${result.output.slice(-4000)}`);
  return result.output;
}

/**
 * One copy per system, so that they can be built side by side.
 *
 * @param {'ios' | 'android' | 'update'} system
 * @returns {Promise<string>} the app's folder in it
 */
export async function phoneCopy(system) {
  const copy = join(tmpdir(), `ansari-phone-copy-${system}`);
  if (!existsSync(copy)) {
    await must('git', ['clone', '--quiet', '--no-checkout', REPO, copy]);
    writeFileSync(join(copy, '.git', MARK), '');
  }
  if (!existsSync(join(copy, '.git', MARK))) throw new Error(`${copy} was not made by this script. Remove it.`);
  const head = (await must('git', ['rev-parse', 'HEAD'], { cwd: REPO })).trim();
  await must('git', ['fetch', '--quiet', REPO, 'HEAD'], { cwd: copy });
  await must('git', ['checkout', '--quiet', '--force', '--detach', head], { cwd: copy });
  // Not what git ignores: the packages, the generated projects and the builds.
  await must('git', ['clean', '-fdq'], { cwd: copy });
  const app = join(copy, 'apps', 'frontend');
  const listed = await must('git', ['ls-files', '-co', '--exclude-standard', '.'], { cwd: APP });
  const files = listed.split('\n').filter((file) => file && existsSync(join(APP, file)));
  await must('rsync', ['-a', '--files-from=-', '.', `${app}/`], { cwd: APP, input: files.join('\n') });
  await must('pnpm', ['install', '--frozen-lockfile', '--prefer-offline', '--filter', 'ansari-frontend...'], { cwd: copy });
  await must('pnpm', ['run', 'gen:types'], { cwd: app });
  return app;
}

/**
 * A home folder for the builds. `sentry-cli` takes a token and an address from
 * `.sentryclirc` in the home folder, so with the developer's own a build could
 * reach the real Sentry. What the build tools keep there stays where it is.
 */
const HOME = join(tmpdir(), 'ansari-phone-home');
export function ownHome() {
  mkdirSync(HOME, { recursive: true });
  rmSync(join(HOME, '.sentryclirc'), { force: true });
  const own = (name, folder) => process.env[name] ?? join(homedir(), folder);
  return {
    HOME,
    GRADLE_USER_HOME: own('GRADLE_USER_HOME', '.gradle'),
    ANDROID_USER_HOME: own('ANDROID_USER_HOME', '.android'),
    CP_HOME_DIR: own('CP_HOME_DIR', '.cocoapods'),
    CP_CACHE_DIR: own('CP_CACHE_DIR', join('Library', 'Caches', 'CocoaPods')),
  };
}

/** The values that name the Sentry project of a build here: a stand-in on this machine, whose address each upload is given. */
export const ownProject = (dsnProject) => ({ SENTRY_ORG: 'made-up-org', SENTRY_PROJECT: 'made-up-app', SENTRY_URL: 'http://127.0.0.1:1/', SENTRY_DSN_PROJECT: dsnProject });

/** What every build here has in its environment, beside what `run` leaves of the developer's own. */
export const BUILD_ENV = {
  ...ownHome(),
  CI: '1',
  EXPO_NO_TELEMETRY: '1',
  LANG: 'en_US.UTF-8',
  EXPO_PUBLIC_API_URL: 'http://127.0.0.1:9997',
  EXPO_PUBLIC_AUTH_URL: 'http://127.0.0.1:9997',
  JAVA_HOME: process.env.JAVA_HOME ?? '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
  ANDROID_HOME: process.env.ANDROID_HOME ?? join(homedir(), 'Library', 'Android', 'sdk'),
};

/** Generates the native project afresh, and for iOS installs its pods. */
export async function generate(app, system, env) {
  await must('npx', ['expo', 'prebuild', '--no-install', '--clean', '--platform', system], { cwd: app, env: { ...BUILD_ENV, ...env } });
  if (system === 'ios') await must('pod', ['install'], { cwd: join(app, 'ios'), env: { ...BUILD_ENV, ...env } });
}

/** Beside the copy, which is cleaned before each run. */
const iosBuild = (app) => join(app, '..', '..', '..', 'ansari-phone-build-ios');

/** Where a system's build leaves the app. */
export const built = (app, system, configuration = 'Release') =>
  system === 'ios'
    ? join(iosBuild(app), 'Build', 'Products', `${configuration}-iphonesimulator`)
    : join(app, 'android', 'app', 'build', 'outputs', 'apk', configuration.toLowerCase());

/**
 * Builds what `generate` made, for a Simulator or an arm64 phone. Does not
 * throw when the build fails. `rerun` names Gradle tasks to run again although
 * nothing changed for them; the build then goes on after one that fails, so
 * that each is seen. `more` is for Gradle.
 */
export function build(app, system, env, { configuration = 'Release', rerun = [], more = [] } = {}) {
  const all = { ...BUILD_ENV, ...env };
  if (system === 'ios') {
    return run(
      'xcodebuild',
      ['-workspace', 'ios/Ansari.xcworkspace', '-scheme', 'Ansari', '-configuration', configuration, '-sdk', 'iphonesimulator',
        '-derivedDataPath', iosBuild(app), 'ARCHS=arm64', 'ONLY_ACTIVE_ARCH=YES', 'CODE_SIGNING_ALLOWED=NO', 'build'],
      { cwd: app, env: all },
    );
  }
  // The SDK deletes the source map after the upload, and Gradle would then
  // not bundle again: a second build would have nothing to upload.
  const bundle = configuration === 'Release' ? [':app:createBundleReleaseJsAndAssets', '--rerun'] : [];
  // More than the project's own limit: one Gradle process makes all of these builds.
  const memory = '-Dorg.gradle.jvmargs=-Xmx4g -XX:MaxMetaspaceSize=1g';
  return run('./gradlew', [...bundle, ...rerun.flatMap((task) => [task, '--rerun']), ...(rerun.length > 0 ? ['--continue'] : []), `:app:assemble${configuration}`, '-PreactNativeArchitectures=arm64-v8a', '--console=plain', memory, ...more], {
    cwd: join(app, 'android'),
    env: all,
  });
}

/** Exports an update for these systems to `dist`, as the job that publishes one does. */
export const exportUpdate = (app, dist, systems, env) =>
  must('npx', ['expo', 'export', ...systems.flatMap((system) => ['--platform', system]), '--source-maps', 'external', '--output-dir', dist], { cwd: app, env: { ...BUILD_ENV, ...env } });

/** Runs the tool with which that job uploads its source maps. */
export function uploadUpdate(app, dist, env) {
  const sdk = dirname(createRequire(join(app, 'package.json')).resolve('@sentry/react-native/package.json'));
  return run(process.execPath, [join(sdk, 'scripts', 'expo-upload-sourcemaps.js'), dist], { cwd: app, env: { ...ownHome(), ...env } });
}

/** The debug ids of an uploaded source map bundle, which is a zip archive. */
export async function idsInBundle({ content }) {
  const folder = mkdtempSync(join(tmpdir(), 'ansari-bundle-'));
  try {
    writeFileSync(join(folder, 'bundle.zip'), content);
    const { files } = JSON.parse(await must('unzip', ['-p', join(folder, 'bundle.zip'), 'manifest.json']));
    return [...new Set(Object.values(files).filter(({ type }) => type === 'source_map').map(({ headers }) => headers['debug-id']))];
  } finally {
    rmSync(folder, { recursive: true });
  }
}
