// The service-keys operator script (spec 329, plan phase 4): service users,
// and keys issued, listed, rotated, changed and revoked in grant-admin.ts's
// posture, against the auth database on pglite. Script functions are driven
// directly; Sentry through a spy transport.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ENVIRONMENTS, limits, serviceUsers } from '@ansari/auth';

import {
  checkKeyLimits,
  EXIT_NOTHING_WRITTEN,
  EXIT_UNRECORDED,
  KEY_EVENT_MESSAGE,
  ENVIRONMENT_RULE,
  API_CLIENT_ID_RULE,
  MCP_CLIENT_ID_RULE,
  parseArgs,
  RefusedError,
  runServiceKeys,
  sentryRecorder,
  serviceKeys,
  type KeyEvent,
  type Recorder,
  USAGE,
} from '../scripts/service-keys';
import { urlHostPort } from '../scripts/url-host';
import { send, startService, type Service } from './helpers/service';

/** The plan's URL: a user, a password and a query string, none of which may be printed. */
const DB_URL = 'postgres://user:secret@db.example:6543/auth?sslmode=require';
/**
 * The same shape with distinctive userinfo: the output says "user" in its own
 * words ("Service user for …"), so this one shows the URL's user is not echoed.
 */
const DB_URL_DISTINCT = 'postgres://opsname-zq:pw-zq-9@db.example:6543/authdb-zq?sslmode=verify-full&application_name=zq';

const INITIAL = limits.WHATSAPP_KEY_INITIAL;
const LIMIT_FLAGS = ['--rate-max', '60', '--rate-window', '60', '--daily', '3000'];
const WA_KEY = /ansari_wa_staging_[A-Za-z]{64}/g;
/** An ansari-mcp key's flags: its initial limits and the client id it must carry (#314). */
const MCP_INITIAL = limits.MCP_KEY_INITIAL;
const MCP_FLAGS = [
  '--rate-max', String(MCP_INITIAL.rateLimitMax),
  '--rate-window', String(MCP_INITIAL.rateLimitTimeWindow / 1000),
  '--daily', String(MCP_INITIAL.refillAmount),
  '--client-id', 'ansari-mcp-production',
];

/** An api key's flags: its initial limits and the client id it must carry (#441). */
const LB_INITIAL = limits.API_KEY_INITIAL;
const LB_FLAGS = [
  '--rate-max', String(LB_INITIAL.rateLimitMax),
  '--rate-window', String(LB_INITIAL.rateLimitTimeWindow / 1000),
  '--daily', String(LB_INITIAL.refillAmount),
  '--client-id', 'leaderboard-islamicmmlu',
];

let service: Service;

beforeAll(async () => {
  service = await startService();
});
afterAll(async () => {
  await service.close();
});

beforeEach(async () => {
  // Service users are one per name: each test starts without any (keys and
  // the `service` rows go with the cascade).
  await service.client.query(`delete from auth.users where registered_via = 'service'`);
});

/** A recorder that keeps events in memory and flushes as told. */
function memoryRecorder(flushed = true): Recorder & { events: KeyEvent[]; flushes: number } {
  return {
    events: [],
    flushes: 0,
    capture(event) {
      this.events.push(event);
    },
    async flush() {
      this.flushes += 1;
      return flushed;
    },
  };
}

type RunOptions = { url?: string | undefined; environment?: string | undefined; recorder?: Recorder; flushTimeoutMs?: number };

/** The ENVIRONMENT these tests run the script under, unless a test says otherwise. */
const SCRIPT_ENVIRONMENT = 'staging';

async function run(argv: string[], opts: RunOptions = {}) {
  const connect = vi.fn(() => ({ db: service.db, auth: service.auth }));
  const print = vi.fn<(line: string) => void>();
  const result = await serviceKeys(argv, {
    databaseUrl: 'url' in opts ? opts.url : DB_URL,
    environment: 'environment' in opts ? opts.environment : SCRIPT_ENVIRONMENT,
    connect,
    recorder: opts.recorder ?? memoryRecorder(),
    print,
    flushTimeoutMs: opts.flushTimeoutMs,
  });
  return { ...result, text: result.lines.join('\n'), connect, print };
}

async function serviceUserId(name = 'whatsapp'): Promise<string> {
  const found = await serviceUsers.findServiceUser(service.db, name as serviceUsers.ServiceName);
  if (found.kind !== 'one') throw new Error(`expected one service user, got ${found.kind}`);
  return found.user.id;
}

async function createService(name = 'whatsapp'): Promise<string> {
  const { exitCode } = await run(['create-service', name, '--confirm', name]);
  expect(exitCode).toBe(0);
  return serviceUserId(name);
}

/** create-key (or rotate) with --confirm; returns the key's id and the raw key from the output. */
async function createKey(kind: 'create-key' | 'rotate' = 'create-key', flags = LIMIT_FLAGS, name = 'whatsapp', environment: string = SCRIPT_ENVIRONMENT) {
  const userId = await serviceUserId(name);
  const result = await run([kind, name, ...flags, '--confirm', userId], { environment });
  expect(result.exitCode, result.text).toBe(0);
  const prefix = serviceUsers.SERVICES[name as serviceUsers.ServiceName].prefix;
  const key = result.lines.find((l) => l.startsWith(prefix) && l.length > prefix.length + 60);
  const id = /Created \w+ key ([0-9a-f-]{36})/.exec(result.text)?.[1];
  if (!key || !id) throw new Error('no key in the output');
  return { ...result, key, id, userId };
}

async function keyRow(id: string) {
  const { rows } = await service.client.query<Record<string, unknown>>('select * from auth.apikey where id = $1', [id]);
  return rows[0];
}

async function rowCounts() {
  const { rows } = await service.client.query<{ users: number; accounts: number; keys: number }>(
    `select (select count(*)::int from auth.users where email like 'service-%') as users,
            (select count(*)::int from auth.account where provider_id = 'service') as accounts,
            (select count(*)::int from auth.apikey) as keys`
  );
  return rows[0];
}

const verify = (key: string, permissions: Record<string, string[]> = { whatsapp: ['mint'] }) =>
  service.auth.api.verifyApiKey({ body: { key, permissions } });

/** Gives a key an older, shorter permission list, as if its registry entry had grown since it was created. */
const setStoredPermissions = (id: string, permissions: Record<string, string[]>) =>
  service.client.query('update auth.apikey set permissions = $2 where id = $1', [id, JSON.stringify(permissions)]);

const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

describe('parseArgs', () => {
  it('parses each subcommand, the window in seconds stored as milliseconds', () => {
    expect(parseArgs(['create-service', 'whatsapp'])).toEqual({ kind: 'create-service', service: 'whatsapp', confirm: null });
    expect(parseArgs(['list', 'ansari-mcp'])).toEqual({ kind: 'list', service: 'ansari-mcp' });
    expect(parseArgs(['create-key', 'whatsapp', ...LIMIT_FLAGS, '--name', 'wa main', '--client-id', 'wa-svc'])).toEqual({
      kind: 'create-key',
      service: 'whatsapp',
      confirm: null,
      limits: INITIAL,
      name: 'wa main',
      clientId: 'wa-svc',
    });
    const id = '3f2a9c1e-0000-4000-8000-00000000000A';
    expect(parseArgs(['revoke', 'whatsapp', '--key', id, '--confirm', 'u'])).toEqual({
      kind: 'revoke',
      service: 'whatsapp',
      keyId: id.toLowerCase(),
      confirm: 'u',
    });
    expect(parseArgs(['update-limits', 'whatsapp', '--key', id, ...LIMIT_FLAGS])).toMatchObject({
      kind: 'update-limits',
      limits: INITIAL,
    });
    expect(parseArgs(['update-permissions', 'whatsapp', '--key', id])).toEqual({
      kind: 'update-permissions',
      service: 'whatsapp',
      keyId: id.toLowerCase(),
      confirm: null,
    });
  });

  it.each([
    [['update-permissions', 'whatsapp'], /needs --key/],
    [['update-permissions', 'whatsapp', '--key', '3f2a9c1e-0000-4000-8000-00000000000a', '--permissions', 'mint'], /not an option/],
    [['create-key', 'whatsapp', ...LIMIT_FLAGS, '--expires-in', '86400'], /no expiry/],
    [['create-key', 'whatsapp', ...LIMIT_FLAGS, '--expiresIn', '86400'], /no expiry/],
    [['rotate', 'whatsapp', ...LIMIT_FLAGS, '--expiration', '1'], /no expiry/],
    [['create-key', 'whatsapp', '--rate-max', '60', '--rate-window', '60', '--remaining', '100'], /without a refill/],
    [['create-key', 'whatsapp', '--rate-max', '60', '--rate-window', '60'], /no defaults; missing --daily/],
    [['create-key', 'whatsapp', '--daily', '10'], /missing --rate-max, --rate-window/],
    [['create-key', 'whatsapp', ...LIMIT_FLAGS, '--permissions', 'x'], /not an option/],
    [['create-key', 'whatsapp', ...LIMIT_FLAGS, '--daily', '5'], /given twice/],
    [['create-key', 'whatsapp', '--rate-max', '1.5', '--rate-window', '60', '--daily', '1'], /whole number/],
    [['create-key', 'whatsapp', '--rate-max', '-1', '--rate-window', '60', '--daily', '1'], /needs a value|whole number/],
    [['create-key', 'telegram', ...LIMIT_FLAGS], /Unknown service/],
    [['revoke', 'whatsapp'], /needs --key/],
    [['revoke', 'whatsapp', '--key', 'not-an-id'], /key id as list prints it/],
    [['list', 'whatsapp', '--confirm', 'x'], /not an option of list/],
    [['create-service', 'whatsapp', '--confirm'], /needs a value/],
    [['delete', 'whatsapp'], /Usage/],
    [[], /Usage/],
  ])('refuses %j', (argv, reason) => {
    expect(() => parseArgs(argv)).toThrow(RefusedError);
    expect(() => parseArgs(argv)).toThrow(reason);
  });
});

