/**
 * Holds the native scrubs to the JavaScript one (#534):
 *
 *   node scripts/check-native-scrub.mjs
 *
 * Run it by hand on a Mac after a change to EventScrub.swift, EventScrub.kt,
 * CrashReporting.swift, CrashReporting.kt, lib/sentry/names.json or
 * tests/fixtures/scrub-cases.json, and after an upgrade of
 * @sentry/react-native. CI has neither toolchain: tests/native-scrub-checked
 * .test.ts fails there until this has run and its record is committed.
 *
 * It writes the two scrubs as a build would, compiles each against the SDK the
 * app uses, and runs the shared cases through the SDK's own event types. No
 * device is needed. Only when all three scrubs agree does it write the record,
 * plugins/crash-reporting/checked.json.
 *
 * Needs Xcode's command line tools, the iOS SDK's download (left in the cache
 * by any `pod install` of this app), and a Java 17 or later (JAVA_HOME, else
 * Android Studio's).
 */
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';

const require = createRequire(import.meta.url);
const { checkedNow, writeKotlin, writeSwift } = require('../plugins/with-crash-reporting.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..');
const RECORD = join(APP, 'plugins', 'crash-reporting', 'checked.json');
const run = promisify(execFile);

/**
 * What a system's event type has no place for, so a case for both systems
 * cannot show it there. Each is a path without the lists' indexes.
 */
const LACKS = {
  ios: [
    // sentry-cocoa writes a platform of its own; see compare().
    'platform',
    'exception.values.stacktrace.frames.abs_path',
    'debug_meta.images.arch',
    'debug_meta.images.code_id',
    'debug_meta.images.debug_file',
    'debug_meta.images.uuid',
    'debug_meta.images.note',
  ],
  android: [],
};

/** @returns {string} the one match of `pattern` in a file of the phone's SDK */
function fromSdk(file, pattern) {
  const found = pattern.exec(readFileSync(join(APP, 'node_modules', '@sentry', 'react-native', file), 'utf8'))?.[1];
  if (!found) throw new Error(`No version of the native SDK found in @sentry/react-native/${file}.`);
  return found;
}

async function swift(folder, input) {
  const version = fromSdk('RNSentry.podspec', /sentry_cocoa_version = '([^']+)'/);
  const cache = process.env.SENTRY_XCFRAMEWORK_CACHE_DIR ?? join(homedir(), 'Library/Caches/sentry-react-native/xcframeworks');
  const framework = join(cache, version, 'Sentry.xcframework');
  const slice = existsSync(framework) && readdirSync(framework).find((name) => name.startsWith('macos-'));
  if (!slice) throw new Error(`sentry-cocoa ${version} is not in the cache. Generate the iOS project and run "pod install" once.`);
  writeSwift(folder, { DSN: 'https://0@example.com/1', ENVIRONMENT: 'staging' });
  const [events, out, program] = ['in.json', 'out.json', 'scrub'].map((name) => join(folder, name));
  writeFileSync(events, JSON.stringify(input));
  await run('swiftc', [
    join(folder, 'EventScrub.swift'), join(HERE, 'native-scrub', 'main.swift'),
    '-F', join(framework, slice), '-framework', 'Sentry', '-Xlinker', '-ObjC', '-lc++', '-lz', '-o', program,
  ], { maxBuffer: 2 ** 26 });
  await run(program, [events, out], { maxBuffer: 2 ** 26 });
  return JSON.parse(readFileSync(out, 'utf8'));
}

