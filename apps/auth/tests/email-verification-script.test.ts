// scripts/email-verification.ts (#483): each command over a database with
// every kind of account.
import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '@ansari/auth';

import { drizzleFor, migrate } from '../../../packages/auth/tests/helpers/auth-db';
import { GUEST_ADDRESSES } from '../../../packages/auth/tests/helpers/guest-addresses';
import { parseArgs, runEmailVerification, type EmailVerificationCommand } from '../scripts/email-verification';

let client: PGlite;
let db: Db;

beforeEach(async () => {
  client = await migrate();
  db = drizzleFor(client);
});
afterEach(async () => {
  await client.close();
});

const run = (command: EmailVerificationCommand, setting: string | undefined = 'true') => runEmailVerification(db, command, setting);
const rowsOf = async (sql: string) => (await client.query<Record<string, unknown>>(sql)).rows;
const everything = async () => ({
  users: await rowsOf('select * from auth.users order by id'),
  session: await rowsOf('select * from auth.session order by id'),
  cleared: await rowsOf('select * from auth.email_verification_cleared order by user_id'),
});

type Account = { verified?: boolean; providers?: string[]; password?: string | null; live?: number; expired?: number };

async function add(email: string, { verified = false, providers = ['credential'], password = 'a-hash', live = 1, expired = 0 }: Account = {}) {
  const { rows } = await client.query<{ id: string }>(
    `insert into auth.users (name, email, email_verified, updated_at) values ('A', $1, $2, '2026-02-01T00:00:00Z') returning id`,
    [email, verified]
  );
  const id = rows[0]!.id;
  for (const provider of providers) {
    await client.query(
      `insert into auth.account (account_id, provider_id, user_id, password, updated_at) values ($1, $2, $3, $4, now())`,
      [`${provider}-${id}`, provider, id, provider === 'credential' ? password : null]
    );
  }
  for (let i = 0; i < live + expired; i += 1) {
    await client.query(
      `insert into auth.session (token, user_id, expires_at, updated_at) values ($1, $2, now() + $3::interval, now())`,
      [`${id}-${i}`, id, i < live ? '1 hour' : '-1 hour']
    );
  }
}

/** Live sessions by address. */
const live = async () =>
  (await rowsOf('select u.email from auth.session s join auth.users u on u.id = s.user_id where s.expires_at > now()')).map((r) => r.email).sort();

describe('the command line', () => {
  it.each<[string[], EmailVerificationCommand]>([
    [['mark-guests'], { kind: 'mark-guests' }],
    [['status'], { kind: 'status' }],
    [['end-sessions'], { kind: 'count-sessions' }],
    [['end-sessions', '--confirm'], { kind: 'end-sessions' }],
    [['end-sessions', '--confirm', '--limit', '250'], { kind: 'end-sessions', limit: 250 }],
  ])('%j', (argv, command) => {
    expect(parseArgs(argv)).toEqual(command);
  });

  it.each([
    [[]],
    [['undo']],
    [['status', '--confirm']],
    [['mark-guests', 'x']],
    [['end-sessions', '--limit', '5']],
    [['end-sessions', '--confirm', '--limit']],
    [['end-sessions', '--confirm', '--limit', '0']],
    [['end-sessions', '--confirm', '--limit', '-1']],
    [['end-sessions', '--confirm', '--limit', '1.5']],
    [['end-sessions', '--confirm', '--limit', '5', 'x']],
    [['end-sessions', '--confirm', '--confirm']],
  ])('%j is refused', (argv) => {
    expect(parseArgs(argv)).toBeNull();
  });
});

describe('mark-guests', () => {
  it('marks exactly the guests, whatever the setting, and nothing the second time', async () => {
    for (const [, email] of GUEST_ADDRESSES) await add(email, { live: 0 });
    const guests = GUEST_ADDRESSES.filter(([, , guest]) => guest).map(([, email]) => email);
    const before = await everything();
    expect(await run({ kind: 'mark-guests' }, 'false')).toEqual({ lines: [`Marked ${guests.length} guest account(s).`], exitCode: 0 });
    const after = await everything();
    expect(after.users).toEqual(before.users.map((u) => ({ ...u, email_verified: guests.includes(u.email as string) })));
    expect(await run({ kind: 'mark-guests' })).toEqual({ lines: ['Marked 0 guest account(s).'], exitCode: 0 });
    expect(await everything()).toEqual(after);
  });
});

