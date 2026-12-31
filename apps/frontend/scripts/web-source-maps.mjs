/**
 * The source maps of the web image (#468), in two steps, run by
 * `Dockerfile.web` after `build:web --source-maps external`:
 *
 *   node scripts/web-source-maps.mjs prepare dist
 *   node scripts/web-source-maps.mjs upload dist
 *
 * `prepare` gives each exported file a debug id that its errors carry. Expo
 * writes an id of its own into the file and the map, but not the code that
 * puts it on an error, and `sentry-cli` then skips the file as already done:
 * the upload succeeds and the stack traces stay unreadable. So Expo's id is
 * removed first, and the result is checked. It needs no token and no network.
 *
 * `upload` sends the files and maps to Sentry when the image has a DSN, and
 * then deletes every map, DSN or not, so that none is served. A refused upload
 * stops here, before anything is deleted, and fails the image.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Not secrets. The project is the new app's own; `ansari-frontend` in Sentry is the legacy app's. */
const ORG = 'ansari-project-llc';
const PROJECT = 'ansari-app';
const SENTRY = 'https://sentry.io/';

/** Written by `prepare`, read and deleted by `upload`. */
const RECORD = '.source-maps.json';
const EXPO_DEBUG_ID = /\n\/\/# debugId=[0-9a-f-]+\s*$/;

const hasDsn = (env) => Boolean(env.EXPO_PUBLIC_SENTRY_DSN?.trim());

/** Every file under a directory, as paths. */
function filesIn(dir) {
  return readdirSync(dir, { recursive: true })
    .map((name) => join(dir, String(name)))
    .filter((path) => statSync(path).isFile());
}

function sentryCli(args, env) {
  const bin = createRequire(import.meta.url).resolve('@sentry/cli/bin/sentry-cli');
  const { status, error, signal } = spawnSync(process.execPath, [bin, ...args], { env, stdio: 'inherit' });
  if (error || status !== 0) {
    throw new Error(`sentry-cli ${args.slice(0, 2).join(' ')} failed (${error?.message ?? signal ?? `exit ${status}`}).`);
  }
}

/** The problem with one exported file, or null when its errors will find its map. */
function debugIdProblem(js) {
  const code = readFileSync(js, 'utf8');
  const map = JSON.parse(readFileSync(`${js}.map`, 'utf8'));
  const id = map.debug_id ?? map.debugId;
  if (!id) return 'its map has no debug id';
  // The code that puts the id on an error, and the comment the upload reads.
  if (!new RegExp(`_sentryDebugIds\\[\\w+\\]="${id}"`).test(code)) return "it does not register its map's debug id";
  if (!code.includes(`//# debugId=${id}`)) return "it does not name its map's debug id";
  return null;
}

export function prepare(dist, env) {
  // A second run would leave the first run's id in the file as well.
  if (existsSync(join(dist, RECORD))) throw new Error(`${dist} is already prepared: export it again.`);
  const scripts = filesIn(join(dist, '_expo')).filter((path) => path.endsWith('.js'));
  if (scripts.length === 0) throw new Error(`no exported script in ${dist}.`);
  for (const js of scripts) {
    if (!existsSync(`${js}.map`)) throw new Error(`${js} has no source map: export with --source-maps external.`);
    writeFileSync(js, readFileSync(js, 'utf8').replace(EXPO_DEBUG_ID, '\n'));
    const { debugId: _expo, debug_id: _other, ...map } = JSON.parse(readFileSync(`${js}.map`, 'utf8'));
    writeFileSync(`${js}.map`, JSON.stringify(map));
  }
  sentryCli(['sourcemaps', 'inject', dist], env);
  for (const js of scripts) {
    const problem = debugIdProblem(js);
    if (problem) throw new Error(`${js}: ${problem}, so its stack traces would be unreadable.`);
  }
  writeFileSync(join(dist, RECORD), JSON.stringify({ dsn: hasDsn(env) }));
  return `${scripts.length} script(s) carry their map's debug id`;
}

export function upload(dist, env) {
  const record = join(dist, RECORD);
  if (!existsSync(record)) throw new Error('nothing was prepared: run `prepare` first.');
  const dsn = hasDsn(env);
  // The two steps run in different build stages, and a variable that one of
  // them does not declare is silently unset there.
  if (JSON.parse(readFileSync(record, 'utf8')).dsn !== dsn) {
    throw new Error('EXPO_PUBLIC_SENTRY_DSN is set in only one of the two steps; both build stages must declare it.');
  }
  const token = env.SENTRY_AUTH_TOKEN?.trim();
  if (dsn) {
    if (!token) throw new Error('SENTRY_AUTH_TOKEN is unset or empty.');
    sentryCli(['sourcemaps', 'upload', dist], {
      ...env,
      SENTRY_AUTH_TOKEN: token,
      SENTRY_ORG: env.SENTRY_ORG?.trim() || ORG,
      SENTRY_PROJECT: env.SENTRY_PROJECT?.trim() || PROJECT,
      SENTRY_URL: env.SENTRY_URL?.trim() || SENTRY,
    });
  }
  rmSync(record);
  for (const path of filesIn(dist)) if (path.endsWith('.map')) rmSync(path);

  const left = filesIn(dist);
  if (left.some((path) => path.endsWith('.map'))) throw new Error('a source map is left.');
  if (token && left.some((path) => readFileSync(path).includes(token))) {
    throw new Error('a built file contains the upload token.');
  }
  return dsn ? 'uploaded the source maps, and deleted them' : 'no DSN: deleted the source maps without an upload';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [step, dist] = process.argv.slice(2);
  const run = { prepare, upload }[step];
  if (!run || !dist) {
    console.error('usage: node scripts/web-source-maps.mjs prepare|upload <dist>');
    process.exit(2);
  }
  try {
    console.log(`web-source-maps: ${run(dist, process.env)}`);
  } catch (error) {
    console.error(`web-source-maps: ${error.message}`);
    process.exit(1);
  }
}
