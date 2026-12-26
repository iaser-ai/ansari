/**
 * Error reporting on the phones, checked in release builds (#534). Run by hand
 * on a Mac with Xcode, CocoaPods and the Android SDK, from this directory:
 *
 *   node scripts/check-sentry-phone.mjs ios [reuse] [old=<path>]
 *   node scripts/check-sentry-phone.mjs android sdk=<path> [reuse] [old=<path>]
 *
 * It builds the app in a throwaway copy, with deliberate failures and private
 * text planted there (sentry-phone/), runs it on Simulators or emulators of
 * its own, and reads the bytes that arrive at a collector on this machine.
 * Every kind of crash is run twice: with the scrub, where nothing private may be found, and
 * with the scrub taken out, where the same search must find it.
 *
 * With `no-dsn` it builds and runs the app without a DSN instead, which must
 * send nothing.
 *
 * `reuse` runs the build of the last time again; `keep` keeps what was received,
 * in the folder ansari-phone-received of the system's temporary one. `old=<path>` also installs this
 * app over the released one (legacy/frontend-app), built with
 * the DSN http://fedcba9876543210fedcba9876543210@127.0.0.1:9534/41 and with
 * markers in a report and in the scope: what it left on the phone must not
 * arrive.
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
import { parseEnvelope, textsOf, wrongIn } from './sentry-phone/envelope.mjs';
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

/** What each kind must be called, and whether it carries private text of its own beside that of the scope. */
const KINDS = {
  ios: {
    mach: { type: 'EXC_BAD_ACCESS' },
    signal: { type: 'SIGABRT' },
    swift: { type: /^EXC_(BREAKPOINT|BAD_INSTRUCTION)$/ },
    nsexception: { type: 'Error', withheld: true, own: true },
    nsrange: { type: 'NSRangeException', own: true },
    // The SDK leaves out the thread that threw, unless an experimental option
    // hooks every C++ throw. It is off (the spec, "Known gap").
    cpp: { type: 'C++ Exception', own: true, noThread: true },
  },
  android: {
    kotlin: { type: 'IllegalStateException', own: true },
    unlisted: { type: 'Error', withheld: true, own: true },
    // The SDK's part in C reports the crashed thread alone.
    segv: { type: 'SIGSEGV', alone: true },
    abort: { type: 'SIGABRT', alone: true },
  },
};
/** The kind that the checks use when any will do. */
const ANY = { ios: 'mach', android: 'segv' };

/** Builds the planted app, and keeps the ids of what it uploaded. */
async function makeApp(system, reuse, dsn = DSN) {
  const kept = join(tmpdir(), `ansari-phone-uploaded-${system}.json`);
  const app = join(tmpdir(), `ansari-phone-copy-${system}`, 'apps', 'frontend');
  if (reuse && existsSync(kept)) return { app, uploaded: JSON.parse(readFileSync(kept, 'utf8')) };
  rmSync(kept, { force: true });
  await phoneCopy(system);
  plant(app, system, PLAN_PORT);
  await generate(app, system, dsn);
  plantProject(app, system, VERSION);
  const server = await startSentryServer({ accept: true });
  const result = await build(app, system, { ...dsn, SENTRY_URL: server.url, SENTRY_AUTH_TOKEN: 'made-up-upload-token-534' });
  await server.close();
  if (result.status !== 0) {
    const log = join(tmpdir(), `ansari-phone-build-${system}.log`);
    writeFileSync(log, result.output);
    throw new Error(`the planted app does not build: ${log}`);
  }
  if (system === 'android') await otherApks(app, dsn);
  const maps = (await Promise.all(server.files.filter(({ kind }) => kind === 'maps').map(idsInBundle))).flat();
  if (dsn !== DSN) return { app, uploaded: { requests: server.requests.length } };
  const uploaded = { maps, others: server.files.filter(({ kind }) => kind !== 'maps').map(({ kind, name, id }) => ({ kind, name, id })) };
  writeFileSync(kept, JSON.stringify(uploaded));
  return { app, uploaded };
}

