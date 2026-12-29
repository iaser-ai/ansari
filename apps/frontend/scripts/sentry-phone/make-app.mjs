/**
 * Builds what check-sentry-phone.mjs runs (#534), in a throwaway copy of the
 * app with the failures planted: a release build, a development build, and two
 * exported updates. What they upload goes to a stand-in for Sentry, and its ids
 * are kept, to be compared with those in the reports.
 */
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startSentryServer } from '../../tests/fixtures/sentry-server.mjs';
import { build, BUILD_ENV, built, exportUpdate, generate, idsInBundle, must, phoneCopy, uploadUpdate } from '../phone-copy.mjs';
import { plant, plantProject, replaceOnce } from './plant.mjs';

/** Beside the copy: a later build of the uploads' check would replace them there. */
const apk = (name) => join(tmpdir(), `ansari-phone-planted-${name}.apk`);
export const APKS = { release: apk('release'), development: apk('development'), dev: apk('dev') };
const updates = (system, name) => join(tmpdir(), `ansari-phone-updates-${system}`, name);

const idsOf = async (files) => (await Promise.all(files.filter(({ kind }) => kind === 'maps').map(idsInBundle))).flat();

/** Runs `work` with the environment of a build whose uploads are taken, and gives the server. */
async function uploading(dsn, work) {
  const server = await startSentryServer({ accept: true });
  try {
    await work({ ...dsn, SENTRY_URL: server.url, SENTRY_AUTH_TOKEN: 'made-up-upload-token-534' });
    return server;
  } finally {
    await server.close();
  }
}

/** Stops when it does not build, since an old app would be run instead. */
async function buildOrStop(app, system, env, options) {
  const result = await build(app, system, env, options);
  if (result.status === 0) return;
  const log = join(tmpdir(), `ansari-phone-build-${system}.log`);
  writeFileSync(log, result.output);
  throw new Error(`the planted app does not build: ${log}`);
}

/** An update as the job that publishes one makes it, with its source map uploaded. */
async function makeUpdate(app, system, name, dsn) {
  const folder = updates(system, name);
  rmSync(folder, { recursive: true, force: true });
  await exportUpdate(app, folder, [system], dsn);
  writeFileSync(join(folder, 'expo-config.json'), await must('npx', ['expo', 'config', '--json', '--type', 'public'], { cwd: app, env: { ...BUILD_ENV, ...dsn } }).then((text) => text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)));
  const { files } = await uploading(dsn, async (env) => {
    const result = await uploadUpdate(app, folder, env);
    if (result.status !== 0) throw new Error(`the update's source map was not uploaded:\n${result.output.slice(-3000)}`);
  });
  return { folder, maps: await idsOf(files) };
}

/**
 * `{ app, uploaded, updates }`. With `reuse`, what the last run made. Without a
 * DSN there is only the release build, and `uploaded` counts the requests.
 */
export async function makeApp(system, { reuse, dsn, planPort, withDsn }) {
  const kept = join(tmpdir(), `ansari-phone-made-${system}.json`);
  if (reuse && existsSync(kept)) return JSON.parse(readFileSync(kept, 'utf8'));
  rmSync(kept, { force: true });
  const app = await phoneCopy(system);
  plant(app, planPort);
  await generate(app, system, dsn);
  plantProject(app, system);
  const server = await uploading(dsn, (env) => buildOrStop(app, system, env));
  const keep = (name, configuration = 'Release') => system === 'android' && copyFileSync(join(built(app, system, configuration), `app-${configuration.toLowerCase()}.apk`), APKS[name]);
  keep('release');
  if (!withDsn) return { app, uploaded: { requests: server.requests.length } };
  const uploaded = { maps: await idsOf(server.files), others: server.files.filter(({ kind }) => kind !== 'maps').map(({ kind, name, id }) => ({ kind, name, id })) };
  if (system === 'android') {
    await uploading(dsn, (env) => buildOrStop(app, system, env, { more: ['-PplantedChannel=development'] }));
    keep('development');
  }
  await buildOrStop(app, system, dsn, { configuration: 'Debug', more: ['-PplantedChannel=development'] });
  keep('dev', 'Debug');
  const made = { app, uploaded, updates: await makeUpdates(app, system, dsn) };
  writeFileSync(kept, JSON.stringify(made));
  return made;
}

/** One that reports, and one with the switch that turns reporting off. */
async function makeUpdates(app, system, dsn) {
  const changed = async (name, file, pair) => {
    const path = join(app, file);
    const before = readFileSync(path, 'utf8');
    replaceOnce(path, [pair]);
    return makeUpdate(app, system, name, dsn).finally(() => writeFileSync(path, before));
  };
  // Another text than in the build: the same bundle would have the same debug id.
  const on = await changed('on', 'planted-start.ts', ["log('early error');", "log('early error');\n  log('in an update');"]);
  const off = await changed('off', join('lib', 'sentry', 'config.ts'), ['const PHONES_REPORT = true;', 'const PHONES_REPORT = false;']);
  return { on, off };
}
