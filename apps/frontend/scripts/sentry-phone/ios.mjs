/** The iOS half of check-sentry-phone.mjs (#534): a Simulator of its own, deleted at the end. */
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

const ID = 'chat.ansari.app';
/** In every path and model name of the raw record. */
const DEVICE = 'planted-phone-name-534';
const FOLDERS = ['io.sentry', 'SentryCrash'];

const filesIn = (folder) =>
  existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)) : [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `app` is the built Ansari.app, `devApp` its development build, `oldApp` the
 * released one. `ports` are pairs of a port that is built in and the one to use:
 * the collector's, which the released app has too, the script's and the update
 * server's. `must` runs a program that has to work.
 */
export async function makeSimulator({ app, devApp, ports, version, oldApp, must }) {
  const simctl = (...args) => must('xcrun', ['simctl', ...args]);
  // It says which system it took, on a line before the id.
  const id = (await simctl('create', DEVICE, 'iPhone 17')).trim().split('\n').at(-1);
  const remove = async () => {
    await must('xcrun', ['simctl', 'shutdown', id]).catch(() => {});
    await simctl('delete', id);
    rmSync(copies, { recursive: true, force: true });
  };
  const [[builtPort, port], , [builtUpdatePort, updatePort]] = ports;
  const copies = join(tmpdir(), `ansari-phone-app-${id}`);
  let data;
  const install = async (from) => {
    await simctl('install', id, from);
    data = (await simctl('get_app_container', id, ID, 'data')).trim();
  };
  /** The app with a channel, as EAS writes it into a build, and with this phone's update server. */
  const installNew = async ({ channel, dev = false } = {}) => {
    const copy = join(copies, 'Ansari.app');
    cpSync(dev ? devApp : app, copy, { recursive: true, verbatimSymlinks: true });
    const set = (key, value) => must('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, join(copy, 'Expo.plist')]);
    if (channel) await set('EXUpdatesRequestHeaders:expo-channel-name', channel);
    const url = (await must('/usr/libexec/PlistBuddy', ['-c', 'Print :EXUpdatesURL', join(copy, 'Expo.plist')])).trim();
    await set('EXUpdatesURL', url.replace(`:${builtUpdatePort}/`, `:${updatePort}/`));
    await install(copy);
    rmSync(copy, { recursive: true, force: true });
  };
  try {
    await simctl('boot', id);
    await simctl('bootstatus', id);
    await installNew();
  } catch (error) {
    await remove();
    throw error;
  }
  const dist = (await must('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleVersion', join(app, 'Info.plist')])).trim();
  const caches = () => join(data, 'Library', 'Caches');
  const document = (name) => join(data, 'Documents', name);
  const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);
  let running;

  const phone = {
    binary: 'Ansari',
    release: `${ID}@${version}+${dist}`,
    dist,
    remove,
    /** A signal from outside, to the running app. */
    signal: async (name = 'SIGSEGV') => process.kill(running, name),
    /** Where each of its threads is. */
    async threads() {
      const file = join(tmpdir(), `ansari-phone-threads-${running}.txt`);
      const failed = await must('sample', [String(running), '1', '-mayDie', '-file', file]).then(() => '', (error) => error.message);
      const text = read(file) ?? failed;
      rmSync(file, { force: true });
      return text;
    },
    /** With `url`, a development build opens that instead of its list of servers. */
    async launch(words, { url } = {}) {
      mkdirSync(dirname(document('x')), { recursive: true });
      for (const name of ['planted-log', 'planted-bundle', 'planted-options']) rmSync(document(name), { force: true });
      writeFileSync(document('planted-words'), words.join(' '));
      const more = url ? ['--initialUrl', url, '-expo.devlauncher.hasGrantedNetworkPermission', 'YES'] : [];
      const start = () => simctl('launch', id, ID, ...more);
      // Right after a crash the Simulator can refuse to open the app again.
      const output = await start().catch((error) => {
        if (!error.message.includes('did not return a process handle')) throw error;
        return sleep(2_000).then(start);
      });
      const pid = Number(/: (\d+)\s*$/.exec(output)[1]);
      running = pid;
      return {
        alive: async () => {
          try {
            return process.kill(pid, 0);
          } catch {
            return false;
          }
        },
      };
    },
    stop: () => must('xcrun', ['simctl', 'terminate', id, ID]).catch(() => {}),
    /** What the planted JavaScript wrote down in the last launch. */
    log: async () => (read(document('planted-log')) ?? '').split('\n').filter(Boolean),
    /** Which bundle ran, as its JavaScript wrote it down; and the SDK's options, as native code did. */
    bundle: async () => JSON.parse(read(document('planted-bundle')) ?? 'null'),
    options: async () => JSON.parse(read(document('planted-options')) ?? 'null'),
    /** The phone's name, which nothing may hold. */
    name: DEVICE,
    /** What is private in a report from JavaScript beside the markers and the name. */
    privateIn(text) {
      const things = { 'the user of this Mac': `/${userInfo().username}/`, 'the app\'s folder': basename(data), 'a home folder': '/Users/' };
      return [...Object.entries(things).filter(([, value]) => text.replaceAll('\\/', '/').includes(value)).map(([name]) => name), ...phone.idsIn(text)];
    },
    /** What names this installation, and is in a native crash until a rule deletes it. */
    idsIn(text) {
      const installation = filesIn(join(data, 'Library')).filter((path) => basename(path) === 'INSTALLATION').map((path) => read(path).trim());
      return [...(installation.some((one) => text.includes(one)) ? ['the installation id'] : []), ...(/"device_app_hash":"/.test(text) ? ["the app's hash"] : [])];
    },
    /** Everything the SDK keeps on the phone; `raw` is an unsent crash record, `file` names the file itself. */
    sentryFiles: async () =>
      FOLDERS.flatMap((name) => filesIn(join(caches(), name))).map((path) => ({
        path: relative(data, path),
        file: `${statSync(path).ino} ${statSync(path).mtimeMs}`,
        raw: basename(dirname(path)) === 'Reports',
      })),
    sentryFolders: async () => FOLDERS.filter((name) => existsSync(join(caches(), name))),
    /** When the marker was made, and the first of the SDK's folders that are there now. */
    async times() {
      const born = (path) => (existsSync(path) ? statSync(path).birthtimeMs : undefined);
      return { marker: born(document('old-sentry-files-deleted')), folder: Math.min(...FOLDERS.map((name) => born(join(caches(), name)) ?? Infinity)) };
    },
    /** Takes from the app the right to delete what is in them, or gives it back. */
    lockOldFiles: async (locked) => FOLDERS.filter((name) => existsSync(join(caches(), name))).forEach((name) => chmodSync(join(caches(), name), locked ? 0o555 : 0o755)),
    async fresh() {
      await phone.stop();
      await simctl('uninstall', id, ID);
      await installNew();
    },
    /** The new app over what is there. */
    installNew,
    oldDsn: `http://fedcba9876543210fedcba9876543210@127.0.0.1:${port}/41`,
    /** Installs the released app afresh, lets it run offline, and crashes it. */
    async leaveOldApp() {
      await simctl('uninstall', id, ID).catch(() => {});
      const copy = join(copies, 'Ansari.app');
      cpSync(oldApp, copy, { recursive: true, verbatimSymlinks: true });
      // The number is as long as before, so nothing in the bundle moves.
      const bundle = join(copy, 'main.jsbundle');
      const parts = readFileSync(bundle, 'latin1').split(`127.0.0.1:${builtPort}/41`);
      if (parts.length !== 2) throw new Error(`the old DSN is in the released app ${parts.length - 1} times, not once`);
      writeFileSync(bundle, parts.join(`127.0.0.1:${port}/41`), 'latin1');
      await install(copy);
      rmSync(copy, { recursive: true, force: true });
      const old = await phone.launch([]);
      await sleep(9_000);
      if (!(await old.alive())) throw new Error('the released app does not run here');
      await phone.signal();
      while (await old.alive()) await sleep(100);
      const files = await phone.sentryFiles();
      const count = (shape) => files.filter(({ path }) => shape.test(path)).length;
      return { files, reports: count(/io\.sentry\/[^/]+\/envelopes\//), replays: count(/replay/), crashes: count(/\/Reports\//) };
    },
    async plantNeighbour() {
      mkdirSync(join(caches(), 'neighbour'), { recursive: true });
      writeFileSync(join(caches(), 'neighbour', 'planted-old'), 'old');
    },
    neighbour: async () => existsSync(join(caches(), 'neighbour', 'planted-old')),
  };
  return phone;
}
