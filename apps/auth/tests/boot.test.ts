// The boot assertion (spec 329): apps/auth refuses to start only on a definite
// answer that migration 0001's or 0002's schema is missing, and starts as it always has
// when the database cannot answer. A stopped real Postgres is the production-
// shaped run (scripts/probes/exchange-outage-probe.ts, output in the review).
import { readFileSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@ansari/auth';

import { DRIZZLE_DIR, drizzleFor, migrate, setAuthEnv } from '../../../packages/auth/tests/helpers/auth-db';
import { createApp, createServiceAuth } from '../src/app';
import { assertSchema, BSUID_CONSTRAINT, COLUMN_MISSING_MESSAGE, SCHEMA_MISSING_MESSAGE, SCHEMA_UNCHECKED_MESSAGE } from '../src/boot';
import { BASE, serveApp } from './helpers/service';

let client: PGlite;
let errors: unknown[][];

beforeEach(async () => {
  setAuthEnv(BASE);
  client = await migrate();
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await client.close().catch(() => {});
});

/** Each logged meta argument is exactly `{name, code}` (or `{name}`): no message, no stack, no query. */
function expectNameCodeOnly() {
  for (const [, meta, ...rest] of errors) {
    expect(rest).toEqual([]);
    expect(Object.keys(meta as object).sort()).toEqual(expect.arrayContaining(['name']));
    for (const key of Object.keys(meta as object)) expect(['name', 'code']).toContain(key);
  }
}

/**
 * The real database, until `down` is set; then every query fails as an
 * unreachable server does (ECONNREFUSED), and recovers when it is cleared.
 */
function switchable(db: Db) {
  const state = { down: false };
  const refused = () => Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' });
  const proxy = new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function' || !['execute', 'select', 'transaction'].includes(String(prop))) return value;
      return (...args: unknown[]) => {
        if (state.down) {
          if (prop === 'select') return { from: () => ({ limit: () => Promise.reject(refused()) }) };
          return Promise.reject(refused());
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { db: proxy, state };
}

describe('assertSchema', () => {
  it('lets apps/auth start on the full journal, logging nothing', async () => {
    expect(await assertSchema(drizzleFor(client))).toBe(true);
    expect(errors).toEqual([]);
  });

  it('refuses when auth.apikey is missing (42P01), logging {name, code} only', async () => {
    await client.exec('drop table auth.apikey');
    expect(await assertSchema(drizzleFor(client))).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.[0]).toBe(SCHEMA_MISSING_MESSAGE);
    expect(errors[0]?.[1]).toMatchObject({ code: '42P01' });
    expectNameCodeOnly();
  });

  it('refuses when unique(provider_id, account_id) is missing, logging {name, code} only', async () => {
    await client.exec(`alter table auth.account drop constraint ${BSUID_CONSTRAINT}`);
    expect(await assertSchema(drizzleFor(client))).toBe(false);
    expect(errors).toEqual([[SCHEMA_MISSING_MESSAGE, { name: 'MissingConstraint', code: BSUID_CONSTRAINT }]]);
  });

  it('refuses on a database migrated only through 0001, naming 0002, and starts once 0002 is applied (#637)', async () => {
    const behind = await migrate('0001_api_key');
    try {
      expect(await assertSchema(drizzleFor(behind))).toBe(false);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.[0]).toBe(COLUMN_MISSING_MESSAGE);
      expect(errors[0]?.[1]).toMatchObject({ code: '42703' });
      expectNameCodeOnly();
      await behind.exec(readFileSync(`${DRIZZLE_DIR}0002_account_metadata.sql`, 'utf8'));
      expect(await assertSchema(drizzleFor(behind))).toBe(true);
      expect(errors).toHaveLength(1);
    } finally {
      await behind.close();
    }
  });

  it('refuses when auth.account is missing and auth.apikey is there, logging {name, code} only', async () => {
    await client.exec('drop table auth.account');
    expect(await assertSchema(drizzleFor(client))).toBe(false);
    expect(errors).toEqual([[SCHEMA_MISSING_MESSAGE, { name: 'MissingConstraint', code: BSUID_CONSTRAINT }]]);
  });

  it('refuses when the column probe itself finds no auth.account (42P01)', async () => {
    const real = drizzleFor(client);
    // The table goes between the constraint check and the probe.
    const db = new Proxy(real, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (prop !== 'execute') return value;
        return async (...args: unknown[]) => {
          const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          await client.exec('drop table auth.account');
          return result;
        };
      },
    });
    expect(await assertSchema(db)).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.[0]).toBe(SCHEMA_MISSING_MESSAGE);
    expect(errors[0]?.[1]).toMatchObject({ code: '42P01' });
    expectNameCodeOnly();
  });

  it('reports the missing constraint first when the column is missing too', async () => {
    await client.exec(`alter table auth.account drop constraint ${BSUID_CONSTRAINT}`);
    await client.exec('alter table auth.account drop column metadata');
    expect(await assertSchema(drizzleFor(client))).toBe(false);
    expect(errors).toEqual([[SCHEMA_MISSING_MESSAGE, { name: 'MissingConstraint', code: BSUID_CONSTRAINT }]]);
  });

  it('starts when the relation answers but the column check fails for another reason', async () => {
    const real = drizzleFor(client);
    let selects = 0;
    const db = new Proxy(real, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (prop !== 'select' || ++selects === 1) return value;
        return () => ({ from: () => ({ limit: () => Promise.reject(Object.assign(new Error('timeout'), { code: '57014' })) }) });
      },
    });
    expect(await assertSchema(db)).toBe(true);
    expect(errors).toEqual([[SCHEMA_UNCHECKED_MESSAGE, { name: 'Error', code: '57014' }]]);
  });

  it.each([
    [
      'the name on another auth table',
      `create table auth.decoy (provider_id text, account_id text, constraint ${BSUID_CONSTRAINT} unique (provider_id, account_id))`,
    ],
    [
      'the name on auth.account over other columns',
      `alter table auth.account add constraint ${BSUID_CONSTRAINT} unique (account_id, user_id)`,
    ],
    [
      'the name on auth.account over the columns in the other order',
      `alter table auth.account add constraint ${BSUID_CONSTRAINT} unique (account_id, provider_id)`,
    ],
  ])('refuses when the real constraint is gone and only %s remains', async (_name, spoof) => {
    await client.exec(`alter table auth.account drop constraint ${BSUID_CONSTRAINT}`);
    await client.exec(spoof);
    expect(await assertSchema(drizzleFor(client))).toBe(false);
    expect(errors).toEqual([[SCHEMA_MISSING_MESSAGE, { name: 'MissingConstraint', code: BSUID_CONSTRAINT }]]);
  });

  it('starts when the database cannot answer, logging {name, code} only', async () => {
    const { db, state } = switchable(drizzleFor(client));
    state.down = true;
    expect(await assertSchema(db)).toBe(true);
    expect(errors).toEqual([[SCHEMA_UNCHECKED_MESSAGE, { name: 'Error', code: 'ECONNREFUSED' }]]);
  });

  it('starts when the relation answers but the catalog lookup fails', async () => {
    const real = drizzleFor(client);
    const db = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === 'execute') return () => Promise.reject(Object.assign(new Error('timeout'), { code: '57014' }));
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    expect(await assertSchema(db)).toBe(true);
    expect(errors).toEqual([[SCHEMA_UNCHECKED_MESSAGE, { name: 'Error', code: '57014' }]]);
  });
});

describe('the database unreachable at boot', () => {
  it('apps/auth starts and listens, /health reports down, then recovers without a restart', async () => {
    const { db, state } = switchable(drizzleFor(client));
    state.down = true;
    expect(await assertSchema(db)).toBe(true);

    const server = await serveApp(createApp({ auth: createServiceAuth(db), db }));
    const url = `${server.url}/health`;
    try {
      expect((await fetch(url)).status).toBe(503);
      // {name, code} only, as boot and the exchange log it: no message (it names the host).
      expect(errors.at(-1)).toEqual(['health: auth database unreachable', { name: 'Error', code: 'ECONNREFUSED' }]);
      state.down = false;
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: 'ok' });
    } finally {
      await server.close();
    }
  });
});
