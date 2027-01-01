// Email verification by one-time code when two things happen at once, and when
// the service stops in between (#483). A race is made with helpers/hold.ts: one
// request's statement is held until another request has run, and each test fails
// if the statement was never reached. The overtaking request runs on a second
// instance over the same database, as during a deploy: within one process
// better-auth 1.7.29 queues the tries for one address
// (`withVerificationConsumeLock`, db/internal-adapter.mjs), so there only the
// database decides. What rests on the database's own
// atomicity across connections is not here: one pglite connection cannot show it.
import { getEnv, hashCode } from '@ansari/auth';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp, createServiceAuth } from '../src/app';
import { codeTriesKey } from '../src/limits/code-limiter';
import { accountRow, allowNextCode, codeMailedTo, codesMailedTo, insertSession, outcome, storedCode, verify, wrongFor } from './helpers/email-code';
import { afterStatement, failStatement, holdStatement, releaseHeld } from './helpers/hold';
import {
  clearSignUpCeiling,
  rateLimitRow,
  restartService,
  send,
  serveApp,
  signIn,
  signUp,
  signUpTokens,
  startService,
  STRONG_PASSWORD,
  tokenStatus,
  type Service,
} from './helpers/service';

/** The one statement that takes a code: by id, returning the row. */
const TAKE_CODE = /^delete from "auth"\."verification" where "auth"\."verification"\."id" in .* returning/;
const WRITE_CODE = /^insert into "auth"\."verification"/;
const READ_CODE = /^select .* from "auth"\."verification" where "auth"\."verification"\."identifier" =/;
const READ_USER = /^select .* from "auth"\."users"/;
const END_SESSIONS = /^delete from "auth"\."session"/;

const reports: { where: string; err: unknown }[] = [];
const ON = {
  emailVerificationRequired: true,
  reportServerError: (where: string, err: unknown) => void reports.push({ where, err }),
};

let service: Service;
/** A second instance over the same database, with the same mailbox. */
let other: Service;
let closeOther: () => Promise<void>;
let seq = 0;

beforeAll(async () => {
  service = await startService(ON);
  const { db, mail } = service;
  const auth = createServiceAuth(db, { mailer: async (message) => void mail.push(message) });
  const served = await serveApp(createApp({ auth, db }, { production: false }));
  other = { ...service, auth, publicUrl: served.url };
  closeOther = served.close;
});
afterEach(releaseHeld);
afterAll(async () => {
  await closeOther();
  await service.close();
});

async function unproven(label: string): Promise<{ email: string; code: string }> {
  const email = `${label}-${++seq}@example.com`;
  expect((await signUp(service, email)).status).toBe(200);
  return { email, code: codeMailedTo(service, email) };
}

const marked = async (email: string) => (await accountRow(service, email))?.email_verified;
/** How many tries count against the address. */
const tries = async (email: string) => (await rateLimitRow(service, codeTriesKey(email)))?.count ?? 0;
const INVALID = [400, 'INVALID_OTP'];
const OK = [200, null];

describe('two tries at once', () => {
  it('with the right code: one succeeds, the other is told it is invalid', async () => {
    const { email, code } = await unproven('right-right');
    const held = holdStatement(service.client, TAKE_CODE);
    const first = outcome(verify(service, email, code));
    await held.reached;
    expect(await outcome(verify(other, email, code))).toEqual(OK);
    held.release();
    expect(await first).toEqual(INVALID);
    expect(await marked(email)).toBe(true);
  });

  it('a wrong one that has taken the code: the right one finds none for a moment, and works after it', async () => {
    const { email, code } = await unproven('wrong-right');
    const held = holdStatement(service.client, WRITE_CODE);
    const wrong = outcome(verify(service, email, wrongFor(code)));
    await held.reached;
    expect(await outcome(verify(other, email, code))).toEqual(INVALID);
    expect(await marked(email)).toBe(false);
    expect(await tries(email)).toBe(1); // the wrong one's
    held.release();
    expect(await wrong).toEqual(INVALID);
    expect(await storedCode(service, email)).toMatch(/:1$/);
    expect(await outcome(verify(service, email, code))).toEqual(OK);
    expect(await tries(email)).toBe(2);
  });

  // The code comes back just after the second try has looked for it. Were that
  // try passed on, it would be checked, here with the right code, and not counted.
  it('a try that found no code is never checked, though the code is back a moment later', async () => {
    const { email, code } = await unproven('look-back');
    const held = holdStatement(service.client, WRITE_CODE);
    const wrong = outcome(verify(service, email, wrongFor(code)));
    await held.reached;
    const look = afterStatement(service.client, READ_CODE, async () => {
      held.release();
      await wrong;
      expect(await storedCode(service, email)).toMatch(/:1$/);
    });
    expect(await outcome(verify(other, email, code))).toEqual(INVALID);
    expect(look.ran()).toBe(true);
    expect(await marked(email)).toBe(false);
    expect([await tries(email), await storedCode(service, email)]).toEqual([1, expect.stringMatching(/:1$/)]);
    expect(await outcome(verify(service, email, code))).toEqual(OK);
  });

  it('a wrong one overtaken by the right one does not bring the used code back', async () => {
    const { email, code } = await unproven('right-wrong');
    const held = holdStatement(service.client, TAKE_CODE);
    const wrong = outcome(verify(service, email, wrongFor(code)));
    await held.reached;
    expect(await outcome(verify(other, email, code))).toEqual(OK);
    held.release();
    expect(await wrong).toEqual(INVALID);
    expect(await storedCode(service, email)).toBeUndefined();
  });
});

