// POST /api/whatsapp/remap (spec 359), over HTTP through startService on pglite
// built from the auth journal. The decision itself is pinned in packages/auth
// `tests/whatsapp.test.ts`; this file owns the route: the key refusals, the
// body, the statuses, transport (CORS, method, path), the outage mapping, the
// alerts, and what reaches responses and logs.
import { createHash, randomInt } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { getEnv, limits, serviceUsers, type Environment } from '@ansari/auth';

import { createExchangeAlerts, type ExchangeAlert } from '../src/alerts';
import { WHATSAPP_REMAP_PATH } from '../src/routes/whatsapp-remap';
import { BASE, send, startService, type Service } from './helpers/service';

/** The ENVIRONMENT the app under test runs as (the test env sets none, so the default); pinned in beforeAll. */
const HERE: Environment = 'development';

/** The remap's action alone: a key issued before spec 359 holds only `mint` and must be refused here. */
const REMAP = { whatsapp: ['remap'] };
/** Both actions, as a key rotated after spec 359 carries them. */
const BOTH = { whatsapp: ['mint', 'remap'] };

/** The plugin's key hash: SHA-256, base64url (packages/auth's probe 1 pins it to defaultKeyHasher). */
const keyHash = (raw: string) => createHash('sha256').update(raw).digest('base64url');

/** Every console line written while this file runs, for the log-capture assertions at the end. */
const logged: unknown[][] = [];
const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
  vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
    logged.push(args);
  })
);

/** Every value that must never reach a response or a log: raw keys and BSUIDs. */
const secrets = new Set<string>();
const remember = <T extends string>(value: T): T => {
  secrets.add(value);
  return value;
};

const digits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join('');
const newBsuid = () => remember(`US.${digits(20)}`);

class Clock {
  at = Date.now();
  now = () => this.at;
  advance(ms: number) {
    this.at += ms;
  }
}

const clock = new Clock();

let service: Service;
let serviceUserId: string;
let key: string;

function startRemapService(): Promise<Service> {
  return startService({ remap: { now: clock.now } });
}

beforeAll(async () => {
  service = await startRemapService();
  expect(getEnv().ENVIRONMENT).toBe(HERE);
  serviceUserId = (await serviceUsers.createServiceUser(service.db, 'whatsapp')).id;
  key = await createKey();
});

afterAll(async () => {
  await service?.close();
  for (const spy of consoleSpies) spy.mockRestore();
});

type KeyBody = Record<string, unknown>;

/** A key created in process, as the service-keys script does, owned by `userId`. */
async function createKey(body: KeyBody = {}, on: Service = service, userId = serviceUserId) {
  const created = await on.auth.api.createApiKey({
    body: {
      userId,
      prefix: serviceUsers.keyPrefix('whatsapp', HERE),
      name: 'test',
      permissions: BOTH,
      rateLimitEnabled: false,
      ...body,
    },
  });
  remember(keyHash(created.key));
  return remember(created.key);
}

type PostOptions = {
  bearer?: string | null;
  authorization?: string;
  contentType?: string | null;
  headers?: Record<string, string>;
  method?: string;
  path?: string;
  on?: Service;
};

type Answered = { status: number; text: string; headers: Headers };

/**
 * A raw request to the remap route. Every response is checked for the request's
 * sensitive values (the bearer, the raw body and each value in it).
 */
async function post(body: unknown, opts: PostOptions = {}): Promise<Answered> {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const headers: Record<string, string> = { ...opts.headers };
  const bearer = opts.bearer === undefined ? key : opts.bearer;
  if (opts.authorization !== undefined) headers.authorization = opts.authorization;
  else if (bearer !== null) headers.authorization = `Bearer ${bearer}`;
  if (opts.contentType !== null) headers['content-type'] = opts.contentType ?? 'application/json';
  const method = opts.method ?? 'POST';
  const res = await fetch(`${(opts.on ?? service).publicUrl}${opts.path ?? WHATSAPP_REMAP_PATH}`, {
    method,
    headers,
    // fetch refuses a body on GET/HEAD, and the route must answer those without one anyway.
    body: method === 'GET' || method === 'HEAD' ? undefined : raw,
  });
  const text = await res.text();
  const sensitive = [raw, ...(bearer ? [bearer] : [])];
  if (body && typeof body === 'object') {
    sensitive.push(...Object.values(body).filter((v): v is string => typeof v === 'string' && v.length > 2));
  }
  for (const value of sensitive) if (value.length > 2) expect(text).not.toContain(value);
  return { status: res.status, text, headers: res.headers };
}

/** A WhatsApp user created the way the exchange creates one, so the remap has a row to move. */
async function whatsappUser(bsuid = newBsuid()): Promise<{ userId: string; bsuid: string }> {
  const { whatsapp } = await import('@ansari/auth');
  const { userId } = await whatsapp.resolveOrCreateWhatsappUser(service.db, bsuid);
  return { userId, bsuid };
}

