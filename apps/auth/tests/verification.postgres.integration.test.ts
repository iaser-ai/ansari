// The limits on one-time codes when requests arrive at the same moment (#483),
// on a real Postgres with separate connections: pglite has one connection, so
// its statements never overlap and such a test there would prove nothing.
//
// Each race is made, not hoped for: a transaction of the test's own holds the
// one row the requests count on, and is rolled back only once at least two of
// them wait for it.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { consumeWindow, createDb, limits, type EmailMessage } from '@ansari/auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DRIZZLE_DIR, journal, setAuthEnv } from '../../../packages/auth/tests/helpers/auth-db';
import { createApp, createServiceAuth } from '../src/app';
import { codeDayKey, codeHourKey, codeIpKey, codeMinuteKey, codeTriesKey } from '../src/limits/code-limiter';
import { VERIFY_EMAIL_ROUTE } from '../src/routes/verify-email';
import { outcome, wrongFor } from './helpers/email-code';
import { BASE, freshIp, send, serveApp, STRONG_PASSWORD } from './helpers/service';

const POSTGRES_TEST_URL = process.env.POSTGRES_TEST_URL;

// Skipped locally without the variable; a skip in CI would hide an untested race.
if (process.env.CI === 'true' && !POSTGRES_TEST_URL) {
  throw new Error('POSTGRES_TEST_URL must be set in CI');
}

/** The package's own pool, on another database. */
function connect(url: string) {
  setAuthEnv(BASE, { emailVerificationRequired: true });
  process.env.DATABASE_URL = url;
  return createDb();
}