describe('a wrong try while a new code is issued', () => {
  const secret = () => getEnv().BETTER_AUTH_SECRET;

  // Its write-back looks for a newer code, then writes. Held at each of the two.
  it.each([
    ['before it looks', READ_CODE, 3],
    ['after it looked', WRITE_CODE, 0],
  ] as const)('the new code survives: %s', async (_when, statement, skip) => {
    const { email, code } = await unproven('wrong-new');
    await allowNextCode(service, email);
    const held = holdStatement(service.client, statement, { skip });
    const wrong = outcome(verify(service, email, wrongFor(code)));
    await held.reached;
    expect(await storedCode(service, email)).toBeUndefined();
    expect(await outcome(signIn(other, email, STRONG_PASSWORD))).toEqual([403, 'EMAIL_NOT_VERIFIED']);
    const fresh = codeMailedTo(service, email);
    held.release();
    expect(await wrong).toEqual(INVALID);
    expect(await storedCode(service, email)).toBe(`${hashCode(secret(), fresh)}:0`);
    expect(await outcome(verify(service, email, fresh))).toEqual(OK);
  });
});

describe('two devices', () => {
  it('the newest code works, the older one does not, and then both log in', async () => {
    const { email } = await unproven('devices');
    for (let device = 0; device < 2; device++) {
      await allowNextCode(service, email);
      expect(await outcome(signIn(service, email, STRONG_PASSWORD))).toEqual([403, 'EMAIL_NOT_VERIFIED']);
    }
    const [, first = '', second = ''] = codesMailedTo(service, email);
    if (first !== second) expect(await outcome(verify(service, email, first))).toEqual(INVALID);
    expect(await outcome(verify(service, email, second))).toEqual(OK);
    for (let device = 0; device < 2; device++) expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(200);
  });
});

describe('two sign-ups for one new address at once', () => {
  it("the loser gets an answer like the winner's, and no code of its own", async () => {
    const email = `both-${++seq}@example.com`;
    await clearSignUpCeiling(service);
    const body = (password: string) => ({ body: { email, password, name: 'Test User' } });
    // Held at the library's own look-up: the loser has passed ours by then.
    const held = holdStatement(service.client, READ_USER, { skip: 1 });
    const loser = send(service.publicUrl, '/api/auth/sign-up/email', body('The-Losers-Passphrase-31'));
    await held.reached;
    const winner = await send(service.publicUrl, '/api/auth/sign-up/email', body(STRONG_PASSWORD));
    expect(winner.status).toBe(200);
    const winnerCode = codeMailedTo(service, email);
    held.release();

    const lost = await loser;
    expect([lost.status, lost.headers.get('set-cookie')]).toEqual([200, null]);
    const [won, seen] = [(await winner.json()) as object, (await lost.json()) as object];
    expect(seen).toMatchObject({ token: null, user: { email, emailVerified: false } });
    expect(Object.keys(seen)).toEqual(Object.keys(won));
    expect(codesMailedTo(service, email)).toEqual([winnerCode]);

    expect(await outcome(verify(service, email, winnerCode))).toEqual(OK);
    expect((await signIn(service, email, 'The-Losers-Passphrase-31')).status).toBe(401);
    expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(200);
  });
});

