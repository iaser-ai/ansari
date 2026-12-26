/**
 * The phones' uploads, checked with real builds (#534, P8). Run by hand on a
 * Mac with Xcode, CocoaPods and the Android SDK, from this directory:
 *
 *   node scripts/check-phone-uploads.mjs [ios] [android] [update]
 *
 * It builds the app in a throwaway copy, against a stand-in for Sentry on this
 * machine that takes the uploads or refuses one kind of them, with a made-up
 * token. Each upload step must fail its build when it is refused and when there
 * is no token. The first run builds everything and takes several minutes; a
 * later one builds what changed.
 *
 * Run it after a change to plugins/, and after an upgrade of
 * @sentry/react-native or Expo.
 */
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { startSentryServer } from '../tests/fixtures/sentry-server.mjs';
import { build, built, generate, must, phoneCopy, run } from './phone-copy.mjs';

const TOKEN = 'made-up-upload-token-534';
const UNSET = Symbol('no token');
const DSN = { EXPO_PUBLIC_SENTRY_DSN_NATIVE: 'https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42', EXPO_PUBLIC_ENVIRONMENT: 'staging' };
const NO_DSN = { EXPO_PUBLIC_SENTRY_DSN_NATIVE: '', EXPO_PUBLIC_ENVIRONMENT: '' };
const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/;

const started = Date.now();
let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s ${name}${ok || !detail ? '' : `\n${detail}`}`);
}
const tail = ({ output }) => output.slice(-3000);

/** Runs `work` with the environment of a build against a server that answers so, and gives it what arrived. */
async function against(accept, { token = TOKEN } = {}, work) {
  const server = await startSentryServer({ accept });
  try {
    return await work({ SENTRY_URL: server.url, SENTRY_AUTH_TOKEN: token === UNSET ? undefined : token }, server);
  } finally {
    await server.close();
  }
}

/** Every file under a folder, without what a build leaves in a generated project. */
function filesIn(folder, skipped = /^(?:Pods|build|\.gradle|\.cxx|\.kotlin)$/) {
  const out = [];
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skipped.test(entry.name)) walk(join(path, entry.name));
      } else if (entry.isFile()) out.push(join(path, entry.name));
    }
  };
  walk(folder);
  return out;
}

/** The files that are a source map, or that hold the token. */
const mustNotBe = (folder, skipped) => filesIn(folder, skipped).filter((path) => path.endsWith('.map') || readFileSync(path).includes(TOKEN));

/** What must not be in the app or in the generated project; and the same search with both planted. */
function searchBuilt(system, what, folder, skipped) {
  const found = mustNotBe(folder, skipped);
  check(`${system}: ${what} holds no token and no source map (${filesIn(folder, skipped).length} files)`, found.length === 0, found.join('\n'));
  const planted = [join(folder, 'planted.js.map'), join(folder, 'planted.txt')];
  writeFileSync(planted[0], '{}');
  writeFileSync(planted[1], `a ${TOKEN} b`);
  const again = mustNotBe(folder, skipped).filter((path) => planted.includes(path));
  for (const path of planted) rmSync(path);
  check(`${system}: the same search finds both when they are planted there`, again.length === 2);
}

/** The debug ids of an uploaded source map bundle, which is a zip archive. */
async function idsInBundle({ content }) {
  const folder = mkdtempSync(join(tmpdir(), 'ansari-bundle-'));
  try {
    writeFileSync(join(folder, 'bundle.zip'), content);
    const { files } = JSON.parse(await must('unzip', ['-p', join(folder, 'bundle.zip'), 'manifest.json']));
    return [...new Set(Object.values(files).filter(({ type }) => type === 'source_map').map(({ headers }) => headers['debug-id']))];
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** The uploaded maps are of the bundle that is in the app: the bundle carries their id. */
async function checkMaps(system, files, bundle) {
  const maps = files.filter(({ kind }) => kind === 'maps');
  const ids = (await Promise.all(maps.map(idsInBundle))).flat();
  check(`${system}: the source map was uploaded, with the debug id of the app's bundle (${ids})`, ids.length === 1 && UUID.test(ids[0]) && readFileSync(bundle).includes(ids[0]), JSON.stringify(ids));
}

