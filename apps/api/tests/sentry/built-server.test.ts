// What Sentry is sent by the built server (#617). `next build` puts the
// reporting module in three bundles (the routes', middleware.js and
// instrumentation.js, which has the backstop), and vitest loads it once, so
// only a build shows whether the backstop knows what the other two built. This
// builds a copy of the app, starts it with NODE_ENV=production and no cache,
// and reads what arrives at a local collector.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '@/lib/report';

import { copyApp } from '../cors/next-server';

const APP_DIR = path.resolve(__dirname, '../..');
const NEXT = path.join('node_modules', 'next', 'dist', 'bin', 'next');
const MARKER = ['planted', 'marker', 'text'].join('-');

// Failures the app has no way to provoke from outside: a route in the copy only.
const PROBE_ROUTE = `
import * as Sentry from '@sentry/nextjs';
import { scrubbed } from '@/lib/report';
import { withReporting } from '@/lib/report/route';

export const dynamic = 'force-dynamic';
const failure = (name: string) => Object.assign(new Error('${MARKER}'), { name, code: 'PROBE1' });

export const GET = withReporting('GET /api/probe/[kind]' as never, async (_request: Request, context: { params: Promise<{ kind: string }> }) => {
  const { kind } = await context.params;
  if (kind === 'escapes') throw failure('Escaped');
  if (kind === 'raw') Sentry.captureException(failure('Raw'));
  if (kind === 'copied') {
    const built = scrubbed('GET /api/probe/[kind]' as never, failure('Built'));
    const copy = Object.create(Object.getPrototypeOf(built), Object.getOwnPropertyDescriptors(built));
    Sentry.captureException(Object.assign(copy, { name: 'Copied' }));
    Sentry.captureException(Object.assign(structuredClone(built), { name: 'Cloned' }));
  }
  return new Response('ok');
});
`;

type SentException = { type?: string; value?: string };
type SentEvent = { exception?: { values?: SentException[] }; tags?: Record<string, string> };

let dir: string | undefined;
let collector: http.Server | undefined;
/** The build, then the server: whichever runs is stopped at the end, also after a timeout. */
let child: ChildProcess | undefined;
let output = '';
let received = '';
const events: SentEvent[] = [];
const statuses: Record<string, number> = {};

const tagged = (place: string) => events.filter((event) => event.tags?.['server-error'] === place);
const named = (type: string) => events.flatMap((event) => event.exception?.values ?? []).filter((one) => one.type === type);

