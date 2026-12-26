import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { startSentryServer } from '../../frontend/tests/fixtures/sentry-server.mjs';

/**
 * The API image's source maps (#469): the script as the image runs it, with the
 * real `sentry-cli` over a small build of the shape Next writes, against a local
 * server that accepts or refuses; and the Dockerfile's stages.
 */
const apiDir = resolve(__dirname, '..');
const script = join(apiDir, 'scripts/source-maps.mjs');
const DSN = 'https://abc@sentry.example/1';
const TOKEN = 'dummy-upload-token-469-not-a-secret';
const SCRIPTS = ['server/app/api/x/[id]/route.js', 'server/chunks/12.js'];
const MANIFEST = 'server/app/api/x/[id]/route_client-reference-manifest.js';

type Server = Awaited<ReturnType<typeof startSentryServer>>;
let dist: string;
let server: Server | undefined;

function write(path: string, text: string) {
  mkdirSync(dirname(join(dist, path)), { recursive: true });
  writeFileSync(join(dist, path), text);
}
const read = (path: string) => readFileSync(join(dist, path), 'utf8');
const maps = () => readdirSync(dist, { recursive: true }).filter((name) => String(name).endsWith('.map'));

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), 'api-source-maps-'));
  write(MANIFEST, 'globalThis.__RSC_MANIFEST={};');
  SCRIPTS.forEach((path, i) => {
    const name = path.split('/').at(-1);
    write(path, `"use strict";var a${i}=${i};console.log(a${i});\n//# sourceMappingURL=${name}.map`);
    write(
      `${path}.map`,
      JSON.stringify({ version: 3, file: name, sources: [`webpack://ansari-api/lib/s${i}.ts`], sourcesContent: ['x'], names: [], mappings: 'AAAA' })
    );
  });
});

afterEach(async () => {
  rmSync(dist, { recursive: true, force: true });
  await server?.close();
  server = undefined;
});

