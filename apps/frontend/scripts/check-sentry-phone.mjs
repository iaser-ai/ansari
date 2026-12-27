/**
 * Error reporting on the phones, checked in release builds (#534). Run by hand
 * on a Mac with Xcode, CocoaPods and the Android SDK, from this directory:
 *
 *   node scripts/check-sentry-phone.mjs ios old=<path>
 *   node scripts/check-sentry-phone.mjs android sdk=<path> old=<path>
 *
 * It builds the app in a throwaway copy, with deliberate failures and private
 * text planted there (sentry-phone/), runs it on Simulators or an emulator of
 * its own, and reads the bytes that arrive at a collector on this machine.
 *
 * `old=<path>` is the released app (legacy/frontend-app, 3.5.0), built with the
 * DSN http://fedcba9876543210fedcba9876543210@127.0.0.1:9534/41 and with the
 * markers in a report and in a tag. This app is installed over it: what it left
 * on the phone must not arrive (P9). A stand-in for it proves nothing.
 *
 * With `no-dsn` it builds and runs the app without a DSN instead, which must
 * send nothing. `build` builds and stops there, `reuse` runs the build of the
 * last time again: together they run it when this Mac is quiet. `keep` keeps what
 * was received, in the folder ansari-phone-received of the system's temporary
 * one; `only=<part>,…` runs these parts alone.
 *
 * Run it after a change to lib/sentry or plugins/, and after an upgrade of
 * @sentry/react-native. A name that the SDK newly sends fails it: add one to
 * tests/fixtures/sentry-headers.json only when it is agreed that it may leave.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startSentryServer } from '../tests/fixtures/sentry-server.mjs';
import { MARKERS, markersIn } from '../tests/fixtures/sentry-markers.ts';
import { build, built, generate, idsInBundle, must, phoneCopy } from './phone-copy.mjs';
import { startCollector } from './sentry-phone/collector.mjs';
import { parseEnvelope, wrongIn } from './sentry-phone/envelope.mjs';
import { makeEmulator } from './sentry-phone/android.mjs';
import { makeSimulator } from './sentry-phone/ios.mjs';
import { plant, plantProject } from './sentry-phone/plant.mjs';

/** Fixed: they are built into the app. */
const PORT = 9534;
const PLAN_PORT = 9535;
const KEY = '0'.repeat(32);
const NO_DSN = { EXPO_PUBLIC_SENTRY_DSN_NATIVE: '', EXPO_PUBLIC_ENVIRONMENT: '' };
const DSN = { EXPO_PUBLIC_SENTRY_DSN_NATIVE: `http://${KEY}@127.0.0.1:${PORT}/42`, EXPO_PUBLIC_ENVIRONMENT: 'staging' };
const VERSION = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo.version;
/** Long enough for a second, unwanted event to arrive. */
const SETTLE_MS = 2_500;
/**
 * The same where nothing may arrive. A planted rejection comes 3.5 seconds after
 * the app is on screen, so a shorter wait would see nothing in any case.
 */
const NOTHING_MS = 9_000;
const TIMEOUT_MS = 25_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(probe, ms = TIMEOUT_MS) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await probe()) return true;
  return false;
}

