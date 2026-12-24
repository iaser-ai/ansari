import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { startSentryServer } from '../tests/fixtures/sentry-server.mjs';

/**
 * The two steps as the image runs them (#468): real processes and the real
 * `sentry-cli`, over a small export of the shape Expo writes, against a local
 * server that accepts or refuses.
 */
const script = fileURLToPath(new URL('./web-source-maps.mjs', import.meta.url));
const DSN = 'https://abc@sentry.example/1';
const TOKEN = 'dummy-upload-token-468-not-a-secret';
const EXPO_IDS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const SCRIPTS = ['_expo/static/js/web/entry-aaaa.js', '_expo/static/js/web/client-bbbb.js'];

let dist;
let server;

function write(path, text) {
  mkdirSync(dirname(join(dist, path)), { recursive: true });
  writeFileSync(join(dist, path), text);
}
const read = (path) => readFileSync(join(dist, path), 'utf8');
const maps = () => readdirSync(dist, { recursive: true }).filter((name) => String(name).endsWith('.map'));

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), 'web-source-maps-'));
  write('index.html', '<script src="/_expo/static/js/web/entry-aaaa.js"></script>');
  SCRIPTS.forEach((path, i) => {
    const name = path.split('/').at(-1);
    write(path, `var a${i}=${i};console.log(a${i});\n//# sourceMappingURL=/${path}.map\n//# debugId=${EXPO_IDS[i]}\n`);
    write(
      `${path}.map`,
      JSON.stringify({
        version: 3,
        file: name,
        sources: [`/lib/source-${i}.ts`],
        sourcesContent: [`const a = ${i};\nconsole.log(a);\n`],
        names: [],
        mappings: 'AAAA,QACA',
        debugId: EXPO_IDS[i],
      }),
    );
  });
});

afterEach(async () => {
  rmSync(dist, { recursive: true, force: true });
  await server?.close();
  server = undefined;
});

/** Not `spawnSync`: the stand-in server runs in this process. */
function run(step, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, step, dist], {
      env: { PATH: process.env.PATH, HOME: dist, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, output }));
  });
}

async function prepared(env = { EXPO_PUBLIC_SENTRY_DSN: DSN }) {
  const result = await run('prepare', env);
  expect(result.status, result.output).toBe(0);
}

describe('prepare', () => {
  it("gives every script the runtime code and its map's id, and removes Expo's", async () => {
    await prepared({});
    SCRIPTS.forEach((path, i) => {
      const map = JSON.parse(read(`${path}.map`));
      const id = map.debug_id ?? map.debugId;
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(id).not.toBe(EXPO_IDS[i]);
      expect(read(path)).toContain('_sentryDebugIds');
      expect(read(path)).toContain(`//# debugId=${id}`);
      expect(read(path) + read(`${path}.map`)).not.toContain(EXPO_IDS[i]);
    });
  });

  it('fails when a script has no map', async () => {
    rmSync(join(dist, `${SCRIPTS[1]}.map`));
    const { status, output } = await run('prepare');
    expect(status).toBe(1);
    expect(output).toContain('has no source map');
  });

  it('fails when there is no script', async () => {
    for (const path of SCRIPTS) rmSync(join(dist, path));
    const { status, output } = await run('prepare');
    expect(status).toBe(1);
    expect(output).toContain('no exported script');
  });

  it("fails when Expo's id is written in a way it does not remove", async () => {
    // `sentry-cli` then skips the file, which is the silent failure this step exists for.
    write(SCRIPTS[0], read(SCRIPTS[0]) + '// more\n');
    const { status, output } = await run('prepare');
    expect(status, output).toBe(1);
    expect(output).toContain('stack traces would be unreadable');
  });

  it('refuses a second run', async () => {
    await prepared();
    const { status, output } = await run('prepare');
    expect(status).toBe(1);
    expect(output).toContain('already prepared');
  });
});

