/**
 * Puts the deliberate failures and the switches of check-sentry-phone.mjs into
 * a throwaway copy of the app (#534). Every change must find its place exactly
 * once, so that a check cannot pass because nothing was planted.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

/** The deliberate native crashes. A plugin of the copy puts them into the generated project. */
function plantNative(app) {
  const folder = join(app, 'planted-native');
  mkdirSync(folder, { recursive: true });
  for (const file of ['planted-plugin.js', 'Planted.mm', 'Planted.swift', 'Planted.kt']) copyFileSync(join(HERE, file), join(folder, file));
  for (const file of ['Planted.swift', 'Planted.kt']) replaceOnce(join(folder, file), [['__MARKERS__', native(Object.values(MARKERS))]]);
  replaceOnce(join(app, 'app.config.ts'), [['  plugins.push(...crashReportingPlugins());\n', "  plugins.push(...crashReportingPlugins(), './planted-native/planted-plugin.js');\n"]]);
}

function plantJavaScript(app, planPort) {
  copyFileSync(join(HERE, 'planted.tsx'), join(app, 'planted.tsx'));
  copyFileSync(join(HERE, 'planted-start.ts'), join(app, 'planted-start.ts'));
  replaceOnce(join(app, 'planted-start.ts'), [['__PLAN_PORT__', String(planPort)]]);
  // Imports run in their order: this one right after the start of Sentry.
  writeFileSync(join(app, 'planted-early.ts'), "import { early } from './planted-start';\n\nearly();\n");
  replaceOnce(join(app, 'index.ts'), [
    ["import './lib/sentry/start';\nimport 'expo-router/entry';", "import './lib/sentry/start';\nimport './planted-early';\nimport 'expo-router/entry';\nimport './planted';"],
  ]);
  replaceOnce(join(app, 'app', '_layout.tsx'), [
    ["import { ZodError } from 'zod';", "import { ZodError } from 'zod';\nimport { PlantedBreak } from '@/planted';"],
    ['          <NativeChrome />\n', '          <NativeChrome />\n          <PlantedBreak />\n'],
  ]);
  const plan = '(globalThis as { plantedPlan?: { noscrub?: boolean } }).plantedPlan?.noscrub';
  replaceOnce(join(app, 'lib', 'sentry', 'old-app-files.ts'), [
    ["import { Platform } from 'react-native';\n", "import { Platform } from 'react-native';\n\nimport { cut, has } from '@/planted-start';\n"],
    ['for (const folder of left()) folder.delete();', "for (const folder of left()) {\n      if (has('cut')) cut(folder);\n      folder.delete();\n    }"],
  ]);
  replaceOnce(join(app, 'lib', 'sentry', 'phone-client.ts'), [
    ["import { createGate } from './transport';\n", "import { createGate } from './transport';\nimport { has, log, planServer, value } from '@/planted-start';\n"],
    [
      '  if (!deleteOldAppFiles()) return null;\n',
      "  const gone = has('nodelete') || deleteOldAppFiles();\n  log(`deletion ended: ${gone}`);\n  if (!gone) return null;\n  log('start');\n",
    ],
    ['settle(didCallNativeInit),', '{\n      log(`native up: ${didCallNativeInit}`);\n      settle(didCallNativeInit);\n    },'],
    ['    dsn: config.dsn,\n', "    dsn: value('dsn') ?? config.dsn,\n"],
    ['const error = withoutMessages(failure.error);', `const error = ${plan} ? (failure.error as Error) : withoutMessages(failure.error);`],
    ['return scrubbed && gate.pass(', `if (${plan}) return gate.pass(event);\n      return scrubbed && gate.pass(`],
    // What JavaScript gives to native code, for the script to compare.
    [
      'gate.guard(makeNativeTransport(options)),',
      `{
      const inner = makeNativeTransport(options);
      return gate.guard({
        send: (envelope: Parameters<typeof inner.send>[0]) => {
          void fetch(\`\${planServer()}/bridge\`, { method: 'POST', body: JSON.stringify(envelope) }).catch(() => {});
          return inner.send(envelope);
        },
        flush: (timeout?: number) => inner.flush(timeout),
      });
    },`,
    ],
  ]);
}

export function plant(app, planPort) {
  if (!existsSync(join(app, '..', '..', '.git', '.ansari-phone-copy'))) throw new Error(`${app} is not a throwaway copy.`);
  plantNative(app);
  plantJavaScript(app, planPort);
}

/** After the project was generated. Android refuses plain HTTP; the copy alone may use it, for the collector. */
export function plantProject(app, system) {
  if (system !== 'android') return;
  replaceOnce(join(app, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), [['<application ', '<application android:usesCleartextTraffic="true" ']]);
}
