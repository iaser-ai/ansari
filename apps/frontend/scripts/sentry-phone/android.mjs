/**
 * The Android half of check-sentry-phone.mjs (#534): an emulator of its own,
 * deleted at the end. Every adb command names it, so that no other phone or
 * emulator on this Mac is touched.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { cleanEnv } from '../phone-copy.mjs';

const ID = 'chat.ansari.app';
const HOME = `/data/data/${ID}`;
const SENTRY = `${HOME}/cache/sentry`;
const FILES = `${HOME}/files`;
/** The phone's own name, planted. */
const DEVICE = 'planted-phone-name-534';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `sdk` is an Android SDK that holds `image`, one without the Play Store: the
 * check reads the app's private files, which needs root. `port` is the
 * emulator's own; `ports` the pairs of a port on the phone and the one on this
 * Mac that it leads to; `must` runs a program that has to work. `apks` are the
 * app, `release`, the same on the channel `development`, and its `dev` build;
 * `oldApp` the released one.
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
    env: { ...cleanEnv(), ANDROID_AVD_HOME: avds, ANDROID_SDK_ROOT: sdk, ANDROID_HOME: sdk },
    stdio: 'ignore',
  });
  const ended = new Promise((resolve) => emulator.on('close', resolve));
  const remove = async () => {
    emulator.kill('SIGTERM');
    if (!(await Promise.race([ended.then(() => true), sleep(20_000)]))) emulator.kill('SIGKILL');
    await ended;
    rmSync(avds, { recursive: true, force: true });
  };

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
    for (const place of ['global device_name', 'secure bluetooth_name']) await shell(`settings put ${place} ${DEVICE}`);
    await adb('install', apks.release);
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
  let installation;

  const phone = {
    serial, adb, shell, binary: 'base.apk', dist, remove,
    release: `${ID}@${version}+${dist}`,
    /** A signal from outside, to the running app. */
    signal: async (name = 'SIGSEGV') => shell(`kill -${name.slice(3)} ${await pid()}`),
    /** With `url`, a development build opens that instead of its list of servers. */
    async launch(words, { url } = {}) {
      // As a person would: right after a crash the system still clears the old
      // process away, and takes the new one with it.
      await sleep(1_500);
      // As the app's own files: made by root they could not be read.
      await shell(`mkdir -p ${FILES}; rm -f ${FILES}/planted-log ${FILES}/planted-bundle ${FILES}/planted-options; echo '${words.join(' ')}' > ${FILES}/planted-words; chown $(stat -c %U:%G ${HOME}) ${FILES} ${FILES}/planted-words; restorecon -R ${FILES}`);
      // The system can have opened the app again by itself after a crash.
      await shell(`am force-stop ${ID}`);
      const before = await lastStarted();
      const link = url ? ` -a android.intent.action.VIEW -d 'exp+ansari-chat://expo-development-client/?url=${encodeURIComponent(url)}'` : '';
      await shell(`am start -n ${ID}/.MainActivity${link}`);
      // From the system's log: the process can be slow to start, or be gone
      // again before it is seen.
      let own = before;
      for (const end = Date.now() + 15_000; own === before && Date.now() < end; await sleep(50)) own = await lastStarted();
      if (own === before) throw new Error('the app did not start');
      // By its number: it gets its name only a moment after its start.
      return { alive: () => there(`/proc/${own}`) };
    },
    async fresh() {
      await phone.stop();
      await adb('uninstall', ID).catch(() => {});
      await phone.installNew();
      installation = undefined;
    },
    /** The new app over what is there. */
    async installNew({ channel, dev = false } = {}) {
      if (channel && !dev && channel !== 'development') throw new Error(`no app was built for ${channel}`);
      await adb('install', '-r', '-d', dev ? apks.dev : channel ? apks.development : apks.release);
      // Its launcher asks the person for it, and waits.
      if (dev) await shell(`pm grant ${ID} android.permission.ACCESS_LOCAL_NETWORK`);
      // Android ends a process of a package that it still takes for changed.
      await sleep(3_000);
    },
    /** What the planted JavaScript wrote down in the last launch. */
    log: async () => ((await read(`${FILES}/planted-log`)) ?? '').split('\n').map((line) => line.trim()).filter(Boolean),
    /** Which bundle ran, as its JavaScript wrote it down; and the SDK's options, as native code did. */
    bundle: async () => JSON.parse((await read(`${FILES}/planted-bundle`)) ?? 'null'),
    options: async () => JSON.parse((await read(`${FILES}/planted-options`)) ?? 'null'),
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
      installation = (await read(`${HOME}/files/INSTALLATION`)) ?? installation;
      await shell(`am force-stop ${ID}`);
    },
    /** The phone's name, which nothing may hold. */
    name: DEVICE,
    /** What is private in a report from JavaScript beside the markers and the name. */
    privateIn(text) {
      const plain = text.replaceAll('\\/', '/');
      const things = { 'the user of this Mac': `/${userInfo().username}/`, "the app's folder": '/data/app/', 'the private folder': `/data/user/0/${ID}` };
      return [...Object.entries(things).filter(([, value]) => plain.includes(value)).map(([one]) => one), ...phone.idsIn(text)];
    },
    /** What names this installation, and is in a native crash until a rule deletes it. */
    idsIn: (text) => (installation && text.includes(installation) ? ['the installation id'] : []),
    /** Everything the SDK keeps on the phone; `raw` is what waits for the next launch, `file` names the file itself. */
    sentryFiles: async () =>
      (await list(SENTRY)).map(([, , , file, path]) => ({ file, path: path.replace(`${HOME}/`, ''), raw: /\/outbox\/|\.envelope$|\.dmp$/.test(path) })),
    sentryFolders: async () => ((await there(SENTRY)) ? ['sentry'] : []),
    /**
     * When the marker was made, and the oldest thing in the SDK's folder was
     * written, in milliseconds. Android's `stat` does not say when a file was
     * made; the marker is never written again, and the folder was gone before.
     */
    async times() {
      const written = async (command) => {
        const lines = (await shell(`${command} 2>/dev/null || true`)).split('\n').map((line) => line.trim()).filter(Boolean);
        const times = lines.map((line) => Date.parse(line.replace(/^(\S+) (\d+:\d+:\d+\.\d{3})\d* ([+-]\d\d)(\d\d)$/, '$1T$2$3:$4')));
        if (times.some(Number.isNaN)) throw new Error(`stat said ${lines[0]}`);
        return times;
      };
      const [marker] = await written(`stat -c %y ${FILES}/old-sentry-files-deleted`);
      return { marker, folder: Math.min(...(await written(`find ${SENTRY} -exec stat -c %y {} +`))) };
    },
    /** Takes from the app the right to delete what is in it, or gives it back. */
    lockOldFiles: (locked) => shell(`chmod ${locked ? 555 : 755} ${SENTRY}`),
    plantNeighbour: () => shell(`mkdir -p ${HOME}/cache/neighbour; echo old > ${HOME}/cache/neighbour/planted-old; chown -R $(stat -c %U ${HOME}) ${HOME}/cache/neighbour`),
    neighbour: () => there(`${HOME}/cache/neighbour/planted-old`),
  };
  return phone;
}
