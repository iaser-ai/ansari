/**
 * The production-shaped run for the email verification rule (#483) when the
 * auth database goes away: the BUILT apps/auth (`dist/index.mjs`) as its own
 * process with NODE_ENV=production and the rule on, against a throwaway
 * Postgres that the probe stops and starts under it. pglite cannot be stopped,
 * so none of this can be shown in a test. Operator-run:
 *
 *   initdb -D <dir> -U postgres --auth=trust
 *   pg_ctl -D <dir> -w -l <dir>/log -o "-p 55483 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start
 *   pnpm exec turbo run build --force --filter ansari-auth
 *   pnpm --filter ansari-auth exec tsx scripts/probes/verification-outage-probe.ts \
 *     postgresql://postgres@127.0.0.1:55483/postgres <dir, absolute>
 *   pg_ctl -D <dir> -m fast stop
 *
 * `pg_ctl` must be on PATH. Both values are arguments, never read from the
 * environment; the URL must name 127.0.0.1 or localhost, and the server behind
 * it must be the one in <dir>, or nothing is touched. It DROPS the `auth` schema.
 *
 * Mail goes to a server of the probe's own (RESEND_BASE_URL), which is how it
 * reads the codes. Steps, each under a deadline (PASS or FAIL, never a hang):
 *   1. database up: a sign-up and a log-in give no session and mail a code; a wrong code is refused
 *   2. database stopped: log-in, verify with the RIGHT code and sign-up are the
 *      fixed empty 500, with no cookie; /health is 503; the process goes on
 *   3. database back, same process: /health recovers, no session row was written and
 *      the address is still unproven; the code from before the outage works once,
 *      gives no session, and the log-in after it does
 *   4. no code and no address is in anything the service printed
 *
 * It prints statuses and timings only, never a code, an address or a token.
 */
import { execFileSync, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { connect, localUrlFromArgs, resetSchema, serverVersion } from '../../../../packages/auth/scripts/probes/probe-db';
import { VERIFY_EMAIL_ROUTE } from '../../src/routes/verify-email';

const USAGE = 'verification-outage-probe.ts';
const DEADLINE_MS = 20_000;
const RECOVERY_MS = 60_000;
const PORT = '31998';
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'Probe-Passw0rd-483';
const EMAIL = 'probe-person@example.com';

const { url } = localUrlFromArgs(USAGE);
const dataDir = process.argv[3];
if (!dataDir) {
  console.error(`Usage: ${USAGE} <postgres URL> <its data directory>`);
  process.exit(2);
}

let failures = 0;
function record(step: string, ok: boolean, detail: string): void {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}: ${detail}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function query<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = await connect(url);
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

const [server] = await query<{ data_directory: string }>('SHOW data_directory');
if (realpathSync(server!.data_directory) !== realpathSync(dataDir)) {
  console.error('Refusing: the server at this URL does not run from this data directory.');
  process.exit(2);
}

function pgCtl(...args: string[]): void {
  execFileSync('pg_ctl', ['-D', dataDir!, '-w', ...args], { stdio: 'ignore' });
}
const stopDatabase = () => pgCtl('-m', 'fast', 'stop');
const startDatabase = () =>
  pgCtl(
    '-l',
    `${dataDir}/log`,
    '-o',
    `-p ${new URL(url).port || '5432'} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`,
    'start'
  );

// The mail provider's stand-in.
const codes: string[] = [];
const mail = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk: Buffer) => (body += chunk.toString()));
  req.on('end', () => {
    const { to, html } = JSON.parse(body) as { to: string; html: string };
    const code = to === EMAIL ? />(\d{6})<\/p>/.exec(html)?.[1] : undefined;
    if (code) codes.push(code);
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"00000000-0000-4000-8000-000000000000"}');
  });
});
await new Promise<void>((resolve) => mail.listen(0, '127.0.0.1', resolve));

console.log(`Postgres ${await serverVersion(url)}; the built service, NODE_ENV=production, the rule on`);
await resetSchema(url);

const child = spawn(process.execPath, ['dist/index.mjs'], {
  cwd: fileURLToPath(new URL('../..', import.meta.url)),
  env: {
    PATH: process.env.PATH ?? '',
    DOTENV_CONFIG_PATH: '/dev/null',
    NODE_ENV: 'production',
    ENVIRONMENT: 'staging',
    DATABASE_URL: url,
    BETTER_AUTH_SECRET: 'probe-secret-'.padEnd(40, 'x'),
    BETTER_AUTH_URL: 'https://auth.probe.test',
    CORS_ORIGIN: 'https://app.probe.test',
    AUTH_LAYER_ORIGIN: 'https://api.probe.test',
    AUTH_JWT_ISSUER: 'https://auth.probe.test',
    AUTH_JWT_AUDIENCE: 'ansari-api',
    RESEND_API_KEY: 'r'.repeat(20),
    RESEND_BASE_URL: `http://127.0.0.1:${(mail.address() as AddressInfo).port}`,
    FRONTEND_URL: 'https://app.probe.test',
    EMAIL_VERIFICATION_REQUIRED: 'true',
    PORT,
  },
});
let output = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
const running = () => child.exitCode === null && child.signalCode === null;

