/** The iOS half of check-sentry-phone.mjs (#534): a Simulator of its own, deleted at the end. */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

const ID = 'chat.ansari.app';
/** In every path and model name of the raw record. */
const DEVICE = 'planted-phone-name-534';

const filesIn = (folder) =>
  existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)) : [];

/**
 * `app` is the built Ansari.app; `ports` the pairs of a port that is built into
 * it and the one to use; `must` runs a program that has to work.
 */
export async function makeSimulator({ app, ports, key, version, oldApp, must }) {
  const simctl = (...args) => must('xcrun', ['simctl', ...args]);
  // It says which system it took, on a line before the id.
  const id = (await simctl('create', DEVICE, 'iPhone 17')).trim().split('\n').at(-1);
  const remove = async () => {
    await must('xcrun', ['simctl', 'shutdown', id]).catch(() => {});
    await simctl('delete', id);
  };
  const plist = async (path, key) => (await must('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, join(path, 'Info.plist')])).trim();
  const [[builtPort, port]] = ports;
  /** The app under other ports, another version or another build number. */
  async function changed({ from: source = app, version: shown, build } = {}) {
    const copy = join(tmpdir(), `ansari-phone-app-${id}`, 'Ansari.app');
    rmSync(dirname(copy), { recursive: true, force: true });
    cpSync(source, copy, { recursive: true, verbatimSymlinks: true });
    // The numbers are as long as before, so nothing in the bundle moves.
    const bundle = join(copy, 'main.jsbundle');
    let bytes = readFileSync(bundle, 'latin1');
    for (const [from, to] of ports) {
      if (source !== app && from !== builtPort) continue;
      const parts = bytes.split(String(from));
      if (port === builtPort && parts.length === 1) continue;
      if (parts.length !== 2) throw new Error(`port ${from} is in the bundle ${parts.length - 1} times, not once`);
      bytes = parts.join(String(to));
    }
    writeFileSync(bundle, bytes, 'latin1');
    for (const [name, value] of Object.entries({ CFBundleShortVersionString: shown, CFBundleVersion: build })) {
      if (value) await must('/usr/libexec/PlistBuddy', ['-c', `Set ${name} ${value}`, join(copy, 'Info.plist')]);
    }
    await simctl('install', id, copy);
    rmSync(dirname(copy), { recursive: true, force: true });
  }
  const other = port === builtPort ? [] : [`dsn=http://${key}@127.0.0.1:${port}/42`];
  try {
    await simctl('boot', id);
    await simctl('bootstatus', id);
    await changed();
  } catch (error) {
    await remove();
    throw error;
  }
  const dist = await plist(app, 'CFBundleVersion');
  const window = [];
  let data = (await simctl('get_app_container', id, ID, 'data')).trim();
  const state = () => join(data, 'Library', 'Application Support', 'CrashReporting');
  const caches = () => join(data, 'Library', 'Caches');
  const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);

  let running;

  const phone = {
    binary: 'Ansari',
    release: `${ID}@${version}+${dist}`,
    dist,
    remove,
    /** A signal from outside, to the running app. */
    signal: () => process.kill(running, 'SIGSEGV'),
    async launch(words) {
      const start = () => must('xcrun', ['simctl', 'launch', id, ID], { env: { SIMCTL_CHILD_PLANT: [...words, ...other].join(' ') } });
      // Right after a crash the Simulator can refuse to open the app again.
      const output = await start().catch((error) => {
        if (!error.message.includes('did not return a process handle')) throw error;
        return new Promise((resolve) => setTimeout(resolve, 2_000)).then(start);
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
    async stop() {
      const took = read(join(data, 'Documents', 'planted-window'));
      if (took) window.push(Number(took));
      await must('xcrun', ['simctl', 'terminate', id, ID]).catch(() => {});
    },
    window,
    /** What is private in a text beside the markers: the phone, this Mac's user, the app's folders and the installation. */
    privateIn(text) {
      const installation = filesIn(join(caches(), 'io.sentry')).filter((path) => basename(path) === 'INSTALLATION').map((path) => read(path).trim());
      const things = { 'the phone\'s name': DEVICE, 'the user of this Mac': `/${userInfo().username}/`, 'the app\'s folder': basename(data), 'a home folder': '/Users/', 'the model': 'iPhone18,' };
      return [
        ...Object.entries(things).filter(([, value]) => text.replaceAll('\\/', '/').includes(value)).map(([name]) => name),
        ...(installation.some((one) => text.includes(one)) ? ['the installation id'] : []),
        ...(/device_app_hash/.test(text) ? ["the app's hash"] : []),
      ];
    },
    /** Everything the SDK keeps on the phone; `raw` is an unsent crash record. */
    sentryFiles: async () =>
      ['io.sentry', 'SentryCrash'].flatMap((name) => filesIn(join(caches(), name))).map((path) => ({
        path: relative(data, path),
        file: `${statSync(path).ino} ${statSync(path).mtimeMs}`,
        mode: (statSync(path).mode & 0o777).toString(8),
        raw: basename(dirname(path)) === 'Reports',
      })),
    counter: async () => read(join(state(), 'unfinished-starts')),
    /** Files in the folders of the released app. */
    async plantOldFiles({ forget = false } = {}) {
      for (const name of ['io.sentry', 'SentryCrash']) {
        mkdirSync(join(caches(), name), { recursive: true });
        writeFileSync(join(caches(), name, 'planted-old'), 'old');
      }
      if (forget) rmSync(join(state(), 'old-app-files-removed'), { force: true });
    },
    oldFilesLeft: async () => ['io.sentry', 'SentryCrash'].filter((name) => existsSync(join(caches(), name, 'planted-old'))),
    neighbour: async () => existsSync(join(caches(), 'neighbour', 'planted-old')),
    /** Backups leave Caches out, and a folder that carries this mark. */
    async backup() {
      const mark = 'com.apple.metadata:com_apple_backup_excludeItem';
      const marks = await must('xattr', [state()]);
      const other = await must('xattr', [dirname(state())]);
      const inCaches = (await phone.sentryFiles()).every(({ path }) => path.startsWith('Library/Caches/'));
      return { name: 'the raw record is in Caches, and the folder of the counter carries the mark that leaves it out of a backup; the folder above it does not', ok: inCaches && marks.includes(mark) && !other.includes(mark), detail: `${inCaches}; ${marks}; ${other}` };
    },
    async fresh() {
      await phone.stop();
      await simctl('uninstall', id, ID);
      await phone.installAs({});
    },
    /** Installs the app over itself under another version or build number. */
    async installAs(as) {
      await changed(as);
      data = (await simctl('get_app_container', id, ID, 'data')).trim();
    },
    oldDsn: `http://fedcba9876543210fedcba9876543210@127.0.0.1:${port}/41`,
    /** Installs the released app afresh, lets it run offline, and crashes it. */
    async leaveOldApp() {
      await simctl('uninstall', id, ID);
      await changed({ from: oldApp });
      data = (await simctl('get_app_container', id, ID, 'data')).trim();
      const old = await phone.launch([]);
      await new Promise((resolve) => setTimeout(resolve, 9_000));
      if (!(await old.alive())) throw new Error('the released app does not run here');
      phone.signal();
      while (await old.alive()) await new Promise((resolve) => setTimeout(resolve, 100));
      const files = await phone.sentryFiles();
      const paths = files.map(({ path }) => path);
      const count = (shape) => paths.filter((path) => shape.test(path)).length;
      return { files, reports: count(/io\.sentry\/[^/]+\/envelopes\//), replays: count(/replay/), crashes: count(/\/Reports\//) };
    },
    async plantNeighbour() {
      mkdirSync(join(caches(), 'neighbour'), { recursive: true });
      writeFileSync(join(caches(), 'neighbour', 'planted-old'), 'old');
    },
    /** By the file itself: the SDK makes some under the same names. */
    stillThere: async (files) => (await phone.sentryFiles()).filter(({ file }) => files.some((old) => old.file === file)).map(({ path }) => path),
    folders: () => ({ data, state: state(), caches: caches() }),
    id,
  };
  return phone;
}
