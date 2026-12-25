/**
 * The source maps of the API image (#469), in two steps, run by the Dockerfile
 * after `next build`:
 *
 *   node scripts/source-maps.mjs prepare .next
 *   node scripts/source-maps.mjs upload .next
 *
 * `prepare` gives each built server file a debug id that its errors carry, and
 * checks it. Sentry finds a map by that id, not by a release name, so nothing
 * here sets a release. It needs no token and no network.
 *
 * `upload` sends the files and maps to Sentry when the image has a DSN, and
 * then deletes every map, DSN or not. A refused upload stops here, before
 * anything is deleted, and fails the image.
 *
 * The web image's twin is apps/frontend/scripts/web-source-maps.mjs.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Not secrets. */
const ORG = 'ansari-project-llc';
const PROJECT = 'ansari-api';
const SENTRY = 'https://sentry.io/';

/** Lists that Next writes, not compiled code: they have no map. */
const MANIFEST = /-manifest\.js$/;
const IGNORE_MANIFESTS = ['--ignore', '**/*-manifest.js'];

/** Every file under a directory, as paths. */
function filesIn(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** The files under `<dist>/server`, as paths. Only server code reports errors. */
function serverFiles(dist) {
  const dir = join(dist, 'server');
  if (!existsSync(dir)) throw new Error(`no built server in ${dist}: run \`next build\` first.`);
  return filesIn(dir);
}

function compiledScripts(dist) {
  const scripts = serverFiles(dist).filter((path) => path.endsWith('.js') && !MANIFEST.test(path));
  if (scripts.length === 0) throw new Error(`no compiled server file in ${dist}.`);
  return scripts;
}

function sentryCli(args, env) {
  const bin = createRequire(import.meta.url).resolve('@sentry/cli/bin/sentry-cli');
  const { status, error, signal } = spawnSync(process.execPath, [bin, ...args], { env, stdio: 'inherit' });
  if (error || status !== 0) {
    throw new Error(`sentry-cli ${args.slice(0, 2).join(' ')} failed (${error?.message ?? signal ?? `exit ${status}`}).`);
  }
}

/** Why the errors of one built file would not find its map, or null when they will. */
function debugIdProblem(js) {
  if (!existsSync(`${js}.map`)) return 'it has no source map';
  const code = readFileSync(js, 'utf8');
  const map = JSON.parse(readFileSync(`${js}.map`, 'utf8'));
  const id = map.debug_id ?? map.debugId;
  if (!id) return 'its map has no debug id';
  // The code that puts the id on an error (one id only), and the comment the upload reads.
  const registered = [...code.matchAll(/_sentryDebugIds\[\w+\]="([0-9a-f-]+)"/g)].map((match) => match[1]);
  if (registered.length !== 1 || registered[0] !== id) return "it does not register its map's debug id, and only that";
  if (!code.includes(`//# debugId=${id}`)) return "it does not name its map's debug id";
  return null;
}

function checkDebugIds(scripts) {
  for (const js of scripts) {
    const problem = debugIdProblem(js);
    if (problem) throw new Error(`${js}: ${problem}, so its stack traces would be unreadable.`);
  }
}

export function prepare(dist, env) {
  const scripts = compiledScripts(dist);
  sentryCli(['sourcemaps', 'inject', ...IGNORE_MANIFESTS, join(dist, 'server')], env);
  checkDebugIds(scripts);
  return `${scripts.length} server file(s) carry their map's debug id`;
}

export function upload(dist, env) {
  checkDebugIds(compiledScripts(dist));
  const dsn = Boolean(env.SENTRY_DSN?.trim());
  const token = env.SENTRY_AUTH_TOKEN?.trim();
  if (dsn) {
    if (!token) throw new Error('SENTRY_AUTH_TOKEN is unset or empty, and SENTRY_DSN is set.');
    sentryCli(['sourcemaps', 'upload', ...IGNORE_MANIFESTS, join(dist, 'server')], {
      ...env,
      SENTRY_AUTH_TOKEN: token,
      SENTRY_ORG: env.SENTRY_ORG?.trim() || ORG,
      SENTRY_PROJECT: env.SENTRY_PROJECT?.trim() || PROJECT,
      SENTRY_URL: env.SENTRY_URL?.trim() || SENTRY,
    });
  }
  for (const path of serverFiles(dist)) if (path.endsWith('.map')) rmSync(path);
  // A map elsewhere (a browser map, say) was neither prepared nor uploaded, and would be served.
  const left = filesIn(dist);
  const leftMaps = left.filter((path) => path.endsWith('.map'));
  if (leftMaps.length > 0) throw new Error(`${leftMaps.length} source map(s) left outside server/, such as ${leftMaps[0]}.`);
  if (token && left.some((path) => readFileSync(path).includes(token))) throw new Error('a built file contains the upload token.');
  return dsn ? 'uploaded the source maps, and deleted them' : 'no SENTRY_DSN: deleted the source maps without an upload';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [step, dist] = process.argv.slice(2);
  const run = { prepare, upload }[step];
  if (!run || !dist) {
    console.error('usage: node scripts/source-maps.mjs prepare|upload <dist>');
    process.exit(2);
  }
  try {
    console.log(`source-maps: ${run(dist, process.env)}`);
  } catch (error) {
    console.error(`source-maps: ${error.message}`);
    process.exit(1);
  }
}