describe('checkKeyLimits', () => {
  const bounds = limits.WHATSAPP_KEY_BOUNDS;

  it('accepts the initial values and both ends of every bound', () => {
    expect(checkKeyLimits('whatsapp', INITIAL)).toEqual(INITIAL);
    for (const edge of ['min', 'max'] as const) {
      const values = {
        rateLimitMax: bounds.rateLimitMax[edge],
        rateLimitTimeWindow: bounds.rateLimitTimeWindow[edge],
        refillAmount: bounds.refillAmount[edge],
        refillInterval: limits.KEY_REFILL_INTERVAL,
      };
      expect(checkKeyLimits('whatsapp', values)).toEqual(values);
    }
  });

  it('refuses a budget without a refill, and a key without a rate limit', () => {
    const { refillAmount, refillInterval, ...rest } = INITIAL;
    expect(() => checkKeyLimits('whatsapp', { ...rest, refillAmount })).toThrow(/without a refill/);
    expect(() => checkKeyLimits('whatsapp', { ...rest, refillInterval })).toThrow(/without a refill/);
    expect(() => checkKeyLimits('whatsapp', { ...INITIAL, refillInterval: 3_600_000 })).toThrow(/without a refill/);
    expect(() => checkKeyLimits('whatsapp', { refillAmount, refillInterval })).toThrow(/needs a rate limit/);
  });

  it.each([
    ['rateLimitMax', bounds.rateLimitMax.min - 1, /--rate-max/],
    ['rateLimitMax', bounds.rateLimitMax.max + 1, /--rate-max/],
    ['rateLimitTimeWindow', bounds.rateLimitTimeWindow.min - 1, /--rate-window/],
    ['rateLimitTimeWindow', bounds.rateLimitTimeWindow.max + 1, /--rate-window/],
    ['refillAmount', bounds.refillAmount.min - 1, /--daily/],
    ['refillAmount', bounds.refillAmount.max + 1, /--daily/],
  ])('refuses %s = %d', (field, value, reason) => {
    expect(() => checkKeyLimits('whatsapp', { ...INITIAL, [field]: value })).toThrow(reason);
  });
});

describe('urlHostPort', () => {
  it('is hostname and port only, with postgres default port, and null when the URL does not parse', () => {
    expect(urlHostPort(DB_URL)).toBe('db.example:6543');
    expect(urlHostPort('postgresql://u:p@DB.Example/auth')).toBe('db.example:5432');
    expect(urlHostPort('not a url with secret')).toBeNull();
    expect(urlHostPort(undefined)).toBeNull();
  });
});

describe('every subcommand', () => {
  const KEY_ID = '00000000-0000-4000-8000-000000000001';
  /** Each subcommand as an operator would type it, before --confirm. */
  const SUBCOMMANDS: Record<string, string[]> = {
    'create-service': ['create-service', 'whatsapp'],
    'create-key': ['create-key', 'whatsapp', ...LIMIT_FLAGS],
    list: ['list', 'whatsapp'],
    rotate: ['rotate', 'whatsapp', ...LIMIT_FLAGS],
    'update-limits': ['update-limits', 'whatsapp', '--key', KEY_ID, ...LIMIT_FLAGS],
    'update-permissions': ['update-permissions', 'whatsapp', '--key', KEY_ID],
    revoke: ['revoke', 'whatsapp', '--key', KEY_ID],
  };
  /** The commands that act on one key: --key, confirmed by the key's own id. */
  const ON_ONE_KEY = ['update-limits', 'update-permissions', 'revoke'];

  it.each(Object.keys(SUBCOMMANDS))('%s refuses to run without a database URL, before connecting', async (name) => {
    for (const url of [undefined, '']) {
      const { exitCode, text, connect } = await run([...SUBCOMMANDS[name]!, '--confirm', 'x'], { url });
      expect(exitCode).toBe(1);
      expect(text).toMatch(/DATABASE_URL is not set/);
      expect(connect).not.toHaveBeenCalled();
    }
    const unparsable = await run(SUBCOMMANDS[name]!, { url: 'postgres://user:secret@[bad' });
    expect(unparsable.exitCode).toBe(1);
    expect(unparsable.text).toMatch(/does not parse/);
    expect(unparsable.text).not.toMatch(/secret|\[bad/);
    expect(unparsable.connect).not.toHaveBeenCalled();
  });

  it.each(Object.keys(SUBCOMMANDS))('%s refuses a mismatched --confirm and writes nothing', async (name) => {
    let argv = SUBCOMMANDS[name]!;
    if (name !== 'create-service') await createService();
    if (name === 'rotate' || ON_ONE_KEY.includes(name)) {
      const { id } = await createKey();
      if (name === 'update-permissions') await setStoredPermissions(id, {});
      argv = argv.map((arg) => (arg === KEY_ID ? id : arg));
    }
    const before = await rowCounts();
    const { rows: keysBefore } = await service.client.query('select * from auth.apikey order by id');
    const recorder = memoryRecorder();
    const otherId = '00000000-0000-4000-8000-0000000000ff';
    const result = await run([...argv, '--confirm', otherId], { recorder });
    if (name === 'list') {
      // list writes nothing and takes no --confirm at all.
      expect(result.exitCode).toBe(1);
      expect(result.text).toMatch(/not an option of list/);
    } else {
      expect(result.exitCode).toBe(EXIT_NOTHING_WRITTEN);
      expect(result.text).toMatch(/Nothing was written/);
    }
    expect(await rowCounts()).toEqual(before);
    expect((await service.client.query('select * from auth.apikey order by id')).rows).toEqual(keysBefore);
    expect(recorder.events).toEqual([]);
  });

  it.each(Object.keys(SUBCOMMANDS))(
    '%s prints the database as hostname:port only, never the URL, its user, password or query',
    async (name) => {
      let argv = SUBCOMMANDS[name]!;
      if (name !== 'create-service') {
        const userId = await createService();
        const { id } = await createKey();
        argv = argv.map((a) => (a === KEY_ID ? id : a));
        // The commands on one key confirm with the key's id; the other writes with the user's.
        if (name !== 'list') argv = [...argv, '--confirm', ON_ONE_KEY.includes(name) ? id : userId];
      } else {
        argv = [...argv, '--confirm', 'whatsapp'];
      }
      for (const url of [DB_URL, DB_URL_DISTINCT]) {
        // A write subcommand runs again against the second URL: undo the first write.
        if (url === DB_URL_DISTINCT && name === 'create-service') {
          await service.client.query(`delete from auth.users where registered_via = 'service'`);
        }
        if (name === 'update-permissions') await service.client.query(`update auth.apikey set permissions = '{}'`);
        const { text, exitCode, print, connect } = await run(argv, { url });
        expect(exitCode, text).toBe(0);
        expect(text.split('\n')[0]).toBe('Auth database: db.example:6543');
        // Printed at once, before the script connects (and so before any write),
        // and every line printed is the line returned, in order.
        expect(print.mock.calls[0]).toEqual(['Auth database: db.example:6543']);
        expect(print.mock.invocationCallOrder[0]!).toBeLessThan(connect.mock.invocationCallOrder[0]!);
        expect(print.mock.calls.map(([line]) => line)).toEqual(text.split('\n'));
        expect(text).toContain('db.example:6543');
        for (const leak of ['user:secret', 'secret', 'sslmode', '/auth?', 'opsname-zq', 'pw-zq', 'authdb-zq', 'verify-full', 'application_name', 'postgres://']) {
          expect(text, leak).not.toContain(leak);
        }
      }
    }
  );

  it.each(['create-key', 'rotate', 'update-limits', 'revoke'])('%s logs the key id it acted on', async (name) => {
    const userId = await createService();
    const first = await createKey();
    if (name === 'create-key') {
      expect(first.text).toContain(`Created staging key ${first.id}`);
      return;
    }
    const argv =
      name === 'rotate'
        ? ['rotate', 'whatsapp', ...LIMIT_FLAGS]
        : name === 'update-limits'
          ? ['update-limits', 'whatsapp', '--key', first.id, ...LIMIT_FLAGS]
          : ['revoke', 'whatsapp', '--key', first.id];
    const confirm = name === 'rotate' ? userId : first.id;
    const { text, exitCode } = await run([...argv, '--confirm', confirm]);
    expect(exitCode).toBe(0);
    expect(text).toContain(first.id);
    if (name === 'rotate') expect(text).toMatch(/Created staging key [0-9a-f-]{36}/);
  });
});

describe('confirm binding and labels (security PR gate, pass 1)', () => {
  it.each(['update-limits', 'revoke'])(
    "%s confirms with the KEY's id: the service user's id, or another key's id, writes nothing",
    async (name) => {
      const userId = await createService();
      const target = await createKey();
      const other = await createKey('rotate');
      const argv =
        name === 'update-limits'
          ? ['update-limits', 'whatsapp', '--key', target.id, '--rate-max', '1', '--rate-window', '30', '--daily', '500']
          : ['revoke', 'whatsapp', '--key', target.id];
      const shown = await run(argv);
      expect(shown.text).toContain(`--confirm ${target.id}`);
      const before = await keyRow(target.id);
      for (const confirm of [userId, other.id]) {
        const result = await run([...argv, '--confirm', confirm]);
        expect(result.exitCode, result.text).toBe(EXIT_NOTHING_WRITTEN);
        expect(result.text).toMatch(/not this key's id/);
      }
      expect(await keyRow(target.id)).toEqual(before);
      expect((await run([...argv, '--confirm', target.id])).exitCode).toBe(0);
    }
  );

  it('rotate prints revoke commands confirmed by each old key id', async () => {
    const userId = await createService();
    const old = await createKey();
    const { text } = await run(['rotate', 'whatsapp', ...LIMIT_FLAGS, '--confirm', userId]);
    expect(text).toContain(`revoke whatsapp --key ${old.id} --confirm ${old.id}`);
  });

  const KEY = `ansari_wa_${'Q'.repeat(64)}`;
  it.each([
    ['a full key', KEY],
    ['a key without its prefix', 'Q'.repeat(64)],
    ['a truncated key', KEY.slice(0, 40)],
    ["another service's prefix", 'ansari_mcp_partner'],
    ['a newline', 'wa main\ninjected line'],
    ['a carriage return', 'wa main\rx'],
    ['a tab', 'wa\tmain'],
    ['a quote', "wa o'main"],
    ['65 characters', 'a'.repeat(65)],
    ['a zero-width space', '\u200b'],
  ])('--name and --client-id refuse %s, without echoing it', async (_case, value) => {
    const userId = await createService();
    for (const flag of ['--name', '--client-id']) {
      const before = await rowCounts();
      const recorder = memoryRecorder();
      const result = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS, flag, value, '--confirm', userId], { recorder });
      expect(result.exitCode, result.text).toBe(1);
      expect(result.text).toContain(flag);
      expect(result.text).not.toContain(value);
      expect(await rowCounts()).toEqual(before);
      expect(recorder.events).toEqual([]);
    }
  });

  it.each([['wa main'], ['partner-1.prod_2'], [`${'x'.repeat(31)} ${'y'.repeat(31)}`], ['a'.repeat(31)]])(
    '--name and --client-id accept an inert label (%s)',
    (value) => {
      expect(parseArgs(['create-key', 'whatsapp', ...LIMIT_FLAGS, '--name', value, '--client-id', value])).toMatchObject({
        name: value,
        clientId: value,
      });
    }
  );
});