const APKS = join(tmpdir(), 'ansari-phone-apks');
/** The app under a later build number and under an old version, as `installAs` names them. */
async function otherApks(app, dsn) {
  mkdirSync(APKS, { recursive: true });
  const apk = join(built(app, 'android'), 'app-release.apk');
  copyFileSync(apk, join(APKS, 'app.apk'));
  if (dsn !== DSN) return;
  for (const [name, property] of [['build2', '-PplantedCode=2'], ['version3.9.0', '-PplantedName=3.9.0']]) {
    const result = await build(app, 'android', { ...DSN, SENTRY_DISABLE_AUTO_UPLOAD: 'true' }, { more: [property] });
    if (result.status !== 0) throw new Error(`the planted app as ${name} does not build:\n${result.output.slice(-3000)}`);
    copyFileSync(apk, join(APKS, `${name}.apk`));
  }
}

/**
 * Without a report that was sent again under its own id. Android does that when
 * the app ends between the sending and the deleting of the file; Sentry keeps
 * the first.
 */
const once = (requests) => requests.filter((request, index) => requests.findIndex((one) => idOf(one) === idOf(request)) === index);
const idOf = (request) => parseEnvelope(request.body).header.event_id ?? request;

const eventOf = (request) => JSON.parse(parseEnvelope(request.body).items.find((item) => item.header.type === 'event').body);