/** `sentry-cli` sends native sources as a bundle of its own, which begins with these letters. */
const checkNoSources = (system, files) =>
  check(`${system}: no native source file was uploaded`, files.every(({ kind, content }) => kind === 'maps' || content.subarray(0, 4).toString('latin1') !== 'SYSB'));

/** A build that must fail, and for the reason given: `said` is in its output. */
async function refusedBuild(name, app, system, accept, token, said, options) {
  const { result, received } = await against(accept, { token }, async (env, server) => ({
    result: await build(app, system, { ...DSN, ...env }, options),
    received: server.files.map(({ kind }) => kind),
  }));
  const missing = said.filter((text) => !result.output.includes(text));
  check(`${system}: ${name} fails the build`, result.status !== 0 && missing.length === 0, `exit ${result.status}, not said: ${missing}\n${tail(result)}`);
  return received;
}

/** The build that is taken: what the server received from it. */
async function checkRelease(app, system) {
  await generate(app, system, DSN);
  const result = await against(true, {}, async (env, server) => {
    const release = await build(app, system, { ...DSN, ...env });
    check(`${system}: a release build succeeds when Sentry takes the uploads`, release.status === 0, tail(release));
    check(`${system}: its output does not hold the token`, !release.output.includes(TOKEN));
    return server.files;
  });
  checkNoSources(system, result);
  return result;
}

async function checkOthers(app, system) {
  await against(true, { token: UNSET }, async (env, server) => {
    const debug = await build(app, system, { ...DSN, ...env }, { configuration: 'Debug' });
    check(`${system}: a development build with a DSN needs no token and uploads nothing`, debug.status === 0 && server.requests.length === 0, `${server.requests.length} requests\n${tail(debug)}`);
    await generate(app, system, NO_DSN);
    const release = await build(app, system, { ...NO_DSN, ...env });
    check(`${system}: a release build without a DSN needs no token and uploads nothing`, release.status === 0 && server.requests.length === 0, `${server.requests.length} requests\n${tail(release)}`);
  });
}

// --- iOS ---