describe('create-service', () => {
  it('shows what it would create, writes nothing and exits 2', async () => {
    const before = await rowCounts();
    const { exitCode, text } = await run(['create-service', 'whatsapp']);
    expect(exitCode).toBe(EXIT_NOTHING_WRITTEN);
    expect(text).toContain('service-whatsapp@noreply.askansari.ai');
    expect(text).toContain('--confirm whatsapp');
    expect(await rowCounts()).toEqual(before);
  });

  it('creates the user (no credential, role user) and its service row, and records it', async () => {
    const recorder = memoryRecorder();
    const { exitCode, text } = await run(['create-service', 'whatsapp', '--confirm', 'whatsapp'], { recorder });
    expect(exitCode).toBe(0);
    const id = await serviceUserId();
    expect(text).toContain(id);
    const { rows } = await service.client.query<Record<string, unknown>>(
      `select u.email, u.role, u.registered_via, a.provider_id, a.account_id, a.password
       from auth.users u join auth.account a on a.user_id = u.id where u.id = $1`,
      [id]
    );
    expect(rows).toEqual([
      {
        email: 'service-whatsapp@noreply.askansari.ai',
        role: 'user',
        registered_via: 'service',
        provider_id: 'service',
        account_id: 'whatsapp',
        password: null,
      },
    ]);
    expect(recorder.events).toEqual([{ action: 'create-service', service: 'whatsapp', userId: id, keyId: null, name: null }]);
  });

  it('refuses an existing service name', async () => {
    await createService();
    for (const argv of [['create-service', 'whatsapp'], ['create-service', 'whatsapp', '--confirm', 'whatsapp']]) {
      const { exitCode, text } = await run(argv);
      expect(exitCode).toBe(1);
      expect(text).toMatch(/already has a service user/);
    }
    expect((await rowCounts())?.users).toBe(1);
  });

  it('writes the user and the service row in one transaction: a failed row leaves neither', async () => {
    // Another user already holds the (service, whatsapp) row, so the second insert fails.
    const { rows } = await service.client.query<{ id: string }>(
      `insert into auth.users (name, email) values ('squatter', 'squatter-${Date.now()}@example.com') returning id`
    );
    await service.client.query(
      `insert into auth.account (account_id, provider_id, user_id, updated_at) values ('whatsapp', 'service', $1, now())`,
      [rows[0]!.id]
    );
    await expect(serviceUsers.createServiceUser(service.db, 'whatsapp')).rejects.toThrow();
    const { rows: users } = await service.client.query(`select id from auth.users where email = 'service-whatsapp@noreply.askansari.ai'`);
    expect(users).toEqual([]);
    await service.client.query('delete from auth.users where id = $1', [rows[0]!.id]);
  });

  it('findServiceUser reports none, one and many', async () => {
    expect(await serviceUsers.findServiceUser(service.db, 'whatsapp')).toEqual({ kind: 'none' });
    const id = await createService();
    expect(await serviceUsers.findServiceUser(service.db, 'whatsapp')).toMatchObject({ kind: 'one', user: { id } });
    // Only possible without unique(provider_id, account_id): drop it for this check.
    await service.client.query('alter table auth.account drop constraint account_provider_id_account_id_unique');
    try {
      const { rows } = await service.client.query<{ id: string }>(
        `insert into auth.users (name, email, registered_via) values ('x', 'second-service@noreply.askansari.ai', 'service') returning id`
      );
      await service.client.query(
        `insert into auth.account (account_id, provider_id, user_id, updated_at) values ('whatsapp', 'service', $1, now())`,
        [rows[0]!.id]
      );
      expect(await serviceUsers.findServiceUser(service.db, 'whatsapp')).toMatchObject({ kind: 'many' });
      const { exitCode, text } = await run(['list', 'whatsapp']);
      expect(exitCode).toBe(1);
      expect(text).toMatch(/2 users claim service "whatsapp"; refusing|2 users claim service "whatsapp" \(/);
    } finally {
      await service.client.query(`delete from auth.users where registered_via = 'service'`);
      await service.client.query(
        'alter table auth.account add constraint account_provider_id_account_id_unique unique (provider_id, account_id)'
      );
    }
  });

  it('key commands refuse a service with no user', async () => {
    const { exitCode, text } = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS]);
    expect(exitCode).toBe(1);
    expect(text).toMatch(/No service user for "whatsapp"/);
  });
});

describe('create-key', () => {
  it('shows the service user and the limits, writes nothing and exits 2', async () => {
    const userId = await createService();
    const { exitCode, text } = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS, '--name', 'wa main']);
    expect(exitCode).toBe(EXIT_NOTHING_WRITTEN);
    expect(text).toContain(`id          ${userId}`);
    expect(text).toContain('60 per 60 s; budget 3000 per 24 h');
    expect(text).toContain(`--name 'wa main' --confirm ${userId}`);
    expect((await rowCounts())?.keys).toBe(0);
  });

  it('prints the raw key exactly once, and the row holds only its hash', async () => {
    await createService();
    const { key, id, text, userId } = await createKey('create-key', [...LIMIT_FLAGS, '--client-id', 'wa-partner']);
    expect(occurrences(text, key)).toBe(1);
    expect(text.match(WA_KEY)).toHaveLength(1);
    expect(text).toMatch(/SHOWN ONCE/);

    const row = await keyRow(id);
    for (const [column, value] of Object.entries(row!)) {
      if (typeof value === 'string') expect(value, column).not.toContain(key.slice(3));
    }
    // The plugin's hash: SHA-256, base64url (packages/auth's probe 1 pins it to defaultKeyHasher).
    expect(row!.key).toBe(createHash('sha256').update(key).digest('base64url'));
    expect(text).not.toContain(row!.key as string);
    expect(row).toMatchObject({
      reference_id: userId,
      prefix: 'ansari_wa_staging_',
      start: null,
      enabled: true,
      rate_limit_enabled: true,
      rate_limit_max: INITIAL.rateLimitMax,
      rate_limit_time_window: INITIAL.rateLimitTimeWindow,
      remaining: INITIAL.refillAmount,
      refill_amount: INITIAL.refillAmount,
      refill_interval: INITIAL.refillInterval,
      expires_at: null,
    });
    // Spec 359: the entry holds both actions, so a key the script issues today carries both.
    expect(JSON.parse(row!.permissions as string)).toEqual({ whatsapp: ['mint', 'remap'] });
    expect(JSON.parse(row!.metadata as string)).toEqual({ clientId: 'wa-partner' });
    expect((await verify(key)).valid).toBe(true);
    expect((await verify(key, { whatsapp: ['remap'] })).valid).toBe(true);
    // A whatsapp key is refused at another service's permission.
    expect((await verify(key, { mcp: ['complete'] })).valid).toBe(false);
  });

  it('refuses out-of-bounds limits before writing', async () => {
    const userId = await createService();
    const { exitCode, text } = await run([
      'create-key', 'whatsapp', '--rate-max', '100001', '--rate-window', '60', '--daily', '3000', '--confirm', userId,
    ]);
    expect(exitCode).toBe(1);
    expect(text).toMatch(/Out of bounds.*--rate-max/);
    expect((await rowCounts())?.keys).toBe(0);
  });

  it('refuses an expiry option and a bare budget at the command line', async () => {
    const userId = await createService();
    for (const extra of [['--expires-in', '86400'], ['--remaining', '10']]) {
      const { exitCode, text } = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS, ...extra, '--confirm', userId]);
      expect(exitCode).toBe(1);
      expect(text).toMatch(/no expiry|without a refill/);
    }
    expect((await rowCounts())?.keys).toBe(0);
  });
});

describe('ansari-mcp keys: the client id (#314, scenario 14)', () => {
  const NO_CLIENT = MCP_FLAGS.slice(0, -2);
  const KEY = `ansari_mcp_${'Q'.repeat(64)}`;

  it.each([
    ['no --client-id', []],
    ['another client', ['--client-id', 'claude-skill']],
    ['upper case', ['--client-id', 'ANSARI-MCP']],
    ['an underscore after the name', ['--client-id', 'ansari-mcp_x']],
    ['no separator', ['--client-id', 'ansari-mcpx']],
    ['an empty suffix', ['--client-id', 'ansari-mcp-']],
    ['a prefix before the name', ['--client-id', 'x-ansari-mcp']],
    ['65 characters', ['--client-id', `ansari-mcp-${'a'.repeat(54)}`]],
    ['a key', ['--client-id', KEY]],
    ['a key body', ['--client-id', `ansari-mcp-${'q'.repeat(40)}`]],
  ] as [string, string[]][])('create-key and rotate refuse %s, write nothing and record nothing', async (_case, extra) => {
    const userId = await createService('ansari-mcp');
    for (const kind of ['create-key', 'rotate']) {
      const before = await rowCounts();
      const recorder = memoryRecorder();
      const result = await run([kind, 'ansari-mcp', ...NO_CLIENT, ...extra, '--confirm', userId], { recorder });
      expect(result.exitCode, result.text).toBe(1);
      expect(result.text).toContain('--client-id');
      // The value is never echoed (the fixed rule text itself names `ansari-mcp-`).
      if (extra[1] !== undefined) expect(result.text.replace(MCP_CLIENT_ID_RULE, '')).not.toContain(extra[1]);
      expect(await rowCounts()).toEqual(before);
      expect(recorder.events).toEqual([]);
    }
  });

  it('refuses a command built without the parser (runServiceKeys checks again)', async () => {
    const userId = await createService('ansari-mcp');
    for (const clientId of [null, 'claude-skill']) {
      await expect(
        runServiceKeys(
          { db: service.db, auth: service.auth, environment: 'staging' },
          { kind: 'create-key', service: 'ansari-mcp', confirm: userId, limits: MCP_INITIAL, name: null, clientId }
        )
      ).rejects.toBeInstanceOf(RefusedError);
    }
    expect((await rowCounts())?.keys).toBe(0);
  });

  it.each([['ansari-mcp'], ['ansari-mcp-production'], ['ansari-mcp-beta.2_x'], [`ansari-mcp-${'ab1-'.repeat(13)}x`]])(
    'accepts %s, stores it as metadata.clientId, and list shows it',
    async (clientId) => {
      await createService('ansari-mcp');
      const { id, key } = await createKey('create-key', [...NO_CLIENT, '--client-id', clientId], 'ansari-mcp');
      const row = await keyRow(id);
      expect(JSON.parse(row!.metadata as string)).toEqual({ clientId });
      expect(JSON.parse(row!.permissions as string)).toEqual({ mcp: ['complete'] });
      expect((await verify(key, { mcp: ['complete'] })).valid).toBe(true);
      const { exitCode, text } = await run(['list', 'ansari-mcp']);
      expect(exitCode).toBe(0);
      expect(text).toContain(`client_id     ${clientId}`);
    }
  );

  it('rotate needs the client id too, and keeps both keys live', async () => {
    await createService('ansari-mcp');
    const old = await createKey('create-key', MCP_FLAGS, 'ansari-mcp');
    const fresh = await createKey('rotate', MCP_FLAGS, 'ansari-mcp');
    expect(JSON.parse((await keyRow(fresh.id))!.metadata as string)).toEqual({ clientId: 'ansari-mcp-production' });
    expect((await verify(old.key, { mcp: ['complete'] })).valid).toBe(true);
    expect((await verify(fresh.key, { mcp: ['complete'] })).valid).toBe(true);
  });

  it('a whatsapp key still defaults its client id to the service name', async () => {
    await createService();
    const { id } = await createKey();
    expect(JSON.parse((await keyRow(id))!.metadata as string)).toEqual({ clientId: 'whatsapp' });
  });

  it('checkKeyLimits uses MCP_KEY_BOUNDS for ansari-mcp', () => {
    expect(serviceUsers.SERVICES['ansari-mcp'].bounds).toBe(limits.MCP_KEY_BOUNDS);
    expect(checkKeyLimits('ansari-mcp', MCP_INITIAL)).toEqual(MCP_INITIAL);
    expect(() =>
      checkKeyLimits('ansari-mcp', { ...MCP_INITIAL, rateLimitMax: limits.MCP_KEY_BOUNDS.rateLimitMax.max + 1 })
    ).toThrow(/Out of bounds/);
  });
});

