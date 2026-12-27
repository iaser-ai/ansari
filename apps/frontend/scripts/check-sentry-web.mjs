/**
 * Error reporting on the web, checked in a real browser (#468). Run by hand,
 * from this directory; it needs Chrome, and fails without it:
 *
 *   node scripts/check-sentry-web.mjs          (CHROME=<path> for another one)
 *
 * It exports the app as the image does, with a DSN that points at a collector
 * on this machine, serves it, drives Chrome through its debugging port, and
 * reads the bytes the collector received. Nothing in the app is changed for
 * it: a failure is provoked as on staging (RELEASE.md), by replacing a
 * built-in function that the shipped code calls with one that throws.
 *
 * The last run repeats the first with the scrub cut out of the served file,
 * and must find every planted marker: that shows the search can find them.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { SourceMap } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { MARKERS, markersIn } from '../tests/fixtures/sentry-markers.ts';
import { readBundle } from './check-web-bundle.mjs';
import { prepare } from './web-source-maps.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VERSION = JSON.parse(readFileSync(join(ROOT, 'app.json'), 'utf8')).expo.version;
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const JS = '_expo/static/js/web';
/** The agreed limit, compressed. */
const MAX_SDK_BYTES = 220_000;
/** A little more than the pause between two tries for the SDK (RETRY_PAUSE_MS in web-reporter.ts). */
const RETRY_PAUSE_MS = 10_500;
const TIMEOUT_MS = 20_000;
/** Long enough for a second, unwanted event to arrive. */
const SETTLE_MS = 2_500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, probe) {
  const end = Date.now() + TIMEOUT_MS;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

// --- What was checked ---

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${detail}`}`);
}
const same = (name, actual, expected) =>
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

// --- Servers ---

function listen(handler) {
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      response.setHeader('access-control-allow-origin', '*');
      response.setHeader('access-control-allow-headers', '*, authorization');
      response.setHeader('access-control-allow-methods', '*');
      if (request.method === 'OPTIONS') return response.writeHead(204).end();
      return handler(request, response, Buffer.concat(chunks).toString('utf8'));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        origin: `http://127.0.0.1:${server.address().port}`,
        close: () => {
          server.close();
          server.closeAllConnections();
        },
      });
    });
  });
}

