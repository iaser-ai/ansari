import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The acceptance record (#484) on a database built from the real migrations.
// Races need separate connections, which pglite has not: they are in
// terms-acceptances.postgres.integration.test.ts.

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

import type { PGlite } from '@electric-sql/pglite';
import { getAcceptance, recordAcceptance } from '@/lib/db/terms-acceptances';
import { insertAppUserRow } from '@/lib/db/users';
import { appDrizzle, migrateAppDb } from './auth/helpers';

const V1 = '2026-10-06';
const V2 = '2027-01-01';

let client: PGlite;

beforeAll(async () => {
  client = await migrateAppDb();
  h.db = appDrizzle(client);
});

afterAll(async () => {
  await client.close();
});

async function createUser(): Promise<string> {
  const id = randomUUID();
  await insertAppUserRow({
    id,
    email: `${id}@terms.test`,
    firstName: null,
    lastName: null,
    registeredVia: null,
  });
  return id;
}

async function rows(userId: string) {
  const result = await client.query<{ terms_version: string; accepted_at: Date; client: string | null }>(
    'SELECT terms_version, accepted_at, client FROM terms_acceptances WHERE user_id = $1 ORDER BY terms_version',
    [userId]
  );
  return result.rows;
}

describe('terms acceptances', () => {
  it('records the version, the database time and the client', async () => {
    const userId = await createUser();
    expect(await getAcceptance(userId, V1)).toBeUndefined();

    const before = await client.query<{ now: Date }>('SELECT now()');
    const acceptedAt = await recordAcceptance({ userId, version: V1, client: 'askansari-ios' });
    const after = await client.query<{ now: Date }>('SELECT now()');

    expect(acceptedAt).toBeInstanceOf(Date);
    expect(acceptedAt!.getTime()).toBeGreaterThanOrEqual(before.rows[0].now.getTime());
    expect(acceptedAt!.getTime()).toBeLessThanOrEqual(after.rows[0].now.getTime());
    expect(await rows(userId)).toEqual([
      { terms_version: V1, accepted_at: acceptedAt, client: 'askansari-ios' },
    ]);
    expect(await getAcceptance(userId, V1)).toMatchObject({ userId, termsVersion: V1, acceptedAt });
  });

  it('keeps an absent client as NULL', async () => {
    const userId = await createUser();
    await recordAcceptance({ userId, version: V1, client: null });
    expect((await rows(userId))[0].client).toBeNull();
  });

  it('a repeat leaves the first row as it was and returns its time', async () => {
    const userId = await createUser();
    await recordAcceptance({ userId, version: V1, client: 'askansari-web' });
    // Far enough back that the second call's own time cannot be mistaken for it.
    await client.query(`UPDATE terms_acceptances SET accepted_at = '2026-10-07T00:00:00Z' WHERE user_id = $1`, [userId]);

    const again = await recordAcceptance({ userId, version: V1, client: 'askansari-android' });

    expect(again).toEqual(new Date('2026-10-07T00:00:00Z'));
    expect(await rows(userId)).toEqual([
      { terms_version: V1, accepted_at: new Date('2026-10-07T00:00:00Z'), client: 'askansari-web' },
    ]);
  });

  it('a new version adds a row and leaves the first; the earlier version still counts', async () => {
    const userId = await createUser();
    const first = await recordAcceptance({ userId, version: V1, client: 'askansari-web' });
    const [firstRow] = await rows(userId);
    expect(await getAcceptance(userId, V2)).toBeUndefined();

    const second = await recordAcceptance({ userId, version: V2, client: 'askansari-ios' });

    expect(await rows(userId)).toEqual([
      firstRow,
      { terms_version: V2, accepted_at: second, client: 'askansari-ios' },
    ]);
    expect((await getAcceptance(userId, V1))?.acceptedAt).toEqual(first);
  });

  it('keeps two accounts apart', async () => {
    const [one, two] = [await createUser(), await createUser()];
    await recordAcceptance({ userId: one, version: V1, client: null });
    expect(await getAcceptance(two, V1)).toBeUndefined();
    expect(await rows(two)).toEqual([]);
  });

  it('returns null for an account that does not exist, and writes nothing', async () => {
    const userId = randomUUID();
    expect(await recordAcceptance({ userId, version: V1, client: null })).toBeNull();
    expect(await rows(userId)).toEqual([]);
  });

  it('deleting the account deletes every version it agreed to', async () => {
    const userId = await createUser();
    await recordAcceptance({ userId, version: V1, client: null });
    await recordAcceptance({ userId, version: V2, client: null });
    expect(await rows(userId)).toHaveLength(2);
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    expect(await rows(userId)).toEqual([]);
  });

  it('throws any other database error', async () => {
    const userId = await createUser();
    await client.exec('ALTER TABLE terms_acceptances RENAME TO terms_acceptances_away');
    try {
      await expect(recordAcceptance({ userId, version: V1, client: null })).rejects.toThrow();
    } finally {
      await client.exec('ALTER TABLE terms_acceptances_away RENAME TO terms_acceptances');
    }
  });
});