describe('api keys (#441): one key per harness, named by its client id', () => {
  const NO_CLIENT = LB_FLAGS.slice(0, -2);
  const LEADERBOARD = { api: ['complete'] };

  it('create-service and create-key make a key with this environment\'s prefix, the api permission and the client id; list prints it', async () => {
    const userId = await createService('api');
    const { rows } = await service.client.query<{ email: string }>('select email from auth.users where id = $1', [userId]);
    expect(rows[0]?.email).toBe('service-api@noreply.askansari.ai');

    const { id, key } = await createKey('create-key', LB_FLAGS, 'api');
    expect(key).toMatch(/^ansari_api_staging_[A-Za-z]{64}$/);
    const row = await keyRow(id);
    expect(row).toMatchObject({
      reference_id: userId,
      prefix: 'ansari_api_staging_',
      enabled: true,
      rate_limit_enabled: true,
      rate_limit_max: 300,
      rate_limit_time_window: 60_000,
      remaining: 50_000,
      refill_amount: 50_000,
      refill_interval: limits.KEY_REFILL_INTERVAL,
      expires_at: null,
    });
    expect(JSON.parse(row!.permissions as string)).toEqual(LEADERBOARD);
    expect(JSON.parse(row!.metadata as string)).toEqual({ clientId: 'leaderboard-islamicmmlu' });

    const { exitCode, text } = await run(['list', 'api']);
    expect(exitCode).toBe(0);
    expect(text).toContain(`key ${id}`);
    expect(text).toContain('prefix        ansari_api_staging_');
    expect(text).toContain('client_id     leaderboard-islamicmmlu');
    expect(text).not.toContain(key);
  });

  it("the key holds its own service's permission and no other's", async () => {
    await createService('api');
    const { key } = await createKey('create-key', LB_FLAGS, 'api');
    expect((await verify(key, { mcp: ['complete'] })).valid).toBe(false);
    expect((await verify(key)).valid).toBe(false);
    expect((await verify(key, LEADERBOARD)).valid).toBe(true);
  });

  it.each([
    ['no --client-id', []],
    ["another service's id", ['--client-id', 'ansari-mcp-production']],
    ['anything else starting with ansari-mcp', ['--client-id', 'ansari-mcpx']],
    ['upper case', ['--client-id', 'Leaderboard-x']],
    ['a reserved source name', ['--client-id', 'web']],
    ['the service name', ['--client-id', 'api']],
    ['the ai-skill system account', ['--client-id', 'ai-skill']],
    ['the malformed-header sentinel', ['--client-id', 'invalid']],
    ['a first-party id', ['--client-id', 'askansari-ios']],
    ['a leading dot', ['--client-id', '.leaderboard']],
    ['a key body', ['--client-id', `leaderboard-${'q'.repeat(40)}`]],
  ] as [string, string[]][])('create-key and rotate refuse %s, write nothing and record nothing', async (_case, extra) => {
    const userId = await createService('api');
    // A live key, so rotate is refused for the client id and not for having nothing to rotate.
    await createKey('create-key', LB_FLAGS, 'api');
    for (const kind of ['create-key', 'rotate']) {
      const before = await rowCounts();
      const recorder = memoryRecorder();
      const result = await run([kind, 'api', ...NO_CLIENT, ...extra, '--confirm', userId], { recorder });
      expect(result.exitCode, result.text).toBe(1);
      expect(result.text).toContain('--client-id');
      // The value is never echoed (the fixed rule text itself names the reserved words).
      if (extra[1] !== undefined) expect(result.text.replace(API_CLIENT_ID_RULE, '')).not.toContain(extra[1]);
      expect(await rowCounts()).toEqual(before);
      expect(recorder.events).toEqual([]);
    }
  });

  it('refuses a command built without the parser (runServiceKeys checks again)', async () => {
    const userId = await createService('api');
    for (const clientId of [null, 'ansari-mcp-production', 'web', 'ai-skill']) {
      await expect(
        runServiceKeys(
          { db: service.db, auth: service.auth, environment: 'staging' },
          { kind: 'create-key', service: 'api', confirm: userId, limits: LB_INITIAL, name: null, clientId }
        )
      ).rejects.toThrow(API_CLIENT_ID_RULE);
    }
    expect((await rowCounts())?.keys).toBe(0);
  });

  it.each([['leaderboard'], ['leaderboard-islamicmmlu'], ['muslimpedia'], ['partner.a_b-2'], [`${'ab1-'.repeat(15)}abcd`]])(
    'accepts %s and stores it as metadata.clientId',
    async (clientId) => {
      await createService('api');
      const { id } = await createKey('create-key', [...NO_CLIENT, '--client-id', clientId], 'api');
      expect(JSON.parse((await keyRow(id))!.metadata as string)).toEqual({ clientId });
    }
  );

  // The plugin deletes a key that reaches zero with no refill amount, so a
  // api key must always have a daily refill (spec 441 §3).
  it('cannot be created without --daily, at the command line or past it', async () => {
    const userId = await createService('api');
    const noDaily = ['--rate-max', '300', '--rate-window', '60', '--client-id', 'leaderboard-islamicmmlu'];
    for (const kind of ['create-key', 'rotate']) {
      const missing = await run([kind, 'api', ...noDaily, '--confirm', userId]);
      expect(missing.exitCode).toBe(1);
      expect(missing.text).toMatch(/no defaults; missing --daily/);
      const bare = await run([kind, 'api', ...noDaily, '--remaining', '50000', '--confirm', userId]);
      expect(bare.exitCode).toBe(1);
      expect(bare.text).toMatch(/without a refill/);
    }
    const { rateLimitMax, rateLimitTimeWindow, refillAmount } = LB_INITIAL;
    for (const partial of [{ rateLimitMax, rateLimitTimeWindow }, { rateLimitMax, rateLimitTimeWindow, refillAmount }]) {
      await expect(
        runServiceKeys(
          { db: service.db, auth: service.auth, environment: 'staging' },
          {
            kind: 'create-key',
            service: 'api',
            confirm: userId,
            limits: partial as limits.KeyLimits,
            name: null,
            clientId: 'leaderboard-islamicmmlu',
          }
        )
      ).rejects.toThrow(/without a refill/);
    }
    expect((await rowCounts())?.keys).toBe(0);
  });

  it.each([['--name'], ['--client-id']])('a pasted api key in %s is refused, without echoing it', async (flag) => {
    const userId = await createService('api');
    const pasted = `ansari_api_production_${'k'.repeat(40)}`; // within the 64-character label bound, so the key-shape check decides
    const flags = flag === '--client-id' ? [...NO_CLIENT, flag, pasted] : [...LB_FLAGS, flag, pasted];
    const result = await run(['create-key', 'api', ...flags, '--confirm', userId]);
    expect(result.exitCode).toBe(1);
    expect(result.text).toMatch(/looks like a key/);
    expect(result.text).not.toContain(pasted);
    expect((await rowCounts())?.keys).toBe(0);
  });

  it('rotate keeps both keys live; update-limits and revoke act on one key', async () => {
    await createService('api');
    const old = await createKey('create-key', LB_FLAGS, 'api');
    const fresh = await createKey('rotate', LB_FLAGS, 'api');
    expect(JSON.parse((await keyRow(fresh.id))!.metadata as string)).toEqual({ clientId: 'leaderboard-islamicmmlu' });
    expect(fresh.text).toContain(`revoke api --key ${old.id} --confirm ${old.id}`);

    const updated = await run([
      'update-limits', 'api', '--key', fresh.id, '--rate-max', '600', '--rate-window', '60', '--daily', '80000', '--confirm', fresh.id,
    ]);
    expect(updated.exitCode, updated.text).toBe(0);
    expect(await keyRow(fresh.id)).toMatchObject({ rate_limit_max: 600, remaining: 80_000, refill_amount: 80_000 });
    expect(await keyRow(old.id)).toMatchObject({ rate_limit_max: 300, remaining: 50_000 });

    const revoked = await run(['revoke', 'api', '--key', old.id, '--confirm', old.id]);
    expect(revoked.exitCode, revoked.text).toBe(0);
    expect(await keyRow(old.id)).toMatchObject({ enabled: false });
    expect((await verify(old.key, LEADERBOARD)).valid).toBe(false);
    expect((await verify(fresh.key, LEADERBOARD)).valid).toBe(true);
  });

  describe('one live key per client id (Amendment A2a)', () => {
    const flagsFor = (clientId: string) => [...NO_CLIENT, '--client-id', clientId];

    it('create-key refuses a second key for a client id that has a live one: names the key id, writes and records nothing, prints no key', async () => {
      const userId = await createService('api');
      const first = await createKey('create-key', LB_FLAGS, 'api');
      const before = await rowCounts();
      // With the confirm (the write path) and without it (the show step): refused either way.
      for (const confirm of [['--confirm', userId], []]) {
        const recorder = memoryRecorder();
        const result = await run(['create-key', 'api', ...LB_FLAGS, ...confirm], { recorder });
        expect(result.exitCode, result.text).toBe(1);
        expect(result.text).toContain(`already has a live key for this client id: ${first.id}.`);
        expect(result.text).toContain('Nothing was written.');
        expect(result.text).toContain('rotate');
        expect(result.text).not.toContain(first.key);
        expect(result.text).not.toMatch(/ansari_api_[a-z]+_[A-Za-z]{64}/);
        expect(recorder.events).toEqual([]);
      }
      expect(await rowCounts()).toEqual(before);
    });

    it('another client id is issued beside it, and each client then holds one live key', async () => {
      await createService('api');
      const first = await createKey('create-key', LB_FLAGS, 'api');
      const other = await createKey('create-key', flagsFor('muslimpedia'), 'api');
      expect(JSON.parse((await keyRow(other.id))!.metadata as string)).toEqual({ clientId: 'muslimpedia' });
      expect((await verify(first.key, LEADERBOARD)).valid).toBe(true);
      expect((await verify(other.key, LEADERBOARD)).valid).toBe(true);
      // A near-miss of the first client's id is another client, not a second key of the first.
      await createKey('create-key', flagsFor('leaderboard-islamicmmlu2'), 'api');
      expect((await rowCounts())?.keys).toBe(3);
    });

    it('rotate issues beside the live key of that client id only, and prints the revoke command for that key alone', async () => {
      await createService('api');
      const mine = await createKey('create-key', LB_FLAGS, 'api');
      const theirs = await createKey('create-key', flagsFor('muslimpedia'), 'api');
      const fresh = await createKey('rotate', LB_FLAGS, 'api');
      expect(fresh.text).toContain(`Old live key(s): ${mine.id}`);
      expect(fresh.text).toContain(`revoke api --key ${mine.id} --confirm ${mine.id}`);
      expect(fresh.text).not.toContain(theirs.id);
      expect(fresh.text).toContain('each with its own limits');
    });

    it('rotate refuses a client id with no live key, even when another client has one', async () => {
      const userId = await createService('api');
      await createKey('create-key', flagsFor('muslimpedia'), 'api');
      const before = await rowCounts();
      const result = await run(['rotate', 'api', ...LB_FLAGS, '--confirm', userId]);
      expect(result.exitCode, result.text).toBe(1);
      expect(result.text).toContain('has no live key for this client id to rotate; use create-key.');
      expect(await rowCounts()).toEqual(before);
    });

    it('a revoked key does not count: create-key issues again once the old key is revoked, and rotate then has nothing to rotate until it does', async () => {
      const userId = await createService('api');
      const old = await createKey('create-key', LB_FLAGS, 'api');
      const revoked = await run(['revoke', 'api', '--key', old.id, '--confirm', old.id]);
      expect(revoked.exitCode, revoked.text).toBe(0);
      const refusedRotate = await run(['rotate', 'api', ...LB_FLAGS, '--confirm', userId]);
      expect(refusedRotate.exitCode, refusedRotate.text).toBe(1);
      const fresh = await createKey('create-key', LB_FLAGS, 'api');
      expect(await keyRow(old.id)).toMatchObject({ enabled: false });
      expect(await keyRow(fresh.id)).toMatchObject({ enabled: true });
      expect((await verify(old.key, LEADERBOARD)).valid).toBe(false);
      expect((await verify(fresh.key, LEADERBOARD)).valid).toBe(true);
    });

  });

  // The per-IP cap on apps/api is per minute; a key's window is 1 second to 24 hours. The two
  // are compared as rates, never as --rate-max alone (architect main, review of 02ee70ee).
  describe('a key\'s rate is stated per minute, beside apps/api\'s per-IP cap', () => {
    it.each([
      [{ rateLimitMax: 300, rateLimitTimeWindow: 60_000 }, 300],
      [{ rateLimitMax: 500, rateLimitTimeWindow: 5_000 }, 6000],
      [{ rateLimitMax: 10, rateLimitTimeWindow: 1_000 }, 600],
      [{ rateLimitMax: 7, rateLimitTimeWindow: 7_000 }, 63],
      [{ rateLimitMax: 500, rateLimitTimeWindow: 3_600_000 }, 500],
      [{ rateLimitMax: 100_000, rateLimitTimeWindow: 86_400_000 }, 100_000],
      [{ rateLimitMax: 599, rateLimitTimeWindow: 61_000 }, 599],
    ])('maxPerMinute(%j) is %i', (limitsOf, expected) => {
      expect(limits.maxPerMinute(limitsOf)).toBe(expected);
    });

    it('the initial key (300 per 60 s) is stated as 300 a minute with no warning, at the show step and at the write', async () => {
      const userId = await createService('api');
      const shown = await run(['create-key', 'api', ...LB_FLAGS]);
      const created = await run(['create-key', 'api', ...LB_FLAGS, '--confirm', userId]);
      for (const result of [shown, created]) {
        expect(result.text).toContain("That is up to 300 requests in one minute. apps/api's per-IP cap (API_IP_RATE_LIMIT_PER_MINUTE, default 600) is per minute and must stay above it.");
        expect(result.text).not.toContain('!!');
      }
    });

    it('500 per 5 s reads below 600 as --rate-max, and is 6,000 a minute: create-key and update-limits both warn', async () => {
      const userId = await createService('api');
      const flags = ['--rate-max', '500', '--rate-window', '5', '--daily', '50000', '--client-id', 'fast-client'];
      const shown = await run(['create-key', 'api', ...flags]);
      expect(shown.text).toContain('That is up to 6000 requests in one minute.');
      expect(shown.text).toContain('!! 6000 a minute is not below the default cap of 600: raise API_IP_RATE_LIMIT_PER_MINUTE on apps/api FIRST');
      // The warning does not refuse: the operator may already have raised the variable.
      const made = await createKey('create-key', flags, 'api');
      expect(made.text).toContain('!! 6000 a minute');
      for (const confirm of [[], ['--confirm', made.id]]) {
        const updated = await run(['update-limits', 'api', '--key', made.id, '--rate-max', '10', '--rate-window', '1', '--daily', '50000', ...confirm]);
        expect(updated.text).toContain('That is up to 600 requests in one minute.');
        expect(updated.text).toContain('!! 600 a minute is not below the default cap of 600');
      }
      const lowered = await run(['update-limits', 'api', '--key', made.id, '--rate-max', '500', '--rate-window', '3600', '--daily', '50000', '--confirm', made.id]);
      expect(lowered.text).toContain('That is up to 500 requests in one minute.');
      expect(lowered.text).not.toContain('!!');
      void userId;
    });

    it('the other services\' keys carry no such line', async () => {
      await createService('ansari-mcp');
      const mcp = await createKey('create-key', MCP_FLAGS, 'ansari-mcp');
      await createService();
      const wa = await createKey();
      for (const result of [mcp, wa]) expect(result.text).not.toContain('in one minute');
    });
  });

  describe('one live key per client id: the other services', () => {
    it('the other services keep issuing several live keys with one client id', async () => {
      await createService('ansari-mcp');
      await createKey('create-key', MCP_FLAGS, 'ansari-mcp');
      await createKey('create-key', MCP_FLAGS, 'ansari-mcp');
      await createService();
      await createKey();
      await createKey();
      expect((await rowCounts())?.keys).toBe(4);
    });
  });

  it('checkKeyLimits uses API_KEY_BOUNDS for api', () => {
    expect(serviceUsers.SERVICES.api.bounds).toBe(limits.API_KEY_BOUNDS);
    expect(checkKeyLimits('api', LB_INITIAL)).toEqual(LB_INITIAL);
    expect(() =>
      checkKeyLimits('api', { ...LB_INITIAL, rateLimitMax: limits.API_KEY_BOUNDS.rateLimitMax.max + 1 })
    ).toThrow(/Out of bounds/);
  });
});