describe('an account that changes while the code is awaited', () => {
  it('banned: the code proves the address, and there is still no way in', async () => {
    const { email, code } = await unproven('banned');
    await service.client.query('update auth.users set banned = true where email = $1', [email]);
    expect(await outcome(verify(service, email, code))).toEqual(OK);
    expect(await outcome(signIn(service, email, STRONG_PASSWORD))).toEqual([403, 'BANNED_USER']);
  });

  it('deleted: the code opens nothing and is used up, and a new account at the address gets its own', async () => {
    const { email, code } = await unproven('deleted');
    await service.client.query('delete from auth.users where email = $1', [email]);
    expect(await outcome(verify(service, email, code))).toEqual([400, 'USER_NOT_FOUND']);
    await allowNextCode(service, email);
    expect((await signUp(service, email)).status).toBe(200);
    expect(await outcome(verify(service, email, code))).toEqual(
      code === codeMailedTo(service, email) ? OK : INVALID
    );
  });

  // A code belongs to an address, not to an account: it was mailed there, so it
  // proves the same mailbox for whichever account holds the address now. Within
  // the minute no other is sent, so without this the new account would have none.
  it('deleted and made again within the minute: the code just mailed works for the new account, which still needs its own password', async () => {
    const { email, code } = await unproven('remade');
    await service.client.query('delete from auth.users where email = $1', [email]);
    const password = `${STRONG_PASSWORD}-new`;
    expect((await signUp(service, email, password)).status).toBe(200);
    expect(codesMailedTo(service, email)).toEqual([code]);

    const verified = await verify(service, email, code);
    expect(verified.headers.get('set-cookie')).toBeNull();
    expect(await outcome(verified)).toEqual(OK);
    expect(await marked(email)).toBe(true);
    expect((await signIn(service, email, STRONG_PASSWORD)).status).toBe(401);
    expect((await signIn(service, email, password)).status).toBe(200);
  });
});

describe('a stop in between', () => {
  /** A driver error as it comes: its message holds the address. */
  const driverError = (email: string) => Object.assign(new Error(`Failed query, params: ${email}`), { code: '57014' });

  it("a new code that cannot be stored: today's answer, no code, and the next one works", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { email, code } = await unproven('unstored');
      await allowNextCode(service, email);
      const write = failStatement(service.client, WRITE_CODE, driverError(email));
      expect(await outcome(signIn(service, email, STRONG_PASSWORD))).toEqual([403, 'EMAIL_NOT_VERIFIED']);
      expect(write.failed()).toBe(true);
      expect(codesMailedTo(service, email)).toEqual([code]);
      expect(await storedCode(service, email)).toBeUndefined();
      expect(await outcome(verify(service, email, code))).toEqual(INVALID);

      await allowNextCode(service, email);
      await signIn(service, email, STRONG_PASSWORD);
      expect(codesMailedTo(service, email)).toHaveLength(2);
      expect(await outcome(verify(service, email, codeMailedTo(service, email)))).toEqual(OK);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(email);
    } finally {
      logged.mockRestore();
    }
  });

  it('sessions that cannot be ended: the fixed 500, no mark, the code used, and the next one works', async () => {
    const { email, code } = await unproven('unended');
    const token = await insertSession(service, email);
    reports.length = 0;
    const end = failStatement(service.client, END_SESSIONS, driverError(email));
    const res = await verify(service, email, code);
    expect([res.status, await res.text()]).toEqual([500, '']);
    expect(end.failed()).toBe(true);
    expect(reports.map((report) => report.where)).toEqual(['auth-router']);
    expect(await marked(email)).toBe(false);
    expect(await tokenStatus(service, token)).toBe(200);
    expect(await outcome(verify(service, email, code))).toEqual(INVALID);

    await allowNextCode(service, email);
    await signIn(service, email, STRONG_PASSWORD);
    expect(await outcome(verify(service, email, codeMailedTo(service, email)))).toEqual(OK);
    expect(await tokenStatus(service, token)).toBe(401);
  });

  it('the address is marked only after the sessions are gone', async () => {
    const { email, code } = await unproven('order');
    const token = await insertSession(service, email);
    const held = holdStatement(service.client, /^update "auth"\."users"/);
    const pending = outcome(verify(service, email, code));
    await held.reached;
    expect(await tokenStatus(service, token)).toBe(401);
    expect(await marked(email)).toBe(false);
    held.release();
    expect(await pending).toEqual(OK);
  });
});

// Last: these replace the service, and turn the rule off for the process.
describe('a restart', () => {
  it('a code mailed before it works after it, with its wrong tries still counted', async () => {
    const { email, code } = await unproven('restart');
    await outcome(verify(service, email, wrongFor(code)));
    service = await restartService(service, ON);
    expect(await storedCode(service, email)).toMatch(/:1$/);
    expect(await outcome(verify(service, email, code))).toEqual(OK);
  });

  it('a session from before the rule was turned on lives on, and its owner is asked at the next log-in', async () => {
    service = await restartService(service);
    const email = `before-${++seq}@example.com`;
    const { sessionToken } = await signUpTokens(service, email);
    service = await restartService(service, ON);
    expect(await tokenStatus(service, sessionToken)).toBe(200);
    expect(await outcome(signIn(service, email, STRONG_PASSWORD))).toEqual([403, 'EMAIL_NOT_VERIFIED']);
  });
});