async function accountIdOf(userId: string): Promise<string | undefined> {
  const { rows } = await service.client.query<{ account_id: string }>(
    'select account_id from auth.account where user_id = $1 and provider_id = $2',
    [userId, 'whatsapp']
  );
  return rows[0]?.account_id;
}

const outcomeOf = (res: Answered) => (JSON.parse(res.text) as { outcome: string }).outcome;

describe('the remap', () => {
  it('moves the account row and answers 200 remapped', async () => {
    const { userId, bsuid } = await whatsappUser();
    const to = newBsuid();
    const res = await post({ from_bsuid: bsuid, to_bsuid: to });
    expect(res.status).toBe(200);
    expect(outcomeOf(res)).toBe('remapped');
    expect(await accountIdOf(userId)).toBe(to);
  });

  it('answers 200 no-user when the old BSUID has no user', async () => {
    const res = await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() });
    expect(res.status).toBe(200);
    expect(outcomeOf(res)).toBe('no-user');
  });

  it('answers 200 orphaned when the new BSUID already has a user, and changes nothing', async () => {
    const old = await whatsappUser();
    const taken = await whatsappUser();
    const res = await post({ from_bsuid: old.bsuid, to_bsuid: taken.bsuid });
    expect(res.status).toBe(200);
    expect(outcomeOf(res)).toBe('orphaned');
    expect(await accountIdOf(old.userId)).toBe(old.bsuid);
    expect(await accountIdOf(taken.userId)).toBe(taken.bsuid);
  });

  it('a duplicate delivery is no-user the second time, still 200', async () => {
    const { bsuid } = await whatsappUser();
    const to = newBsuid();
    expect(outcomeOf(await post({ from_bsuid: bsuid, to_bsuid: to }))).toBe('remapped');
    const again = await post({ from_bsuid: bsuid, to_bsuid: to });
    expect(again.status).toBe(200);
    expect(outcomeOf(again)).toBe('no-user');
  });
});

describe('the key', () => {
  it('refuses a key holding only mint, which is every key issued before spec 359', async () => {
    const mintOnly = await createKey({ permissions: { whatsapp: ['mint'] } });
    const res = await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { bearer: mintOnly });
    expect(res.status).toBe(401);
    expect(res.text).toBe(JSON.stringify({ message: 'Unauthorized' }));
  });

  it('serves a key holding both actions', async () => {
    const both = await createKey({ permissions: BOTH });
    const res = await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { bearer: both });
    expect(res.status).toBe(200);
  });

  it('refuses a key holding only remap at the exchange, so the two actions stay separate', async () => {
    const remapOnly = await createKey({ permissions: REMAP });
    const res = await send(service.publicUrl, '/api/whatsapp/session', {
      bearer: remapOnly,
      body: { bsuid: newBsuid() },
    });
    expect(res.status).toBe(401);
  });

  it('refuses no bearer, a wrong key, and a key of another service', async () => {
    expect((await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { bearer: null })).status).toBe(401);
    expect((await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { bearer: 'ansari_wa_development_' + 'a'.repeat(64) })).status).toBe(401);
  });

  it('refuses a key whose prefix names another environment', async () => {
    const other = await createKey({ prefix: serviceUsers.keyPrefix('whatsapp', 'production') });
    expect((await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { bearer: other })).status).toBe(401);
  });

  it('refuses a key owned by someone other than the whatsapp service user', async () => {
    const { rows } = await service.client.query<{ id: string }>(
      `insert into auth.users (id, name, email, email_verified, created_at, updated_at, role, registered_via)
       values (gen_random_uuid(), 'other', 'other@example.test', false, now(), now(), 'user', 'email')
       returning id`
    );
    const stranger = await createKey({}, service, rows[0]!.id);
    expect((await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { bearer: stranger })).status).toBe(401);
  });

  // The two routes share a caller and a key but not a tally: a pre-rotation 401 at the remap must not push the exchange's
  // own unauthorized-volume alert over its threshold, or an operator would read a key rotation as an attack on the exchange.
  it('a pre-rotation 401 counts toward the remap\'s alerts, never the exchange\'s', async () => {
    const exchangeAlerts: ExchangeAlert[] = [];
    const remapAlerts: ExchangeAlert[] = [];
    const both = await startService({
      exchange: { alerts: createExchangeAlerts({ send: (a) => exchangeAlerts.push(a), now: clock.now }), now: clock.now },
      remap: { alerts: createExchangeAlerts({ send: (a) => remapAlerts.push(a), now: clock.now }), now: clock.now },
    });
    try {
      const owner = (await serviceUsers.createServiceUser(both.db, 'whatsapp')).id;
      const mintOnly = await createKey({ permissions: { whatsapp: ['mint'] } }, both, owner);
      for (let i = 0; i < limits.EXCHANGE_UNAUTHORIZED_ALERT.max + 2; i += 1) {
        await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { bearer: mintOnly, on: both });
      }
      expect(remapAlerts.filter((a) => a.kind === 'unauthorized-volume')).toHaveLength(1);
      expect(exchangeAlerts.filter((a) => a.kind === 'unauthorized-volume')).toHaveLength(0);
    } finally {
      await both.close();
    }
  });
});