describe('the registry (#441): one client-id rule and one verify entry per service', () => {
  it('whatsapp has no client-id rule; ansari-mcp and api each have their own, with fixed refusal words', () => {
    const { whatsapp, 'ansari-mcp': mcp, api } = serviceUsers.SERVICES;
    expect(whatsapp.clientId).toBeNull();
    expect(mcp.clientId.refusal).toBe(MCP_CLIENT_ID_RULE);
    expect(api.clientId.refusal).toBe(API_CLIENT_ID_RULE);
    expect(MCP_CLIENT_ID_RULE).toBe(
      'ansari-mcp keys need --client-id: ansari-mcp, or ansari-mcp- and a suffix of lowercase letters, digits, dots, underscores and hyphens (64 characters at most). Nothing was written.'
    );
    expect(API_CLIENT_ID_RULE).toMatch(/^api keys need --client-id, the name of the client the key is for/);
    // Neither rule accepts the other service's id, so a key's id names one service.
    expect(mcp.clientId.accepts('ansari-mcp-production')).toBe(true);
    expect(mcp.clientId.accepts('leaderboard-islamicmmlu')).toBe(false);
    expect(api.clientId.accepts('leaderboard-islamicmmlu')).toBe(true);
    expect(api.clientId.accepts('ansari-mcp-production')).toBe(false);
    // One live key per client id is the `api` service's rule alone (Amendment A2a).
    expect([whatsapp.oneActiveKeyPerClientId, mcp.oneActiveKeyPerClientId, api.oneActiveKeyPerClientId]).toEqual([false, false, true]);
  });

  it('the verify route serves ansari-mcp and api, never whatsapp; limits are disclosed for api only', () => {
    const verifiable = Object.entries(serviceUsers.SERVICES).filter(([, entry]) => entry.verify !== null);
    expect(verifiable.map(([name]) => name)).toEqual(['ansari-mcp', 'api']);
    expect(serviceUsers.SERVICES.whatsapp.verify).toBeNull();
    expect(verifiable.filter(([, entry]) => entry.verify?.discloseLimits).map(([name]) => name)).toEqual(['api']);
    expect(serviceUsers.SERVICES['ansari-mcp'].verify.alerts).toEqual({
      keyWindow: limits.MCP_VERIFY_KEY_ALERT,
      daily: limits.MCP_VERIFY_DAILY_ALERT,
      unauthorized: limits.MCP_VERIFY_UNAUTHORIZED_ALERT,
    });
    expect(serviceUsers.SERVICES.api.verify.alerts).toEqual({
      keyWindow: limits.API_VERIFY_KEY_ALERT,
      daily: limits.API_VERIFY_DAILY_ALERT,
      unauthorized: limits.API_VERIFY_UNAUTHORIZED_ALERT,
    });
  });

  it('every closed permission set is distinct, so a request for one set names one service', () => {
    const sets = Object.values(serviceUsers.SERVICES).map((entry) => JSON.stringify(entry.permissions));
    expect(new Set(sets).size).toBe(sets.length);
    expect(serviceUsers.SERVICES.api.permissions).toEqual({ api: ['complete'] });
  });

  it('the usage text names the services that need --client-id', () => {
    expect(USAGE).toContain('Services: whatsapp, ansari-mcp, api');
    expect(USAGE).toContain('--client-id is required for ansari-mcp and api');
  });
});

