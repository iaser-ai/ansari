// The guest rule (#483): the function and its SQL form give one answer for
// every address in the shared table.
import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { guestAddressSql, isGuestAddress, schema, type Db } from '../../src/index';
import { drizzleFor, migrate } from '../helpers/auth-db';
import { GUEST_ADDRESSES } from '../helpers/guest-addresses';

let client: PGlite;
let db: Db;

beforeAll(async () => {
  client = await migrate();
  db = drizzleFor(client);
  await db.insert(schema.users).values(GUEST_ADDRESSES.map(([why, email]) => ({ name: why, email })));
});
afterAll(async () => {
  await client?.close();
});

describe('a guest address', () => {
  it.each(GUEST_ADDRESSES)('%s: %j is a guest: %s', async (_why, email, guest) => {
    expect(isGuestAddress(email)).toBe(guest);
    const [row] = await db
      .select({ guest: guestAddressSql(schema.users.email) })
      .from(schema.users)
      .where(eq(schema.users.email, email));
    expect(row?.guest).toBe(guest);
  });

  it('the condition selects exactly the guests in the table', async () => {
    const rows = await db.select({ email: schema.users.email }).from(schema.users).where(guestAddressSql(schema.users.email));
    const expected = GUEST_ADDRESSES.filter(([, , guest]) => guest).map(([, email]) => email);
    expect(rows.map((r) => r.email).sort()).toEqual([...expected].sort());
  });
});