/** Our symbol step alone, as Xcode runs it. */
async function symbolStep(app, env) {
  const ios = join(app, 'ios');
  const project = readFileSync(join(ios, 'Ansari.xcodeproj', 'project.pbxproj'), 'utf8');
  const step = [...project.matchAll(/shellScript = ("(?:[^"\\]|\\[^])*");/g)]
    .map(([, text]) => JSON.parse(text.replaceAll('\n', '\\n').replaceAll('\t', '\\t')))
    .find((text) => text.includes('sentry-xcode-debug-files.sh'));
  const products = built(app, 'ios');
  return run('/bin/sh', ['-c', step], {
    cwd: ios,
    env: { PROJECT_DIR: ios, CONFIGURATION: 'Release', DERIVED_FILE_DIR: products, DWARF_DSYM_FOLDER_PATH: products, DWARF_DSYM_FILE_NAME: 'Ansari.app.dSYM', ...env },
  });
}

async function checkIos() {
  const app = await phoneCopy('ios');
  const uploaded = await checkRelease(app, 'ios');
  const bundle = join(built(app, 'ios'), 'Ansari.app');
  await checkMaps('ios', uploaded, join(bundle, 'main.jsbundle'));
  const own = UUID.exec((await must('dwarfdump', ['--uuid', join(bundle, 'Ansari')])).toLowerCase())?.[0];
  check(`ios: the app's symbols were uploaded (${own})`, uploaded.some(({ kind, id }) => kind === 'symbols' && id === own), JSON.stringify(uploaded.map(({ name, id }) => [name, id])));
  searchBuilt('ios', 'the app', bundle, /^$/);
  searchBuilt('ios', 'the generated project', join(app, 'ios'));

  await against(true, {}, async (env) => {
    const step = await symbolStep(app, env);
    check('ios: the symbol step alone succeeds when Sentry takes the symbols', step.status === 0, tail(step));
  });
  await against(false, {}, async (env) => {
    const step = await symbolStep(app, env);
    check('ios: the symbol step alone fails when it is refused', step.status !== 0 && step.output.includes('Invalid token'), tail(step));
  });
  await against(true, { token: UNSET }, async (env) => {
    const step = await symbolStep(app, env);
    check('ios: the symbol step alone fails without a token', step.status !== 0 && step.output.includes('Auth token is required'), tail(step));
  });
  await against(true, { token: '' }, async (env) => {
    const step = await symbolStep(app, env);
    check('ios: the symbol step alone fails with an empty token', step.status !== 0 && step.output.includes('Invalid token'), tail(step));
  });
  await refusedBuild('a refused source map', app, 'ios', (kind) => kind !== 'maps', TOKEN, ['No maps here']);
  const others = await refusedBuild('refused symbols alone', app, 'ios', (kind) => kind !== 'symbols', TOKEN, ['No symbols here', 'the debug symbols were not uploaded']);
  check('ios: in that build the source map was taken, so the symbol step failed it', others.includes('maps'));
  await refusedBuild('no token', app, 'ios', true, UNSET, ['Auth token is required']);
  await checkOthers(app, 'ios');
}

// --- Android ---

/**
 * The same search in the APK. It is not unpacked for this: it has names that
 * differ only in case, which one folder on a Mac cannot hold.
 */
async function searchApk(apk, folder) {
  const search = async (file) => ({
    maps: (await must('unzip', ['-Z1', file])).split('\n').filter((name) => name.endsWith('.map')),
    token: (await must('unzip', ['-p', file])).includes(TOKEN),
  });
  const found = await search(apk);
  check('android: the app holds no token and no source map', found.maps.length === 0 && !found.token, JSON.stringify(found));
  const copy = join(folder, 'planted.apk');
  copyFileSync(apk, copy);
  writeFileSync(join(folder, 'planted.js.map'), '{}');
  writeFileSync(join(folder, 'planted.txt'), `a ${TOKEN} b`);
  await must('zip', ['-q', copy, 'planted.js.map', 'planted.txt'], { cwd: folder });
  const again = await search(copy);
  check('android: the same search finds both when they are planted there', again.maps.join() === 'planted.js.map' && again.token);
}

/**
 * Gradle's upload tasks. The mapping file's is not run again for a file that
 * was sent before, so a refusal would not be seen without asking for it.
 */
const ANDROID_UPLOADS = {
  maps: ':app:createBundleReleaseJsAndAssets_SentryUpload_',
  mapping: ':app:uploadSentryProguardMappingsRelease',
  symbols: ':app:uploadSentryNativeSymbolsForRelease',
};

async function checkAndroid() {
  const app = await phoneCopy('android');
  const uploaded = await checkRelease(app, 'android');
  const unpacked = mkdtempSync(join(tmpdir(), 'ansari-apk-'));
  try {
    const apk = join(built(app, 'android'), 'app-release.apk');
    await must('unzip', ['-q', apk, 'assets/*', 'lib/*', '-d', unpacked]);
    await checkMaps('android', uploaded, join(unpacked, 'assets', 'index.android.bundle'));
    const libraries = readdirSync(join(unpacked, 'lib', 'arm64-v8a'));
    const names = uploaded.filter(({ kind }) => kind === 'symbols').map(({ name }) => basename(name));
    const missing = libraries.filter((name) => !names.includes(name));
    check(`android: the symbols of every C and C++ library in the app were uploaded (${libraries.length})`, libraries.length > 0 && missing.length === 0, `missing: ${missing}`);
    const meta = readFileSync(join(unpacked, 'assets', 'sentry-debug-meta.properties'), 'utf8');
    const id = /ProguardUuids=(\S+)/.exec(meta)?.[1];
    const mapping = uploaded.filter(({ kind }) => kind === 'mapping');
    check(`android: the mapping file was uploaded under the id that the app carries (${id})`, Boolean(id) && mapping.some(({ name }) => name.includes(id)), JSON.stringify(mapping.map(({ name }) => name)));
    await searchApk(apk, unpacked);
  } finally {
    rmSync(unpacked, { recursive: true });
  }
  searchBuilt('android', 'the generated project', join(app, 'android'));

  const again = { rerun: [ANDROID_UPLOADS.mapping, ANDROID_UPLOADS.symbols] };
  for (const [name, kind] of [['a refused source map', 'maps'], ['a refused mapping file', 'mapping'], ['refused symbols alone', 'symbols']]) {
    await refusedBuild(name, app, 'android', (one) => one !== kind, TOKEN, [`No ${kind} here`, `Execution failed for task '${ANDROID_UPLOADS[kind]}`], again);
  }
  const each = Object.values(ANDROID_UPLOADS).map((task) => `Execution failed for task '${task}`);
  await refusedBuild('no token, which each of the three steps refuses,', app, 'android', true, UNSET, ['Auth token is required', ...each], again);
  await checkOthers(app, 'android');
}

// --- The update ---

/** The tool that the update job runs, on an update exported as that job does. */
async function checkUpdate() {
  const app = await phoneCopy('update');
  const dist = join(app, 'dist');
  await must('npx', ['expo', 'export', '--platform', 'ios', '--platform', 'android', '--source-maps', 'external', '--output-dir', dist], { cwd: app, env: { CI: '1', EXPO_NO_TELEMETRY: '1', ...DSN } });
  const sdk = dirname(createRequire(join(app, 'package.json')).resolve('@sentry/react-native/package.json'));
  const upload = (env) => run(process.execPath, [join(sdk, 'scripts', 'expo-upload-sourcemaps.js'), dist], { cwd: app, env: { ...DSN, ...env } });
  await against(true, {}, async (env, { files }) => {
    const result = await upload(env);
    check("update: the upload succeeds when Sentry takes it", result.status === 0, tail(result));
    const ids = (await Promise.all(files.map(idsInBundle))).flat();
    const bundles = filesIn(dist, /^$/).filter((path) => path.endsWith('.hbc'));
    check(`update: both bundles' maps were uploaded, with the ids they carry (${ids})`, bundles.length === 2 && ids.length === 2 && bundles.every((path) => ids.some((id) => readFileSync(path).includes(id))), `${bundles} ${ids}`);
  });
  await against(false, {}, async (env) => {
    const result = await upload(env);
    check('update: a refused upload fails', result.status !== 0 && result.output.includes('sentry-cli exited with status 1'), tail(result));
  });
  await against(true, { token: UNSET }, async (env) => {
    const result = await upload(env);
    check('update: no token fails', result.status !== 0 && result.output.includes('SENTRY_AUTH_TOKEN environment variable must be set'), tail(result));
  });
}

const CHECKS = { ios: checkIos, android: checkAndroid, update: checkUpdate };
const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !(name in CHECKS));
if (unknown.length > 0) {
  console.error(`usage: node scripts/check-phone-uploads.mjs [${Object.keys(CHECKS).join('] [')}]`);
  process.exit(2);
}
// Side by side: each has a copy of its own.
const done = await Promise.allSettled((asked.length > 0 ? asked : Object.keys(CHECKS)).map((name) => CHECKS[name]()));
for (const { status, reason } of done) if (status === 'rejected') check(`the check itself: ${reason.stack ?? reason}`, false);
console.log(failures === 0 ? 'check-phone-uploads: ok' : `check-phone-uploads: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