describe('list', () => {
  it('prints id, name, prefix, permissions, enabled, limits and dates per key; never a key or a hash', async () => {
    await createService();
    const a = await createKey('create-key', [...LIMIT_FLAGS, '--name', 'wa-a']);
    const b = await createKey('rotate', [...LIMIT_FLAGS, '--name', 'wa-b']);
    await verify(a.key);
    const { exitCode, text } = await run(['list', 'whatsapp']);
    expect(exitCode).toBe(0);
    expect(text).toContain('2 key(s):');
    for (const { id, key } of [a, b]) {
      expect(text).toContain(`key ${id}`);
      expect(text).not.toContain(key);
      expect(text).not.toContain(key.slice(3, 20));
      expect(text).not.toContain((await keyRow(id))!.key as string);
    }
    for (const field of ['name          wa-a', 'name          wa-b', 'prefix        ansari_wa_', 'permissions   {"whatsapp":["mint","remap"]}', 'client_id     whatsapp', 'enabled       true', 'limits        60 per 60 s; budget 3000 per 24 h', 'created       20', 'last request  20', 'last request  never']) {
      expect(text).toContain(field);
    }
    expect(text.match(WA_KEY)).toBeNull();
  });
});

describe('rotate', () => {
  it('creates a second live key, both verify; prints the new key once and the old key id', async () => {
    await createService();
    const old = await createKey();
    const fresh = await createKey('rotate');
    expect(fresh.id).not.toBe(old.id);
    expect(occurrences(fresh.text, fresh.key)).toBe(1);
    expect(fresh.text.match(WA_KEY)).toHaveLength(1);
    expect(fresh.text).toContain(`Old live key(s): ${old.id}`);
    expect(fresh.text).toContain(`revoke whatsapp --key ${old.id}`);
    expect((await verify(old.key)).valid).toBe(true);
    expect((await verify(fresh.key)).valid).toBe(true);
  });

  it('refuses when there is no live key to rotate', async () => {
    const userId = await createService();
    const { exitCode, text } = await run(['rotate', 'whatsapp', ...LIMIT_FLAGS, '--confirm', userId]);
    expect(exitCode).toBe(1);
    expect(text).toMatch(/no live key to rotate/);
  });
});

describe('revoke', () => {
  it('shows the key and writes nothing without --confirm', async () => {
    await createService();
    const { id } = await createKey();
    const { exitCode, text } = await run(['revoke', 'whatsapp', '--key', id]);
    expect(exitCode).toBe(EXIT_NOTHING_WRITTEN);
    expect(text).toContain(`key ${id}`);
    expect((await keyRow(id))!.enabled).toBe(true);
  });

  it('sets enabled = false and keeps the row; the key no longer verifies; prints the id, no key', async () => {
    await createService();
    const { id, key } = await createKey();
    const { exitCode, text } = await run(['revoke', 'whatsapp', '--key', id, '--confirm', id]);
    expect(exitCode).toBe(0);
    expect(text).toContain(`Revoked key ${id}`);
    expect(text).toContain('enabled = false');
    expect(text).not.toContain(key);
    const row = await keyRow(id);
    expect(row).toBeDefined();
    expect(row!.enabled).toBe(false);
    const result = await verify(key);
    expect(result.valid).toBe(false);
    expect(await keyRow(id)).toBeDefined();
  });

  it("refuses a key that is not the service's", async () => {
    await createService();
    await createService('ansari-mcp');
    const mcp = await createKey('create-key', MCP_FLAGS, 'ansari-mcp');
    const { exitCode, text } = await run(['revoke', 'whatsapp', '--key', mcp.id, '--confirm', mcp.id]);
    expect(exitCode).toBe(1);
    expect(text).toMatch(/not a key of this service/);
    expect((await keyRow(mcp.id))!.enabled).toBe(true);
  });
});

describe('update-limits', () => {
  it('writes the new values, enforced at the next verify', async () => {
    await createService();
    const { id, key } = await createKey();
    const { exitCode, text } = await run([
      'update-limits', 'whatsapp', '--key', id, '--rate-max', '1', '--rate-window', '30', '--daily', '500', '--confirm', id,
    ]);
    expect(exitCode, text).toBe(0);
    expect(text).toContain(`Updated key ${id}`);
    expect(await keyRow(id)).toMatchObject({
      rate_limit_max: 1,
      rate_limit_time_window: 30_000,
      refill_amount: 500,
      remaining: 500,
      refill_interval: limits.KEY_REFILL_INTERVAL,
      enabled: true,
    });
    expect((await verify(key)).valid).toBe(true);
    const second = await verify(key);
    expect(second.valid).toBe(false);
    expect(second.error?.code).toBe('RATE_LIMITED');
  });

  it('refuses out-of-bounds values and writes nothing', async () => {
    await createService();
    const { id } = await createKey();
    const before = await keyRow(id);
    for (const flags of [
      ['--rate-max', '0', '--rate-window', '60', '--daily', '10'],
      ['--rate-max', '10', '--rate-window', '86401', '--daily', '10'],
      ['--rate-max', '10', '--rate-window', '60', '--daily', '10000001'],
    ]) {
      const { exitCode, text } = await run(['update-limits', 'whatsapp', '--key', id, ...flags, '--confirm', id]);
      expect(exitCode).toBe(1);
      expect(text).toMatch(/Out of bounds/);
    }
    expect(await keyRow(id)).toEqual(before);
  });
});