const started = Date.now();
let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s ${name}${ok || !detail ? '' : `\n       ${detail}`}`);
  return ok;
}

/** The native crash to use when any will do. */
const NATIVE = { ios: 'mach', android: 'segv' };

/** Beside the copy: a later build of the uploads' check would replace it there. */
const APK = join(tmpdir(), 'ansari-phone-planted.apk');

/** Builds the planted app, and keeps the ids of what it uploaded. */
async function makeApp(system, reuse, dsn = DSN) {
  const kept = join(tmpdir(), `ansari-phone-uploaded-${system}.json`);
  const app = join(tmpdir(), `ansari-phone-copy-${system}`, 'apps', 'frontend');
  if (reuse && existsSync(kept)) return { app, uploaded: JSON.parse(readFileSync(kept, 'utf8')) };
  rmSync(kept, { force: true });
  await phoneCopy(system);
  plant(app, PLAN_PORT);
  await generate(app, system, dsn);
  plantProject(app, system);
  const server = await startSentryServer({ accept: true });
  const result = await build(app, system, { ...dsn, SENTRY_URL: server.url, SENTRY_AUTH_TOKEN: 'made-up-upload-token-534' });
  await server.close();
  if (result.status !== 0) {
    const log = join(tmpdir(), `ansari-phone-build-${system}.log`);
    writeFileSync(log, result.output);
    throw new Error(`the planted app does not build: ${log}`);
  }
  if (system === 'android') copyFileSync(join(built(app, 'android'), 'app-release.apk'), APK);
  const maps = (await Promise.all(server.files.filter(({ kind }) => kind === 'maps').map(idsInBundle))).flat();
  if (dsn !== DSN) return { app, uploaded: { requests: server.requests.length } };
  const uploaded = { maps, others: server.files.filter(({ kind }) => kind !== 'maps').map(({ kind, name, id }) => ({ kind, name, id })) };
  writeFileSync(kept, JSON.stringify(uploaded));
  return { app, uploaded };
}

/**
 * Without a report that was sent again under its own id. Android does that when
 * the app ends between the sending and the deleting of the file; Sentry lists
 * it once. Only the same report counts as one: with other content under the
 * same id it stays, and the count is wrong.
 */
const once = (requests) => requests.filter((request, index) => requests.findIndex((one) => reportOf(one) === reportOf(request)) === index);
/** All of a report but the time at which it was sent. */
function reportOf(request) {
  const { header, items } = parseEnvelope(request.body);
  return JSON.stringify([{ ...header, sent_at: undefined }, items]);
}

const eventOf = (request) => JSON.parse(parseEnvelope(request.body).items.find((item) => item.header.type === 'event').body);

/** One run of all checks on one phone. */
function checks({ system, phone, collector, uploaded }) {
  const { release, dist } = phone;
  const say = (name, ok, detail) => check(`${system}: ${name}`, ok, detail);

  /** For another phone than the first: its own ports. */
  const own = [`dsn=http://${KEY}@127.0.0.1:${phone.port}/42`, `plan=${phone.planPort}`];

  /** Launches, and gives what arrived from then on: `count` requests, and no more in the time after. */
  async function launch(words, { plan = {}, count = 1, stop = true } = {}) {
    const from = collector.requests.length;
    collector.plan = { failures: [], ...plan };
    const run = await phone.launch([...words, ...own]);
    await until(() => collector.requests.length >= from + count);
    await sleep(count > 0 ? SETTLE_MS : NOTHING_MS);
    const alive = await run.alive();
    if (stop) await phone.stop();
    return { requests: collector.requests.slice(from), alive };
  }

  /** A launch that ends by itself; gives what arrived while it ran. */
  async function crash(words) {
    const from = collector.requests.length;
    collector.plan = { failures: [] };
    const run = await phone.launch([...words, ...own]);
    const ended = await until(async () => !(await run.alive()));
    if (!ended) {
      // Seen once on a Simulator, and not explained: was it asked to crash, or did it hang as it did?
      const log = join(tmpdir(), `ansari-phone-did-not-end-${system}.txt`);
      writeFileSync(log, `${words.join(' ')}\n${JSON.stringify(await phone.sentryFiles())}\n${(await phone.threads?.()) ?? ''}`);
      console.log(`     the app did not end: what it was doing is in ${log}`);
      await phone.stop();
    }
    return { ended, requests: () => collector.requests.slice(from) };
  }

  /** The promise about one received request. */
  function promise(name, request, from) {
    const event = eventOf(request);
    const text = request.body.toString('utf8') + JSON.stringify(request.headers);
    const found = [...markersIn(text), ...phone.privateIn(text)];
    say(`${name}: nothing private in ${request.body.length} bytes`, found.length === 0, found.join(', '));
    const wrong = wrongIn(request, system, from);
    const platforms = from === 'native' ? { ios: ['cocoa'], android: ['java', 'native'] }[system] : ['javascript'];
    if (!platforms.includes(event.platform)) wrong.push(`platform ${event.platform}`);
    say(`${name}: one event, and no name that is not on the list`, wrong.length === 0, wrong.slice(0, 12).join('\n       '));
    say(
      `${name}: ${event.release}, ${event.dist}, ${event.environment}`,
      event.release === release && event.dist === dist && event.environment === 'staging',
      `expected ${release}, ${dist}, staging`,
    );
    return event;
  }

  const FAILURES = ['rejection', 'known', 'string', 'boundary', 'error'];

  /** Every JavaScript failure, the fatal one last; and the launch after it. */
  async function run(words, plan) {
    const from = collector.requests.length;
    const bridged = collector.bridge.length;
    collector.plan = plan;
    const first = await phone.launch([...words, ...own]);
    const closed = await until(async () => !(await first.alive()));
    await launch(words, { count: 0 });
    await launch(words, { count: 0 });
    return { closed, requests: once(collector.requests.slice(from)), bridge: collector.bridge.slice(bridged) };
  }

  async function javaScript() {
    const { closed, requests, bridge } = await run([], { failures: FAILURES, markers: true });
    say(`JavaScript: ${FAILURES.length} failures arrive once each, also after two more launches; the last one closes the app`, closed && requests.length === FAILURES.length, `closed ${closed}, ${requests.length} requests`);
    const events = requests.map((request, index) => promise(`JavaScript event ${index + 1}`, request, 'javascript'));
    const kinds = events.map((event) => {
      const { type, mechanism } = event.exception.values.at(-1);
      return [type, event.tags?.error_code, mechanism.type, mechanism.handled, event.tags?.name_withheld].filter((one) => one !== undefined).join(' ');
    });
    const expected = [
      'Error onunhandledrejection false true',
      'RangeError INVALID_TOKEN onunhandledrejection false',
      'Error onunhandledrejection false',
      'Error react_error_boundary true true',
      'Error onerror false true',
    ];
    say(`JavaScript: they are ${kinds.join('; ')}`, JSON.stringify([...kinds].sort()) === JSON.stringify([...expected].sort()), `expected ${expected.join('; ')}`);
    const given = new Map(bridge.map(([, [[, event]]]) => [event.event_id, event]));
    const changed = events.filter((event) => JSON.stringify(sorted(event)) !== JSON.stringify(sorted(given.get(event.event_id))));
    say('JavaScript: native code sent each event as it was given', given.size === events.length && changed.length === 0, `${given.size} given; ${JSON.stringify(changed[0])?.slice(0, 300)}`);
    const map = events.flatMap((event) => event.debug_meta?.images ?? []).map(({ debug_id: id }) => id);
    say(`JavaScript: the events ask for the uploaded source map (${uploaded.maps})`, map.length > 0 && map.every((id) => uploaded.maps.includes(id)), `${[...new Set(map)]}`);

    const control = await run([], { failures: FAILURES, markers: true, noscrub: true });
    const found = markersIn(control.requests.map(({ body }) => body.toString('utf8')).join('\n'));
    say(`JavaScript: without the scrub the same search finds ${found.length} of ${Object.keys(MARKERS).length} markers`, found.length === Object.keys(MARKERS).length, `${control.requests.length} requests; ${found}`);

  }

  async function limits() {
    const throwing = await launch([], { plan: { failures: ['throwing'] } });
    say('JavaScript: something thrown that throws when it is read arrives as an Error, and the app stays open', throwing.requests.length === 1 && throwing.alive, `${throwing.requests.length}, alive ${throwing.alive}`);
    if (throwing.requests.length === 1) promise('JavaScript, thrown so', throwing.requests[0], 'javascript');
    const repeat = await launch([], { plan: { failures: ['repeat'] } });
    say('JavaScript: the same failure 100 times arrives once', repeat.requests.length === 1, `${repeat.requests.length}`);
    const thirty = await launch([], { plan: { failures: ['thirty'] }, count: 20 });
    say('JavaScript: of 30 different failures 20 arrive', thirty.requests.length === 20, `${thirty.requests.length}`);
  }

  async function offline() {
    collector.offline = true;
    const from = collector.requests.length;
    collector.plan = { failures: ['known', 'error'] };
    const first = await phone.launch(own);
    const closed = await until(async () => !(await first.alive()));
    const during = collector.requests.length - from;
    collector.offline = false;
    const { requests } = await launch([], { count: 2 });
    say('offline: a rejection and a fatal error arrive after the network is back', closed && during === 0 && requests.length === 2, `closed ${closed}, ${during} during, ${requests.length} after`);
  }

  const START = ['deletion ended: true', 'start', 'native up: true'];

  /** The steps of a launch in their order (P10), and the marker older than the SDK's folder. */
  async function inOrder(name) {
    const log = await phone.log();
    const { marker, folder } = await phone.times();
    say(`${name}: the deletion ended, then Sentry started: ${log.join(', ')}`, START.every((step, index) => log.filter((line) => line !== 'early error')[index] === step));
    say(`${name}: the marker is ${((folder - marker) / 1000).toFixed(1)} s older than what is in Sentry's folder`, marker > 0 && folder >= marker && folder < Infinity, `${marker}, ${folder}`);
  }

  /** What arrived, item by item: which app it is from, and what it is. */
  const partsOf = (requests) =>
    requests.flatMap(({ body }) => {
      const { header, items } = parseEnvelope(body);
      return items.map((item) => {
        const event = item.header.type === 'event' ? JSON.parse(item.body) : undefined;
        const old = markersIn(item.body).length > 0 || item.body.includes('3.5.0') || JSON.stringify(header).includes('3.5.0');
        return { type: item.header.type, old, native: Boolean(event) && event.platform !== 'javascript', release: event?.release ?? header.trace?.release };
      });
    });

  /** Leaves the released app with what it could not send, and puts this one over it. */
  async function oldAppUnder(name) {
    collector.offline = true;
    const left = await phone.leaveOldApp();
    say(`${name}: the released app left ${left.reports} reports, ${left.replays} files of recordings and ${left.crashes} crash`, left.reports > 0 && left.replays > 0 && left.crashes === 1, JSON.stringify({ ...left, files: left.files.length }));
    await phone.plantNeighbour();
    await phone.installNew();
    const there = await stillThere(left.files);
    say(`${name}: all ${left.files.length} files are there under this app`, there.length === left.files.length, `${there.length}`);
    collector.offline = false;
    return left.files;
  }
  /** By the file itself: the SDK makes some under the same names. */
  const stillThere = async (files) => (await phone.sentryFiles()).filter(({ file }) => files.some((old) => old.file === file)).map(({ path }) => path);

  /** P9, as a person's phone does it. */
  async function upgrade() {
    const files = await oldAppUnder('the upgrade');
    const { requests } = await launch([], { plan: { failures: ['known'] } });
    const parts = partsOf(requests);
    say('the upgrade: nothing of the released app arrives, and an error of this one does', parts.length === 1 && !parts[0].old && parts[0].type === 'event', JSON.stringify(parts));
    await inOrder('the upgrade');
    say('the upgrade: its files are gone, and a folder beside them stays', (await stillThere(files)).length === 0 && (await phone.neighbour()), `${await stillThere(files)}`);

    // This app's own report that waits is not deleted by a later launch.
    collector.offline = true;
    const from = collector.requests.length;
    await launch([], { plan: { failures: ['known'] }, count: 0 });
    const waiting = (await phone.sentryFiles()).filter(({ path }) => /envelope/.test(path));
    const during = collector.requests.length - from;
    collector.offline = false;
    const next = await launch([]);
    const own = partsOf(next.requests);
    say("the launch after it: this app's own report waited, and is sent", waiting.length > 0 && during === 0 && own.length === 1 && !own[0].old, `${waiting.length} files, ${during} requests; ${JSON.stringify(own)}`);
    const late = await launch([], { count: 0 });
    say('and nothing of the released app arrives later', late.requests.length === 0, JSON.stringify(partsOf(late.requests)));
  }

  /** The controls of P9: the deletion turned off. What arrives is written down; only the files are held to something. */
  async function withoutDeletion(name, words) {
    const files = await oldAppUnder(name);
    const { requests } = await launch(['nodelete', ...words], { plan: { failures: ['known'] }, count: 2 });
    const more = await launch(['nodelete', ...words], { count: 0 });
    const parts = partsOf([...requests, ...more.requests]);
    const old = parts.filter((part) => part.old || part.type !== 'event' || part.native);
    console.log(`     ${system}: ${name}: of the released app ${old.length} arrive: ${old.map(({ type, native, release }) => `${native ? 'native ' : ''}${type} of ${release}`).join('; ') || 'nothing'}`);
    say(`${name}: an error of this app arrives`, parts.length > old.length, JSON.stringify(parts));
    if (old.length > 0) return;
    const left = await stillThere(files);
    say(`${name}: nothing arrived, and ${left.length} of its ${files.length} files are still there: it is the deletion that removes them`, left.length > 0);
  }
  const controlAsInReality = () => withoutDeletion('without the deletion, two DSNs', []);
  const controlOldDsn = () => withoutDeletion("without the deletion, the released app's DSN", [`dsn=${phone.oldDsn}`]);

  /** The app ends in the middle of the deletion; the next launch finishes it. */
  async function cutOff() {
    const files = await oldAppUnder('a deletion that is cut off');
    await phone.launch(['cut', ...own]);
    const reached = await until(async () => (await phone.log()).some((line) => line.startsWith('cut in')));
    await phone.signal('SIGKILL');
    await sleep(500);
    const half = await stillThere(files);
    const { marker } = await phone.times();
    say(`a deletion that is cut off: ${half.length} of ${files.length} files are left, there is no marker, and Sentry did not start`, reached && half.length > 0 && half.length < files.length && !marker && !(await phone.log()).includes('start'), `${half.length}; ${await phone.log()}`);
    const { requests } = await launch([], { plan: { failures: ['known'] } });
    const parts = partsOf(requests);
    say('a deletion that is cut off: the next launch finishes it, and nothing of the released app arrives', (await stillThere(files)).length === 0 && parts.length === 1 && !parts[0].old, `${await stillThere(files)}; ${JSON.stringify(parts)}`);
    await inOrder('a deletion that is cut off');
  }

  /** The files cannot be deleted: nothing of Sentry runs on that launch. */
  async function cannotDelete() {
    const files = await oldAppUnder('files that cannot be deleted');
    await phone.lockOldFiles(true);
    const locked = await launch([], { plan: { failures: ['known'] }, count: 0 });
    const after = await phone.sentryFiles();
    const fresh = after.filter(({ file }) => !files.some((old) => old.file === file));
    say(`files that cannot be deleted: Sentry does not start (${(await phone.log()).join(', ')}), sends nothing and writes nothing, and the app runs`, (await phone.log()).join() === 'deletion ended: false' && locked.requests.length === 0 && fresh.length === 0 && (await phone.sentryFolders()).length > 0 && locked.alive, `${locked.requests.length} requests, alive ${locked.alive}, new: ${fresh.map(({ path }) => path)}`);
    collector.plan = { failures: ['error'] };
    const fatal = await phone.launch(own);
    const closed = await until(async () => !(await fatal.alive()));
    say('files that cannot be deleted: a fatal JavaScript error closes the app, as without Sentry', closed && collector.requests.length === 0, `closed ${closed}, ${collector.requests.length} requests`);
    await phone.lockOldFiles(false);
    const { requests } = await launch([], { plan: { failures: ['known'] } });
    const parts = partsOf(requests);
    say('files that cannot be deleted: once they can be, they are gone, and reports arrive', (await stillThere(files)).length === 0 && parts.length === 1 && !parts[0].old, `${await stillThere(files)}; ${JSON.stringify(parts)}`);
  }

  /** P10: no native part of Sentry runs before JavaScript has started it. */
  async function beforeTheBundle() {
    const { ended } = await crash([`crash=${NATIVE[system]}`]);
    say('a native crash before the bundle loads: no Sentry folder is made, and JavaScript did not run', ended && (await phone.sentryFolders()).length === 0 && (await phone.log()).length === 0, `ended ${ended}; ${await phone.sentryFolders()}; ${await phone.log()}`);
    const next = await launch([], { count: 0 });
    say('and nothing arrives for it at the next launch', next.requests.length === 0, `${next.requests.length}`);
    // The control: the same crash once Sentry is up does both.
    const later = await crash([`crash=${NATIVE[system]}`, 'after=5']);
    const folders = await phone.sentryFolders();
    const sent = later.requests().length;
    const after = await launch([], { count: sent > 0 ? 0 : 1 });
    const parts = partsOf(once([...later.requests(), ...after.requests]));
    say(`the control: 5 seconds later it leaves ${folders.join(' and ')}, and arrives`, later.ended && folders.length > 0 && parts.length === 1 && parts[0].native, JSON.stringify(parts));
  }

  /** An error before the native half is up waits for it. */
  async function firstMoments() {
    const { requests } = await launch(['early']);
    const log = await phone.log();
    say(`an error in the first moments: it came before the native half was up (${log.join(', ')})`, log.indexOf('early error') > 0 && log.indexOf('early error') < log.indexOf('native up: true'));
    say('an error in the first moments: arrives once', requests.length === 1, `${requests.length}`);
    if (requests.length !== 1) return;
    const event = promise('an error in the first moments', requests[0], 'javascript');
    say(`an error in the first moments: with the details of ${event.contexts?.os?.name} ${event.contexts?.os?.version} and of build ${event.contexts?.app?.app_build}`, Boolean(event.contexts?.os?.version && event.contexts?.app?.app_build && event.contexts?.device), JSON.stringify(event.contexts));
  }

  /** The app without a DSN (P7): a rejection, a fatal error and a real signal. */
  async function noDsn() {
    say('without a DSN: the build made no request to Sentry', uploaded.requests === 0, `${uploaded.requests}`);
    const ran = await launch([], { plan: { failures: ['known'] }, count: 0, stop: false });
    say('without a DSN: the app runs', ran.alive);
    await phone.signal();
    const { closed, requests } = await run([], { failures: ['boundary', 'error'] });
    say('without a DSN: after a rejection, a signal, a caught and a fatal error nothing was sent', closed && ran.requests.length + requests.length === 0, `closed ${closed}, ${ran.requests.length + requests.length} requests`);
    const files = await phone.sentryFiles();
    say('without a DSN: and nothing of Sentry is on the phone', files.length === 0, files.map(({ path }) => path).join(', '));
  }

  return { upgrade, controlAsInReality, controlOldDsn, cutOff, cannotDelete, beforeTheBundle, firstMoments, javaScript, limits, offline, noDsn };
}

