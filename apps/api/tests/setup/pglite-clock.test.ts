// The pglite clock seam (./pglite-clock.ts, a vitest setup file), issue #558.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';

const ROWS = 100;
let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.exec(`CREATE TABLE rows (
    n integer NOT NULL,
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamp with time zone DEFAULT now()
  )`);
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec('DELETE FROM rows');
});

/** The rows in the order every thread read uses. */
async function readBack(): Promise<number[]> {
  const { rows } = await client.query<{ n: number }>('SELECT n FROM rows ORDER BY created_at, id');
  return rows.map((row) => row.n);
}

async function distinctTimestamps(): Promise<number> {
  const { rows } = await client.query<{ stamps: number }>('SELECT count(DISTINCT created_at)::int AS stamps FROM rows');
  return rows[0].stamps;
}

const written = Array.from({ length: ROWS }, (_, n) => n);

describe('rows written by separate pglite calls read back in the order they were written', () => {
  it.each<[string, (n: number) => Promise<unknown>]>([
    ['query', (n) => client.query('INSERT INTO rows (n) VALUES ($1)', [n])],
    ['exec', (n) => client.exec(`INSERT INTO rows (n) VALUES (${n})`)],
    ['transaction', (n) => client.transaction((tx) => tx.query('INSERT INTO rows (n) VALUES ($1)', [n]))],
    ['drizzle', (n) => drizzle(client).execute(sql`INSERT INTO rows (n) VALUES (${n})`)],
  ])('%s', async (_name, insert) => {
    for (const n of written) await insert(n);
    expect(await readBack()).toEqual(written);
    expect(await distinctTimestamps()).toBe(ROWS);
  });
});

it('rows written in one transaction still share created_at, as in PostgreSQL', async () => {
  await client.transaction(async (tx) => {
    for (const n of written) await tx.query('INSERT INTO rows (n) VALUES ($1)', [n]);
  });
  expect(await distinctTimestamps()).toBe(1);
});