describe('update-permissions (#635)', () => {
  const allKeys = async () => (await service.client.query('select * from auth.apikey order by id')).rows;
  const exchange = (key: string) =>
    send(service.publicUrl, '/api/whatsapp/session', { bearer: key, body: { bsuid: 'US.63500000000000000001' } });

  /** Runs the command expecting no write: every key row as it was, and no event. */
  async function runUnwritten(argv: string[]) {
    const before = await allKeys();
    const recorder = memoryRecorder();
    const result = await run(['update-permissions', ...argv], { recorder });
    expect(await allKeys()).toEqual(before);
    expect(recorder.events).toEqual([]);
    return result;
  }

  it("gives an older key the registry's list in place: the route then serves the same secret, and nothing else on the row changes", async () => {
    const userId = await createService();
    // Issued under the test service's own ENVIRONMENT, so its route takes the key's prefix.
    const flags = [...LIMIT_FLAGS, '--name', 'wa-old', '--client-id', 'wa-partner'];
    const { id, key } = await createKey('create-key', flags, 'whatsapp', process.env.ENVIRONMENT);
    expect((await verify(key)).valid).toBe(true); // spends budget, so a reset would show
    await setStoredPermissions(id, {});
    expect((await exchange(key)).status).toBe(401);
    const before = (await keyRow(id))!;
    expect(before.remaining).toBe(INITIAL.refillAmount - 1);

    const recorder = memoryRecorder();
    const { exitCode, text } = await run(['update-permissions', 'whatsapp', '--key', id, '--confirm', id], { recorder });
    expect(exitCode, text).toBe(0);
    expect(text).toContain(`Updated key ${id} (wa-old)`);
    expect(text).not.toContain(key);
    expect(text).not.toContain(before.key as string);

    const after = (await keyRow(id))!;
    expect(JSON.parse(after.permissions as string)).toEqual(serviceUsers.SERVICES.whatsapp.permissions);
    const unchanged = { permissions: null, updated_at: null };
    expect({ ...after, ...unchanged }).toEqual({ ...before, ...unchanged });
    expect((await exchange(key)).status).toBe(200);
    expect(recorder.events).toEqual([{ action: 'update-permissions', service: 'whatsapp', userId, keyId: id, name: 'wa-old', permissionsBefore: '{}', permissionsAfter: '{"whatsapp":["mint"]}' }]);
  });

  it('a key issued before its entry gained an action holds it after the command, and only that key changes', async () => {
    await createService();
    const { id, key } = await createKey();
    const other = await createKey();
    const otherBefore = await keyRow(other.id);
    const entry = serviceUsers.SERVICES.whatsapp as { permissions: Record<string, readonly string[]> };
    const original = entry.permissions;
    entry.permissions = { whatsapp: ['mint', 'later-action'] };
    try {
      expect((await verify(key, { whatsapp: ['later-action'] })).valid).toBe(false);
      const { exitCode, text } = await run(['update-permissions', 'whatsapp', '--key', id, '--confirm', id]);
      expect(exitCode, text).toBe(0);
    } finally {
      entry.permissions = original;
    }
    expect((await verify(key, { whatsapp: ['later-action'] })).valid).toBe(true);
    expect((await verify(key, { whatsapp: ['mint'] })).valid).toBe(true);
    expect(await keyRow(other.id)).toEqual(otherBefore);
  });

  it('without --confirm shows the key, its permissions, the new ones and the command, and writes nothing', async () => {
    await createService();
    const { id, key } = await createKey();
    await setStoredPermissions(id, { whatsapp: ['older'] });
    const { exitCode, text } = await runUnwritten(['whatsapp', '--key', id]);
    expect(exitCode).toBe(EXIT_NOTHING_WRITTEN);
    expect(text).toContain(`key ${id}`);
    expect(text).toContain('permissions   {"whatsapp":["older"]}');
    expect(text).toContain(`This would set the key's permissions to ${JSON.stringify(serviceUsers.SERVICES.whatsapp.permissions)}`);
    expect(text).toContain(`update-permissions whatsapp --key ${id} --confirm ${id}`);
    expect(text).not.toContain(key);
    expect(text).not.toContain((await keyRow(id))!.key as string);
  });

  it("a --confirm that is not this key's id writes nothing: the user's id, or another key's", async () => {
    const userId = await createService();
    const { id } = await createKey();
    const other = await createKey();
    await setStoredPermissions(id, {});
    for (const confirm of [userId, other.id]) {
      const { exitCode, text } = await runUnwritten(['whatsapp', '--key', id, '--confirm', confirm]);
      expect(exitCode).toBe(EXIT_NOTHING_WRITTEN);
      expect(text).toMatch(/not this key's id.*Nothing was written/);
    }
  });

  it("refuses another service's key, a revoked key and an unknown id, with and without --confirm", async () => {
    await createService();
    await createService('ansari-mcp');
    const mcp = await createKey('create-key', MCP_FLAGS, 'ansari-mcp');
    const revoked = await createKey();
    expect((await run(['revoke', 'whatsapp', '--key', revoked.id, '--confirm', revoked.id])).exitCode).toBe(0);
    for (const id of [mcp.id, revoked.id]) await setStoredPermissions(id, {});
    for (const [id, reason] of [
      [mcp.id, /not a key of this service/],
      [revoked.id, /is revoked/],
      ['00000000-0000-4000-8000-000000000001', /not a key of this service/],
    ] as const) {
      for (const confirm of [[], ['--confirm', id]]) {
        const { exitCode, text } = await runUnwritten(['whatsapp', '--key', id, ...confirm]);
        expect(exitCode).toBe(1);
        expect(text).toMatch(reason);
      }
    }
  });

  it('an up-to-date key is a no-op, whatever the order its permissions are stored in', async () => {
    await createService();
    const { id } = await createKey();
    const entry = serviceUsers.SERVICES.whatsapp as { permissions: Record<string, readonly string[]> };
    const original = entry.permissions;
    const expectNoOp = async () => {
      for (const confirm of [[], ['--confirm', id]]) {
        const { exitCode, text } = await runUnwritten(['whatsapp', '--key', id, ...confirm]);
        expect(exitCode).toBe(EXIT_NOTHING_WRITTEN);
        expect(text).toMatch(/already has the permissions.*Nothing was written/);
      }
    };
    await expectNoOp();
    entry.permissions = { a: ['x', 'y'], b: ['z'] };
    try {
      await setStoredPermissions(id, { b: ['z'], a: ['y', 'x'] });
      await expectNoOp();
    } finally {
      entry.permissions = original;
    }
  });

  it.each([[null], ['not json'], ['["mint"]'], ['{"whatsapp":"mint"}']])(
    'stored permissions that are no permission set (%s) are replaced, not taken for up to date',
    async (stored) => {
      await createService();
      const { id } = await createKey();
      await service.client.query('update auth.apikey set permissions = $2 where id = $1', [id, stored]);
      expect((await run(['update-permissions', 'whatsapp', '--key', id, '--confirm', id])).exitCode).toBe(0);
      expect(JSON.parse((await keyRow(id))!.permissions as string)).toEqual(serviceUsers.SERVICES.whatsapp.permissions);
    }
  );

  it('a write the plugin answers with permissions as JSON text is still reported and recorded', async () => {
    const userId = await createService();
    const { id } = await createKey();
    await setStoredPermissions(id, {});
    // The real update, its answer in the plugin's other form.
    const updateApiKey = async (input: Parameters<typeof service.auth.api.updateApiKey>[0]) => {
      const updated = await service.auth.api.updateApiKey(input);
      return { ...updated, permissions: JSON.stringify(updated.permissions) };
    };
    const auth = { ...service.auth, api: { ...service.auth.api, updateApiKey } } as unknown as typeof service.auth;
    const result = await runServiceKeys(
      { db: service.db, auth, environment: SCRIPT_ENVIRONMENT },
      { kind: 'update-permissions', service: 'whatsapp', keyId: id, confirm: id }
    );
    expect(result.exitCode).toBe(0);
    expect(result.events).toMatchObject([{ action: 'update-permissions', userId, keyId: id }]);
    expect(JSON.parse((await keyRow(id))!.permissions as string)).toEqual(serviceUsers.SERVICES.whatsapp.permissions);
  });
});

describe('an update whose answer does not show the change (#635)', () => {
  const COMMANDS: Record<string, string[]> = {
    'update-limits': ['--rate-max', '61', '--rate-window', '60', '--daily', '3000'],
    'update-permissions': [],
    revoke: [],
  };

  it.each(Object.keys(COMMANDS))('%s: an update that changed no row is refused, never reported or recorded as done', async (name) => {
    const userId = await createService();
    const { id, key } = await createKey();
    await setStoredPermissions(id, {});
    const before = await keyRow(id);
    await service.client.exec(`
      create function auth.skip_key_update() returns trigger language plpgsql as $$ begin return null; end $$;
      create trigger skip_key_update before update on auth.apikey for each row execute function auth.skip_key_update();
    `);
    const recorder = memoryRecorder();
    try {
      const { exitCode, text } = await run([name, 'whatsapp', '--key', id, ...COMMANDS[name]!, '--confirm', id], { recorder });
      expect(exitCode).toBe(1);
      expect(text).toContain('No Sentry record was sent.');
      expect(text).toContain('Check the key with: list whatsapp');
      expect(text).toContain("If the key did change, record it by hand in the runbook's key log:");
      expect(text).toContain(`action ${name}, service whatsapp, user ${userId}, key ${id}`);
      expect(text).not.toMatch(/Updated key|Revoked key/);
      expect(text).not.toContain(key);
    } finally {
      await service.client.exec('drop trigger skip_key_update on auth.apikey; drop function auth.skip_key_update();');
    }
    expect(await keyRow(id)).toEqual(before);
    expect(recorder.events).toEqual([]);
  });
});

describe('SECRET_SCANNING_PATTERNS', () => {
  it('every service prefix is ansari_<service>_, unique, and not the start of another', () => {
    const prefixes = Object.values(serviceUsers.SERVICES).map((s) => s.prefix as string);
    for (const prefix of prefixes) expect(prefix).toMatch(/^ansari_[a-z]+_$/);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const a of prefixes) for (const b of prefixes) if (a !== b) expect(b.startsWith(a), `${a} starts ${b}`).toBe(false);
  });

  it('has one pattern per service, on its prefix', () => {
    expect(Object.keys(serviceUsers.SECRET_SCANNING_PATTERNS).sort()).toEqual(Object.keys(serviceUsers.SERVICES).sort());
    for (const [name, pattern] of Object.entries(serviceUsers.SECRET_SCANNING_PATTERNS)) {
      expect(pattern.source.startsWith(serviceUsers.SERVICES[name as serviceUsers.ServiceName].prefix)).toBe(true);
    }
  });

  it("matches a key freshly created for its service, and not a 63-letter tail, the other service's key or a session token", async () => {
    await createService('whatsapp');
    await createService('ansari-mcp');
    const wa = (await createKey('create-key', LIMIT_FLAGS, 'whatsapp')).key;
    const mcp = (await createKey('create-key', MCP_FLAGS, 'ansari-mcp')).key;
    const { whatsapp, 'ansari-mcp': amcp } = serviceUsers.SECRET_SCANNING_PATTERNS;
    const { rows } = await service.client.query<{ token: string }>('select token from auth.session limit 1');
    const sessionToken = rows[0]?.token ?? (await import('better-auth/crypto')).generateRandomString(32);
    expect(sessionToken).toHaveLength(32);

    const cases: [RegExp, string, boolean][] = [
      [whatsapp, wa, true],
      [amcp, mcp, true],
      [whatsapp, wa.slice(0, -1), false],
      [amcp, mcp.slice(0, -1), false],
      [whatsapp, mcp, false],
      [amcp, wa, false],
      [whatsapp, sessionToken, false],
      [amcp, sessionToken, false],
      [whatsapp, `ansari_wa_${sessionToken}`, false],
    ];
    const hits = cases.map(([pattern, candidate, expected]) => {
      expect(pattern.test(candidate), `${pattern.source} vs ${candidate.slice(0, 8)}…`).toBe(expected);
      return pattern.test(candidate);
    });
    expect(hits.filter(Boolean)).toHaveLength(2);
  });

  it('the api pattern matches a real key of every environment, and no unlabelled or foreign key (#441)', async () => {
    const userId = await createService('api');
    const { whatsapp, 'ansari-mcp': amcp, api: leaderboard } = serviceUsers.SECRET_SCANNING_PATTERNS;
    const keys: string[] = [];
    for (const environment of ENVIRONMENTS) {
      // One client id per environment: the three share this test's database, and a client holds one live key.
      const result = await run(['create-key', 'api', ...LB_FLAGS.slice(0, -1), `leaderboard-${environment}`, '--confirm', userId], { environment });
      expect(result.exitCode, result.text).toBe(0);
      const key = result.lines.find((l) => l.startsWith(`ansari_api_${environment}_`));
      if (!key) throw new Error(`no ${environment} key in the output`);
      keys.push(key);
    }
    expect(keys).toHaveLength(ENVIRONMENTS.length);
    for (const key of keys) {
      expect(leaderboard.test(key)).toBe(true);
      expect(leaderboard.test(key.slice(0, -1))).toBe(false);
      expect(whatsapp.test(key)).toBe(false);
      expect(amcp.test(key)).toBe(false);
    }
    // No unlabelled api key can exist: the window is closed from the start.
    expect(leaderboard.test(`ansari_api_${'Q'.repeat(64)}`)).toBe(false);
    expect(leaderboard.test(`ansari_api_qa_${'Q'.repeat(64)}`)).toBe(false);
    expect(leaderboard.source).toBe('ansari_api_(?:development|staging|production)_[A-Za-z]{64}');
    expect(serviceUsers.LEGACY_SCANNING_PATTERNS.api).toEqual([]);

    // The runbook prints exactly this pattern (a `|` in a table cell is written `\|`), in both of its tables.
    const runbook = readFileSync(fileURLToPath(new URL('../../../docs/cutover/service-keys-runbook.md', import.meta.url)), 'utf8');
    expect(occurrences(runbook, `| \`api\` | \`${leaderboard.source.replace(/\|/g, '\\|')}\` |`)).toBe(2);
  });

  const NAMES = Object.keys(serviceUsers.SERVICES) as serviceUsers.ServiceName[];
  const BODY = 'Q'.repeat(64);

  // Both states of the legacy window are live code (second review, finding 2):
  // the builders take the state, and every assertion below runs for both, so
  // closing the window (LEGACY_UNLABELLED_KEYS = false) breaks nothing here.
  describe.each([true, false])('the legacy window open: %s', (legacy) => {
    it('the main pattern catches every labelled prefix, and the bare prefix only where the window accepts it', () => {
      for (const name of NAMES) {
        const pattern = serviceUsers.scanningPatternFor(name, legacy);
        for (const env of ENVIRONMENTS) expect(pattern.test(`${serviceUsers.keyPrefix(name, env)}${BODY}`), `${name} ${env}`).toBe(true);
        const bare = serviceUsers.SERVICES[name].prefix;
        expect(pattern.test(`${bare}${BODY}`), `${name} bare`).toBe(legacy && serviceUsers.LEGACY_PREFIXES[name].includes(bare));
        expect(pattern.test(`${bare}qa_${BODY}`)).toBe(false);
      }
    });

    it('every prefix a route accepts, in every environment, is caught by the main or a legacy pattern (codex, PR #372)', () => {
      for (const name of NAMES) {
        const patterns = [serviceUsers.scanningPatternFor(name, legacy), ...serviceUsers.legacyScanningPatternsFor(name, legacy)];
        for (const env of ENVIRONMENTS) {
          for (const prefix of serviceUsers.acceptedKeyPrefixesFor(name, env, legacy)) {
            expect(patterns.some((p) => p.test(`${prefix}${BODY}`)), `${name} ${env} ${prefix}`).toBe(true);
          }
        }
      }
    });

    it('accepts exactly its own environment\'s prefix, plus the legacy prefixes only while open', () => {
      for (const name of NAMES) {
        for (const env of ENVIRONMENTS) {
          expect(serviceUsers.acceptedKeyPrefixesFor(name, env, legacy)).toEqual(
            legacy ? [serviceUsers.keyPrefix(name, env), ...serviceUsers.LEGACY_PREFIXES[name]] : [serviceUsers.keyPrefix(name, env)]
          );
        }
        if (!legacy) expect(serviceUsers.legacyScanningPatternsFor(name, legacy)).toEqual([]);
      }
    });
  });

  it('the window today: WhatsApp keeps ansari_wa_ and wa_, ansari-mcp and leaderboard have none (second review, finding 1)', () => {
    expect(serviceUsers.LEGACY_PREFIXES).toEqual({ whatsapp: ['ansari_wa_', 'wa_'], 'ansari-mcp': [], api: [] });
    expect(serviceUsers.legacyScanningPatternsFor('api', true)).toEqual([]);
    expect(serviceUsers.legacyScanningPatternsFor('whatsapp', true).map((p) => p.source)).toEqual(['wa_[A-Za-z]{64}']);
    expect(serviceUsers.legacyScanningPatternsFor('ansari-mcp', true)).toEqual([]);
    // The exported constants are the builders under the current state, whatever it is.
    for (const name of NAMES) {
      expect(serviceUsers.SECRET_SCANNING_PATTERNS[name].source).toBe(
        serviceUsers.scanningPatternFor(name, serviceUsers.LEGACY_UNLABELLED_KEYS).source
      );
    }
  });

  it('the runbook names every legacy pattern by its source', () => {
    const runbook = readFileSync(fileURLToPath(new URL('../../../docs/cutover/service-keys-runbook.md', import.meta.url)), 'utf8');
    for (const pattern of Object.values(serviceUsers.LEGACY_SCANNING_PATTERNS).flat()) {
      expect(runbook).toContain(`\`${pattern.source}\``);
    }
  });

  it('keyPrefix is ansari_<service>_<environment>_ for every service and environment, all distinct', () => {
    const all = (Object.keys(serviceUsers.SERVICES) as serviceUsers.ServiceName[]).flatMap((name) =>
      ENVIRONMENTS.map((env) => serviceUsers.keyPrefix(name, env))
    );
    for (const prefix of all) expect(prefix).toMatch(/^ansari_[a-z]+_(development|staging|production)_$/);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('ENVIRONMENT (#314 Amendment 3)', () => {
  it.each([[undefined], [''], ['prod'], ['live'], ['Production'], ['test']])(
    'absent or not one of development, staging, production (%j) → refused before anything connects',
    async (environment) => {
      for (const argv of [['list', 'whatsapp'], ['create-key', 'whatsapp', ...LIMIT_FLAGS]]) {
        const { exitCode, text, connect } = await run(argv, { environment });
        expect(exitCode).toBe(1);
        expect(text).toContain(ENVIRONMENT_RULE);
        if (environment) expect(text.replace(ENVIRONMENT_RULE, '')).not.toContain(` ${environment} `);
        expect(connect).not.toHaveBeenCalled();
      }
    }
  );

  it('--env is no longer an option: the environment comes from the process alone', () => {
    expect(() => parseArgs(['create-key', 'whatsapp', '--env', 'production', ...LIMIT_FLAGS])).toThrow(/not an option/);
  });

  it.each(ENVIRONMENTS.map((environment) => [environment]))(
    'under %s: printed under the database line, named with its prefix in the show step',
    async (environment) => {
      await createService();
      const { exitCode, lines, text } = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS], { environment });
      expect(exitCode).toBe(2);
      const at = lines.findIndex((l) => l.startsWith('Auth database: '));
      expect(lines[at + 1]).toBe(`Environment: ${environment} (a new key's prefix carries it: ansari_<service>_${environment}_)`);
      expect(text).toContain(`environment ${environment} (prefix ansari_wa_${environment}_)`);
    }
  );

  it('a created key carries ENVIRONMENT in its prefix, the row and list', async () => {
    const userId = await createService();
    const result = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS, '--confirm', userId], { environment: 'production' });
    expect(result.exitCode, result.text).toBe(0);
    expect(result.lines.some((l) => /^ansari_wa_production_[A-Za-z]{64}$/.test(l))).toBe(true);
    const id = /Created production key ([0-9a-f-]{36})/.exec(result.text)?.[1];
    expect((await keyRow(id!))!.prefix).toBe('ansari_wa_production_');
    expect((await run(['list', 'whatsapp'])).text).toContain('prefix        ansari_wa_production_');
  });

  it('a pasted labelled key is refused in --name, without echoing it', async () => {
    const userId = await createService();
    const pasted = `ansari_wa_production_${'k'.repeat(40)}`; // within the 64-character label bound, so the key-shape check decides
    const result = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS, '--name', pasted, '--confirm', userId]);
    expect(result.exitCode).toBe(1);
    expect(result.text).toMatch(/looks like a key/);
    expect(result.text).not.toContain(pasted);
  });
});

