// The limits on one-time codes and on tries at the verify route (#483; the
// table in section 4 of the spec): each binds at its number, releases after its
// window, and changes no answer but the verify route's own. Time moves with a
// faked Date, which better-auth and these limiters both read. What rests on
// several connections is in verification.postgres.integration.test.ts.
import { consumeWindow, createAuth, limits } from '@ansari/auth';
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODE_VOLUME_MESSAGE, sendCodeVolumeAlert, type CodeVolumeAlert, type FailedSignInAlert } from '../src/alerts';
import { createApp, createServiceAuth, JWKS_ROUTE } from '../src/app';
import {
  CODE_VOLUME_KEY,
  codeDayKey,
  codeHourKey,
  codeIpKey,
  codeTriesKey,
} from '../src/limits/code-limiter';
import { emailKey } from '../src/limits/email-limiter';
import { codeMailedTo, codesMailedTo, outcome, storedCode, verify, wrongFor } from './helpers/email-code';
import { failStatement } from './helpers/hold';
import {
  freshIp,
  rateLimitKeys,
  rateLimitRow,
  restartService,
  send,
  serveApp,
  signIn,
  signUp,
  startService,
  STRONG_PASSWORD,
  type Service,
} from './helpers/service';

const DAY = 24 * 3600;
const NEW_PASSWORD = 'Another-Strong-Passphrase-42';
const INVALID = [400, 'INVALID_OTP'];
const SPENT = [403, 'TOO_MANY_ATTEMPTS'];
const NOT_VERIFIED = [403, 'EMAIL_NOT_VERIFIED'];
const OK = [200, null];

const volume: CodeVolumeAlert[] = [];
const failures: FailedSignInAlert[] = [];
const ON = {
  emailVerificationRequired: true,
  codeVolumeAlert: (alert: CodeVolumeAlert) => void volume.push(alert),
  failedSignInAlert: (alert: FailedSignInAlert) => void failures.push(alert),
};

let service: Service;
let seq = 0;
const nextEmail = (label: string) => `${label}-${++seq}@example.com`;
const advance = (seconds: number) => void vi.setSystemTime(Date.now() + seconds * 1000);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-02T12:00:00Z') });
  service = await startService(ON);
});
// The alert's count is the whole service's, so each test starts a fresh minute.
beforeEach(() => advance(60));
afterAll(async () => {
  await service.close();
  vi.useRealTimers();
});

/** A new account whose address is not proven, and its first code. */
async function unproven(label: string): Promise<string> {
  const email = nextEmail(label);
  expect(await outcome(signUp(service, email))).toEqual(OK);
  expect(codesMailedTo(service, email)).toHaveLength(1);
  return email;
}

/** Logs in with the right password; the answer never changes. True when a code was mailed for it. */
async function asks(email: string, ip = freshIp(), on = service): Promise<boolean> {
  const before = codesMailedTo(service, email).length;
  expect(await outcome(signIn(on, email, STRONG_PASSWORD, { ip }))).toEqual(NOT_VERIFIED);
  return codesMailedTo(service, email).length > before;
}

/** As if `key` had been counted `count` times from now on. */
async function spend(key: string, rule: limits.LimitRule, count: number): Promise<void> {
  await consumeWindow(service.db, key, rule);
  await service.client.query('update auth.rate_limit set count = $1 where key = $2', [count, key]);
}

const countOf = async (key: string) => (await rateLimitRow(service, key))?.count;

describe('the numbers', () => {
  it("are the spec's", () => {
    expect([limits.CODE_PER_EMAIL_MINUTE, limits.CODE_PER_EMAIL_HOUR, limits.CODE_PER_EMAIL_DAY]).toEqual([
      { window: 60, max: 1 },
      { window: 3600, max: 5 },
      { window: DAY, max: 10 },
    ]);
    expect(limits.CODE_PER_IP).toEqual({ window: 3600, max: 60 });
    expect(limits.CODE_TRIES_PER_EMAIL).toEqual({ window: 30 * DAY, max: 100 });
    expect(limits.VERIFY_EMAIL_PER_IP).toEqual({ window: 60, max: 10 });
    expect(limits.CODE_VOLUME_ALERT).toEqual({ window: 60, max: 30 });
  });
});

