/**
 * The Android half of check-sentry-phone.mjs (#534): an emulator of its own,
 * deleted at the end. Every adb command names it, so that no other phone or
 * emulator on this Mac is touched.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

const ID = 'chat.ansari.app';
const HOME = `/data/data/${ID}`;
const SENTRY = `${HOME}/cache/sentry`;
const NO_BACKUP = `${HOME}/no_backup`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `sdk` is an Android SDK that holds `image`, one without the Play Store: the
 * check reads the app's private files, which needs root. `port` is the
 * emulator's own; `ports` the pairs of a port on the phone and the one on this
 * Mac that it leads to; `must` runs a program that has to work.
 */
export async function makeEmulator({ apks, sdk, image, port, ports, version, oldApp, must }) {
  const serial = `emulator-${port}`;
  const name = `ansari-534-${port}`;
  const adb = (...args) => must(join(sdk, 'platform-tools', 'adb'), ['-s', serial, ...args]);
  const shell = (command) => adb('shell', command);
  const avds = join(tmpdir(), `ansari-phone-avd-${port}`);
  const home = join(avds, `${name}.avd`);

  const listed = await must(join(sdk, 'platform-tools', 'adb'), ['devices']);
  if (listed.includes(serial)) throw new Error(`${serial} is running already, and is not ours`);
  rmSync(avds, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(avds, `${name}.ini`), `avd.ini.encoding=UTF-8\npath=${home}\n`);
  writeFileSync(
    join(home, 'config.ini'),
    Object.entries({
      'AvdId': name, 'PlayStore.enabled': 'false', 'abi.type': 'arm64-v8a', 'hw.cpu.arch': 'arm64', 'hw.cpu.ncore': '4', 'hw.ramSize': '3072',
      'hw.lcd.width': '720', 'hw.lcd.height': '1280', 'hw.lcd.density': '320', 'hw.keyboard': 'yes', 'disk.dataPartition.size': '6G',
      'image.sysdir.1': `${image}/`, 'tag.id': 'google_apis', 'vm.heapSize': '336',
    }).map(([key, value]) => `${key}=${value}\n`).join(''),
  );
  const emulator = spawn(join(sdk, 'emulator', 'emulator'), ['-avd', name, '-port', String(port), '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot', '-no-metrics'], {
    env: { ...process.env, ANDROID_AVD_HOME: avds, ANDROID_SDK_ROOT: sdk, ANDROID_HOME: sdk },
    stdio: 'ignore',
  });
  const ended = new Promise((resolve) => emulator.on('close', resolve));
  const remove = async () => {
    emulator.kill('SIGTERM');
    if (!(await Promise.race([ended.then(() => true), sleep(20_000)]))) emulator.kill('SIGKILL');
    await ended;
    rmSync(avds, { recursive: true, force: true });
  };

  let device;
  try {
    let up = false;
    for (const end = Date.now() + 180_000; !up && Date.now() < end; await sleep(1000)) {
      up = emulator.exitCode === null && (await shell('getprop sys.boot_completed').catch(() => '')).trim() === '1';
    }
    if (!up) throw new Error(`${serial} did not start`);
    await adb('root');
    await adb('wait-for-device');
    for (const [phonePort, macPort] of ports) await adb('reverse', `tcp:${phonePort}`, `tcp:${macPort}`);
    // No dialog over the app after a crash.
    await shell('settings put global hide_error_dialogs 1');
    await adb('install', join(apks, 'app.apk'));
    device = (await shell('getprop ro.product.model')).trim();
    // The first start after the phone's own is slow. Not a check: no words are set.
    await shell(`am start -W -n ${ID}/.MainActivity`);
    await sleep(3_000);
  } catch (error) {
    await remove();
    throw error;
  }
  const dist = /versionCode=(\d+)/.exec(await shell(`dumpsys package ${ID}`))[1];
  const pid = async () => (await shell(`pidof ${ID} || true`)).trim();
  const lastStarted = async () => /am_proc_start: \[\d+,(\d+),/.exec(await shell(`logcat -b events -d -s am_proc_start | grep '${ID}' | tail -1 || true`))?.[1];
  const read = async (path) => (await shell(`cat ${path} 2>/dev/null || true`)).trim() || undefined;
  const there = async (path) => (await shell(`test -e ${path} && echo yes || true`)).trim() === 'yes';
  const list = async (folder) => {
    const out = await shell(`find ${folder} -type f -exec stat -c '%a %U %i-%Y %n' {} + 2>/dev/null || true`);
    return out.split('\n').filter(Boolean).map((line) => /^(\S+) (\S+) (\S+) (.*)$/.exec(line.trim())).filter(Boolean);
  };
  const window = [];
  let installation;

  const phone = {
    serial, adb, shell, binary: 'base.apk', dist, remove, window,
    release: `${ID}@${version}+${dist}`,
    /** A signal from outside, to the running app. */
    signal: async () => shell(`kill -11 ${await pid()}`),
    async launch(words) {
      const dsn = words.find((word) => word.startsWith('dsn='))?.slice(4) ?? '';
      const plant = words.filter((word) => !word.startsWith('dsn=')).join(' ');
      // As a person would: right after a crash the system still clears the old
      // process away, and takes the new one with it.
      await sleep(1_500);
      await shell(`setprop debug.ansari.plant '${plant}'; setprop debug.ansari.dsn '${dsn}'; rm -f ${HOME}/files/planted-window`);
      // The system can have opened the app again by itself after a crash.
      await shell(`am force-stop ${ID}`);
      const before = await lastStarted();
      await shell(`am start -n ${ID}/.MainActivity`);
      // From the system's log: the process can be slow to start, or be gone
      // again before it is seen.
      let own = before;
      for (const end = Date.now() + 15_000; own === before && Date.now() < end; await sleep(50)) own = await lastStarted();
      if (own === before) throw new Error('the app did not start');
      // By its number: it gets its name only a moment after its start.
      return { alive: () => there(`/proc/${own}`) };
    },
    /** A real backup, to the transport that keeps it on the phone; and what is in it. */
    async backup() {
      await shell('settings put secure backup_local_transport_parameters fake_encryption_flag=true; bmgr enable true; bmgr transport com.android.localtransport/.LocalTransport');
      const said = await shell(`bmgr backupnow ${ID}`);
      const listed = await shell(`for f in $(find /data/user/0/com.android.localtransport/files -path '*_full*' -name '${ID}' -type f); do tar -tf $f; done`);
      const names = listed.split('\n').map((line) => line.trim()).filter(Boolean);
      const wrong = names.filter((name) => /sentry|crash-reporting|no_backup/i.test(name));
      return {
        name: `a backup of the app has ${names.length} files, and none of the raw record, the counter or the flag`,
        ok: names.some((name) => name.endsWith(`${ID}_preferences.xml`)) && wrong.length === 0,
        detail: `${wrong.join(', ')}\n${said.slice(-300)}\n${names.slice(0, 10)}`,
      };
    },
    async fresh() {
      await phone.stop();
      await adb('uninstall', ID).catch(() => {});
      await phone.installAs({});
      installation = undefined;
    },
    /** Installs the app over itself, or over the released one. */
    async installAs({ version: shown, build }) {
      const name = shown ? `version${shown}` : build && build !== dist ? `build${build}` : 'app';
      await adb('install', '-r', '-d', join(apks, `${name}.apk`));
      // Android ends a process of a package that it still takes for changed.
      await sleep(3_000);
    },
    oldDsn: `http://fedcba9876543210fedcba9876543210@127.0.0.1:${ports[0][0]}/41`,
    /** Installs the released app afresh, lets it run offline, and crashes it. */
    async leaveOldApp() {
      await adb('uninstall', ID);
      await adb('install', oldApp);
      const old = await phone.launch([]);
      await sleep(10_000);
      if (!(await old.alive())) throw new Error('the released app does not run here');
      await phone.signal();
      while (await old.alive()) await sleep(200);
      const files = await phone.sentryFiles();
      const paths = files.map(({ path }) => path);
      const count = (shape) => paths.filter((path) => shape.test(path)).length;
      return { files, reports: count(/sentry\/[^/]+\/[^/]+\.envelope$/), replays: count(/replay/), crashes: count(/\.sentry-native\/.*\.envelope$/) };
    },
    async stop() {
      const took = await read(`${HOME}/files/planted-window`);
      if (took) window.push(Number(took));
      installation = (await read(`${HOME}/files/INSTALLATION`)) ?? installation;
      await shell(`am force-stop ${ID}`);
    },
    privateIn(text) {
      const plain = text.replaceAll('\\/', '/');
      const things = { 'the model': device, 'the user of this Mac': `/${userInfo().username}/`, "the app's folder": '/data/app/', 'the private folder': `/data/user/0/${ID}`, 'the installation id': installation };
      return Object.entries(things).filter(([, value]) => value && plain.includes(value)).map(([one]) => one);
    },
    /** Everything the SDK keeps on the phone; `raw` is what waits for the next launch. */
    sentryFiles: async () =>
      (await list(SENTRY)).map(([, mode, owner, file, path]) => ({ file, path: path.replace(`${HOME}/`, ''), mode: `${mode} ${owner}`, raw: /\/outbox\/|\.envelope$|\.dmp$/.test(path) })),
    counter: () => read(`${NO_BACKUP}/crash-reporting-unfinished-starts`),
    async plantOldFiles({ forget = false } = {}) {
      await shell(`mkdir -p ${SENTRY}; echo old > ${SENTRY}/planted-old; chown -R $(stat -c %U ${HOME}):$(stat -c %U ${HOME}) ${SENTRY}`);
      if (forget) await shell(`rm -f ${NO_BACKUP}/crash-reporting-old-app-files-removed`);
    },
    oldFilesLeft: async () => ((await there(`${SENTRY}/planted-old`)) ? ['sentry'] : []),
    plantNeighbour: () => shell(`mkdir -p ${HOME}/cache/neighbour; echo old > ${HOME}/cache/neighbour/planted-old; chown -R $(stat -c %U ${HOME}) ${HOME}/cache/neighbour`),
    neighbour: () => there(`${HOME}/cache/neighbour/planted-old`),
    /** By the file itself: the SDK makes some under the same names. */
    stillThere: async (files) => (await phone.sentryFiles()).filter(({ file }) => files.some((old) => old.file === file)).map(({ path }) => path),
  };
  return phone;
}