describe('the durable record', () => {
  const envelopes: unknown[] = [];
  let transportFlushes: boolean;

  beforeAll(() => {
    Sentry.init({
      dsn: 'https://public@o0.ingest.sentry.io/0',
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope) => {
          envelopes.push(envelope);
          return {};
        },
        flush: async () => transportFlushes,
      }),
    });
  });
  afterAll(async () => {
    await Sentry.close();
  });
  beforeEach(() => {
    envelopes.length = 0;
    transportFlushes = true;
  });

  it('create, rotate, update-limits, update-permissions and revoke each send one Sentry event with no key material', async () => {
    const userId = await createService();
    envelopes.length = 0;
    const first = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS, '--name', 'wa-1', '--confirm', userId], {
      recorder: sentryRecorder,
    });
    const key1 = first.lines.find((l) => l.startsWith('ansari_wa_'))!;
    const id1 = /Created \w+ key ([0-9a-f-]{36})/.exec(first.text)![1]!;
    const rotated = await run(['rotate', 'whatsapp', ...LIMIT_FLAGS, '--name', 'wa-2', '--confirm', userId], {
      recorder: sentryRecorder,
    });
    const key2 = rotated.lines.find((l) => l.startsWith('ansari_wa_'))!;
    const id2 = /Created \w+ key ([0-9a-f-]{36})/.exec(rotated.text)![1]!;
    await run(['update-limits', 'whatsapp', '--key', id2, ...LIMIT_FLAGS, '--confirm', id2], { recorder: sentryRecorder });
    await setStoredPermissions(id2, {});
    await run(['update-permissions', 'whatsapp', '--key', id2, '--confirm', id2], { recorder: sentryRecorder });
    await run(['revoke', 'whatsapp', '--key', id1, '--confirm', id1], { recorder: sentryRecorder });
    await run(['list', 'whatsapp'], { recorder: sentryRecorder });

    expect(envelopes).toHaveLength(5);
    const serialized = JSON.stringify(envelopes);
    expect(occurrences(serialized, KEY_EVENT_MESSAGE)).toBe(5);
    for (const [action, id, name] of [
      ['create-key', id1, 'wa-1'],
      ['rotate', id2, 'wa-2'],
      ['update-limits', id2, 'wa-2'],
      ['update-permissions', id2, 'wa-2'],
      ['revoke', id1, 'wa-1'],
    ] as const) {
      const event = envelopes.map((e) => JSON.stringify(e)).find((e) => e.includes(`"action":"${action}"`));
      expect(event, action).toBeDefined();
      expect(event).toContain(id);
      expect(event).toContain(`"name":"${name}"`);
      expect(event).toContain('"service":"whatsapp"');
    }
    // The permissions before and after reach Sentry whole, on that action's event alone.
    const extras = envelopes.flatMap((e) => (e as [unknown, [unknown, { extra?: Record<string, unknown> }][]])[1].map(([, item]) => item.extra));
    expect(extras.filter((extra) => extra && 'permissionsAfter' in extra)).toEqual([
      expect.objectContaining({ action: 'update-permissions', permissionsBefore: '{}', permissionsAfter: '{"whatsapp":["mint"]}' }),
    ]);
    for (const key of [key1, key2]) {
      expect(serialized).not.toContain(key);
      expect(serialized).not.toContain(key.slice(3, 20));
    }
    for (const id of [id1, id2]) expect(serialized).not.toContain((await keyRow(id))!.key as string);
  });

  it('awaits the flush before it returns', async () => {
    await createService();
    let release!: (ok: boolean) => void;
    const recorder: Recorder = {
      capture: () => {},
      flush: () => new Promise<boolean>((resolve) => (release = resolve)),
    };
    let settled = false;
    const { id } = await createKey();
    const pending = run(['revoke', 'whatsapp', '--key', id, '--confirm', id], { recorder }).then((r) => {
      settled = true;
      return r;
    });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false);
    release(true);
    expect((await pending).exitCode).toBe(0);
  });

  it('a failed flush keeps the write, prints the key-log banner and exits non-zero', async () => {
    const userId = await createService();
    transportFlushes = false;
    const { exitCode, text, lines } = await run(['create-key', 'whatsapp', ...LIMIT_FLAGS, '--confirm', userId], {
      recorder: sentryRecorder,
      flushTimeoutMs: 200,
    });
    expect(exitCode).toBe(EXIT_UNRECORDED);
    expect(exitCode).not.toBe(0);
    expect(text).toMatch(/SENTRY RECORD OF THIS ACTION WAS NOT SENT/);
    expect(text).toMatch(/runbook's key log/);
    const id = /Created \w+ key ([0-9a-f-]{36})/.exec(text)![1]!;
    expect(text).toMatch(new RegExp(`action create-key, service whatsapp, user ${userId}, key ${id}`));
    // The write stands, and the key was still shown once (it is not stored anywhere else).
    expect(await keyRow(id)).toMatchObject({ enabled: true });
    const key = lines.find((l) => l.startsWith('ansari_wa_'))!;
    expect(occurrences(text, key)).toBe(1);
    expect((await verify(key)).valid).toBe(true);
  });

  it("the key-log banner of an unrecorded update-permissions names the permissions before and after", async () => {
    await createService();
    const { id } = await createKey();
    await setStoredPermissions(id, {});
    const { exitCode, text } = await run(['update-permissions', 'whatsapp', '--key', id, '--confirm', id], { recorder: memoryRecorder(false) });
    expect(exitCode).toBe(EXIT_UNRECORDED);
    expect(text).toMatch(new RegExp(`!!   action update-permissions, .*key ${id}, .*permissions \\{\\} -> \\{"whatsapp":\\["mint"\\]\\}`));
  });

  it('a recorder that reports an unsent flush is a failure too', async () => {
    await createService();
    const recorder = memoryRecorder(false);
    const { id } = await createKey();
    const { exitCode, text } = await run(['revoke', 'whatsapp', '--key', id, '--confirm', id], { recorder });
    expect(recorder.flushes).toBe(1);
    expect(exitCode).toBe(EXIT_UNRECORDED);
    expect(text).toMatch(/NOT SENT/);
  });
});