/** One run of all checks on one phone. */
function checks({ system, phone, collector, uploaded }) {
  const { release, dist } = phone;
  const any = ANY[system];
  const say = (name, ok, detail) => check(`${system}: ${name}`, ok, detail);

  /** Launches, and gives what arrived from then on: `count` requests, and no more in the time after. */
  async function launch(words, { plan = {}, count = 1, stop = true } = {}) {
    const from = collector.requests.length;
    collector.plan = { failures: [], ...plan };
    const run = await phone.launch(words);
    await until(() => collector.requests.length >= from + count);
    await sleep(SETTLE_MS);
    const alive = await run.alive();
    if (stop) await phone.stop();
    return { requests: collector.requests.slice(from), alive };
  }

  /** A launch that ends by itself; gives what arrived while it ran. */
  async function crash(words) {
    const from = collector.requests.length;
    collector.plan = { failures: [] };
    const run = await phone.launch(words);
    const ended = await until(async () => !(await run.alive()));
    if (!ended) await phone.stop();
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

  /** Runs a crash and the launch after it. */
  async function crashAndRelaunch(kind, more = []) {
    const first = await crash(['markers', `crash=${kind}`, ...more]);
    const files = await phone.sentryFiles();
    const sent = first.requests().length;
    const next = await launch(more.filter((word) => word === 'noscrub' || word === 'norule' || word === 'nodrop'), { count: sent > 0 ? 0 : 1 });
    return { ended: first.ended, files, requests: once(first.requests()), alive: next.alive };
  }

  async function nativeCrashes(kinds) {
    for (const kind of kinds) {
      const { type, withheld = false, own = false, noThread = false, alone = false } = KINDS[system][kind];
      const name = `native crash, ${kind}`;
      const { ended, files, requests, alive } = await crashAndRelaunch(kind, ['after=0.7']);
      say(`${name}: arrives once, and the app opens again`, ended && requests.length === 1 && alive, `ended ${ended}, ${requests.length} requests, alive ${alive}`);
      if (requests.length === 0) continue;
      const event = promise(name, requests[0], 'native');
      const thrown = event.exception.values.at(-1);
      const named = type instanceof RegExp ? type.test(thrown.type) : thrown.type === type;
      say(`${name}: is called ${thrown.type}${withheld ? ', with name_withheld' : ''}`, named && (event.tags?.name_withheld === 'true') === withheld, JSON.stringify([thrown.type, event.tags]));
      const crashed = event.threads?.values.find((thread) => thread.crashed)?.stacktrace?.frames.length ?? 0;
      say(`${name}: has ${thrown.stacktrace?.frames.length ?? 0} frames, ${crashed} on the crashed thread, and ${event.threads?.values.length ?? 'no'} threads, handled ${thrown.mechanism?.handled}`, (alone ? thrown.stacktrace?.frames.length > 0 : (noThread ? crashed === 0 : crashed > 0) && event.threads?.values.length > 1) && thrown.mechanism?.handled === false);
      const waiting = files.filter(({ raw }) => raw);
      say(`${name}: the raw record waited in ${waiting[0]?.path.replace(/\/[^/]*$/, '')} (${waiting[0]?.mode})`, waiting.length > 0, JSON.stringify(files));
      const left = (await phone.sentryFiles()).filter(({ raw }) => raw);
      say(`${name}: and is gone after it was sent`, left.length === 0, JSON.stringify(left));

      const control = await crashAndRelaunch(kind, ['after=0.7', 'noscrub']);
      const text = control.requests.map(({ body }) => body.toString('utf8')).join('\n');
      const found = markersIn(text);
      const others = phone.privateIn(text);
      const values = control.requests.length === 1 ? eventOf(control.requests[0]).exception.values : [];
      say(`${name}: without the scrub the same search finds ${found.length} of ${Object.keys(MARKERS).length} markers, and ${others.join(', ')}`, control.requests.length === 1 && found.length === Object.keys(MARKERS).length && others.length > 0, `${control.requests.length} requests; ${found}`);
      if (own) say(`${name}: and the crash's own text too`, textsOf(values).some((one) => one.includes(MARKERS.question)), JSON.stringify(values).slice(0, 300));
      if (kind === any) ids(event);
      if (kind === 'kotlin') {
        const mapping = event.debug_meta?.images.find((image) => image.type === 'proguard')?.uuid;
        say(`${name}: names the uploaded mapping file (${mapping})`, Boolean(mapping) && uploaded.others.some((one) => one.kind === 'mapping' && one.name.includes(mapping)), JSON.stringify(uploaded.others.filter((one) => one.kind === 'mapping')));
      }
    }
  }

  /** The symbols that were uploaded are those the event asks for. */
  function ids(event) {
    const own = uploaded.others.filter(({ kind }) => kind === 'symbols').map(({ id }) => id.toLowerCase());
    const ours = event.debug_meta.images.filter(({ code_file: file }) => file === phone.binary).map(({ debug_id: id }) => id.toLowerCase());
    const found = ours.filter((id) => own.includes(id));
    say(`the native event names ${ours.length} files of the app, and the symbols of all were uploaded`, ours.length > 0 && found.length === ours.length, `not uploaded: ${ours.filter((id) => !own.includes(id))}`);
  }

  async function beforeAndAfterJavaScript() {
    const early = await crashAndRelaunch(any);
    // On Android the SDK's part in C does not know the update.
    const late = await crashAndRelaunch(system === 'ios' ? any : 'kotlin', ['after=5']);
    const update = ({ requests }) => (requests.length === 1 ? eventOf(requests[0]).contexts?.ota_updates : `${requests.length} requests`);
    say('a crash before JavaScript starts arrives, and does not name the update', early.requests.length === 1 && update(early) === undefined, JSON.stringify(update(early)));
    say(`one after it names the update: ${JSON.stringify(update(late))}`, Boolean(update(late)?.runtime_version ?? update(late)?.update_id));
  }

  const FAILURES = ['rejection', 'known', 'string', 'boundary', 'error'];

  /** Every JavaScript failure, the fatal one last; and the launch after it. */
  async function run(words, plan) {
    const from = collector.requests.length;
    const bridged = collector.bridge.length;
    collector.plan = plan;
    const first = await phone.launch(words);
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
      const { type, value, mechanism } = event.exception.values.at(-1);
      return [type, value, mechanism.type, mechanism.handled, event.tags?.name_withheld].filter((one) => one !== undefined).join(' ');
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

    const control = await run(['noscrub'], { failures: FAILURES, markers: true, noscrub: true });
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

  async function fatalAsNative() {
    for (const noscrub of [false, true]) {
      const words = ['nodrop', ...(noscrub ? ['noscrub'] : [])];
      const { requests } = await run(words, { failures: ['error'] });
      const native = requests.filter((request) => !/javascript/.test(parseEnvelope(request.body).header.sdk.name));
      if (noscrub) {
        const found = native.flatMap(({ body }) => markersIn(body.toString('utf8')));
        say(`a fatal JavaScript error as a native crash: without the scrub it holds ${[...new Set(found)]}`, found.length > 0, `${requests.length} requests, ${native.length} native`);
        continue;
      }
      say("a fatal JavaScript error as a native crash: with the SDK's own drop turned off it arrives", native.length === 1, `${requests.length} requests`);
      if (native.length === 0) continue;
      const event = promise('a fatal JavaScript error as a native crash', native[0], 'native');
      say('a fatal JavaScript error as a native crash: is called Error, with name_withheld', event.exception.values.every(({ type }) => type === 'Error') && event.tags?.name_withheld === 'true', JSON.stringify(event.exception.values.map(({ type }) => type)));
    }
  }

  async function offline() {
    collector.offline = true;
    const from = collector.requests.length;
    collector.plan = { failures: ['known', 'error'] };
    const first = await phone.launch([]);
    const closed = await until(async () => !(await first.alive()));
    const during = collector.requests.length - from;
    collector.offline = false;
    const { requests } = await launch([], { count: 2 });
    say('offline: a rejection and a fatal error arrive after the network is back', closed && during === 0 && requests.length === 2, `closed ${closed}, ${during} during, ${requests.length} after`);
  }

  /** Two launches with a real fault in the start, and what the next ones do. */
  async function guard() {
    await phone.stop();
    await crash(['fault=before']);
    say(`the guard: a fault in the start leaves the counter (${await phone.counter()})`, (await phone.counter())?.startsWith('1 '));
    await launch([], { count: 0 });
    say('the guard: a start that ends clears it', (await phone.counter()) === undefined, String(await phone.counter()));
    await crash(['fault=before']);
    const once = await crashAndRelaunch(any);
    say('the guard: one fault later does not skip the start: a crash is still reported', once.requests.length === 1, `${once.requests.length}`);

    // The fault after the SDK's start leaves a raw record as well.
    await crash(['markers', 'fault=after']);
    await crash(['markers', 'fault=after']);
    await phone.plantOldFiles({ forget: true });
    const before = await phone.sentryFiles();
    const skipped = await launch([], { plan: { failures: ['rejection', 'boundary', 'error'], markers: true }, count: 3 });
    say('the guard: after two faults the start is skipped', skipped.requests.length === 3, `${skipped.requests.length} requests`);
    const events = skipped.requests.map((request, index) => promise(`a skipped launch, event ${index + 1}`, request, 'skipped'));
    say('a skipped launch: its events say so', events.length > 0 && events.every((event) => event.tags?.native_start === 'skipped'));
    say("a skipped launch: they ask for the uploaded source map", events.every((event) => event.debug_meta?.images.every(({ debug_id: id }) => uploaded.maps.includes(id))));
    say(`a skipped launch: they have the contexts ${Object.keys(events[0]?.contexts ?? {}).join(', ') || 'none'}`, true);
    say("a skipped launch: the old app's folders are gone all the same", (await phone.oldFilesLeft()).length === 0, `${await phone.oldFilesLeft()}`);
    const after = (await phone.sentryFiles()).map(({ path }) => path);
    const added = after.filter((path) => !before.some((file) => file.path === path));
    say('a skipped launch: it leaves nothing for a later one', added.length === 0, added.join(', '));
    return before;
  }

  /** A record that waits is sent by a later build, unless a version below 4.0.0 made it. */
  async function laterBuild() {
    for (const noscrub of [false, true]) {
      const control = noscrub ? ['noscrub'] : [];
      await phone.fresh();
      // The second start sends the record of the first, and leaves one itself.
      await crash(['markers', 'fault=after', ...control]);
      const second = await crash(['markers', 'fault=after', ...control]);
      const skipped = await launch(control, { count: 0 });
      await phone.installAs({ build: '2' });
      const later = await launch(control);
      const requests = once([...second.requests(), ...later.requests]).slice(0, 2);
      if (noscrub) {
        const found = requests.map(({ body }) => markersIn(body.toString('utf8')).length);
        say(`a later build: without the scrub the same search finds ${found} markers in what it sends`, found.length === 2 && found.every((count) => count > 0));
        continue;
      }
      say('a later build: sends the record that a build left when it began to skip its start, and which it did not send', skipped.requests.length === 0 && later.requests.length === 1, `${skipped.requests.length}, then ${later.requests.length}`);
      for (const request of requests) {
        const event = eventOf(request);
        const found = [...markersIn(request.body.toString('utf8')), ...phone.privateIn(request.body.toString('utf8'))];
        const wrong = wrongIn(request, system, 'native');
        say(`a later build: the record is of build ${event.dist}, and nothing private is in it`, event.dist === dist && found.length === 0 && wrong.length === 0, [...found, ...wrong].join(', '));
      }
    }
    for (const rule of [true, false]) {
      await phone.installAs({ version: '3.9.0' });
      await crash(['markers', `crash=${any}`, 'after=0.7']);
      const waiting = (await phone.sentryFiles()).filter(({ raw }) => raw).length;
      await phone.installAs({});
      const { requests } = await launch(rule ? [] : ['norule'], { count: rule ? 0 : 1, stop: false });
      // Android's SDK waits 15 seconds before it deletes the file of a dropped report.
      const gone = await until(async () => (await phone.sentryFiles()).every(({ raw }) => !raw));
      await phone.stop();
      say(`a crash of version 3.9.0 ${rule ? 'is dropped' : 'arrives with the rule turned off'}, and its record is gone`, waiting === 1 && requests.length === (rule ? 0 : 1) && gone, `${waiting} waiting, ${requests.length} requests, gone ${gone}`);
    }
  }

  /** The released app, with a report, a recording and a crash that were not sent; then this one over it (P14). */
  async function upgrade() {
    const words = {
      'as it is': { expect: 'nothing of it' },
      'with the deletion turned off': { more: ['nodelete'], expect: 'nothing of it' },
      // On Android its folder is named after the DSN as well.
      'with the deletion and the version rule turned off': { more: ['nodelete', 'norule', 'noscrub'], expect: system === 'ios' ? 'its crash' : 'nothing of it' },
      'with all of it turned off and the old DSN': { more: ['nodelete', 'norule', 'noscrub', 'replay', `dsn=${phone.oldDsn}`], expect: 'all of it' },
    };
    for (const [how, { more = [], expect }] of Object.entries(words)) {
      collector.offline = true;
      const left = await phone.leaveOldApp();
      say(`the upgrade, ${how}: the old app left ${left.reports} reports, ${left.replays} files of recordings and ${left.crashes} crash`, left.reports > 0 && left.replays > 0 && left.crashes === 1, JSON.stringify(left));
      await phone.plantNeighbour();
      await phone.installAs({});
      collector.offline = false;
      const { requests } = await launch(more, { plan: { failures: ['known'] }, count: expect === 'all of it' ? 4 : expect === 'its crash' ? 2 : 1 });
      const parts = requests.flatMap((request) => {
        const { items } = parseEnvelope(request.body);
        return items.map(({ header, body }) => ({ type: header.type, old: markersIn(body).length > 0 || body.includes('3.5.0'), native: header.type === 'event' && JSON.parse(body).platform !== 'javascript' }));
      });
      const old = parts.filter((part) => part.old || part.type !== 'event');
      const fresh = parts.length - old.length;
      const seen = JSON.stringify(parts);
      if (expect === 'nothing of it') say(`the upgrade, ${how}: none of it arrives, and an error of the new app does`, old.length === 0 && fresh === 1, seen);
      if (expect === 'its crash') say(`the upgrade, ${how}: the old crash arrives`, old.length === 1 && old[0].native, seen);
      if (expect === 'all of it') {
        const has = { crash: old.some(({ native }) => native), report: old.some(({ type, native }) => type === 'event' && !native), recording: old.some(({ type }) => /replay/.test(type)) };
        say(`the upgrade, ${how}: its crash, a report and a recording arrive`, Object.values(has).every(Boolean), seen);
      }
      if (more.length === 0) say("the upgrade: the old app's folders are gone, and the one beside them stays", left.files.length > 0 && (await phone.stillThere(left.files)).length === 0 && (await phone.neighbour()), `${await phone.stillThere(left.files)}`);
    }
  }

  /** The raw record, the counter and the flag stay on this phone (P13). */
  async function backup() {
    // Before its first start the app has nothing to back up, and Android refuses it.
    await launch([], { count: 0 });
    await crash(['markers', 'fault=after']);
    const files = await phone.sentryFiles();
    say(`the raw record is in the app's private storage: ${[...new Set(files.filter(({ raw }) => raw).map(({ path, mode }) => `${path.replace(/\/[^/]*$/, '')} (${mode})`))]}`, files.some(({ raw }) => raw));
    say('the counter is on disk', Boolean(await phone.counter()));
    const { name, ok, detail } = await phone.backup();
    say(name, ok, detail);
  }

  /** Android only: an exception in the start is caught. */
  async function thrownStart() {
    const { requests, alive } = await launch(['fault=throw-before'], { plan: { failures: ['known'] } });
    say('a start that throws leaves the app running, and JavaScript errors are still reported', alive && requests.length === 1 && eventOf(requests[0]).tags?.native_start === 'skipped', `alive ${alive}, ${requests.length} requests`);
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

  return { backup, thrownStart, noDsn, laterBuild, upgrade, nativeCrashes, limits, beforeAndAfterJavaScript, javaScript, fatalAsNative, offline, guard, launch, crash, crashAndRelaunch, say, promise };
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
if (!(system in KINDS)) {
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

/** The parts, each on a freshly installed app. Named after their functions. */
const kinds = Object.keys(KINDS[system]);
const PARTS = nothing ? { noDsn: (all) => all.noDsn() } : {
  crashes1: (all) => all.nativeCrashes(kinds.slice(0, 2)),
  crashes2: (all) => all.nativeCrashes(kinds.slice(2, 4)),
  ...(system === 'ios' && { crashes3: (all) => all.nativeCrashes(kinds.slice(4)) }),
  javaScript: (all) => all.javaScript(),
  limits: (all) => all.limits(),
  beforeAndAfterJavaScript: (all) => all.beforeAndAfterJavaScript(),
  fatalAsNative: (all) => all.fatalAsNative(),
  offline: (all) => all.offline(),
  guard: (all) => all.guard(),
  laterBuild: (all) => all.laterBuild(),
  backup: (all) => all.backup(),
  ...(system === 'android' && { thrownStart: (all) => all.thrownStart() }),
};
const oldApp = asked.find((word) => word.startsWith('old='))?.slice(4);
if (oldApp && !nothing) PARTS.upgrade = (all) => all.upgrade();
else if (!nothing) console.log('     NOT CHECKED: the upgrade over the released app (P14). Give it with old=<path>.');
const waiting = Object.keys(PARTS).filter((part) => !only || only.includes(part));

/**
 * Phones side by side, each with a collector of its own, that take the parts in
 * turn. Not more: a Simulator that starts keeps every processor busy, and an
 * app that is slow to start fails the check. The first phone has the app as it
 * was built, the others the same one with another port.
 */
const PHONES = 3;

async function worker(index) {
  const [port, planPort] = [PORT + index * 10, PLAN_PORT + index * 10];
  const collector = await startCollector({ port, planPort });
  try {
    const ports = [[PORT, port], [PLAN_PORT, planPort]];
    const phone =
      system === 'ios'
        ? await makeSimulator({ app: join(built(app, 'ios'), 'Ansari.app'), ports, key: KEY, version: VERSION, oldApp, must })
        : await makeEmulator({ apks: APKS, sdk, image, port: EMULATOR_PORT + index * 2, ports, version: VERSION, oldApp, must });
    try {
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
    return phone.window;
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
const times = done.flatMap(({ value }) => value ?? []).sort((a, b) => a - b);
if (times.length > 0) console.log(`     the native start took ${(times[Math.floor(times.length / 2)] / 1000).toFixed(0)} ms in the middle of ${times.length} launches, ${(times.at(-1) / 1000).toFixed(0)} ms at most`);
console.log(failures === 0 ? 'check-sentry-phone: ok' : `check-sentry-phone: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
