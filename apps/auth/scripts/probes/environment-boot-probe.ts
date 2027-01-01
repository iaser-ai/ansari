/**
 * The production-shaped run for the settings that decide whether apps/auth
 * starts: ENVIRONMENT (#314 Amendment 3) and EMAIL_VERIFICATION_REQUIRED
 * (#483). The BUILT apps/auth (`dist/index.mjs`) is started as its own process
 * with NODE_ENV=production, as Railway starts it, once per case. In-process
 * tests mutate process.env; this proves the rules on the real boot path.
 * Operator-run, after a build that took nothing from the cache:
 *
 *   pnpm exec turbo run build --force --filter ansari-auth
 *   pnpm --filter ansari-auth exec tsx scripts/probes/environment-boot-probe.ts \
 *     <unreachable database URL> <postgres URL of a throwaway local server>
 *
 * Both URLs are arguments, never read from the environment. The first should
 * name a port nothing listens on (127.0.0.1:1): most cases need boot to get
 * past the env check, not a database, and apps/auth starts on an unreachable
 * one by design. The second must name 127.0.0.1 or localhost; its `auth` schema
 * is DROPPED and rebuilt. No .env is loaded (DOTENV_CONFIG_PATH is /dev/null),
 * so only the values below exist.
 *
 * Expected:
 *   ENVIRONMENT                  absent, `development` and `prod` refuse, naming it
 *                                and no value; `staging` and `production` listen
 *   EMAIL_VERIFICATION_REQUIRED  absent, empty and misspelt refuse, naming it and no
 *                                value; `true` and `false` listen and log the state
 *   `true` without migration 0003 refuses, and says which migration to apply;
 *   `false` listens on that same database, and so does `true` once 0003 is applied
 *
 * A refusal must also exit with a failing code, since that is what the host
 * sees. Each case runs under a deadline (PASS or FAIL, never a hang).
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  applyMigration,
  localUrlFromArgs,
  resetSchema,
  serverVersion,
} from '../../../../packages/auth/scripts/probes/probe-db';
import { VERIFICATION_TABLE_MISSING_MESSAGE } from '../../src/boot';

const USAGE = 'environment-boot-probe.ts <unreachable database URL>';
const unreachable = process.argv[2];
if (!unreachable) {
  console.error(`Usage: ${USAGE} <postgres URL of a throwaway local server>`);
  process.exit(2);
}
const { url: local } = localUrlFromArgs(USAGE, 2);

const APP_DIR = fileURLToPath(new URL('../..', import.meta.url));
const SECRET = 'probe-secret-'.padEnd(40, 'x');
const DEADLINE_MS = 20_000;
const BASE: Record<string, string> = {
  PATH: process.env.PATH ?? '',
  DOTENV_CONFIG_PATH: '/dev/null',
  NODE_ENV: 'production',
  ENVIRONMENT: 'staging',
  DATABASE_URL: unreachable,
  BETTER_AUTH_SECRET: SECRET,
  BETTER_AUTH_URL: 'https://auth.probe.test',
  CORS_ORIGIN: 'https://app.probe.test',
  AUTH_LAYER_ORIGIN: 'https://api.probe.test',
  AUTH_JWT_ISSUER: 'https://auth.probe.test',
  AUTH_JWT_AUDIENCE: 'ansari-api',
  RESEND_API_KEY: 'r'.repeat(20),
  FRONTEND_URL: 'https://app.probe.test',
  EMAIL_VERIFICATION_REQUIRED: 'false',
  PORT: '31997',
};

type Outcome = { listened: boolean; exitCode: number | null; refusedOn: string | null; output: string };

/** Starts the built service with `overrides` (undefined removes a variable); settles once it listens, exits or runs out of time. */
function boot(overrides: Record<string, string | undefined>): Promise<Outcome> {
  const env = Object.fromEntries(
    Object.entries({ ...BASE, ...overrides }).filter((entry): entry is [string, string] => entry[1] !== undefined)
  );
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['dist/index.mjs'], { cwd: APP_DIR, env });
    let output = '';
    let listened = false;
    const stop = () => child.kill('SIGKILL');
    const timer = setTimeout(stop, DEADLINE_MS);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (!listened && /listening on port/.test(output)) {
          listened = true;
          stop();
        }
      });
    }
    // `close`, not `exit`: by then all of the output has arrived. A process we
    // stopped has no exit code, so null never passes for a refusal.
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve({
        listened,
        exitCode,
        refusedOn: /env validation failed for: ([A-Z_, ]+)\./.exec(output)?.[1] ?? null,
        output,
      });
    });
  });
}