describe('upload', () => {
  const env = () => ({ EXPO_PUBLIC_SENTRY_DSN: DSN, SENTRY_AUTH_TOKEN: TOKEN, SENTRY_URL: server.url });

  it('sends the files and maps to the committed project, then deletes every map', async () => {
    server = await startSentryServer({ accept: true });
    await prepared();
    const { status, output } = await run('upload', env());
    expect(status, output).toBe(0);
    expect(output).toContain('uploaded the source maps, and deleted them');
    expect(output).not.toContain(TOKEN);
    expect(server.requests.some(({ method, path }) => method === 'POST' && path.endsWith('/chunk-upload/'))).toBe(true);
    const assembled = server.requests.filter(({ path }) => path.endsWith('/assemble/'));
    expect(assembled.length).toBeGreaterThan(0);
    for (const { path, body } of assembled) {
      expect(path).toContain('/organizations/ansari-project-llc/');
      expect(JSON.parse(body.toString()).projects).toEqual(['ansari-frontend']);
    }
    expect(maps()).toEqual([]);
    expect(existsSync(join(dist, '.source-maps.json'))).toBe(false);
    for (const path of SCRIPTS) expect(read(path)).toContain('_sentryDebugIds');
  });

  it("takes a self-hoster's organization and project", async () => {
    server = await startSentryServer({ accept: true });
    await prepared();
    const { status, output } = await run('upload', { ...env(), SENTRY_ORG: 'their-org', SENTRY_PROJECT: 'their-app' });
    expect(status, output).toBe(0);
    const { path, body } = server.requests.find((one) => one.path.endsWith('/assemble/'));
    expect(path).toContain('/organizations/their-org/');
    expect(JSON.parse(body.toString()).projects).toEqual(['their-app']);
  });

  it('fails when the server refuses, before anything is deleted', async () => {
    server = await startSentryServer({ accept: false });
    await prepared();
    const { status, output } = await run('upload', env());
    expect(status).toBe(1);
    expect(output).toContain('sentry-cli sourcemaps upload failed');
    expect(server.requests.length).toBeGreaterThan(0);
    expect(maps()).toHaveLength(2);
  });

  it('fails with a DSN and no token', async () => {
    await prepared();
    const { status, output } = await run('upload', { EXPO_PUBLIC_SENTRY_DSN: DSN, SENTRY_AUTH_TOKEN: ' ' });
    expect(status).toBe(1);
    expect(output).toContain('SENTRY_AUTH_TOKEN is unset or empty');
    expect(maps()).toHaveLength(2);
  });

  it.each([
    ['only prepare', { EXPO_PUBLIC_SENTRY_DSN: DSN }, {}],
    ['only upload', {}, { EXPO_PUBLIC_SENTRY_DSN: DSN, SENTRY_AUTH_TOKEN: TOKEN }],
  ])('fails when %s had the DSN', async (_label, first, second) => {
    await prepared(first);
    const { status, output } = await run('upload', second);
    expect(status).toBe(1);
    expect(output).toContain('set in only one of the two steps');
  });

  it('fails when nothing was prepared', async () => {
    const { status, output } = await run('upload');
    expect(status).toBe(1);
    expect(output).toContain('nothing was prepared');
  });

  it.each([{}, { SENTRY_AUTH_TOKEN: TOKEN }])('without a DSN sends nothing and still deletes the maps (%j)', async (extra) => {
    server = await startSentryServer({ accept: true });
    await prepared({});
    const { status, output } = await run('upload', { SENTRY_URL: server.url, ...extra });
    expect(status, output).toBe(0);
    expect(output).toContain('without an upload');
    expect(server.requests).toEqual([]);
    expect(maps()).toEqual([]);
  });

  it('fails when a built file contains the token', async () => {
    write('assets/planted.txt', `x${TOKEN}y`);
    await prepared({});
    const { status, output } = await run('upload', { SENTRY_AUTH_TOKEN: TOKEN });
    expect(status).toBe(1);
    expect(output).toContain('a built file contains the upload token');
    expect(output).not.toContain(TOKEN);
  });
});
