// Migration 0003 (#483) over a database built through 0002 and filled with
// every kind of account: what it clears, marks and leaves alone, what
// counts.sql says before and after, and that a second run changes nothing.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isGuestAddress } from '../../src/index';
import { DRIZZLE_DIR, migrate } from '../helpers/auth-db';
import { GUEST_ADDRESSES } from '../helpers/guest-addresses';

const MIGRATION = readFileSync(`${DRIZZLE_DIR}0003_email_verification.sql`, 'utf8');
const COUNTS = readFileSync(
  fileURLToPath(new URL('../../../../apps/auth/scripts/email-verification/counts.sql', import.meta.url)),
  'utf8'
);

let client: PGlite;
beforeEach(async () => {
  client = await migrate('0002_account_metadata');
});
afterEach(async () => {
  await client.close();
});

/** As RELEASE.md applies it: the whole file in one transaction. */
async function apply(): Promise<void> {
  try {
    await client.exec(`BEGIN;\n${MIGRATION}\nCOMMIT;`);
  } catch (err) {
    await client.exec('ROLLBACK');
    throw err;
  }
}

/** counts.sql as psql runs it; the three lines for psql itself are left out. */
async function counts(): Promise<Record<string, number>> {
  const meta = COUNTS.split('\n').filter((line) => line.startsWith('\\'));
  expect(meta).toEqual(['\\set ON_ERROR_STOP on', '\\pset format unaligned', '\\pset tuples_only on']);
  const results = await client.exec(COUNTS.replace(/^\\.*$/gm, ''));
  const rows = results.flatMap((r) => r.rows as { key: string; value: number }[]);
  expect(rows.map((r) => r.key)).toEqual(['to_clear', 'to_clear_no_password', 'guests_to_mark', 'left_alone']);
  return Object.fromEntries(rows.map((r) => [r.key, Number(r.value)]));
}

type Kind = { verified: boolean; providers: string[]; role?: string; after: boolean; cleared?: boolean };

const KINDS: Record<string, Kind> = {
  'copied@example.com': { verified: true, providers: ['credential'], after: false, cleared: true },
  'copied-two@example.com': { verified: true, providers: ['credential'], after: false, cleared: true },
  'administrator@example.com': { verified: true, providers: ['credential'], role: 'admin', after: false, cleared: true },
  'verified-no-password@example.com': { verified: true, providers: [], after: false, cleared: true },
  'guest_copied0001@ansari.chat': { verified: true, providers: ['credential'], after: true },
  'guest_since00001@ansari.chat': { verified: false, providers: ['credential'], after: true },
  'guest_since00002@askansari.ai': { verified: false, providers: ['credential'], after: true },
  'GUEST_SINCE00003@ansari.chat': { verified: false, providers: ['credential'], after: true },
  'google@example.com': { verified: true, providers: ['google'], after: true },
  'apple@example.com': { verified: true, providers: ['apple'], after: true },
  'password-and-google@example.com': { verified: true, providers: ['credential', 'google'], after: true },
  'new@example.com': { verified: false, providers: ['credential'], after: false },
  'wa-1@noreply.example.com': { verified: false, providers: ['whatsapp'], after: false },
  'service@noreply.example.com': { verified: false, providers: [], after: false },
};

async function seed(): Promise<void> {
  for (const [email, kind] of Object.entries(KINDS)) {
    const { rows } = await client.query<{ id: string }>(
      `insert into auth.users (name, email, email_verified, role, created_at, updated_at)
       values ('A Person', $1, $2, $3, '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z') returning id`,
      [email, kind.verified, kind.role ?? 'user']
    );
    const id = rows[0]!.id;
    for (const provider of kind.providers) {
      await client.query(
        `insert into auth.account (account_id, provider_id, user_id, password, updated_at) values ($1, $2, $3, $4, now())`,
        [`${provider}-${id}`, provider, id, provider === 'credential' ? 'a-hash' : null]
      );
    }
    await client.query(
      `insert into auth.session (token, user_id, expires_at, updated_at) values ($1, $2, now() + interval '30 days', now())`,
      [`token-${id}`, id]
    );
  }
}