async function kotlin(folder, input) {
  const version = fromSdk('android/build.gradle', /sentryAndroidVersion = '([^']+)'/);
  const reactNative = require.resolve('react-native/package.json', { paths: [APP] });
  const gradle = dirname(require.resolve('@react-native/gradle-plugin/package.json', { paths: [reactNative] }));
  const kotlinVersion = /^kotlin = "([^"]+)"/m.exec(readFileSync(join(gradle, 'gradle', 'libs.versions.toml'), 'utf8'))?.[1];
  const sources = join(folder, 'src', 'main', 'kotlin');
  writeKotlin(sources, { DSN: 'https://0@example.com/1', ENVIRONMENT: 'staging', PACKAGE: 'chat.ansari.app' });
  // It needs Android. The scrub does not: the event types are plain Java.
  rmSync(join(sources, 'CrashReporting.kt'));
  copyFileSync(join(HERE, 'native-scrub', 'Main.kt'), join(sources, 'Main.kt'));
  writeFileSync(join(folder, 'settings.gradle.kts'), 'pluginManagement { repositories { gradlePluginPortal(); mavenCentral() } }\n');
  writeFileSync(
    join(folder, 'build.gradle.kts'),
    `plugins { kotlin("jvm") version "${kotlinVersion}"; application }\n` +
      'repositories { mavenCentral() }\n' +
      // One target for both languages, whatever Java runs this.
      'java { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }\n' +
      'kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }\n' +
      `dependencies { implementation("io.sentry:sentry:${version}") }\n` +
      'application { mainClass.set("chat.ansari.app.MainKt") }\n',
  );
  const [events, out] = ['in.jsonl', 'out.jsonl'].map((name) => join(folder, name));
  writeFileSync(events, [input.base, ...input.events].map((event) => JSON.stringify(event)).join('\n'));
  await run(join(gradle, 'gradlew'), ['-q', '--no-daemon', '-p', folder, 'run', `--args=${events} ${out}`], {
    env: { JAVA_HOME: '/Applications/Android Studio.app/Contents/jbr/Contents/Home', ...process.env },
    maxBuffer: 2 ** 26,
  });
  const lines = readFileSync(out, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { results: lines.filter((line) => 'given' in line), damaged: lines.filter((line) => 'name' in line) };
}

/** The value without the fields at `paths`. */
function without(value, paths, at = '') {
  if (Array.isArray(value)) return value.map((one) => without(one, paths, at));
  if (typeof value !== 'object' || value === null) return value;
  const kept = Object.entries(value).filter(([key]) => !paths.includes(at + key));
  return Object.fromEntries(kept.map(([key, inner]) => [key, without(inner, paths, `${at}${key}.`)]));
}

/** Every path whose value in `wanted` is not the same in `given`. */
function missing(wanted, given, at = '') {
  if (Array.isArray(wanted)) return wanted.flatMap((one, index) => missing(one, given?.[index], at));
  if (typeof wanted === 'object' && wanted !== null) {
    return Object.entries(wanted).flatMap(([key, inner]) => missing(inner, given?.[key], at ? `${at}.${key}` : key));
  }
  return Object.is(wanted, given) ? [] : [at];
}

/** An event as the SDK wrote it, in the words of the cases. */
function read(system, event) {
  if (event === null) return null;
  const out = { ...event };
  if (system === 'android') {
    out.timestamp = Date.parse(event.timestamp) / 1000;
    // Android writes the contexts when there are none.
    if (Object.keys(event.contexts ?? {}).length === 0) delete out.contexts;
  }
  return out;
}

const LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'];

/** A case's event as the native SDKs can hold it. */
function native({ level, message, ...event }) {
  return {
    ...OWN,
    ...event,
    // Their levels are an enumeration, and their message is an object.
    ...(LEVELS.includes(level) && { level }),
    ...(message && { message: { formatted: message } }),
  };
}

/** The SDK gives every event these two. */
const OWN = { event_id: 'fedcba9876543210fedcba9876543210', timestamp: 1_780_000_000.25 };