/** With its keys in order, so that two of them can be compared. */
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
}

const asked = process.argv.slice(2);
const only = asked.find((word) => word.startsWith('only='))?.slice(5).split(',');
const [system] = asked;
if (!(system in NATIVE)) {
  console.error('usage: node scripts/check-sentry-phone.mjs ios|android [sdk=<path>] [no-dsn] [reuse] [keep] [old=<path>] [only=<part>,…]');
  process.exit(2);
}
// Without the Play Store: only then may adb read the app's private files.
const sdk = asked.find((word) => word.startsWith('sdk='))?.slice(4);
const images = sdk ? readdirSync(join(sdk, 'system-images')).map((one) => join('system-images', one, 'google_apis', 'arm64-v8a')) : [];
const image = images.find((one) => existsSync(join(sdk, one)));
if (system === 'android' && !image) {
  console.error('For android, give an Android SDK that has an image of the kind google_apis for arm64-v8a, with sdk=<path>.');
  process.exit(2);
}
/** Each emulator takes two. Far from 5554, where the ones that people start are. */
const EMULATOR_PORT = 5640;
const nothing = asked.includes('no-dsn');
const { app, uploaded } = await makeApp(system, asked.includes('reuse') && !nothing, nothing ? NO_DSN : DSN);
if (asked.includes('build')) {
  console.log(`built for ${system}`);
  process.exit(0);
}