/** Stands in for Sentry: keeps everything a request carried, as text. */
async function startCollector() {
  const received = [];
  const server = await listen((request, response, body) => {
    received.push({ origin: request.headers.origin, raw: `${request.method} ${request.url}\n${JSON.stringify(request.headers)}\n${body}`, body });
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  return { ...server, received };
}

/** Stands in for apps/api and apps/auth: it refuses everything, and keeps the credentials it was sent. */
async function startBackend() {
  const credentials = [];
  const server = await listen((request, response) => {
    credentials.push(request.headers.authorization ?? '');
    response.writeHead(503, { 'content-type': 'application/json' }).end('{"detail":"stand-in"}');
  });
  return { ...server, credentials };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };

/** What the image answers for a file that a later deployment removed: the page, with a 200. */
const GONE = '<!doctype html><html></html>';

/**
 * The exported site, with `index.html` for every other address, as the image
 * serves it. `sdkFile(source, n)` may change the SDK's file on its nth
 * request; null refuses it. `inline` is a script to add to the page.
 * `videoDelay` holds the ambient clip back, as a network does, in milliseconds.
 */
async function startSite(dist, { sdkFile = (source) => source, inline = '', videoDelay = 0 } = {}) {
  let sdkRequests = 0;
  const server = await listen(async (request, response) => {
    const path = join(dist, decodeURIComponent(new URL(request.url, 'http://site').pathname));
    const file = existsSync(path) && statSync(path).isFile() ? path : join(dist, 'index.html');
    let content = readFileSync(file);
    if (/\.(mp4|webm)$/.test(file)) {
      await sleep(videoDelay);
      // In ranges and with a length, or the browser never holds the whole clip.
      const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '') ?? [undefined, '0', ''];
      const part = content.subarray(Number(from), to ? Number(to) + 1 : undefined);
      return response
        .writeHead(206, {
          'content-type': `video/${extname(file).slice(1)}`,
          'accept-ranges': 'bytes',
          'content-range': `bytes ${from}-${Number(from) + part.length - 1}/${content.length}`,
          'content-length': part.length,
        })
        .end(part);
    }
    if (isSdk(file)) {
      sdkRequests += 1;
      content = sdkFile(content.toString('utf8'), sdkRequests);
      if (content === null) return response.writeHead(503).end();
    }
    if (inline && extname(file) === '.html') content = content.toString('utf8').replace('</body>', `<script>${inline}</script></body>`);
    const type = content === GONE ? 'text/html' : TYPES[extname(file)];
    return response.writeHead(200, { 'content-type': type ?? 'application/octet-stream' }).end(content);
  });
  return { ...server, sdkRequests: () => sdkRequests };
}

// --- The export ---

const isSdk = (file) => /[\\/]web-client-[0-9a-f]+\.js$/.test(file);

/** Exports the app like the image: the same command and the same `prepare`. */
function exportApp(dist, env) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(EXPO_PUBLIC|SENTRY)_/.test(name)));
  // No .env.local: this machine's values would get in.
  const all = { ...clean, ...env, EXPO_NO_DOTENV: '1', CI: '1' };
  const { status } = spawnSync('pnpm', ['run', 'build:web', '--source-maps', 'external', '--output-dir', dist], {
    cwd: ROOT,
    env: all,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (status !== 0) throw new Error(`the export failed (${status})`);
  prepare(dist, all);
  const files = readdirSync(join(dist, JS)).filter((name) => name.endsWith('.js'));
  const sdk = files.filter((name) => isSdk(join('/', name)));
  // Other files are the app's own dynamic imports; the page names its entry.
  const entries = files.filter((name) => readFileSync(join(dist, 'index.html'), 'utf8').includes(`src="/${JS}/${name}"`));
  if (entries.length !== 1 || sdk.length !== 1) throw new Error(`expected one entry and one file of the SDK, got ${files.join(', ')}`);
  const [entry] = entries;
  return { entry, sdk: sdk[0], source: readFileSync(join(dist, JS, entry), 'utf8') };
}

/** The SDK's file with the scrub cut out: every event passes as the SDK made it. */
function withoutScrub(source) {
  let cuts = 0;
  const cut = source.replace(/beforeSend:\(\w+,\w+\)=>\{.{1,800}?return (\w+)&&(\w+)\.pass\(\1\)\}/g, (_all, _scrubbed, gate) => {
    cuts += 1;
    return `beforeSend:event=>${gate}.pass(event)`;
  });
  if (cuts !== 1) throw new Error(`the scrub was found ${cuts} times in the SDK's file, expected once`);
  return cut;
}

// --- Chrome ---

const CHROMES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

async function startChrome(profile) {
  const path = process.env.CHROME ?? CHROMES.find((one) => existsSync(one));
  if (!path || !existsSync(path)) throw new Error('Chrome was not found; set CHROME to its path. This check is not skipped.');
  const chrome = spawn(
    path,
    ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-background-networking', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling', '--window-size=1280,900', 'about:blank'],
    { stdio: 'ignore' },
  );
  const exited = new Promise((resolve) => chrome.once('exit', resolve));
  const stop = async () => {
    chrome.kill();
    await exited;
  };
  try {
    const portFile = join(profile, 'DevToolsActivePort');
    const [port, address] = await until('Chrome', () => {
      if (chrome.exitCode !== null) throw new Error(`Chrome ended (${chrome.exitCode})`);
      const lines = existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n') : [];
      return lines.length >= 2 && lines;
    });
    const socket = new WebSocket(`ws://127.0.0.1:${port}${address}`);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error('no connection to Chrome'));
    });
    const waiting = new Map();
    const listeners = new Map();
    let last = 0;
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id === undefined) return listeners.get(message.sessionId)?.(message);
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      return message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    };
    const send = (method, params = {}, sessionId = undefined) =>
      new Promise((resolve, reject) => {
        last += 1;
        waiting.set(last, { resolve, reject });
        socket.send(JSON.stringify({ id: last, method, params, sessionId }));
      });
    return { stop, openPage: () => openPage(send, listeners) };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** A tab with storage of its own. */