describe('codes per address', () => {
  it('one a minute; held back, the answer is the same and the live code works', async () => {
    const email = await unproven('minute');
    const snapshot = async () => {
      const res = await signIn(service, email, STRONG_PASSWORD);
      const headers = [...res.headers.entries()].filter(([name]) => name !== 'date');
      return { status: res.status, headers, body: await res.text() };
    };
    advance(59);
    const held = await snapshot();
    expect(codesMailedTo(service, email)).toHaveLength(1);
    advance(1);
    expect(await snapshot()).toEqual(held);
    expect(codesMailedTo(service, email)).toHaveLength(2);
    expect(await asks(email)).toBe(false);
    expect(await outcome(verify(service, email, codeMailedTo(service, email)))).toEqual(OK);
  });

  it('five an hour, ten a day, each released after its window', async () => {
    const email = await unproven('hour-day');
    const began = Date.now();
    const at = (seconds: number) => void vi.setSystemTime(began + seconds * 1000);
    for (const minute of [1, 2, 3, 4]) {
      at(minute * 60);
      expect(await asks(email)).toBe(true);
    }
    at(300);
    const live = await storedCode(service, email);
    expect(await asks(email)).toBe(false);
    expect(await storedCode(service, email)).toBe(live);
    at(3599);
    expect(await asks(email)).toBe(false);
    for (const minute of [60, 61, 62, 63, 64]) {
      at(minute * 60);
      expect(await asks(email)).toBe(true);
    }
    // A third hour has room; the day has none.
    at(2 * 3600 + 300);
    expect(await asks(email)).toBe(false);
    expect([await countOf(codeDayKey(email)), codesMailedTo(service, email).length]).toEqual([10, 10]);
    at(DAY - 1);
    expect(await asks(email)).toBe(false);
    at(DAY);
    expect(await asks(email)).toBe(true);
    expect(await outcome(verify(service, email, codeMailedTo(service, email)))).toEqual(OK);
  });

  it('at the hour the live code goes on working', async () => {
    const email = await unproven('live');
    await spend(codeHourKey(email), limits.CODE_PER_EMAIL_HOUR, 5);
    advance(60);
    expect(await asks(email)).toBe(false);
    expect(await outcome(verify(service, email, codeMailedTo(service, email)))).toEqual(OK);
  });

  it('logging in often spends nothing of the hour or the day', async () => {
    const email = await unproven('often');
    for (let i = 0; i < 6; i++) expect(await asks(email)).toBe(false);
    expect([await countOf(codeHourKey(email)), await countOf(codeDayKey(email))]).toEqual([1, 1]);
  });

  it('follow the clock the service is given', async () => {
    const email = await unproven('clock');
    const auth = createServiceAuth(service.db, {
      mailer: async (message) => void service.mail.push(message),
      now: () => Date.now() + 60_000,
    });
    const ahead = await serveApp(createApp({ auth, db: service.db }, { production: false }));
    try {
      expect(await asks(email)).toBe(false);
      expect(await asks(email, freshIp(), { ...service, publicUrl: ahead.url })).toBe(true);
    } finally {
      await ahead.close();
    }
  });
});