/** Not `spawnSync`: the stand-in server runs in this process. */
function run(step: string, env: Record<string, string> = {}) {
  return new Promise<{ status: number | null; output: string }>((done, reject) => {
    const child = spawn(process.execPath, [script, step, dist], {
      env: { PATH: process.env.PATH, HOME: dist, ...env } as unknown as NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (status) => done({ status, output }));
  });
}

async function prepared() {
  const { status, output } = await run('prepare');
  expect(status, output).toBe(0);
}

describe('source-maps.mjs prepare', () => {
  it("gives every compiled file its map's id, and leaves Next's manifests alone", async () => {
    await prepared();
    for (const path of SCRIPTS) {
      const map = JSON.parse(read(`${path}.map`));
      const id = map.debug_id ?? map.debugId;
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(read(path)).toMatch(new RegExp(`_sentryDebugIds\\[\\w+\\]="${id}"`));
      expect(read(path)).toContain(`//# debugId=${id}`);
    }
    expect(read(MANIFEST)).toBe('globalThis.__RSC_MANIFEST={};');
  });

  it('fails when a compiled file has no map, as when the build stops making them', async () => {
    rmSync(join(dist, `${SCRIPTS[1]}.map`));
    const { status, output } = await run('prepare');
    expect(status).toBe(1);
    expect(output).toMatch(/12\.js: it has no source map/);
  });

  it('fails when a file registers a second id', async () => {
    write(SCRIPTS[1], `e._sentryDebugIds[n]="11111111-1111-4111-8111-111111111111";${read(SCRIPTS[1])}`);
    const { status, output } = await run('prepare');
    expect(status).toBe(1);
    expect(output).toContain("does not register its map's debug id, and only that");
  });

  it('fails when there is no build, or nothing compiled in it', async () => {
    for (const path of SCRIPTS) rmSync(join(dist, path));
    const empty = await run('prepare');
    expect(empty.status).toBe(1);
    expect(empty.output).toContain('no compiled server file');
    rmSync(join(dist, 'server'), { recursive: true });
    const { status, output } = await run('prepare');
    expect(status).toBe(1);
    expect(output).toContain('no built server');
  });
});

describe('source-maps.mjs upload', () => {
  const env = () => ({ SENTRY_DSN: DSN, SENTRY_AUTH_TOKEN: TOKEN, SENTRY_URL: server!.url });

  it('sends the maps to the committed project, then deletes every map', async () => {
    server = await startSentryServer({ accept: true });
    await prepared();
    const { status, output } = await run('upload', env());
    expect(status, output).toBe(0);
    expect(output).toContain('uploaded the source maps, and deleted them');
    expect(output).not.toContain(TOKEN);
    const sent = server.requests
      .filter(({ method, path }) => method === 'POST' && path.endsWith('/chunk-upload/'))
      .map(({ body }) => body.toString('latin1'))
      .join('');
    expect(sent).toContain('12.js.map');
    expect(sent).toContain('route.js.map');
    const assembled = server.requests.filter(({ path }) => path.endsWith('/assemble/'));
    expect(assembled.length).toBeGreaterThan(0);
    for (const { path, body } of assembled) {
      expect(path).toContain('/organizations/ansari-project-llc/');
      expect(JSON.parse(body.toString()).projects).toEqual(['ansari-api']);
    }
    expect(maps()).toEqual([]);
    for (const path of SCRIPTS) expect(read(path)).toContain('_sentryDebugIds');
  });

  it("takes a self-hoster's organization and project", async () => {
    server = await startSentryServer({ accept: true });
    await prepared();
    const { status, output } = await run('upload', { ...env(), SENTRY_ORG: 'their-org', SENTRY_PROJECT: 'their-api' });
    expect(status, output).toBe(0);
    const { path, body } = server.requests.find((one) => one.path.endsWith('/assemble/'))!;
    expect(path).toContain('/organizations/their-org/');
    expect(JSON.parse(body.toString()).projects).toEqual(['their-api']);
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

  it('fails with a DSN and a blank token', async () => {
    await prepared();
    const { status, output } = await run('upload', { SENTRY_DSN: DSN, SENTRY_AUTH_TOKEN: ' ' });
    expect(status).toBe(1);
    expect(output).toContain('SENTRY_AUTH_TOKEN is unset or empty');
    expect(maps()).toHaveLength(2);
  });

  it('fails when nothing was prepared', async () => {
    const { status, output } = await run('upload');
    expect(status).toBe(1);
    expect(output).toContain('its map has no debug id');
  });

  it('fails when a map is left anywhere outside the server files', async () => {
    write('static/chunks/page.js.map', '{}');
    await prepared();
    const { status, output } = await run('upload');
    expect(status).toBe(1);
    expect(output).toMatch(/1 source map\(s\) left outside server\/, such as .*page\.js\.map/);
  });

  it('fails when a built file contains the token, and does not print it', async () => {
    write('static/planted.txt', `x${TOKEN}y`);
    await prepared();
    const { status, output } = await run('upload', { SENTRY_AUTH_TOKEN: TOKEN });
    expect(status).toBe(1);
    expect(output).toContain('a built file contains the upload token');
    expect(output).not.toContain(TOKEN);
  });

  it('without a DSN sends nothing, token or not, and still deletes the maps', async () => {
    server = await startSentryServer({ accept: true });
    await prepared();
    const { status, output } = await run('upload', { SENTRY_URL: server.url, SENTRY_AUTH_TOKEN: TOKEN });
    expect(status, output).toBe(0);
    expect(output).toContain('without an upload');
    expect(server.requests).toEqual([]);
    expect(maps()).toEqual([]);
  });
});

describe('Dockerfile stages', () => {
  const dockerfile = readFileSync(join(apiDir, 'Dockerfile'), 'utf8');

  /** Each stage as `name < from`, with its instructions; comments removed. */
  function stagesOf(text: string) {
    const stages = [{ name: '(before)', lines: [] as string[] }];
    for (const line of text.split('\n').filter((one) => one.trim() && !/^\s*#/.test(one))) {
      const from = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
      if (from) stages.push({ name: `${from[2] ?? '(served)'} < ${from[1]}`, lines: [] });
      else stages.at(-1)!.lines.push(line.trim());
    }
    return stages;
  }

  /** What is wrong with how the stages handle the token and the maps. */
  function problems(text: string): string[] {
    const stages = stagesOf(text);
    const found: string[] = [];
    const lines = (name: string) => stages.find((one) => one.name.startsWith(`${name} <`))?.lines ?? [];
    const at = (name: string, pattern: RegExp) => lines(name).findIndex((line) => pattern.test(line));

    const names = stages.slice(1).map(({ name }) => name).join(', ');
    if (names !== 'token-check < node:22-slim, base < node:22-slim, builder < base, maps < builder, (served) < base') {
      found.push(`stages: ${names}`);
    }
    // Any instruction naming the token, not only an ARG of its own line; the refusal in `base` aside.
    const refusal = /^RUN if \[ -n "\$SENTRY_AUTH_TOKEN" \]; then .*exit 1; fi$/;
    const naming = stages.filter((one) => one.lines.some((line) => line.includes('SENTRY_AUTH_TOKEN') && !refusal.test(line))).map(({ name }) => name.split(' <')[0]);
    if (naming.join(' ') !== 'token-check maps') found.push(`token named in: ${naming.join(' ')}`);
    for (const name of ['token-check', 'maps']) {
      for (const arg of ['SENTRY_DSN', 'SENTRY_AUTH_TOKEN']) {
        if (!lines(name).includes(`ARG ${arg}`)) found.push(`no ${arg} in ${name}`);
      }
    }
    const refused = at('base', refusal);
    if (refused < 0 || refused > at('base', /^RUN pnpm install /)) found.push('no refusal before the install');
    if (at('builder', /^COPY --from=token-check /) < 0) found.push('the token check is unused, so it is skipped');
    const build = at('builder', /pnpm --filter ansari-api build$/);
    if (build < 0 || at('builder', /source-maps\.mjs prepare /) < build) found.push('maps not prepared');
    const certificates = at('maps', /^RUN apt-get update && apt-get install .*\bca-certificates$/);
    if (certificates < 0 || certificates > at('maps', /^ARG /)) found.push('no CA certificates before the token');
    const uploaded = at('maps', /source-maps\.mjs upload /);
    if (uploaded < 0) found.push('maps not uploaded');
    const uncached = at('maps', /^RUN rm -rf apps\/api\/\.next\/cache$/);
    if (uncached < 0 || uncached > uploaded) found.push('the build cache is served');
    const copied = lines('(served)').filter((line) => line.startsWith('COPY'));
    if (copied.join() !== 'COPY --from=maps /repo/apps/api/.next apps/api/.next') found.push('served build not from maps');
    return found;
  }

  it('keeps the token from the install, the build and the served image, which has no map', () => {
    expect(problems(dockerfile)).toEqual([]);
  });

  const planted: [string, string, string, string][] = [
    ['the token in base', 'WORKDIR /repo\n', 'WORKDIR /repo\nARG SENTRY_AUTH_TOKEN\n', 'token named in: token-check base maps'],
    ['no refusal', 'RUN if [ -n "$SENTRY_AUTH_TOKEN" ]', '# RUN if', 'no refusal before the install'],
    ['no CA certificates', 'RUN apt-get update', '# RUN apt-get update', 'no CA certificates before the token'],
    ['the build cache kept', 'RUN rm -rf', '# RUN rm -rf', 'the build cache is served'],
    ['maps without the DSN', 'ca-certificates\nARG SENTRY_DSN', 'ca-certificates', 'no SENTRY_DSN in maps'],
    ['an unused check stage', 'COPY --from=token-check', '# COPY --from=token-check', 'the token check is unused'],
    ['no prepare', 'RUN node apps/api/scripts/source-maps.mjs prepare', '# RUN', 'maps not prepared'],
    ['no upload', 'RUN node apps/api/scripts/source-maps.mjs upload', '# RUN', 'maps not uploaded'],
    ['the build served from builder', 'COPY --from=maps', 'COPY --from=builder', 'served build not from maps'],
    ['a served stage made from maps', 'FROM base\nCOPY', 'FROM maps\nCOPY', 'stages:'],
  ];
  it.each(planted)('the check finds %s', (_label, from, to, expected) => {
    const changed = dockerfile.replace(from, () => to);
    expect(changed).not.toBe(dockerfile);
    expect(problems(changed).join('\n')).toContain(expected);
  });
});