async function openPage(send, listeners) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  /** Every address the page asked for, and every error it left unhandled. */
  const requests = [];
  const uncaught = [];
  listeners.set(sessionId, ({ method, params }) => {
    if (method === 'Network.requestWillBeSent') requests.push(params.request.url);
    if (method === 'Runtime.exceptionThrown') uncaught.push(params.exceptionDetails.text);
  });
  for (const domain of ['Page', 'Runtime', 'Network']) await send(`${domain}.enable`, {}, sessionId);

  /** As if typed in the browser's console. */
  const run = async (expression) => {
    const { result, exceptionDetails } = await send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (exceptionDetails) throw new Error(`in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  };
  return {
    requests,
    uncaught,
    run,
    /** Runs before the page's own scripts, at every load. */
    before: (source) => send('Page.addScriptToEvaluateOnNewDocument', { source }, sessionId),
    slowDown: (rate) => send('Emulation.setCPUThrottlingRate', { rate }, sessionId),
    goto: (url) => send('Page.navigate', { url }, sessionId),
    /** A real click, in the middle of the first element the expression gives. */
    click: async (what, expression) => {
      const { x, y } = await until(what, () =>
        run(`(() => {
          const element = ${expression};
          if (!element) return null;
          element.scrollIntoView({ block: 'center' });
          const box = element.getBoundingClientRect();
          return box.width > 0 && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        })()`),
      );
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, sessionId);
      }
    },
    close: () => send('Target.disposeBrowserContext', { browserContextId }),
  };
}

/** The first button or link with this text. */
const labelled = (label) =>
  `[...document.querySelectorAll('[role="button"],[role="link"]')].find((one) => one.textContent.trim() === ${JSON.stringify(label)})`;

// --- Failures ---

/**
 * One of each kind, in one page load: the built-in to replace, what to click,
 * and the type to throw. The same three are in RELEASE.md for staging.
 */
const KINDS = [
  { mechanism: 'onerror', handled: false, builtIn: 'Event.prototype.stopPropagation', click: 'About', type: 'TypeError', code: 'appleCode' },
  { mechanism: 'onunhandledrejection', handled: false, builtIn: 'history.pushState', click: 'About', type: 'RangeError', code: 'resetToken' },
  { mechanism: 'react_error_boundary', handled: true, builtIn: 'String.prototype.matchAll', click: 'Terms', type: 'SyntaxError', code: 'shareId' },
];

/** Every marker, also on lines that look like a stack's frames. */
const LOADED = Object.values(MARKERS).flatMap((value) => [value, `    at ${value} (${value}:1:1)`]).join('\n');

/** Provokes one failure, loaded with markers, and puts the built-in back. */
async function provoke(page, { builtIn, click, type, code }) {
  await page.run(`(() => {
    const real = ${builtIn};
    window.__restore = () => { ${builtIn} = real; };
    ${builtIn} = () => {
      const cause = Object.assign(new Error(${JSON.stringify(LOADED)}), { name: ${JSON.stringify(MARKERS.email)}, code: ${JSON.stringify(MARKERS[code])} });
      throw Object.assign(new ${type}(${JSON.stringify(LOADED)}, { cause }), { code: ${JSON.stringify(MARKERS[code])}, status: 503 });
    };
  })()`);
  await page.click(click, labelled(click));
  await sleep(700);
  await page.run('window.__restore()');
}

/** A stored session, there before the app starts, so the app itself holds and sends these tokens. */
const SIGNED_IN = Object.entries({
  'ansari.accessToken': MARKERS.accessToken,
  'ansari.sessionToken': MARKERS.refreshToken,
  'ansari.userName': JSON.stringify({ firstName: 'Marker', lastName: 'Reader', isGuest: false }),
}).map(([key, value]) => `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('');

/** The signed-in app on a thread, after requests and logs that carry markers. */
async function threeFailures(page, site, backend) {
  await page.goto(`${site}/chat/${MARKERS.shareId}`);
  await until('the app', () => page.run(`Boolean(${labelled('About')})`));
  await page.run(`(async () => {
    console.error(${JSON.stringify(LOADED)}, { question: ${JSON.stringify(MARKERS.question)} });
    await fetch(${JSON.stringify(`${backend}/x?email=${encodeURIComponent(MARKERS.email)}&nonce=${MARKERS.nonce}`)},
      { headers: { Authorization: ${JSON.stringify(MARKERS.authorization)} } });
    history.replaceState(history.state, '', '?id_token=' + ${JSON.stringify(MARKERS.googleIdToken)});
  })()`);
  for (const kind of KINDS) await provoke(page, kind);
}

/** Apple's answer in the address, and a script in the page itself that fails there. */
const appleAddress = (page, site) =>
  page.goto(`${site}/auth/apple/?code=${MARKERS.appleCode}&id_token=${MARKERS.appleIdToken}`);
const FAILS_IN_PAGE = "setTimeout(() => { throw new TypeError('468') }, 1000)";

/** Errors told apart by their name alone, and names that are not names (#546). */
async function namedErrors(page, site) {
  await page.goto(site);
  await until('the app', () => page.run(`Boolean(${labelled('About')})`));
  await page.run(`setTimeout(() => {
    // The browser's own AbortError, which has no stack.
    const video = document.createElement('video');
    video.muted = true;
    video.play();
    video.pause();
    Promise.reject(new DOMException(${JSON.stringify(LOADED)}, 'NotAllowedError'));
    const cause = new DOMException(${JSON.stringify(LOADED)}, ${JSON.stringify(MARKERS.resetToken)});
    Promise.reject(Object.assign(new Error(${JSON.stringify(LOADED)}, { cause }), { name: ${JSON.stringify(MARKERS.email)} }));
  }, 0)`);
}

/** A cold load of the home screen on a slow device; says what was asked of the ambient clip. */
const SLOW_LOADS = 10;
async function slowHome(page, site) {
  await page.before(`window.__clip = [];
    for (const name of ['play', 'pause']) {
      const real = HTMLMediaElement.prototype[name];
      HTMLMediaElement.prototype[name] = function () { window.__clip.push(name); return real.call(this); };
    }`);
  await page.slowDown(8);
  await page.goto(site);
  // The clip is warmed up, stopped, and started again as the layer arrives.
  await until('the ambient clip', () => page.run(`window.__clip?.join(' ').endsWith('play pause play')`));
  return page.run(`document.querySelector('video').paused`);
}

// --- What an event may look like ---

const EVENT_FIELDS = ['contexts', 'debug_meta', 'environment', 'event_id', 'exception', 'level', 'platform', 'release', 'sdk', 'tags', 'timestamp'];
const extra = (object, allowed) => Object.keys(object ?? {}).filter((key) => !allowed.includes(key));

/** The parts of an envelope, and every field that has no place in it. */
function readEnvelope(body) {
  const [header, item, event, ...rest] = body.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const unexpected = [
    ...rest.map(() => 'another item'),
    ...extra(header, ['event_id', 'sent_at', 'sdk']),
    ...extra(header.sdk, ['name', 'version', 'settings']),
    ...extra(item, ['type', 'length']),
    ...(item.type === 'event' ? [] : [item.type]),
    ...extra(event, EVENT_FIELDS),
    ...extra(event.tags, ['route', 'error_code', 'name_withheld']),
    ...event.exception.values.flatMap((value) => [
      ...extra(value, ['type', 'mechanism', 'stacktrace']),
      ...extra(value.mechanism, ['type', 'handled']),
      ...(value.stacktrace?.frames ?? []).flatMap((frame) =>
        extra(frame, ['function', 'filename', 'abs_path', 'lineno', 'colno', 'in_app', 'platform']),
      ),
    ]),
  ];
  return { event, thrown: event.exception.values.at(-1), unexpected };
}

/** The original place of a frame, through the map of its own bundle file. */
function original(dist, frame) {
  const map = JSON.parse(readFileSync(join(dist, `${new URL(frame.filename).pathname}.map`), 'utf8'));
  const entry = new SourceMap(map).findEntry(frame.lineno - 1, frame.colno - 1);
  const parts = map.sections ? map.sections.map((section) => section.map) : [map];
  const part = parts.find(({ sources }) => sources.includes(entry.originalSource));
  const content = part?.sourcesContent?.[part.sources.indexOf(entry.originalSource)] ?? '';
  return { file: entry.originalSource, line: entry.originalLine + 1, code: content.split('\n')[entry.originalLine] ?? '' };
}

// --- The runs ---

/** Runs one scenario in a tab and a site of its own; returns what Sentry got from it. */
async function visit({ chrome, collector, dist, ...served }, scenario, expected) {
  const site = await startSite(dist, served);
  const page = await chrome.openPage();
  // Parallel runs share the collector; the browser names the site it came from.
  const mine = () => collector.received.filter(({ origin }) => origin === site.origin);
  try {
    const result = await scenario(page, site.origin);
    if (expected > 0) await until(`${expected} event(s)`, () => mine().length >= expected).catch(() => {});
    await sleep(SETTLE_MS);
    return {
      result,
      raw: mine().map(({ raw }) => raw).join('\n'),
      envelopes: mine().map(({ body }) => readEnvelope(body)),
      screen: await page.run('document.body.innerText'),
      requests: page.requests,
      uncaught: page.uncaught,
      sdkRequests: site.sdkRequests(),
      origin: site.origin,
    };
  } finally {
    await page.close();
    site.close();
  }
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), 'check-sentry-web-'));
  const collector = await startCollector();
  const backend = await startBackend();
  let chrome;
  try {
    chrome = await startChrome(join(work, 'profile'));
    const urls = { EXPO_PUBLIC_API_URL: backend.origin, EXPO_PUBLIC_AUTH_URL: backend.origin };
    const dsn = `${collector.origin.replace('//', '//468check@')}/1`;
    const dist = join(work, 'dsn');
    const silentDist = join(work, 'no-dsn');
    const built = exportApp(dist, {
      ...urls,
      EXPO_PUBLIC_SENTRY_DSN: dsn,
      EXPO_PUBLIC_ENVIRONMENT: 'staging',
      EXPO_PUBLIC_RELEASE: COMMIT,
    });
    const silent = exportApp(silentDist, urls);

    console.log('\nThe export');
    check('the DSN is in the build that has one, and in no other', built.source.includes(dsn) && !silent.source.includes(dsn));
    check('the SDK is not in the entry file', !built.source.includes('sentry.javascript'));
    same('no file of replay, feedback or web-vitals is in the bundle', readBundle(dist).problem, null);
    const compressed = (name) => gzipSync(readFileSync(join(dist, JS, name))).length;
    const sdkBytes = compressed(built.sdk);
    check(`the SDK's file is at most ${MAX_SDK_BYTES} bytes, compressed`, sdkBytes <= MAX_SDK_BYTES, `${sdkBytes}`);
    console.log(`     compressed: entry ${compressed(built.entry)} bytes, SDK ${sdkBytes} bytes`);

    const three = (page, site) => threeFailures(page, site, backend.origin);
    const onResetLink = async (page, site) => {
      await page.goto(`${site}/reset-password?token=${MARKERS.resetToken}`);
      // The SDK's file does not load now, when the page is idle, nor at the first failure.
      await until('the first request for the SDK', () => page.requests.some(isSdk));
      await sleep(300);
      const at = await page.run(`setTimeout(() => { throw new TypeError('468') }), Date.now() / 1000`);
      await sleep(RETRY_PAUSE_MS);
      await page.run(`void setTimeout(() => { throw new RangeError('468') })`);
      return at;
    };
    const unscrubbed = withoutScrub(readFileSync(join(dist, JS, built.sdk), 'utf8'));
    const shared = { chrome, collector };
    const [all, apple, reset, stale, none, control, appleControl] = await Promise.all([
      visit({ ...shared, dist, inline: SIGNED_IN }, three, 3),
      visit({ ...shared, dist, inline: FAILS_IN_PAGE }, appleAddress, 1),
      visit({ ...shared, dist, sdkFile: (source, n) => (n <= 2 ? null : source) }, onResetLink, 2),
      visit({ ...shared, dist, sdkFile: () => GONE }, onResetLink, 0),
      visit({ ...shared, dist: silentDist, inline: SIGNED_IN }, three, 0),
      visit({ ...shared, dist, inline: SIGNED_IN, sdkFile: () => unscrubbed }, three, 3),
      visit({ ...shared, dist, inline: FAILS_IN_PAGE, sdkFile: () => unscrubbed }, appleAddress, 1),
    ]);

    const [named, ...slow] = await Promise.all([
      visit({ ...shared, dist }, namedErrors, 3),
      // The clip is looked at every 200 ms: held back for just under that, it is
      // complete before it plays, and the pause cuts its play() short.
      ...Array.from({ length: SLOW_LOADS }, (_, n) => visit({ ...shared, dist, videoDelay: 180 + 2 * n }, slowHome, 0)),
    ]);

    console.log('\nErrors by name (#546)');
    same(
      'each arrives under its own name, or as Error, and with no code',
      named.envelopes.map(({ event }) => [...event.exception.values.map(({ type }) => type), event.tags?.error_code ?? 'none'].join(' ')).sort(),
      ['AbortError none', 'Error Error none', 'NotAllowedError none'],
    );
    same('no field outside the allowlist', named.envelopes.flatMap(({ unexpected }) => unexpected), []);
    same('no marker in the bytes', markersIn(named.raw), []);
    same('the browser saw all three unhandled', named.uncaught.length, 3);

    console.log(`\n${SLOW_LOADS} cold loads of the home screen, with the CPU slowed 8 times (#546)`);
    same('the clip plays in each', slow.map(({ result }) => result), slow.map(() => false));
    same('nothing is left unhandled', slow.flatMap(({ uncaught }) => uncaught), []);
    same(`reports from ${SLOW_LOADS} loads: none`, slow.flatMap(({ envelopes }) => envelopes.map(({ thrown }) => thrown.type)), []);

    console.log('\nThree failures on a thread (W1, W2, W3, W8)');
    same('each arrives once', all.envelopes.map(({ thrown }) => thrown.mechanism?.type).sort(), KINDS.map((kind) => kind.mechanism).sort());
    const entryMap = JSON.parse(readFileSync(join(dist, JS, `${built.entry}.map`), 'utf8'));
    for (const kind of KINDS) {
      const found = all.envelopes.find(({ thrown }) => thrown.mechanism?.type === kind.mechanism);
      if (!found) continue;
      const { event, thrown } = found;
      same(`${kind.mechanism}: type and handled`, [thrown.type, thrown.mechanism.handled], [kind.type, kind.handled]);
      same(`${kind.mechanism}: the status is in the tag, and not the private code`, event.tags?.error_code, '503');
      same(`${kind.mechanism}: environment and release`, [event.environment, event.release], ['staging', `ansari-web@${VERSION}+${COMMIT.slice(0, 12)}`]);
      const inApp = thrown.stacktrace?.frames.filter(({ filename }) => filename?.startsWith('app:///_expo/')) ?? [];
      check(`${kind.mechanism}: has frames in the bundle`, inApp.length > 0);
      if (inApp.length === 0) continue;
      const image = event.debug_meta?.images.find(({ code_file }) => code_file === inApp.at(-1).filename);
      same(`${kind.mechanism}: carries the debug id of its map`, image?.debug_id, entryMap.debug_id ?? entryMap.debugId);
      const place = original(dist, inApp.at(-1));
      const name = kind.builtIn.split('.').pop();
      check(`${kind.mechanism}: the map gives the line that calls ${name}`, place.code.includes(name), JSON.stringify(place));
      console.log(`     ${kind.builtIn} from ${event.tags?.route}: ${place.file.replace(/.*node_modules\//, '')}:${place.line}`);
    }
    check('the app was sending its own token', backend.credentials.includes(`Bearer ${MARKERS.accessToken}`));
    same('no field outside the allowlist', all.envelopes.flatMap(({ unexpected }) => unexpected), []);
    same('no marker in the bytes', markersIn(all.raw), []);

    console.log("\nAn inline script that fails on Apple's return address (W2)");
    same('one event, with no address', apple.envelopes.map(({ event, thrown }) => [event.tags?.route, thrown.stacktrace?.frames.at(-1).filename]), [['unknown', '<page>']]);
    same('no marker in the bytes', markersIn(apple.raw), []);

    console.log("\nA reset link, with the SDK's file refused twice");
    same('what was kept arrives once it loads', reset.envelopes.map(({ thrown }) => thrown.type).sort(), ['RangeError', 'TypeError']);
    same('after three requests', reset.sdkRequests, 3);
    const first = reset.envelopes.find(({ thrown }) => thrown.type === 'TypeError')?.event;
    check('the first keeps its own time', Math.abs(first?.timestamp - reset.result) < 0.5, `${first?.timestamp} for ${reset.result}`);
    same('the route is a pattern', first?.tags?.route, '/reset-password');
    same('no marker in the bytes', markersIn(reset.raw), []);

    console.log('\nThe same in a tab older than the deployment: the page comes instead of the file');
    same('nothing is sent', stale.envelopes.length, 0);
    check('the file is not asked for in a loop', stale.sdkRequests <= 3, `${stale.sdkRequests} requests`);
    same('the app looks as it does otherwise', stale.screen, reset.screen);

    console.log('\nNo DSN (W5)');
    same('nothing is sent', none.envelopes.length, 0);
    same("the SDK's file is not requested", none.sdkRequests, 0);
    same('no request leaves for another host', none.requests.filter((url) => /^(http|ws)/.test(url) && ![none.origin, backend.origin].includes(new URL(url).origin)), []);
    same('the failures behave as with a DSN', [none.uncaught.length, none.screen], [all.uncaught.length, all.screen]);
    check('the error screen is shown', none.screen.includes('Something went wrong'), none.screen.slice(0, 80));

    console.log('\nControl: the scrub cut out of the served file');
    same('the same search finds every marker', markersIn(control.raw).sort(), Object.keys(MARKERS).sort());
    check("and Apple's code in the address", markersIn(appleControl.raw).includes('appleCode'));
  } finally {
    await chrome?.stop();
    collector.close();
    backend.close();
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(failures === 0 ? '\ncheck-sentry-web: passed' : `\ncheck-sentry-web: ${failures} FAILED`);
  return failures === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