describe('codes per client IP', () => {
  it('sixty an hour, every address together; the one held back keeps its hour and day', async () => {
    const [last, over] = [await unproven('ip'), await unproven('ip')];
    advance(3600);
    const ip = freshIp();
    await spend(codeIpKey(ip), limits.CODE_PER_IP, 59);
    expect(await asks(last, ip)).toBe(true);
    const unspent = await Promise.all([countOf(codeHourKey(over)), countOf(codeDayKey(over))]);
    expect(await asks(over, ip)).toBe(false);
    expect(await Promise.all([countOf(codeHourKey(over)), countOf(codeDayKey(over))])).toEqual(unspent);
    expect(await asks(over)).toBe(true);
    advance(3599);
    expect(await asks(last, ip)).toBe(false);
    advance(1);
    expect(await asks(last, ip)).toBe(true);
  });

  it('a sign-up at the limit answers as usual, without a code', async () => {
    const [ip, email] = [freshIp(), nextEmail('ip-up')];
    await spend(codeIpKey(ip), limits.CODE_PER_IP, 60);
    const res = await send(service.publicUrl, '/api/auth/sign-up/email', {
      ip,
      body: { email, password: STRONG_PASSWORD, name: 'Test User' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ token: null, user: { email, emailVerified: false } });
    expect(codesMailedTo(service, email)).toEqual([]);
    expect(await storedCode(service, email)).toBeUndefined();
  });

  it('only X-Real-IP is read, for codes and for tries, and two of them are refused', async () => {
    const email = await unproven('forged');
    advance(60);
    const auth = createServiceAuth(service.db, { mailer: async (message) => void service.mail.push(message) });
    const served = await serveApp(createApp({ auth, db: service.db }, { production: true }));
    const prod = { ...service, publicUrl: served.url };
    const ip = freshIp();
    const forged = { headers: { 'x-forwarded-for': '198.51.100.9, 198.51.100.10' } };
    const doubled = { ip: `${ip}, 198.51.100.11` };
    try {
      expect((await signIn(prod, email, STRONG_PASSWORD, doubled)).status).toBe(400);
      expect((await verify(prod, email, '000000', doubled)).status).toBe(400);
      expect(await outcome(signIn(prod, email, STRONG_PASSWORD, { ip, ...forged }))).toEqual(NOT_VERIFIED);
      expect(await outcome(verify(prod, email, wrongFor(codeMailedTo(service, email)), { ip, ...forged }))).toEqual(INVALID);
      expect(await countOf(codeIpKey(ip))).toBe(1);
      expect(await countOf(`${ip}|/email-otp/verify-email`)).toBe(1);
      expect(await countOf(codeTriesKey(email))).toBe(1);
      expect((await rateLimitKeys(service)).filter((key) => /198\.51\.100\.|no-ip|no-trusted-ip/.test(key))).toEqual([]);
    } finally {
      await served.close();
    }
  });
});

describe('tries per client IP', () => {
  it('ten a minute, whatever the address; then 429, which counts as no try', async () => {
    const ip = freshIp();
    // With a live code, so that a try would count.
    const email = await unproven('verify-ip');
    const wrong = wrongFor(codeMailedTo(service, email));
    for (let i = 0; i < 10; i++) expect(await outcome(verify(service, nextEmail('verify-ip'), '000000', { ip }))).toEqual(INVALID);
    const over = await verify(service, email, wrong, { ip });
    expect([over.status, over.headers.get('x-retry-after')]).toEqual([429, '60']);
    expect(await countOf(codeTriesKey(email))).toBeUndefined();
    expect(await outcome(verify(service, email, wrong))).toEqual(INVALID);
    expect(await countOf(codeTriesKey(email))).toBe(1);
    advance(60);
    expect(await outcome(verify(service, email, wrong, { ip }))).toEqual(INVALID);
  });
});

describe('the bound of 100 tries per address', () => {
  it('with no code on record nothing is counted, and a code mailed later works', async () => {
    const [nobody, waiting] = [nextEmail('ahead'), await unproven('ahead')];
    await service.client.query('delete from auth.verification where identifier like $1', [`%${waiting}`]);
    // Each from an IP of its own, half before an account exists and half for an unproven one.
    for (let i = 0; i < 150; i++) {
      expect(await outcome(verify(service, i % 2 ? nobody : waiting, '000000'))).toEqual(INVALID);
    }
    for (let i = 0; i < 75; i++) expect(await outcome(verify(service, nobody, '000000'))).toEqual(INVALID);
    expect([await countOf(codeTriesKey(nobody)), await countOf(codeTriesKey(waiting))]).toEqual([undefined, undefined]);
    advance(60);
    expect(await outcome(signUp(service, nobody))).toEqual(OK);
    expect(await asks(waiting)).toBe(true);
    for (const email of [nobody, waiting]) {
      expect(await outcome(verify(service, email, codeMailedTo(service, email)))).toEqual(OK);
    }
  });

  it('counts each try on a live code, and none once it has ended', async () => {
    const email = await unproven('live');
    const wrong = wrongFor(codeMailedTo(service, email));
    for (const [count, answer] of [[1, INVALID], [2, INVALID], [3, INVALID], [4, SPENT], [4, INVALID], [4, INVALID]] as const) {
      expect(await outcome(verify(service, email, wrong))).toEqual(answer);
      expect(await countOf(codeTriesKey(email))).toBe(count);
    }
  });

  it('an expired code counts for nothing, and is gone after one try', async () => {
    const email = await unproven('expired');
    const code = codeMailedTo(service, email);
    advance(601);
    expect(await outcome(verify(service, email, code))).toEqual([400, 'OTP_EXPIRED']);
    expect(await outcome(verify(service, email, code))).toEqual(INVALID);
    expect(await countOf(codeTriesKey(email))).toBeUndefined();
  });

  // The service answers these tries itself. The same service without its limiters
  // is the library alone, so a better-auth that answers otherwise fails here.
  it("with no live code the answer is the library's own: status, headers and bytes", async () => {
    const auth = createAuth(service.db, { mailer: async () => undefined });
    const library = await serveApp(createApp({ auth, db: service.db }, { production: false }));
    try {
      const answer = async (on: string, email: string) => {
        const res = await verify({ ...service, publicUrl: on }, email, '000000');
        const headers = Object.fromEntries([...res.headers].filter(([name]) => name !== 'date'));
        return { status: res.status, headers, body: await res.text() };
      };
      const email = await unproven('bytes');
      // A look deletes an expired code, so each answer needs one of its own.
      const expired = async (on: string) => {
        await service.client.query('delete from auth.verification where identifier = $1', [`email-verification-otp-${email}`]);
        await service.client.query(
          `insert into auth.verification (identifier, value, expires_at) values ($1, 'any:0', $2)`,
          [`email-verification-otp-${email}`, new Date(Date.now() - 1000)]
        );
        return answer(on, email);
      };
      const none = nextEmail('bytes');
      const own = [await answer(service.publicUrl, none), await expired(service.publicUrl)];
      const theirs = [await answer(library.url, none), await expired(library.url)];
      expect(own).toEqual(theirs);
      expect(theirs.map(({ status, body }) => [status, (JSON.parse(body) as { code: string }).code])).toEqual([
        INVALID,
        [400, 'OTP_EXPIRED'],
      ]);
    } finally {
      await library.close();
    }
  });

  it('the hundredth is checked, the next is refused with the right code; only a completed reset ends it', async () => {
    const email = await unproven('hundred');
    await spend(codeTriesKey(email), limits.CODE_TRIES_PER_EMAIL, 99);
    const code = codeMailedTo(service, email);
    expect(await outcome(verify(service, email, wrongFor(code)))).toEqual(INVALID);
    expect(await outcome(verify(service, email, code))).toEqual(SPENT);
    // Refused before the code was looked at: one wrong try is on record, and the code is there.
    expect(await storedCode(service, email)).toMatch(/:1$/);

    advance(60);
    expect(await asks(email)).toBe(false);
    service = await restartService(service, ON).then((next) => ({ ...next, mail: service.mail }));
    expect(await outcome(verify(service, email.toUpperCase(), code))).toEqual(SPENT);
    const auth = createServiceAuth(service.db, {});
    const second = await serveApp(createApp({ auth, db: service.db }, { production: false }));
    try {
      expect(await outcome(verify({ ...service, publicUrl: second.url }, email, code))).toEqual(SPENT);
    } finally {
      await second.close();
    }
  });

  it('a request for a reset changes nothing; the reset clears it', async () => {
    const mail: { to: string; html: string }[] = [];
    service = await restartService(service, { ...ON, mailer: async (message) => void mail.push(message) });
    const [email, bystander] = [nextEmail('way-out'), nextEmail('way-out')];
    expect(await outcome(signUp(service, email))).toEqual(OK);
    for (const address of [email, bystander]) await spend(codeTriesKey(address), limits.CODE_TRIES_PER_EMAIL, 100);

    await send(service.publicUrl, '/api/auth/request-password-reset', { body: { email } });
    expect(await outcome(verify(service, email, '000000'))).toEqual(SPENT);
    const token = mail.map(({ html }) => /reset-password\?token=([A-Za-z0-9_-]+)"/.exec(html)?.[1]).find(Boolean);
    const reset = { body: { token, newPassword: NEW_PASSWORD } };
    expect((await send(service.publicUrl, '/api/auth/reset-password', reset)).status).toBe(200);
    expect(await countOf(codeTriesKey(email))).toBeUndefined();
    expect(await countOf(codeTriesKey(bystander))).toBe(100);
    expect((await signIn(service, email, NEW_PASSWORD)).status).toBe(200);
    service = await restartService(service, ON);
  });

  it('the right code as the hundredth try works', async () => {
    const email = await unproven('last-try');
    await spend(codeTriesKey(email), limits.CODE_TRIES_PER_EMAIL, 99);
    expect(await outcome(verify(service, email, codeMailedTo(service, email)))).toEqual(OK);
  });

  it("holds for 30 days through the library's pruning, which then deletes it", async () => {
    const email = await unproven('month');
    const ip = freshIp();
    await spend(codeTriesKey(email), limits.CODE_TRIES_PER_EMAIL, 100);
    /** A request that finds its own window over makes better-auth delete what is old. */
    const prune = async () => {
      await service.client.query(
        `insert into auth.rate_limit (key, count, last_request) values ('email:stale|/x', 1, $1)`,
        [Date.now() - 3601 * 1000]
      );
      expect((await send(service.publicUrl, JWKS_ROUTE, { ip })).status).toBe(200);
      expect(await rateLimitRow(service, 'email:stale|/x')).toBeUndefined();
    };
    await send(service.publicUrl, JWKS_ROUTE, { ip });
    expect(await countOf(codeIpKey(ip))).toBeUndefined();
    await spend(codeIpKey(ip), limits.CODE_PER_IP, 1);
    advance(29 * DAY);
    await prune();
    expect(await countOf(codeIpKey(ip))).toBeUndefined();
    expect(await countOf(codeTriesKey(email))).toBe(100);
    expect(await asks(email)).toBe(false);
    expect(await outcome(verify(service, email, '000000'))).toEqual(SPENT);

    advance(DAY + 1);
    await prune();
    expect(await rateLimitRow(service, codeTriesKey(email))).toBeUndefined();
    expect(await asks(email)).toBe(true);
    expect(await outcome(verify(service, email, codeMailedTo(service, email)))).toEqual(OK);
  });

  it('a request the library refuses for its shape or its origin spends nobody a try', async () => {
    const email = await unproven('shape');
    const post = (body: unknown, headers = {}) =>
      send(service.publicUrl, '/api/auth/email-otp/verify-email', { body, headers });
    for (const spelled of [` ${email}`, `${email} `, 'not-an-address', '']) {
      expect(await outcome(post({ email: spelled, otp: '000000' })), spelled).toEqual([400, 'INVALID_EMAIL']);
    }
    for (const body of [{ email }, { email, otp: 1 }, { email: [email], otp: '000000' }, {}]) {
      expect((await post(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await post({ email, otp: '000000' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await rateLimitKeys(service)).filter((key) => key === codeTriesKey(email))).toEqual([]);
    await verify(service, email.toUpperCase(), '000000');
    expect(await countOf(codeTriesKey(email))).toBe(1);
  });
});

describe('a limit that cannot be read', () => {
  const READ = /^select .* from "auth"\."rate_limit"/;
  const COUNT = /^\s*insert into auth\.rate_limit/;
  const broken = () => Object.assign(new Error('Failed query'), { code: '57014' });

  // In a sign-up: the reads are these four; two counts are its own, then these five.
  it('the lists below name every read and every count of a sign-up', async () => {
    const query = vi.spyOn(service.client, 'query');
    try {
      await unproven('listed');
      const statements = query.mock.calls.map(([text]) => String(text));
      expect([READ, COUNT].map((kind) => statements.filter((text) => kind.test(text)).length)).toEqual([4, 7]);
    } finally {
      query.mockRestore();
    }
  });

  it.each([
    ['the read of the tries', READ, 0],
    ['the read of the day', READ, 1],
    ['the read of the hour', READ, 2],
    ['the read of the IP', READ, 3],
    ['the count of the minute', COUNT, 2],
    ['the count of the IP', COUNT, 3],
    ['the count of the hour', COUNT, 4],
    ['the count of the day', COUNT, 5],
    ['the count for the alert', COUNT, 6],
  ])('%s: the usual answer, no code and no mail', async (_what, statement, skip) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const email = nextEmail('unread');
      const failing = failStatement(service.client, statement, broken(), { skip });
      const res = await signUp(service, email);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ token: null, user: { email, emailVerified: false } });
      expect(failing.failed()).toBe(true);
      expect(codesMailedTo(service, email)).toEqual([]);
      expect(await storedCode(service, email)).toBeUndefined();
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  // The router reads its own per-IP row first; the tries are the second read.
  it.each([
    ['the read of the tries', READ, 1],
    ['the look for the code', /^select .* from "auth"\."verification"/, 0],
    ['the count of a try', COUNT, 0],
  ])('%s, at a try: the fixed 500, and the code is not checked', async (_what, statement, skip) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const email = await unproven('uncounted');
      const code = codeMailedTo(service, email);
      const failing = failStatement(service.client, statement, broken(), { skip });
      const res = await verify(service, email, code);
      expect([res.status, await res.text(), failing.failed()]).toEqual([500, '', true]);
      expect(await storedCode(service, email)).toMatch(/:0$/);
      expect(await outcome(verify(service, email, code))).toEqual(OK);
    } finally {
      logged.mockRestore();
    }
  });
});

describe('the volume alert', () => {
  it('fires at thirty codes in a minute, once, and refuses nothing', async () => {
    volume.length = 0;
    const count = (n: number) => spend(CODE_VOLUME_KEY, limits.CODE_VOLUME_ALERT, n);
    await count(28);
    await unproven('volume');
    expect(volume).toEqual([]);
    await unproven('volume');
    expect(volume).toEqual([{ codes: 30, windowSeconds: 60 }]);
    await unproven('volume');
    expect(volume).toHaveLength(1);
    advance(60);
    await count(29);
    await unproven('volume');
    expect(volume).toHaveLength(2);
  });

  it('a code held back is not counted', async () => {
    const email = await unproven('volume-held');
    const before = await countOf(CODE_VOLUME_KEY);
    expect(before).toBe(1);
    await asks(email);
    expect(await countOf(CODE_VOLUME_KEY)).toBe(before);
  });

  it('reaches Sentry with its counts only', async () => {
    const events: Sentry.Event[] = [];
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    Sentry.init({
      dsn: 'https://public@o0.ingest.sentry.io/0',
      defaultIntegrations: false,
      beforeSend: (event) => {
        events.push(event);
        return null;
      },
    });
    try {
      sendCodeVolumeAlert({ codes: 30, windowSeconds: 60 });
      await Sentry.flush(1000);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ message: CODE_VOLUME_MESSAGE, tags: { alert: 'auth-code-volume' } });
      expect(events[0]?.extra).toEqual({ codes: 30, windowSeconds: 60 });
    } finally {
      await Sentry.close();
      warned.mockRestore();
    }
  });
});

describe('the right password for an unproven address', () => {
  it('ten in a row neither lock the address nor count as failures; five wrong ones lock it', async () => {
    const email = await unproven('ten');
    failures.length = 0;
    const failedKey = 'global|failed|/sign-in/email';
    const before = await countOf(failedKey);
    for (let i = 0; i < 10; i++) expect(await outcome(signIn(service, email, STRONG_PASSWORD))).toEqual(NOT_VERIFIED);
    expect(await countOf(emailKey(email, '/sign-in/email'))).toBeUndefined();
    expect(await countOf(failedKey)).toBe(before);
    for (let i = 0; i < 5; i++) expect((await signIn(service, email, 'Wrong-Passw0rd!')).status).toBe(401);
    expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(429);
    expect(failures).toEqual([]);
  });
});