async function until(what: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await what()) return true;
    await sleep(100);
  }
  return false;
}

type Answer = { status: number; code: string | null; body: string; cookie: boolean; token: boolean; ms: number };

async function post(path: string, body: object): Promise<Answer> {
  const started = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://app.probe.test', 'x-real-ip': '203.0.113.7' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(DEADLINE_MS),
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as { code?: string; token?: string | null }) : {};
  return {
    status: res.status,
    code: json.code ?? null,
    body: text,
    cookie: res.headers.has('set-cookie'),
    token: typeof json.token === 'string' || res.headers.has('set-auth-token'),
    ms: Date.now() - started,
  };
}
const signUp = (email: string) => post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Probe Person' });
const logIn = () => post('/api/auth/sign-in/email', { email: EMAIL, password: PASSWORD });
const verify = (otp: string) => post(VERIFY_EMAIL_ROUTE, { email: EMAIL, otp });
const health = async () => (await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(DEADLINE_MS) })).status;

/** One request, held to its status, its code and to giving a session or not. */
async function step(name: string, work: Promise<Answer>, expected: { status: number; code?: string; session?: boolean; empty?: boolean }) {
  try {
    const a = await work;
    const session = a.token || a.cookie;
    const ok =
      a.status === expected.status &&
      a.code === (expected.code ?? null) &&
      session === (expected.session ?? false) &&
      (!expected.empty || a.body === '');
    record(name, ok, `${a.status}${a.code ? ` ${a.code}` : ''}${expected.empty ? (a.body ? ', WITH A BODY' : ', empty') : ''}, ${session ? 'a session' : 'no session'}, ${a.ms} ms`);
  } catch (err) {
    record(name, false, err instanceof Error ? err.name : 'unknown');
  }
}

try {
  if (!(await until(() => /listening on port/.test(output) || !running(), DEADLINE_MS)) || !running()) {
    throw new Error(`the service did not start (is port ${PORT} free, and dist built?)`);
  }

  await step('1a sign-up', signUp(EMAIL), { status: 200 });
  record('1b a code is mailed', await until(() => codes.length === 1, 5_000), `${codes.length} mailed`);
  await step('1c log-in, right password, unproven', logIn(), { status: 403, code: 'EMAIL_NOT_VERIFIED' });
  const code = codes.at(-1) ?? '';
  await step('1d verify, wrong code', verify(code === '111111' ? '222222' : '111111'), { status: 400, code: 'INVALID_OTP' });

  stopDatabase();
  console.log('      database stopped');
  await step('2a log-in, right password', logIn(), { status: 500, empty: true });
  await step('2b verify, right code', verify(code), { status: 500, empty: true });
  await step('2c sign-up, another address', signUp('probe-other@example.com'), { status: 500, empty: true });
  const down = await health();
  record('2d /health', down === 503, `${down}`);
  record('2e the process goes on', running(), running() ? 'running' : 'it exited');

  startDatabase();
  console.log('      database started');
  const back = await until(async () => (await health()) === 200, RECOVERY_MS);
  record('3a /health recovers in the same process', back && running(), back ? '200' : `still down after ${RECOVERY_MS} ms`);
  const [after] = await query<{ sessions: number; verified: boolean; accounts: number }>(
    `select (select count(*)::int from auth.session) as sessions, (select count(*)::int from auth.users) as accounts,
            (select email_verified from auth.users where email = $1) as verified`,
    [EMAIL]
  );
  record(
    '3b nothing was written during the outage',
    after!.sessions === 0 && after!.verified === false && after!.accounts === 1,
    `${after!.sessions} sessions, ${after!.accounts} account, ${after!.verified ? 'proven' : 'unproven'}`
  );
  await step('3c verify, the code from before the outage', verify(code), { status: 200 });
  await step('3d the same code again', verify(code), { status: 400, code: 'INVALID_OTP' });
  await step('3e log-in, now proven', logIn(), { status: 200, session: true });
  const [end] = await query<{ sessions: number }>('select count(*)::int as sessions from auth.session');
  record('3f one session row', end!.sessions === 1, `${end!.sessions}`);

  const leaked = [...codes, EMAIL, 'probe-other@example.com', PASSWORD].filter((text) => output.includes(text)).length;
  record('4  nothing private in its output', leaked === 0 && output.length > 0, `${leaked} found in ${output.split('\n').length - 1} lines`);
} catch (err) {
  record('the run', false, err instanceof Error ? err.message : 'unknown');
} finally {
  child.kill('SIGTERM');
  mail.close();
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