let failed = 0;
function report(ok: boolean, label: string, { listened, exitCode, refusedOn }: Outcome, detail = ''): void {
  if (!ok) failed++;
  const what = listened
    ? 'listened'
    : exitCode === null
      ? 'no answer before the deadline'
      : `refused, exit ${exitCode}${refusedOn ? ` (names: ${refusedOn})` : ''}`;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} → ${what}${detail}`);
}

const refusedFor = (o: Outcome, name: string, value: string | undefined) =>
  !o.listened &&
  o.exitCode !== null &&
  o.exitCode !== 0 &&
  o.refusedOn === name &&
  !o.output.includes(SECRET) &&
  !(value && o.output.includes(`${name}=${value}`)) &&
  !(value && o.output.includes(`'${value}'`));
const stateLogged = (o: Outcome, value: string) => o.output.includes(`email verification required to sign in: ${value}`);

for (const [value, shouldBoot] of [
  [undefined, false],
  ['development', false],
  ['prod', false],
  ['staging', true],
  ['production', true],
] as const) {
  const outcome = await boot({ ENVIRONMENT: value });
  report(shouldBoot ? outcome.listened : refusedFor(outcome, 'ENVIRONMENT', value), `ENVIRONMENT=${value ?? '(absent)'}`, outcome);
}

for (const [value, shouldBoot] of [
  [undefined, false],
  ['', false],
  ['ture', false],
  ['TRUE', false],
  ['false', true],
  ['true', true],
] as const) {
  const outcome = await boot({ EMAIL_VERIFICATION_REQUIRED: value });
  report(
    shouldBoot ? outcome.listened && stateLogged(outcome, value) : refusedFor(outcome, 'EMAIL_VERIFICATION_REQUIRED', value),
    `EMAIL_VERIFICATION_REQUIRED=${value === undefined ? '(absent)' : value === '' ? '(empty)' : value}`,
    outcome,
    shouldBoot ? ', state logged, database unreachable' : ''
  );
}

// Built through 0002, so that the check that refuses is this one and not
// assertSchema's, which needs 0001 and 0002.
console.log(`      Postgres ${await serverVersion(local)}, auth schema built through 0002_account_metadata`);
await resetSchema(local, '0002_account_metadata');
{
  const outcome = await boot({ DATABASE_URL: local, EMAIL_VERIFICATION_REQUIRED: 'true' });
  const said = outcome.output.includes(VERIFICATION_TABLE_MISSING_MESSAGE);
  report(
    !outcome.listened && outcome.exitCode === 1 && outcome.refusedOn === null && said,
    'true, without 0003',
    outcome,
    said ? `: "${VERIFICATION_TABLE_MISSING_MESSAGE}"` : ''
  );
}
{
  const outcome = await boot({ DATABASE_URL: local, EMAIL_VERIFICATION_REQUIRED: 'false' });
  report(outcome.listened && stateLogged(outcome, 'false'), 'false, without 0003', outcome);
}
await applyMigration(local, '0003_email_verification');
{
  const outcome = await boot({ DATABASE_URL: local, EMAIL_VERIFICATION_REQUIRED: 'true' });
  // "check failed" would mean that it started without an answer, not with a good one.
  const unchecked = /check failed/.test(outcome.output);
  report(outcome.listened && stateLogged(outcome, 'true') && !unchecked, 'true, 0003 applied to the same database', outcome);
}

console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