async function until(what: string, ready: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end || (child && child.exitCode !== null)) throw new Error(`no ${what}\n${output}\n${JSON.stringify(events)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Next in the copy, with this environment and no other. */
function next(args: string[], env: Record<string, string>): ChildProcess {
  const kept = ['PATH', 'HOME', 'SystemRoot', 'TEMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'];
  const base = Object.fromEntries(kept.map((name) => [name, process.env[name]]).filter(([, value]) => value !== undefined));
  const child = spawn(process.execPath, [NEXT, ...args], {
    cwd: dir,
    env: { ...base, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', ...env } as NodeJS.ProcessEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout!.on('data', (chunk) => (output += chunk));
  child.stderr!.on('data', (chunk) => (output += chunk));
  return child;
}

const exited = (child: ChildProcess) =>
  new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });

describe('the built server', () => {
  beforeAll(async () => {
    dir = copyApp();
    const probe = path.join(dir, 'src/app/api/probe/[kind]');
    mkdirSync(probe, { recursive: true });
    writeFileSync(path.join(probe, 'route.ts'), PROBE_ROUTE);
    // The real middleware, made to fail on one path.
    const middleware = path.join(dir, 'src/middleware.ts');
    const source = readFileSync(middleware, 'utf8');
    const failing = source.replace(
      '  return limitByIp(',
      `  if (request.nextUrl.pathname === '/api/probe/middleware') throw Object.assign(new Error('${MARKER}'), { code: 'PROBE2' });\n  return limitByIp(`
    );
    expect(failing).not.toBe(source);
    writeFileSync(middleware, failing);

    child = next(['build'], {});
    expect(await exited(child), output).toBe(0);
    // As the image does.
    rmSync(path.join(dir, '.next/cache'), { recursive: true, force: true });

    collector = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(chunk));
      request.on('end', () => {
        const body = Buffer.concat(chunks);
        const text = (request.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString();
        received += text;
        const lines = text.split('\n');
        lines.forEach((line, i) => {
          if (/^\{"type":"event"/.test(line)) events.push(JSON.parse(lines[i + 1]!));
        });
        response.end('{}');
      });
    });
    await new Promise<void>((resolve) => collector!.listen(0, '127.0.0.1', resolve));

    output = '';
    child = next(['start', '-H', '127.0.0.1', '-p', '0'], {
      ENVIRONMENT: 'staging',
      SENTRY_DSN: `http://key@127.0.0.1:${(collector.address() as AddressInfo).port}/1`,
      // Nothing listens on port 1: the health check fails.
      DATABASE_URL: 'postgresql://user:password@127.0.0.1:1/none',
      KALEMAT_API_KEY: 'dummy',
      USUL_API_TOKEN: 'dummy',
      GEMINI_API_KEY: 'dummy',
      AUTH_URL: 'https://auth.example',
      AUTH_JWT_ISSUER: 'https://auth.example',
      AUTH_JWT_AUDIENCE: 'ansari-api',
      AUTH_LAYER_ORIGIN: 'https://api.example',
      FRONTEND_URL: 'https://app.example',
    });
    await until('ready server', () => /Ready in/.test(output) && /http:\/\/127\.0\.0\.1:\d+/.test(output));
    const [url] = /http:\/\/127\.0\.0\.1:\d+/.exec(output)!;
    for (const at of ['/api/health', '/api/probe/escapes', '/api/probe/middleware', '/api/probe/raw', '/api/probe/copied']) {
      statuses[at] = (await fetch(url + at)).status;
    }
    await until(
      'event of every failure',
      () =>
        ['GET /api/health', 'GET /api/probe/[kind]', 'middleware'].every((place) => tagged(place).length > 0) &&
        ['Raw', 'Copied', 'Cloned'].every((name) => named(name).length > 0)
    );
  }, 360_000);

  afterAll(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const gone = exited(child);
      child.kill();
      await gone;
    }
    collector?.closeAllConnections();
    collector?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, 30_000);

  it.each([
    ['a failure a route answered', '/api/health', 503, 'GET /api/health', 'GET /api/health (code ECONNREFUSED)'],
    ['an error that escaped a route', '/api/probe/escapes', 500, 'GET /api/probe/[kind]', 'GET /api/probe/[kind] (code PROBE1)'],
    ['an error that escaped the middleware', '/api/probe/middleware', 500, 'middleware', 'middleware (code PROBE2)'],
  ])('sends %s with its place and code', (_label, at, status, place, value) => {
    expect(statuses[at]).toBe(status);
    expect(tagged(place).map((event) => event.exception!.values!.map((one) => one.value))).toEqual([[value]]);
  });

  it('does not report an error that escaped a route again from onRequestError', () => {
    expect(output).toContain('GET /api/probe/[kind] failed:');
    // Next's own `uncaught /_not-found/page`, after the middleware's failure, is another matter.
    expect(output).not.toContain('uncaught /api/');
    expect(events.filter((event) => event.tags?.['server-error']?.startsWith('uncaught /api/'))).toEqual([]);
  });

  it.each(['Raw', 'Copied', 'Cloned'])('still removes the message of an exception the module did not build (%s)', (name) => {
    expect(named(name)).toHaveLength(1);
    expect(named(name)[0]).not.toHaveProperty('value');
  });

  it('sends no error its own message', () => {
    expect(received).toContain('GET /api/health');
    expect(received).not.toContain(MARKER);
  });
});

it('only the reporting module names the key of the marks', () => {
  const naming = ['src', 'lib', 'db'].flatMap((root) =>
    readdirSync(path.join(APP_DIR, root), { recursive: true })
      .map((name) => path.join(root, String(name)))
      .filter((file) => /\.tsx?$/.test(file) && readFileSync(path.join(APP_DIR, file), 'utf8').includes('report/marks'))
  );
  expect(naming).toEqual([path.join('lib', 'report', 'index.ts')]);
});

it('the marks cannot be replaced, reconfigured or enumerated', () => {
  const marks = Object.getOwnPropertyDescriptor(globalThis, Symbol.for('ansari-api/report/marks'));
  expect(marks).toMatchObject({ writable: false, configurable: false, enumerable: false });
  expect(Object.isFrozen(marks!.value)).toBe(true);
});