describe.skipIf(!POSTGRES_TEST_URL)('one-time codes across connections', () => {
  const database = `codes_${randomUUID().replaceAll('-', '')}`;
  const closers: (() => Promise<unknown>)[] = [];
  const mail: EmailMessage[] = [];
  /** Two instances, each with a pool of its own, over one database and one mailbox. */
  const urls: string[] = [];
  let pool: ReturnType<typeof createDb>['$client'];
  let db: ReturnType<typeof createDb>;
  let seq = 0;

  beforeAll(async () => {
    const server = connect(POSTGRES_TEST_URL!).$client;
    closers.push(() => server.end());
    await server.query(`create database ${database}`);
    closers.push(() => server.query(`drop database if exists ${database} with (force)`));
    const url = new URL(POSTGRES_TEST_URL!);
    url.pathname = `/${database}`;
    db = connect(url.toString());
    pool = db.$client;
    closers.push(() => pool.end());
    for (const { tag } of [...journal].sort((a, b) => a.idx - b.idx)) {
      for (const statement of readFileSync(`${DRIZZLE_DIR}${tag}.sql`, 'utf8').split('--> statement-breakpoint')) {
        if (statement.trim()) await pool.query(statement);
      }
    }
    for (let instance = 0; instance < 2; instance++) {
      const own = connect(url.toString());
      closers.push(() => own.$client.end());
      const auth = createServiceAuth(own, { mailer: async (message) => void mail.push(message) });
      const served = await serveApp(createApp({ auth, db: own }, { production: true }));
      closers.push(served.close);
      urls.push(served.url);
    }
  });

  afterAll(async () => {
    for (const close of closers.reverse()) await close();
  });

  const nextEmail = (label: string) => `${label}-${++seq}@example.com`;
  const codesTo = (email: string) =>
    mail.flatMap(({ to, html }) => (to === email ? (/>(\d{6})<\/p>/.exec(html)?.[1] ?? []) : []));
  const signUp = (email: string) =>
    outcome(send(urls[0]!, '/api/auth/sign-up/email', { body: { email, password: STRONG_PASSWORD, name: 'Test User' } }));
  const signIn = (instance: number, email: string, ip = freshIp()) =>
    outcome(send(urls[instance]!, '/api/auth/sign-in/email', { ip, body: { email, password: STRONG_PASSWORD } }));
  const tryCode = (instance: number, email: string, otp: string) =>
    outcome(send(urls[instance]!, VERIFY_EMAIL_ROUTE, { body: { email, otp } }));
  const countOf = async (key: string) =>
    (await pool.query<{ count: number }>('select count from auth.rate_limit where key = $1', [key])).rows[0]?.count;
  const forget = (...keys: string[]) => pool.query('delete from auth.rate_limit where key = any($1)', [keys]);
  const spend = async (key: string, rule: limits.LimitRule, count: number) => {
    await consumeWindow(db, key, rule);
    await pool.query('update auth.rate_limit set count = $1 where key = $2', [count, key]);
  };

  /** Starts `requests` while the row of `key` is held, and lets them go once `waiting` or more wait for it. */
  async function together<T>(key: string, requests: () => Promise<T>[], waiting = 2): Promise<T[]> {
    const holder = await pool.connect();
    try {
      await holder.query('begin');
      await holder.query(
        `insert into auth.rate_limit (key, count, last_request) values ($1, 1, 0)
         on conflict (key) do update set count = auth.rate_limit.count`,
        [key]
      );
      const running = Promise.all(requests());
      await vi.waitFor(
        async () => {
          const { rows } = await pool.query(
            `select 1 from pg_stat_activity
              where datname = $1 and wait_event_type = 'Lock' and query like '%insert into auth.rate_limit%'`,
            [database]
          );
          expect(rows.length).toBeGreaterThanOrEqual(waiting);
        },
        { timeout: 10_000, interval: 10 }
      );
      await holder.query('rollback');
      return await running;
    } finally {
      holder.release();
    }
  }

  it('two requests for a code at once: one code, one row, one mail', async () => {
    const email = nextEmail('twice');
    expect(await signUp(email)).toEqual([200, null]);
    await forget(codeMinuteKey(email));
    const answers = await together(codeMinuteKey(email), () => [signIn(0, email), signIn(1, email)]);
    expect(answers).toEqual([
      [403, 'EMAIL_NOT_VERIFIED'],
      [403, 'EMAIL_NOT_VERIFIED'],
    ]);
    expect(codesTo(email)).toHaveLength(2); // the sign-up's, and one
    expect([await countOf(codeHourKey(email)), await countOf(codeDayKey(email))]).toEqual([2, 2]);
    const { rows } = await pool.query('select id from auth.verification where identifier = $1', [
      `email-verification-otp-${email}`,
    ]);
    expect(rows).toHaveLength(1);
    expect(await tryCode(1, email, codesTo(email).at(-1)!)).toEqual([200, null]);
  });

  it('two addresses at the last place of one IP: one code, and the other keeps its hour and day', async () => {
    const emails = [nextEmail('place'), nextEmail('place')];
    for (const email of emails) {
      expect(await signUp(email)).toEqual([200, null]);
      await forget(codeMinuteKey(email), codeHourKey(email), codeDayKey(email));
    }
    const ip = freshIp();
    await spend(codeIpKey(ip), limits.CODE_PER_IP, limits.CODE_PER_IP.max - 1);
    await together(codeIpKey(ip), () => emails.map((email, instance) => signIn(instance, email, ip)));
    const spent = await Promise.all(
      emails.map(async (email) => [codesTo(email).length - 1, await countOf(codeHourKey(email)), await countOf(codeDayKey(email))])
    );
    expect(spent.sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [0, undefined, undefined],
      [1, 1, 1],
    ]);
  });

  it('twenty tries at once at the bound: as many as there are places left go on to the check, then the right code is refused', async () => {
    const email = nextEmail('bound');
    expect(await signUp(email)).toEqual([200, null]);
    const code = codesTo(email)[0]!;
    // Three places left, as many as the code survives, so the library refuses none for its own reason.
    await spend(codeTriesKey(email), limits.CODE_TRIES_PER_EMAIL, 97);
    // All twenty have seen the live code and wait to be counted: one connection each, ten to a pool.
    const answers = await together(
      codeTriesKey(email),
      () => Array.from({ length: 20 }, (_, i) => tryCode(i % 2, email, wrongFor(code))),
      20
    );
    expect(answers.filter(([status, refusal]) => status === 400 && refusal === 'INVALID_OTP')).toHaveLength(3);
    expect(answers.filter(([status, refusal]) => status === 403 && refusal === 'TOO_MANY_ATTEMPTS')).toHaveLength(17);
    expect(await countOf(codeTriesKey(email))).toBe(117);

    expect(await tryCode(0, email, code)).toEqual([403, 'TOO_MANY_ATTEMPTS']);
    await forget(codeMinuteKey(email));
    expect(await signIn(0, email)).toEqual([403, 'EMAIL_NOT_VERIFIED']);
    expect(codesTo(email)).toEqual([code]);
  });

  it('at the bound a live code is refused by both instances', async () => {
    const email = nextEmail('live');
    expect(await signUp(email)).toEqual([200, null]);
    await spend(codeTriesKey(email), limits.CODE_TRIES_PER_EMAIL, 100);
    for (const instance of [0, 1]) {
      expect(await tryCode(instance, email, codesTo(email)[0]!)).toEqual([403, 'TOO_MANY_ATTEMPTS']);
    }
  });
});