describe('status', () => {
  it('tells an empty table from one with rows, and changes nothing', async () => {
    await add('a@example.com');
    const before = await everything();
    const empty = await run({ kind: 'status' }, undefined);
    expect(empty.exitCode).toBe(0);
    expect(empty.lines.join()).toMatch(/is there and holds 0 account/);
    expect(await everything()).toEqual(before);
    await client.exec('insert into auth.email_verification_cleared (user_id) select id from auth.users');
    const one = await run({ kind: 'status' }, undefined);
    expect(one.exitCode).toBe(0);
    expect(one.lines.join()).toMatch(/is there and holds 1 account/);
  });

  it('exits 1 when the table is missing', async () => {
    await client.exec('drop table auth.email_verification_cleared');
    const { lines, exitCode } = await run({ kind: 'status' });
    expect(exitCode).toBe(1);
    expect(lines.join()).toMatch(/MISSING/);
  });

  it('any other failure is thrown, never read as an answer', async () => {
    await client.exec('create role reader; grant usage on schema auth to reader; set role reader');
    await expect(run({ kind: 'status' })).rejects.toThrow();
  });
});

describe('end-sessions', () => {
  const KEPT = [
    'apple@example.com',
    'google@example.com',
    'guest_abcdefghij@ansari.chat',
    'guest_abcdefghij@askansari.ai',
    'no-password@example.com',
    'password-and-google@example.com',
    'verified@example.com',
    'wa-1@noreply.example.com',
  ];

  beforeEach(async () => {
    await add('one@example.com', { live: 2, expired: 1 });
    await add('two@example.com');
    await add('three@example.com', { live: 3 });
    await add('long-gone@example.com', { live: 0, expired: 1 });
    await add('verified@example.com', { verified: true });
    // Not marked, although each should be: their kind alone must keep them.
    await add('guest_abcdefghij@ansari.chat');
    await add('guest_abcdefghij@askansari.ai');
    await add('no-password@example.com', { password: null });
    await add('google@example.com', { providers: ['google'] });
    await add('apple@example.com', { providers: ['apple'] });
    await add('password-and-google@example.com', { providers: ['credential', 'google'] });
    await add('wa-1@noreply.example.com', { providers: ['whatsapp'] });
  });

  it('without --confirm counts accounts and live sessions, and ends none', async () => {
    const before = await everything();
    const { lines, exitCode } = await run({ kind: 'count-sessions' }, 'false');
    expect(exitCode).toBe(0);
    expect(lines).toEqual(['3 unverified password-only account(s) have a live session (6 session(s)). Nothing was ended.']);
    expect(await everything()).toEqual(before);
  });

  it('with --confirm ends exactly those', async () => {
    const before = await everything();
    expect(await run({ kind: 'end-sessions' })).toEqual({
      lines: ['Ended 6 session(s) of 3 unverified password-only account(s).'],
      exitCode: 0,
    });
    expect(await live()).toEqual(KEPT);
    expect((await everything()).users).toEqual(before.users);
    expect((await run({ kind: 'count-sessions' })).lines[0]).toMatch(/^0 unverified/);
  });

  it('--limit takes whole accounts, and repeating it finishes', async () => {
    const left = async () => new Set((await live()).filter((email) => !KEPT.includes(email as string))).size;
    expect((await run({ kind: 'end-sessions', limit: 2 })).lines[0]).toMatch(/ of 2 unverified/);
    expect(await left()).toBe(1);
    expect((await run({ kind: 'end-sessions', limit: 2 })).lines[0]).toMatch(/ of 1 unverified/);
    expect(await live()).toEqual(KEPT);
    expect((await run({ kind: 'end-sessions', limit: 2 })).lines[0]).toBe('Ended 0 session(s) of 0 unverified password-only account(s).');
  });

  it.each([undefined, '', 'false', 'False', 'True', 'TRUE', ' true', 'true ', '1', 'yes'])(
    '--confirm is refused with the setting %j, and ends none',
    async (setting) => {
      const before = await everything();
      const { lines, exitCode } = await runEmailVerification(db, { kind: 'end-sessions' }, setting);
      expect(exitCode).toBe(1);
      expect(lines.join()).toMatch(/^Refused/);
      expect(await everything()).toEqual(before);
    }
  );
});