/** The parts, each on a freshly installed app. Named after their functions. */
const oldApp = asked.find((word) => word.startsWith('old='))?.slice(4);
const named = (...parts) => Object.fromEntries(parts.map((part) => [part, (all) => all[part]()]));
const PARTS = nothing
  ? named('noDsn')
  : {
      ...(oldApp ? named('upgrade', 'controlAsInReality', 'controlOldDsn', 'cutOff', 'cannotDelete') : {}),
      ...named('javaScript', 'beforeTheBundle', 'firstMoments', 'limits', 'offline'),
    };
if (!oldApp && !nothing) console.log('     NOT CHECKED: the upgrade over the released app (P9). Give it with old=<path>.');
const unknown = (only ?? []).filter((part) => !(part in PARTS));
if (unknown.length > 0) {
  console.error(`only= takes ${Object.keys(PARTS).join(', ')}; not ${unknown.join(', ')}`);
  process.exit(2);
}
const waiting = Object.keys(PARTS).filter((part) => !only || only.includes(part));

/**
 * Phones side by side, each with a collector of its own, that take the parts in
 * turn. Not more: a Simulator that starts keeps every processor busy, and an
 * app that is slow to start fails the check.
 */
const PHONES = { ios: 2, android: 1 }[system];

async function worker(index) {
  const [port, planPort] = [PORT + index * 10, PLAN_PORT + index * 10];
  const collector = await startCollector({ port, planPort });
  try {
    const ports = [[PORT, port], [PLAN_PORT, planPort]];
    const phone =
      system === 'ios'
        ? await makeSimulator({ app: join(built(app, 'ios'), 'Ansari.app'), ports, version: VERSION, oldApp, must })
        : await makeEmulator({ apk: APK, sdk, image, port: EMULATOR_PORT + index * 2, ports, version: VERSION, oldApp, must });
    try {
      // The emulator leads the built-in ports to this phone's; a Simulator shares this Mac's.
      Object.assign(phone, system === 'ios' ? { port, planPort } : { port: PORT, planPort: PLAN_PORT });
      const all = checks({ system, phone, collector, uploaded });
      for (let part = waiting.shift(); part; part = waiting.shift()) {
        collector.requests.length = 0;
        collector.offline = false;
        await phone.fresh();
        try {
          await PARTS[part](all);
        } catch (error) {
          check(`${part}, the check itself: ${error.stack ?? error}`, false);
        }
        if (asked.includes('keep')) keep(part, collector.requests);
      }
    } finally {
      await phone.remove();
    }
  } finally {
    await collector.close();
  }
}

function keep(part, requests) {
  const folder = join(tmpdir(), 'ansari-phone-received', `${system}-${part}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  requests.forEach(({ url, headers, body }, at) => writeFileSync(join(folder, `${at + 1}.txt`), `${JSON.stringify({ url, headers })}\n${body}`));
}

const done = await Promise.allSettled(Array.from({ length: Math.min(PHONES, waiting.length) }, (_, index) => worker(index)));
for (const { status, reason } of done) if (status === 'rejected') check(`the check itself: ${reason.stack ?? reason}`, false);
if (waiting.length > 0) check(`not run: ${waiting}`, false);
console.log(failures === 0 ? 'check-sentry-phone: ok' : `check-sentry-phone: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
