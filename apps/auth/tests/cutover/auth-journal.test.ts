// auth-journal.mjs (main architect, 2026-10-28): the cutover applies and checks the WHOLE auth
// journal, in _journal.json order, with a per-migration check derived from the SQL, so a later
// migration needs no runbook edit. The check runs here against pglite built from the journal.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { journal, migrate } from '../../../../packages/auth/tests/helpers/auth-db';
// @ts-expect-error: a plain .mjs operator script, no type declarations
import { checkSql, migrations, objectChecks } from '../../scripts/cutover/auth-journal.mjs';

type Migration = { tag: string; file: string };
const all = () => migrations() as Migration[];

describe('auth-journal.mjs', () => {
  it('lists every journal entry, in idx order, each file on disk', () => {
    const tags = [...journal].sort((a, b) => a.idx - b.idx).map((e) => e.tag);
    expect(all().map((m) => m.tag)).toEqual(tags);
    expect(tags.length).toBeGreaterThanOrEqual(2);
  });

  it('derives a check for every object each migration creates', () => {
    const [m0000, m0001, m0002, m0003] = all();
    const created = (file: string) => objectChecks(readFileSync(file, 'utf8')) as string[];
    // 0000: the schema, 7 tables... counted from the SQL, never hardcoded in a runbook.
    expect(created(m0000!.file).length).toBe(readFileSync(m0000!.file, 'utf8').split('--> statement-breakpoint').filter((s) => s.trim()).length);
    const c0001 = created(m0001!.file).join('\n');
    expect(c0001).toContain(`to_regclass('"auth"."apikey"')`);
    expect(c0001).not.toContain('phone_number');
    expect(c0001).toContain("c.conname = 'account_provider_id_account_id_unique'");
    expect(created(m0002!.file)).toEqual([
      expect.stringContaining("table_schema = 'auth' and table_name = 'account' and column_name = 'metadata'"),
    ]);
    // 0003 (#483): the table and its foreign key; its two row changes leave nothing to look for.
    expect(created(m0003!.file)).toEqual([
      `to_regclass('"auth"."email_verification_cleared"') is not null`,
      expect.stringContaining("c.conname = 'email_verification_cleared_user_id_users_id_fk'"),
    ]);
  });

  describe('row changes (#483)', () => {
    const CREATE = 'CREATE TABLE "auth"."t" ("id" uuid);';
    const UPDATE = 'UPDATE "auth"."users" SET "email_verified" = true WHERE NOT "email_verified";';
    const RECORD =
      'WITH "c" AS (\n\tUPDATE "auth"."users" SET "email_verified" = false RETURNING "id"\n)\nINSERT INTO "auth"."t" ("id") SELECT "id" FROM "c";';
    const join = (...statements: string[]) => statements.join('\n--> statement-breakpoint\n');

    it.each([UPDATE, RECORD])('beside something it can check, adds no check: %s', (statement) => {
      expect(objectChecks(join(CREATE, statement), '0009_x')).toEqual([`to_regclass('"auth"."t"') is not null`]);
    });

    it.each([UPDATE, RECORD])('in a migration that creates nothing, is refused: %s', (statement) => {
      expect(() => objectChecks(statement, '0009_x')).toThrow(/0009_x: changes rows and creates nothing the check can see/);
    });

    it.each([
      'DELETE FROM "auth"."users";',
      'INSERT INTO "auth"."t" ("id") SELECT "id" FROM "auth"."users";',
      'TRUNCATE "auth"."users";',
      `${UPDATE} DROP TABLE "auth"."users";`,
      `${RECORD} DROP TABLE "auth"."users";`,
      'WITH "c" AS (DELETE FROM "auth"."users" RETURNING "id") INSERT INTO "auth"."t" ("id") SELECT "id" FROM "c";',
      'WITH "c" AS (UPDATE "auth"."users" SET "name" = \'x\' RETURNING "id"), "d" AS (DELETE FROM "auth"."session") INSERT INTO "auth"."t" ("id") SELECT "id" FROM "c";',
      'WITH "c" AS (UPDATE "auth"."users" SET "name" = \'x\' RETURNING "id") SELECT "id" FROM "c";',
    ])('any other statement stays refused, also beside something it can check: %s', (statement) => {
      expect(() => objectChecks(join(CREATE, statement), '0009_x')).toThrow(/0009_x: a statement the journal check does not know/);
    });
  });

  it('derives a column check from an ADD COLUMN statement', () => {
    const checks = objectChecks('ALTER TABLE "auth"."users" ADD COLUMN "x" text;', '0002_add') as string[];
    expect(checks).toHaveLength(1);
    expect(checks[0]).toContain("table_schema = 'auth' and table_name = 'users' and column_name = 'x'");
  });

  it('refuses a statement kind it cannot check, naming the migration', () => {
    expect(() => objectChecks('ALTER TABLE "auth"."users" DROP COLUMN "x";', '0002_drop')).toThrow(
      /0002_drop: a statement the journal check does not know/
    );
  });

  it('the check passes on the whole journal, one <tag>|t per migration in order', async () => {
    const client = await migrate();
    try {
      const results = await client.exec(checkSql() as string);
      const rows = results.flatMap((r) => r.rows.map((row) => Object.values(row as object).map(String).join('|')));
      expect(rows).toEqual(all().map((m) => `${m.tag}|true`));
    } finally {
      await client.close();
    }
  });

  it('the check fails, naming the migration, on a database migrated only through 0000', async () => {
    const client = await migrate('0000_auth_schema');
    try {
      await expect(client.exec(checkSql() as string)).rejects.toThrow(/auth journal check: not applied: 0001_api_key, 0002_account_metadata, 0003_email_verification/);
    } finally {
      await client.close();
    }
  });

  it('a check that only knew 0000 would pass there: the journal-derived check is what catches 0001', async () => {
    const client = await migrate('0000_auth_schema');
    try {
      await expect(client.exec(checkSql(all().slice(0, 1)) as string)).resolves.toBeDefined();
    } finally {
      await client.close();
    }
  });
});