const rowsOf = async (sql: string) => (await client.query<Record<string, unknown>>(sql)).rows;
const snapshot = async () => ({
  users: await rowsOf('select * from auth.users order by id'),
  account: await rowsOf('select * from auth.account order by id'),
  session: await rowsOf('select * from auth.session order by id'),
});
const marks = async () =>
  Object.fromEntries((await rowsOf('select email, email_verified from auth.users')).map((r) => [r.email, r.email_verified]));
const recorded = async () =>
  (await rowsOf('select u.email from auth.email_verification_cleared c join auth.users u on u.id = c.user_id')).map((r) => r.email).sort();

describe('migration 0003', () => {
  beforeEach(seed);

  it('clears and records the unproven, marks the guests, and changes nothing else', async () => {
    const before = await snapshot();
    await apply();
    expect(await marks()).toEqual(Object.fromEntries(Object.entries(KINDS).map(([email, kind]) => [email, kind.after])));
    expect(await recorded()).toEqual(Object.keys(KINDS).filter((email) => KINDS[email]!.cleared).sort());

    const after = await snapshot();
    const withoutMark = (users: Record<string, unknown>[]) => users.map((user) => ({ ...user, email_verified: null }));
    expect(withoutMark(after.users)).toEqual(withoutMark(before.users));
    expect(after.account).toEqual(before.account);
    expect(after.session).toEqual(before.session);
  });

  it('counts.sql says before what it then does, and after that nothing is left to do', async () => {
    const wasMarked = await marks();
    const before = await counts();
    expect(before).toEqual({ to_clear: 4, to_clear_no_password: 1, guests_to_mark: 3, left_alone: 1 });
    await apply();
    const isMarked = await marks();
    const changed = (to: boolean) => Object.keys(KINDS).filter((email) => wasMarked[email] === !to && isMarked[email] === to);
    expect(changed(false)).toHaveLength(before.to_clear!);
    expect(await recorded()).toHaveLength(before.to_clear!);
    expect(changed(true)).toHaveLength(before.guests_to_mark!);
    expect(await counts()).toEqual({ to_clear: 0, to_clear_no_password: 0, guests_to_mark: 0, left_alone: 1 });
  });

  it('counts.sql cannot write', () => {
    expect(COUNTS).toMatch(/^BEGIN TRANSACTION READ ONLY;$/m);
    expect(COUNTS.match(/;$/gm)).toHaveLength(3); // BEGIN, the one query, COMMIT
  });

  it('a second run fails and changes nothing, a mark earned since included', async () => {
    await apply();
    await client.exec(`update auth.users set email_verified = true where email = 'copied@example.com'`);
    const before = [await snapshot(), await recorded()];
    await expect(apply()).rejects.toThrow(/already exists/);
    expect([await snapshot(), await recorded()]).toEqual(before);
  });

  it('a failure in its last statement leaves no table and no cleared mark', async () => {
    const before = await snapshot();
    await client.exec(`alter table auth.users add constraint no_marks check (not email_verified or email not like 'guest_since%')`);
    await expect(apply()).rejects.toThrow(/no_marks/);
    expect(await snapshot()).toEqual(before);
    expect(await rowsOf(`select to_regclass('auth.email_verification_cleared') as t`)).toEqual([{ t: null }]);
  });

  it('deleting an account deletes its record', async () => {
    await apply();
    await client.exec(`delete from auth.users where email = 'copied@example.com'`);
    expect(await recorded()).toHaveLength(3);
  });
});

describe('the guest condition in SQL files', () => {
  const expected = (guest: boolean) => GUEST_ADDRESSES.filter(([, , is]) => is === guest).map(([, email]) => email).sort();
  const fill = (verified: boolean) =>
    client.query(`insert into auth.users (name, email, email_verified) select 'A', e, $2 from unnest($1::text[]) e`, [
      GUEST_ADDRESSES.map(([, email]) => email),
      verified,
    ]);

  it('all marked: 0003 clears exactly the addresses that are no guest', async () => {
    await fill(true);
    expect((await counts()).to_clear).toBe(expected(false).length);
    await apply();
    expect(await recorded()).toEqual(expected(false));
  });

  it('none marked: 0003 marks exactly the guests', async () => {
    await fill(false);
    expect((await counts()).guests_to_mark).toBe(expected(true).length);
    await apply();
    const marked = Object.entries(await marks()).filter(([, mark]) => mark).map(([email]) => email);
    expect(marked.sort()).toEqual(expected(true));
    expect(marked.every(isGuestAddress)).toBe(true);
  });
});