function compare(system, cases, { results, damaged }, expectedDamaged) {
  const problems = [];
  const lacked = new Set();
  if (results.length !== cases.length) problems.push(`${results.length} answers for ${cases.length} cases`);
  cases.forEach(({ name, event, sent }, index) => {
    const answer = results[index];
    if (!answer) return;
    // A value that never reached the SDK's event would be "not sent" for nothing.
    for (const path of missing(event, read(system, answer.given))) {
      lacked.add(path);
      if (!LACKS[system].includes(path)) problems.push(`"${name}": the SDK's event does not hold ${path}`);
    }
    const expected = sent && without(sent, LACKS[system]);
    if (system === 'ios' && expected) expected.platform = 'cocoa';
    const actual = read(system, answer.sent);
    if (!isDeepStrictEqual(actual, expected)) {
      problems.push(`"${name}":\n    expected ${JSON.stringify(expected)}\n    sent     ${JSON.stringify(actual)}`);
    }
  });
  for (const path of LACKS[system]) if (!lacked.has(path)) problems.push(`LACKS names ${path}, and no case needs it`);
  for (const { name, sent } of damaged) {
    const kind = sent === null ? 'dropped' : 'sent';
    if (expectedDamaged[name] !== kind) problems.push(`damaged, ${name}: ${kind}, not ${expectedDamaged[name]}`);
    const text = /zakat|example\.org|"text"/.exec(JSON.stringify(sent));
    if (text) problems.push(`damaged, ${name}: it was sent with ${text[0]}`);
  }
  const left = Object.keys(expectedDamaged).filter((name) => !damaged.some((one) => one.name === name));
  if (left.length > 0) problems.push(`damaged, not run: ${left.join(', ')}`);
  return problems;
}

const DAMAGED = {
  ios: {
    'exceptions that are not': 'dropped',
    'threads that are not': 'dropped',
    'images that are not': 'dropped',
    'frames that are not': 'dropped',
    'a release that is a number': 'dropped',
    'a name that is a number': 'sent',
    'tags with a number': 'sent',
    'contexts that are text': 'sent',
  },
  android: {
    'exceptions that are not': 'dropped',
    'frames that are not': 'dropped',
    'tags with a number': 'dropped',
    'an id that is text': 'sent',
    'contexts that are text': 'sent',
  },
};

const shared = JSON.parse(readFileSync(join(APP, 'tests', 'fixtures', 'scrub-cases.json'), 'utf8'));
const images = Array.from({ length: 1001 }, (_, index) => ({ type: 'elf', image_size: index }));
const many = (list) => ({ release: 'chat.ansari.app@4.0.0+1', platform: 'native', exception: { values: [{ type: 'Error' }] }, debug_meta: { images: list } });
const all = [...shared, { name: 'only the first thousand libraries', on: ['ios', 'android'], event: many(images), sent: many(images.slice(0, 1000)) }];
const casesOf = (system) =>
  all
    .filter(({ on }) => on.includes(system))
    .map((one) => ({ ...one, event: native(one.event), sent: one.sent && { ...OWN, ...one.sent } }));

const folder = mkdtempSync(join(tmpdir(), 'ansari-native-scrub-'));
let failed = false;
try {
  // The state that is checked is the one from before the first run.
  const checked = checkedNow();
  const base = casesOf('ios')[0].event;
  const tasks = Object.entries({ ios: swift, android: kotlin }).map(async ([system, scrub]) => {
    const cases = casesOf(system);
    mkdirSync(join(folder, system));
    const problems = compare(system, cases, await scrub(join(folder, system), { base, events: cases.map(({ event }) => event) }), DAMAGED[system]);
    return { system, count: cases.length, problems };
  });
  const javascript = run('npx', ['vitest', 'run', 'lib/sentry/scrub.test.ts'], { cwd: APP, maxBuffer: 2 ** 26 }).then(
    () => ({ system: 'javascript', count: shared.length, problems: [] }),
    (error) => ({ system: 'javascript', count: shared.length, problems: [String(error.stdout)] }),
  );
  for (const { status, value, reason } of await Promise.allSettled([...tasks, javascript])) {
    if (status === 'rejected') {
      failed = true;
      console.error(reason.stderr || reason);
      continue;
    }
    const { system, count, problems } = value;
    failed ||= problems.length > 0;
    console.log(`${system}: ${count} cases, ${problems.length} problems`);
    for (const problem of problems) console.error(`  ${problem}`);
  }
  if (!failed) {
    if (!isDeepStrictEqual(checkedNow(), checked)) throw new Error('A file changed while this ran. Run it again.');
    writeFileSync(RECORD, `${JSON.stringify(checked, null, 2)}\n`);
    console.log('The three scrubs agree. Commit plugins/crash-reporting/checked.json.');
  } else console.error('No record was written.');
} finally {
  rmSync(folder, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
