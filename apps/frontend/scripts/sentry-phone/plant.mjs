/**
 * Puts the deliberate failures and the switches of check-sentry-phone.mjs into
 * a throwaway copy of the app (#534). Every change must find its place exactly
 * once, so that a check cannot pass because nothing was planted.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MARKERS } from '../../tests/fixtures/sentry-markers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

export function replaceOnce(path, pairs) {
  let text = readFileSync(path, 'utf8');
  for (const [from, to] of pairs) {
    const parts = text.split(from);
    if (parts.length !== 2) throw new Error(`${path}: ${JSON.stringify(from)} is there ${parts.length - 1} times, not once.`);
    text = parts.join(to);
  }
  writeFileSync(path, text);
}

const native = (markers) => markers.map((marker) => JSON.stringify(marker)).join(', ');

function plantIos(app) {
  const folder = join(app, 'plugins', 'crash-reporting');
  copyFileSync(join(HERE, 'Planted.mm'), join(folder, 'Planted.mm'));
  copyFileSync(join(HERE, 'Planted.swift'), join(folder, 'Planted.swift'));
  replaceOnce(join(folder, 'Planted.swift'), [['__MARKERS__', native(Object.values(MARKERS))]]);
  replaceOnce(join(app, 'plugins', 'with-crash-reporting.js'), [
    ["'EventScrub.swift': ['NAMES'] };", "'EventScrub.swift': ['NAMES'], 'Planted.swift': [], 'Planted.mm': [] };"],
    ["line: '    CrashReporting.start()',", "line: '    CrashReporting.start(); Planted.run()',"],
  ]);
  replaceOnce(join(folder, 'EventScrub.swift'), [['guard try isOfThisApp(event, context)', 'guard try Planted.has("norule") || isOfThisApp(event, context)']]);
  replaceOnce(join(folder, 'CrashReporting.swift'), [
    ['    removeOldAppFiles(flag: files', '    if !Planted.has("nodelete") { removeOldAppFiles(flag: files'],
    ['("old-app-files-removed"))\n', '("old-app-files-removed")) }\n'],
    ['\n    startSentry()\n', '\n    Planted.timed { startSentry() }\n'],
    ['EventScrub.scrub(event)', 'Planted.scrub(event)'],
    ['options.maxBreadcrumbs = 0', 'options.maxBreadcrumbs = Planted.has("noscrub") ? 100 : 0'],
    ['    options.sessionReplay.onErrorSampleRate = 0', '    options.sessionReplay.onErrorSampleRate = Planted.has("replay") ? 1 : 0'],
    ['options.dsn = "__DSN__"', 'options.dsn = Planted.value("dsn") ?? "__DSN__"'],
    ['    RNSentryStart.update(withReactFinals: options)\n', '    if Planted.has("nodrop") { options.beforeSend = Planted.scrub } else { RNSentryStart.update(withReactFinals: options) }\n'],
    ['    RNSentryStart.start(options: options)\n', '    Planted.fault("before")\n    RNSentryStart.start(options: options)\n    Planted.fault("after")\n'],
  ]);
}

function plantAndroid(app) {
  const folder = join(app, 'plugins', 'crash-reporting');
  copyFileSync(join(HERE, 'Planted.kt'), join(folder, 'Planted.kt'));
  replaceOnce(join(folder, 'Planted.kt'), [['__MARKERS__', native(Object.values(MARKERS))]]);
  replaceOnce(join(app, 'plugins', 'with-crash-reporting.js'), [
    ["'EventScrub.kt': ['PACKAGE', 'NAMES'] };", "'EventScrub.kt': ['PACKAGE', 'NAMES'], 'Planted.kt': ['PACKAGE'] };"],
    ["line: '    CrashReporting.start(this)' };", "line: '    CrashReporting.start(this); Planted.run()' };"],
  ]);
  replaceOnce(join(folder, 'EventScrub.kt'), [['if (!isOfThisApp(event)) return null', 'if (!Planted.has("norule") && !isOfThisApp(event)) return null']]);
  replaceOnce(join(folder, 'CrashReporting.kt'), [
    ['      removeOldAppFiles(context, File(', '      if (!Planted.has("nodelete")) removeOldAppFiles(context, File('],
    [
      '      RNSentrySDK.init(context) { options -> configure(options) }\n',
      '      Planted.fault("before")\n      Planted.timed(context) { RNSentrySDK.init(context) { options -> configure(options) } }\n      Planted.fault("after")\n',
    ],
    ['EventScrub.scrub(event)', 'Planted.scrub(event)'],
    ['options.maxBreadcrumbs = 0', 'options.maxBreadcrumbs = if (Planted.has("noscrub")) 100 else 0'],
    ['options.sessionReplay.onErrorSampleRate = null', 'options.sessionReplay.onErrorSampleRate = if (Planted.has("replay")) 1.0 else null'],
    [
      '    options.dsn = "__DSN__"',
      '    if (Planted.has("nodrop")) (options.ignoredExceptionsForType as MutableSet<*>).clear()\n    options.dsn = Planted.dsn("__DSN__")',
    ],
  ]);
}

/** The same JavaScript for both systems. */
function plantJavaScript(app, planPort) {
  copyFileSync(join(HERE, 'planted.tsx'), join(app, 'planted.tsx'));
  replaceOnce(join(app, 'planted.tsx'), [['__PLAN_PORT__', String(planPort)]]);
  replaceOnce(join(app, 'index.ts'), [["import 'expo-router/entry';", "import 'expo-router/entry';\nimport './planted';"]]);
  replaceOnce(join(app, 'app', '_layout.tsx'), [
    ["import { ZodError } from 'zod';", "import { ZodError } from 'zod';\nimport { PlantedBreak } from '@/planted';"],
    ['          <NativeChrome />\n', '          <NativeChrome />\n          <PlantedBreak />\n'],
  ]);
  const plan = '(globalThis as { plantedPlan?: { noscrub?: boolean } }).plantedPlan?.noscrub';
  replaceOnce(join(app, 'lib', 'sentry', 'phone-client.ts'), [
    ['const error = withoutMessages(failure.error);', `const error = ${plan} ? (failure.error as Error) : withoutMessages(failure.error);`],
    ['return scrubbed && gate.pass(', `if (${plan}) return gate.pass(event);\n      return scrubbed && gate.pass(`],
    // What JavaScript gives to native code, for the script to compare.
    [
      'if (await started) return native.send(envelope);',
      `if (await started) {
      await fetch('http://127.0.0.1:${planPort}/bridge', { method: 'POST', body: JSON.stringify(envelope) });
      return native.send(envelope);
    }`,
    ],
  ]);
}

export function plant(app, system, planPort) {
  if (!existsSync(join(app, '..', '..', '.git', '.ansari-phone-copy'))) throw new Error(`${app} is not a throwaway copy.`);
  if (system === 'ios') plantIos(app);
  else plantAndroid(app);
  plantJavaScript(app, planPort);
}

/** After the project was generated. Android refuses plain HTTP; the copy alone may use it, for the collector. */
export function plantProject(app, system, version) {
  if (system !== 'android') return;
  replaceOnce(join(app, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), [['<application ', '<application android:usesCleartextTraffic="true" ']]);
  // Other builds of the same app: the number is compiled in, so it cannot be changed afterwards.
  replaceOnce(join(app, 'android', 'app', 'build.gradle'), [
    ['versionCode 1\n', "versionCode Integer.valueOf(findProperty('plantedCode') ?: '1')\n"],
    [`versionName "${version}"`, `versionName findProperty('plantedName') ?: "${version}"`],
  ]);
}