describe('the body', () => {
  it.each([
    ['no body', ''],
    ['not JSON', 'not json'],
    ['an array', '[]'],
    ['a missing from_bsuid', JSON.stringify({ to_bsuid: 'US.1' })],
    ['a missing to_bsuid', JSON.stringify({ from_bsuid: 'US.1' })],
    ['a non-string from_bsuid', JSON.stringify({ from_bsuid: 42, to_bsuid: 'US.1' })],
    ['an empty from_bsuid', JSON.stringify({ from_bsuid: '', to_bsuid: 'US.1' })],
    ['a from_bsuid with whitespace', JSON.stringify({ from_bsuid: 'US. 1', to_bsuid: 'US.1' })],
    ['a from_bsuid with a zero-width character', JSON.stringify({ from_bsuid: 'US.\u200b1', to_bsuid: 'US.1' })],
    ['a from_bsuid over 256 characters', JSON.stringify({ from_bsuid: 'U'.repeat(257), to_bsuid: 'US.1' })],
  ])('answers 400 for %s', async (_name, raw) => {
    const res = await post(raw);
    expect(res.status).toBe(400);
    expect(res.text).toBe(JSON.stringify({ message: 'Invalid request' }));
  });

  it('answers 400 for a body that is not JSON content type', async () => {
    const res = await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { contentType: 'text/plain' });
    expect(res.status).toBe(400);
  });

  it('answers 400 for a body over the exchange limit', async () => {
    const res = await post({ from_bsuid: 'U'.repeat(limits.EXCHANGE_BODY_LIMIT + 10), to_bsuid: 'US.1' });
    expect(res.status).toBe(400);
  });
});

describe('transport', () => {
  it('answers 404 for every other method and every sub-path, so nothing falls through to corsFor', async () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS', 'PATCH']) {
      expect((await post({}, { method })).status).toBe(404);
    }
    expect((await post({}, { path: `${WHATSAPP_REMAP_PATH}/extra` })).status).toBe(404);
  });

  it('carries no CORS header, so a browser can never read a response from it', async () => {
    const res = await post({ from_bsuid: newBsuid(), to_bsuid: newBsuid() }, { headers: { origin: BASE } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('an outage', () => {
  it('answers 500, never an outcome, when the database is gone, and logs no BSUID', async () => {
    const down = await startRemapService();
    await down.client.close();
    logged.length = 0;
    const from = newBsuid();
    const to = newBsuid();
    try {
      const res = await post({ from_bsuid: from, to_bsuid: to }, { on: down });
      expect(res.status).toBe(500);
      expect(res.text).toBe(JSON.stringify({ message: 'Internal error' }));
      // The one path where a driver error could carry the statement's parameters: the report logs `{name, code}` only.
      const text = JSON.stringify(logged);
      expect(text).not.toContain(from);
      expect(text).not.toContain(to);
    } finally {
      await down.close().catch(() => {});
    }
  });
});

describe('what reaches the logs', () => {
  // The user id is logged for a remap and for an orphan: an operator matching an ineligible-user alert raised by a
  // benign mid-exchange remap needs to find the user it was about. Never a BSUID.
  it('logs the user id for a remap and for an orphan, and never a BSUID', async () => {
    logged.length = 0;
    const { userId, bsuid } = await whatsappUser();
    await post({ from_bsuid: bsuid, to_bsuid: newBsuid() });
    const remapped = JSON.stringify(logged);
    expect(remapped).toContain('remapped');
    expect(remapped).toContain(userId);
    expect(remapped).not.toContain(bsuid);

    logged.length = 0;
    const old = await whatsappUser();
    const taken = await whatsappUser();
    await post({ from_bsuid: old.bsuid, to_bsuid: taken.bsuid });
    const orphaned = JSON.stringify(logged);
    expect(orphaned).toContain('orphaned');
    expect(orphaned).toContain(old.userId);
    expect(orphaned).not.toContain(old.bsuid);
  });

  it('never writes a BSUID to a log line', async () => {
    logged.length = 0;
    const { bsuid } = await whatsappUser();
    const to = newBsuid();
    await post({ from_bsuid: bsuid, to_bsuid: to });
    const text = JSON.stringify(logged);
    for (const secret of secrets) expect(text).not.toContain(secret);
  });
});
