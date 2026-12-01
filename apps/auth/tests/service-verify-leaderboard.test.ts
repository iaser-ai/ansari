// POST /api/service/verify-key for the `leaderboard` service, and the registry
// dispatch that selects a service by its exact permission set (#441, plan
// phase 2; spec 441 scenarios 1 to 10 and 13). Over HTTP through startService
// on pglite built from the auth journal, with the real api-key plugin. Keys are
// made through the service-keys script's own path, except the ones the script
// refuses to make. The `ansari-mcp` answers are owned by service-verify.test.ts;
// here an MCP tracker runs beside the leaderboard one to show neither counts
// for the other.
import { inspect } from 'node:util';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { getEnv, limits, serviceUsers } from '@ansari/auth';

import {
  createVerifyAlerts,
  LEADERBOARD_VERIFY_ALERT_MESSAGE,
  MCP_VERIFY_ALERT_MESSAGE,
  VERIFY_ALERT_LABELS,
  type VerifyAlert,
  type VerifyAlerts,
} from '../src/alerts';
import { SERVED_SERVICES, SERVICE_VERIFY_PATH } from '../src/routes/service-verify';
import { parseArgs, runServiceKeys } from '../scripts/service-keys';
import { leakedWindows } from './helpers/leak-scan';
import { signUpTokens, startService, type Service } from './helpers/service';

type ServiceName = serviceUsers.ServiceName;

const LB = { leaderboard: ['complete'] };
const MCP = { mcp: ['complete'] };
const WA = { whatsapp: ['mint'] };

/** Every console line written while this file runs, for the leak scan at the end. */
const logged: unknown[][] = [];
const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
  vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
    logged.push(args);
  })
);

/** Every raw key this file made: none may reach a response or a log. */
const rawKeys = new Set<string>();
const remember = (key: string) => {
  rawKeys.add(key);
  return key;
};

class Clock {
  at = Date.now();
  now = () => this.at;
  advance(ms: number) {
    this.at += ms;
  }
}

const clock = new Clock();
/** How many times the relation check ran: the route's `now` option is read by nothing else. */
let relationChecks = 0;
const relationClock = () => {
  relationChecks += 1;
  return clock.now();
};

const lbAlerts: VerifyAlert[] = [];
const mcpAlerts: VerifyAlert[] = [];
const lbAlertsOf = (kind: VerifyAlert['kind']) => lbAlerts.filter((a) => a.kind === kind);
/** A fresh alert window, so one test's counts never reach the next. */
const nextAlertWindow = () => clock.advance(limits.EXCHANGE_ALERT_WINDOW * 1000);

/** The leaderboard tracker of the service started last, so a test can spy on what it is told. */
let lbTracker: VerifyAlerts;
/** The tracker of the suite's main `service`. */
let serviceTracker: VerifyAlerts;

function startVerifyService(): Promise<Service> {
  lbTracker = createVerifyAlerts('leaderboard', { send: (alert) => lbAlerts.push(alert), now: clock.now });
  const mcpTracker = createVerifyAlerts('ansari-mcp', { send: (alert) => mcpAlerts.push(alert), now: clock.now });
  return startService({ verify: { alerts: { leaderboard: lbTracker, 'ansari-mcp': mcpTracker }, now: relationClock } });
}

const FLAGS: Record<ServiceName, string[]> = {
  leaderboard: [
    '--rate-max', String(limits.LEADERBOARD_KEY_INITIAL.rateLimitMax),
    '--rate-window', String(limits.LEADERBOARD_KEY_INITIAL.rateLimitTimeWindow / 1000),
    '--daily', String(limits.LEADERBOARD_KEY_INITIAL.refillAmount),
    '--client-id', 'leaderboard-islamicmmlu',
  ],
  'ansari-mcp': [
    '--rate-max', String(limits.MCP_KEY_INITIAL.rateLimitMax),
    '--rate-window', String(limits.MCP_KEY_INITIAL.rateLimitTimeWindow / 1000),
    '--daily', String(limits.MCP_KEY_INITIAL.refillAmount),
    '--client-id', 'ansari-mcp-production',
  ],
  whatsapp: ['--rate-max', '60', '--rate-window', '60', '--daily', '3000'],
};

/** A leaderboard key's flags with other limits (the client id kept). */
const lbFlags = (rateMax: number, windowSeconds: number, daily: number) => [
  '--rate-max', String(rateMax),
  '--rate-window', String(windowSeconds),
  '--daily', String(daily),
  '--client-id', 'leaderboard-islamicmmlu',
];

async function serviceUserOf(on: Service, name: ServiceName): Promise<string> {
  const found = await serviceUsers.findServiceUser(on.db, name);
  if (found.kind === 'one') return found.user.id;
  if (found.kind === 'many') throw new Error(`more than one ${name} service user`);
  return (await serviceUsers.createServiceUser(on.db, name)).id;
}

/** A key made by the service-keys script's create-key, as an operator would; returns the raw key and its id. */
async function scriptKey(name: ServiceName = 'leaderboard', on: Service = service, flags = FLAGS[name]) {
  const userId = await serviceUserOf(on, name);
  const environment = getEnv().ENVIRONMENT;
  const result = await runServiceKeys({ db: on.db, auth: on.auth, environment }, parseArgs(['create-key', name, ...flags, '--confirm', userId]));
  expect(result.exitCode).toBe(0);
  const prefix = serviceUsers.keyPrefix(name, environment);
  const raw = result.lines.find((l) => l.startsWith(prefix) && l.length > prefix.length + 60);
  const id = /Created \w+ key ([0-9a-f-]{36})/.exec(result.lines.join('\n'))?.[1];
  if (!raw || !id) throw new Error('no key in the script output');
  return { key: remember(raw), id };
}

/** A key the script would refuse to make (a key created outside it): in process, owned by `userId`. */
async function outsideKey(userId: string, body: Record<string, unknown> = {}, on: Service = service) {
  const created = await on.auth.api.createApiKey({
    body: { userId, prefix: serviceUsers.keyPrefix('leaderboard', getEnv().ENVIRONMENT), name: 'outside', permissions: LB, rateLimitEnabled: false, ...body },
  });
  return { key: remember(created.key), id: created.id };
}

type KeyRow = { remaining: number | null; request_count: number; last_request: string | null; enabled: boolean };

async function keyRow(id: string, on: Service = service): Promise<KeyRow | undefined> {
  const { rows } = await on.client.query<KeyRow>(
    'select remaining, request_count, last_request, enabled from auth.apikey where id = $1',
    [id]
  );
  return rows[0];
}

type Answer = { status: number; text: string; headers: Headers };

/** A raw request to the route. Every response is checked for every key this file has made. */
async function post(body: unknown, on: Service = service): Promise<Answer> {
  const res = await fetch(`${on.publicUrl}${SERVICE_VERIFY_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  expect(leakedWindows(text, rawKeys)).toEqual([]);
  return { status: res.status, text, headers: res.headers };
}

const verify = (key: string, permissions: Record<string, string[]> = LB, on: Service = service) => post({ key, permissions }, on);

// The exact bodies apps/api accepts (its schemas are strict). If a change makes
// one of these assertions need a new field, it is a TWO-RELEASE change: apps/api
// accepting the new shape ships first, then apps/auth sending it. Changing the
// expectation here and the route in one release turns every `mcp-complete` and
// leaderboard request into 503 while apps/api is behind.
const REFUSED = '{"valid":false}';
const BUDGET = '{"valid":false,"limited":"budget"}';
const INVALID = '{"message":"Invalid request"}';
const INTERNAL = '{"message":"Internal error"}';

function expectRefused(res: Answer): void {
  expect(res.status).toBe(200);
  expect(res.text).toBe(REFUSED);
  expect(res.headers.get('content-length')).toBe(String(REFUSED.length));
}

let service: Service;
let lbUserId: string;
let key: string;
let keyId: string;

beforeAll(async () => {
  service = await startVerifyService();
  serviceTracker = lbTracker;
  lbUserId = await serviceUserOf(service, 'leaderboard');
  ({ key, id: keyId } = await scriptKey());
});

afterAll(async () => {
  await service?.close();
  for (const spy of consoleSpies) spy.mockRestore();
});

describe('the served list comes from the registry', () => {
  it('is every entry whose verify is not null: ansari-mcp and leaderboard, never whatsapp', () => {
    expect(SERVED_SERVICES.map((s) => s.name)).toEqual(['ansari-mcp', 'leaderboard']);
    expect(SERVED_SERVICES.map((s) => Object.fromEntries(s.permissions))).toEqual([MCP, LB]);
    expect(SERVED_SERVICES.map((s) => s.discloseLimits)).toEqual([false, true]);
    expect(Object.keys(VERIFY_ALERT_LABELS).sort()).toEqual(SERVED_SERVICES.map((s) => s.name).sort());
  });
});

describe('a valid leaderboard key (scenario 1)', () => {
  it('→ 200 { valid: true, client_id, key_id }, and remaining drops by exactly 1', async () => {
    const before = await keyRow(keyId);
    const res = await verify(key);
    expect(res.status).toBe(200);
    expect(res.text).toBe(`{"valid":true,"client_id":"leaderboard-islamicmmlu","key_id":"${keyId}"}`);
    const after = await keyRow(keyId);
    expect(after?.remaining).toBe((before?.remaining ?? 0) - 1);
    expect(after?.request_count).toBe((before?.request_count ?? 0) + 1);
  });

  it('every client id the script accepts is served as stored', async () => {
    for (const clientId of ['leaderboard', 'leaderboard-other.harness_2']) {
      const made = await scriptKey('leaderboard', service, [...FLAGS.leaderboard.slice(0, -1), clientId]);
      expect(JSON.parse((await verify(made.key)).text)).toEqual({ valid: true, client_id: clientId, key_id: made.id });
    }
  });
});

describe('refusals: the byte-identical { valid: false } (scenario 2)', () => {
  it('an unknown key', async () => {
    expectRefused(await verify(remember(`${serviceUsers.keyPrefix('leaderboard', getEnv().ENVIRONMENT)}${'Q'.repeat(64)}`)));
  });

  it('a revoked key (the script\'s revoke), its row kept', async () => {
    const made = await scriptKey();
    expect((await verify(made.key)).text).toContain('"valid":true');
    const revoked = await runServiceKeys(
      { db: service.db, auth: service.auth, environment: getEnv().ENVIRONMENT },
      parseArgs(['revoke', 'leaderboard', '--key', made.id, '--confirm', made.id])
    );
    expect(revoked.exitCode).toBe(0);
    expectRefused(await verify(made.key));
    expect(await keyRow(made.id)).toMatchObject({ enabled: false });
  });

  it("a leaderboard key whose stored prefix names another environment, or another service", async () => {
    const here = getEnv().ENVIRONMENT;
    const elsewhere = here === 'production' ? 'staging' : 'production';
    const served = { metadata: { clientId: 'leaderboard-islamicmmlu' } };
    // The control: the same hand-made key under this environment's prefix is served.
    const control = await outsideKey(lbUserId, served);
    expect(JSON.parse((await verify(control.key)).text)).toMatchObject({ valid: true, key_id: control.id });
    for (const prefix of [
      serviceUsers.keyPrefix('leaderboard', elsewhere),
      serviceUsers.keyPrefix('ansari-mcp', here),
      'ansari_lb_',
      'lb_',
    ]) {
      const made = await outsideKey(lbUserId, { ...served, prefix });
      expect(made.key.startsWith(prefix)).toBe(true);
      expectRefused(await verify(made.key));
    }
  });
});

describe('a key of one service presented for another\'s set (scenario 3)', () => {
  it.each([
    ['a WhatsApp key for the leaderboard set', 'whatsapp', LB],
    ['an ansari-mcp key for the leaderboard set', 'ansari-mcp', LB],
    ['a leaderboard key for the MCP set', 'leaderboard', MCP],
  ] as [string, ServiceName, Record<string, string[]>][])(
    '%s → { valid: false }, with remaining, request_count and last_request untouched',
    async (_name, owner, asked) => {
      const made = await scriptKey(owner);
      // Used before, so last_request and request_count are not their initial values.
      await service.client.query(`update auth.apikey set request_count = 3, last_request = now() - interval '1 hour' where id = $1`, [made.id]);
      const before = await keyRow(made.id);
      expectRefused(await verify(made.key, asked));
      expect(await keyRow(made.id)).toEqual(before);
    }
  );

  it('each key is served for its own set (so the refusals above are about the set, not the key)', async () => {
    const mcp = await scriptKey('ansari-mcp');
    expect(JSON.parse((await verify(mcp.key, MCP)).text)).toEqual({ valid: true, client_id: 'ansari-mcp-production', key_id: mcp.id });
    const lb = await scriptKey('leaderboard');
    expect(JSON.parse((await verify(lb.key, LB)).text)).toMatchObject({ valid: true, key_id: lb.id });
  });
});

describe('limits are disclosed for the leaderboard (scenario 4)', () => {
  it('the pinned plugin facts: a window refusal spends one unit of budget, returns no key row, and carries the wait at error.details.tryAgainIn', async () => {
    const windowMs = 60_000;
    const made = await scriptKey('leaderboard', service, lbFlags(2, windowMs / 1000, 1000));
    const call = () => service.auth.api.verifyApiKey({ body: { key: made.key, permissions: LB } });
    expect((await call()).valid).toBe(true);
    expect((await call()).valid).toBe(true);
    expect((await keyRow(made.id))?.remaining).toBe(998);
    const refused = await call();
    expect(refused.valid).toBe(false);
    expect(refused.key).toBeNull();
    expect(refused.error?.code).toBe('RATE_LIMITED');
    const wait = (refused.error as { details?: { tryAgainIn?: unknown } } | null)?.details?.tryAgainIn;
    expect(typeof wait).toBe('number');
    expect(wait).toBeGreaterThanOrEqual(0);
    expect(wait).toBeLessThanOrEqual(windowMs);
    // The budget was spent before the window was checked. A plugin upgrade
    // that changes this fails here; apps/api's memory of a rate answer exists
    // because of it.
    expect((await keyRow(made.id))?.remaining).toBe(997);
  });

  it('at its window → { valid: false, limited: "rate", retry_after_ms } close to the full window; the row is kept and served again after the window', async () => {
    const windowMs = 60_000;
    const made = await scriptKey('leaderboard', service, lbFlags(2, windowMs / 1000, 1000));
    for (let i = 0; i < 2; i++) expect((await verify(made.key)).text).toContain('"valid":true');
    const checksBefore = relationChecks;
    const res = await verify(made.key);
    expect(res.status).toBe(200);
    const body = JSON.parse(res.text) as { valid: boolean; limited: string; retry_after_ms: number };
    expect(Object.keys(body)).toEqual(['valid', 'limited', 'retry_after_ms']);
    expect(body).toMatchObject({ valid: false, limited: 'rate' });
    expect(Number.isInteger(body.retry_after_ms)).toBe(true);
    // The window has only just filled, so nearly all of it is still to wait: the field is really read.
    expect(body.retry_after_ms).toBeGreaterThan(windowMs - 10_000);
    expect(body.retry_after_ms).toBeLessThanOrEqual(windowMs);
    expect(relationChecks).toBe(checksBefore);
    expect(await keyRow(made.id)).toMatchObject({ enabled: true, request_count: 2 });

    // The window frees: the same key is served again.
    await service.client.query(`update auth.apikey set last_request = now() - interval '61 seconds' where id = $1`, [made.id]);
    expect(JSON.parse((await verify(made.key)).text)).toMatchObject({ valid: true, key_id: made.id });
  });

  it('at its daily budget → { valid: false, limited: "budget" }; the row is kept and served again after the refill', async () => {
    const made = await scriptKey();
    await service.client.query('update auth.apikey set remaining = 0, last_refill_at = now() where id = $1', [made.id]);
    const checksBefore = relationChecks;
    const res = await verify(made.key);
    expect(res.status).toBe(200);
    expect(res.text).toBe(BUDGET);
    expect(relationChecks).toBe(checksBefore);
    expect(await keyRow(made.id)).toMatchObject({ enabled: true, remaining: 0 });
    await service.client.query(`update auth.apikey set last_refill_at = now() - interval '1 day' - interval '1 minute' where id = $1`, [made.id]);
    expect(JSON.parse((await verify(made.key)).text)).toMatchObject({ valid: true, key_id: made.id });
  });

  it('an unknown key still runs the relation check (so the count above can move)', async () => {
    clock.advance(limits.APIKEY_RELATION_CHECK_TTL);
    const before = relationChecks;
    expectRefused(await verify(remember(`ansari_lb_development_${'V'.repeat(64)}`)));
    expect(relationChecks).toBe(before + 1);
  });

  it('neither limit answer counts toward unauthorized-volume; each raises key-refused once per window, and again in the next', async () => {
    const rate = await scriptKey('leaderboard', service, lbFlags(1, 3600, 1000));
    expect((await verify(rate.key)).text).toContain('"valid":true');
    const budget = await scriptKey();
    await service.client.query('update auth.apikey set remaining = 0, last_refill_at = now() where id = $1', [budget.id]);
    const unauthorized = vi.spyOn(serviceTracker, 'unauthorized');
    try {
      for (let round = 0; round < 2; round++) {
        nextAlertWindow();
        const sent = lbAlerts.length;
        for (let i = 0; i < limits.LEADERBOARD_VERIFY_UNAUTHORIZED_ALERT.max + 5; i++) {
          expect(JSON.parse((await verify(rate.key)).text)).toMatchObject({ valid: false, limited: 'rate' });
          expect((await verify(budget.key)).text).toBe(BUDGET);
        }
        expect(lbAlerts.slice(sent).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([
          { kind: 'key-refused', code: 'RATE_LIMITED', windowSeconds: limits.EXCHANGE_ALERT_WINDOW },
          { kind: 'key-refused', code: 'USAGE_EXCEEDED', windowSeconds: limits.EXCHANGE_ALERT_WINDOW },
        ]);
      }
      expect(unauthorized).not.toHaveBeenCalled();
    } finally {
      unauthorized.mockRestore();
    }
  });

  it('a rate refusal with no usable wait is answered retry_after_ms: 0, never a 500; a wait past the longest window is clamped', async () => {
    type Verified = Awaited<ReturnType<typeof service.auth.api.verifyApiKey>>;
    const refusal = (details: unknown) =>
      ({ valid: false, error: { message: 'Rate limit exceeded.', code: 'RATE_LIMITED', details }, key: null }) as unknown as Verified;
    const longest = limits.LEADERBOARD_KEY_BOUNDS.rateLimitTimeWindow.max;
    const cases: [unknown, number][] = [
      [undefined, 0],
      [{}, 0],
      [{ tryAgainIn: '5000' }, 0],
      [{ tryAgainIn: Number.NaN }, 0],
      [{ tryAgainIn: -40 }, 0],
      [{ tryAgainIn: 0 }, 0],
      [{ tryAgainIn: 1200.2 }, 1201],
      [{ tryAgainIn: longest * 10 }, longest],
    ];
    for (const [details, expected] of cases) {
      const spy = vi.spyOn(service.auth.api, 'verifyApiKey').mockResolvedValueOnce(refusal(details));
      try {
        const res = await verify(key);
        expect(res.status).toBe(200);
        expect(JSON.parse(res.text)).toEqual({ valid: false, limited: 'rate', retry_after_ms: expected });
      } finally {
        spy.mockRestore();
      }
    }
  });
});

describe('ansari-mcp limits stay undisclosed beside it (scenario 5)', () => {
  it('an MCP key at its window and at its budget → exactly {"valid":false}, with no relation check, and counted as unauthorized for MCP only', async () => {
    const rate = await scriptKey('ansari-mcp');
    await service.client.query('update auth.apikey set request_count = rate_limit_max, last_request = now() where id = $1', [rate.id]);
    const budget = await scriptKey('ansari-mcp');
    await service.client.query('update auth.apikey set remaining = 0, last_refill_at = now() where id = $1', [budget.id]);
    nextAlertWindow();
    const lbSent = lbAlerts.length;
    const mcpSent = mcpAlerts.length;
    const checksBefore = relationChecks;
    for (const made of [rate, budget]) {
      const res = await verify(made.key, MCP);
      expect(res.status).toBe(200);
      expect(res.text).toBe(REFUSED);
      expect(await keyRow(made.id)).toMatchObject({ enabled: true });
    }
    expect(relationChecks).toBe(checksBefore);
    expect(mcpAlerts.slice(mcpSent).map((a) => (a.kind === 'key-refused' ? a.code : a.kind)).sort()).toEqual(['RATE_LIMITED', 'USAGE_EXCEEDED']);
    expect(lbAlerts.slice(lbSent)).toEqual([]);
  });
});

describe('a permission set that is not exactly one served service\'s → 400 before any key is touched (scenario 6)', () => {
  const requests: [string, (key: string) => unknown][] = [
    ["WhatsApp's set", (k) => ({ key: k, permissions: WA })],
    ['an empty object', (k) => ({ key: k, permissions: {} })],
    ['both served sets together', (k) => ({ key: k, permissions: { leaderboard: ['complete'], mcp: ['complete'] } })],
    ['both served sets, the other way round', (k) => ({ key: k, permissions: { mcp: ['complete'], leaderboard: ['complete'] } })],
    ['the leaderboard set and WhatsApp\'s', (k) => ({ key: k, permissions: { leaderboard: ['complete'], whatsapp: ['mint'] } })],
    ['an extra action', (k) => ({ key: k, permissions: { leaderboard: ['complete', 'admin'] } })],
    ['an extra action first', (k) => ({ key: k, permissions: { leaderboard: ['admin', 'complete'] } })],
    ['a repeated action', (k) => ({ key: k, permissions: { leaderboard: ['complete', 'complete'] } })],
    ['no action', (k) => ({ key: k, permissions: { leaderboard: [] } })],
    ['an action as a string', (k) => ({ key: k, permissions: { leaderboard: 'complete' } })],
    ["another service's action under this resource", (k) => ({ key: k, permissions: { leaderboard: ['mint'] } })],
    ['a differently cased resource', (k) => ({ key: k, permissions: { Leaderboard: ['complete'] } })],
    ['the service name as the resource of MCP', (k) => ({ key: k, permissions: { 'ansari-mcp': ['complete'] } })],
    ['permissions as an array', (k) => ({ key: k, permissions: [['leaderboard', ['complete']]] })],
    ['permissions null', (k) => ({ key: k, permissions: null })],
    ['permissions missing', (k) => ({ key: k })],
  ];

  it.each(requests)('%s → the one 400, no plugin call, a real leaderboard key unchanged', async (_name, body) => {
    const made = await scriptKey();
    const before = await keyRow(made.id);
    const spy = vi.spyOn(service.auth.api, 'verifyApiKey');
    const checksBefore = relationChecks;
    try {
      const res = await post(body(made.key));
      expect(res.status).toBe(400);
      expect(res.text).toBe(INVALID);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(relationChecks).toBe(checksBefore);
    expect(await keyRow(made.id)).toEqual(before);
  });

  it('the spy sees the plugin call, with exactly the asked set, for each served set (so the cases above are not vacuous)', async () => {
    const mcp = await scriptKey('ansari-mcp');
    const spy = vi.spyOn(service.auth.api, 'verifyApiKey');
    try {
      expect((await verify(key, LB)).status).toBe(200);
      expect((await verify(mcp.key, MCP)).status).toBe(200);
      expect(spy.mock.calls.map(([arg]) => arg.body.permissions)).toEqual([LB, MCP]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the owner and the client id (scenario 7)', () => {
  it('a key carrying leaderboard: complete owned by a non-service user → { valid: false }', async () => {
    const member = await signUpTokens(service, 'lb-member@example.com');
    const made = await outsideKey(member.id, { metadata: { clientId: 'leaderboard-islamicmmlu' } });
    expectRefused(await verify(made.key));
  });

  it("a key carrying leaderboard: complete owned by the ansari-mcp service user → { valid: false }", async () => {
    const mcpUserId = await serviceUserOf(service, 'ansari-mcp');
    const made = await outsideKey(mcpUserId, { metadata: { clientId: 'leaderboard-islamicmmlu' } });
    expectRefused(await verify(made.key));
  });

  // Spec 441 §3, accepted residual: a limit refusal comes without the key's
  // row, so the owner is not checked on it. Such a key is never served.
  it('a key with the permission and another owner is answered limited at its window, and refused when it is not', async () => {
    const member = await signUpTokens(service, 'lb-residual@example.com');
    const made = await outsideKey(member.id, {
      metadata: { clientId: 'leaderboard-islamicmmlu' },
      rateLimitEnabled: true,
      rateLimitMax: 1,
      rateLimitTimeWindow: 3_600_000,
    });
    expectRefused(await verify(made.key));
    expect(JSON.parse((await verify(made.key)).text)).toMatchObject({ valid: false, limited: 'rate' });
  });

  it.each([
    ['no metadata', {}],
    ['metadata without clientId', { metadata: { other: 'x' } }],
    ["an ansari-mcp client id", { metadata: { clientId: 'ansari-mcp-production' } }],
    ['a clientId that only starts with leaderboard', { metadata: { clientId: 'leaderboards' } }],
    ['an upper-case clientId', { metadata: { clientId: 'leaderboard-MMLU' } }],
  ])('%s → { valid: false }, and one client-id-invalid alert per window naming the key', async (_name, body) => {
    nextAlertWindow();
    const sent = lbAlertsOf('client-id-invalid').length;
    const mcpSent = mcpAlerts.length;
    const first = await outsideKey(lbUserId, body);
    const second = await outsideKey(lbUserId, body);
    for (const made of [first, second, first]) expectRefused(await verify(made.key));
    expect(lbAlertsOf('client-id-invalid').slice(sent)).toEqual([
      { kind: 'client-id-invalid', keyId: first.id, windowSeconds: limits.EXCHANGE_ALERT_WINDOW },
    ]);
    expect(mcpAlerts.slice(mcpSent)).toEqual([]);
  });
});

describe('the leaderboard service user (scenario 8)', () => {
  it('missing: a valid key → 500 and one alert per window; an unknown key → { valid: false }', async () => {
    const lone = await startVerifyService();
    try {
      nextAlertWindow();
      const sent = lbAlertsOf('service-user-unresolvable').length;
      const made = await scriptKey('leaderboard', lone);
      const owner = await serviceUserOf(lone, 'leaderboard');
      await lone.client.query(`delete from auth.account where user_id = $1`, [owner]);
      for (let i = 0; i < 3; i++) {
        const res = await verify(made.key, LB, lone);
        expect(res.status).toBe(500);
        expect(res.text).toBe(INTERNAL);
      }
      expect(lbAlertsOf('service-user-unresolvable').slice(sent)).toEqual([
        { kind: 'service-user-unresolvable', serviceUsers: 0, windowSeconds: limits.EXCHANGE_ALERT_WINDOW },
      ]);
      expectRefused(await verify(remember(`ansari_lb_development_${'R'.repeat(64)}`), LB, lone));
    } finally {
      await lone.close();
    }
  });

  it('duplicated by a forced second row: a valid key → 500 and an alert; an unknown key → { valid: false }; an MCP key on the same app is still served', async () => {
    const dup = await startVerifyService();
    try {
      nextAlertWindow();
      const sent = lbAlertsOf('service-user-unresolvable').length;
      const made = await scriptKey('leaderboard', dup);
      const mcp = await scriptKey('ansari-mcp', dup);
      await dup.client.exec(`
        alter table auth.account drop constraint account_provider_id_account_id_unique;
        with second as (
          insert into auth.users (name, email, role, registered_via)
          values ('service-leaderboard', 'second-lb@example.com', 'user', 'service') returning id
        )
        insert into auth.account (account_id, provider_id, user_id, updated_at)
        select 'leaderboard', 'service', id, now() from second;
      `);
      const res = await verify(made.key, LB, dup);
      expect(res.status).toBe(500);
      expect(res.text).toBe(INTERNAL);
      expect(lbAlertsOf('service-user-unresolvable').slice(sent)).toEqual([
        { kind: 'service-user-unresolvable', serviceUsers: 2, windowSeconds: limits.EXCHANGE_ALERT_WINDOW },
      ]);
      expectRefused(await verify(remember(`ansari_lb_development_${'S'.repeat(64)}`), LB, dup));
      // Each service resolves its own user: the other service is unaffected.
      expect(JSON.parse((await verify(mcp.key, MCP, dup)).text)).toMatchObject({ valid: true, key_id: mcp.id });
    } finally {
      await dup.close();
    }
  });
});

describe('outages are 500, never a refusal (scenario 9)', () => {
  it('auth.apikey dropped → 500 for a valid and an unknown leaderboard key once the check window has passed', async () => {
    const outage = await startVerifyService();
    try {
      const made = await scriptKey('leaderboard', outage);
      const unknown = remember(`ansari_lb_development_${'T'.repeat(64)}`);
      expectRefused(await verify(unknown, LB, outage));
      await outage.client.exec('drop table auth.apikey');
      clock.advance(limits.APIKEY_RELATION_CHECK_TTL);
      for (const presented of [made.key, unknown]) {
        const res = await verify(presented, LB, outage);
        expect(res.status).toBe(500);
        expect(res.text).toBe(INTERNAL);
      }
    } finally {
      await outage.close();
    }
  });
});

describe('alerts, per service (scenario 10)', () => {
  it('per-key window volume: one alert at LEADERBOARD_VERIFY_KEY_ALERT, counts and the key id only', async () => {
    // A one-hour window, so a slow machine cannot reset the count mid-loop.
    const windowSeconds = 3600;
    const made = await scriptKey('leaderboard', service, lbFlags(limits.LEADERBOARD_KEY_INITIAL.rateLimitMax, windowSeconds, 1000));
    const sent = lbAlertsOf('key-window-volume').length;
    for (let i = 0; i < limits.LEADERBOARD_VERIFY_KEY_ALERT + 5; i++) expect((await verify(made.key)).status).toBe(200);
    expect(lbAlertsOf('key-window-volume').slice(sent)).toEqual([
      {
        kind: 'key-window-volume',
        keyId: made.id,
        requests: limits.LEADERBOARD_VERIFY_KEY_ALERT,
        windowSeconds,
        threshold: limits.LEADERBOARD_VERIFY_KEY_ALERT,
      },
    ]);
  });

  it('per-key daily volume: one alert at LEADERBOARD_VERIFY_DAILY_ALERT since the refill', async () => {
    const made = await scriptKey();
    const daily = limits.LEADERBOARD_KEY_INITIAL.refillAmount;
    await service.client.query(`update auth.apikey set remaining = $1, last_refill_at = now() where id = $2`, [
      daily - (limits.LEADERBOARD_VERIFY_DAILY_ALERT - 1),
      made.id,
    ]);
    const sent = lbAlertsOf('key-daily-volume').length;
    for (let i = 0; i < 3; i++) expect((await verify(made.key)).status).toBe(200);
    expect(lbAlertsOf('key-daily-volume').slice(sent)).toEqual([
      {
        kind: 'key-daily-volume',
        keyId: made.id,
        requests: limits.LEADERBOARD_VERIFY_DAILY_ALERT,
        threshold: limits.LEADERBOARD_VERIFY_DAILY_ALERT,
      },
    ]);
  });

  it('refusal volume: one alert per window at LEADERBOARD_VERIFY_UNAUTHORIZED_ALERT for plain refusals, counted for the service asked for', async () => {
    const { max } = limits.LEADERBOARD_VERIFY_UNAUTHORIZED_ALERT;
    const unknown = remember(`ansari_lb_development_${'X'.repeat(64)}`);
    for (let round = 0; round < 2; round++) {
      nextAlertWindow();
      const sent = lbAlertsOf('unauthorized-volume').length;
      const mcpSent = mcpAlerts.length;
      for (let i = 0; i < max + 5; i++) expectRefused(await verify(unknown, LB));
      expect(lbAlertsOf('unauthorized-volume').slice(sent)).toEqual([
        { kind: 'unauthorized-volume', windowSeconds: limits.EXCHANGE_ALERT_WINDOW, threshold: max },
      ]);
      expect(mcpAlerts.slice(mcpSent)).toEqual([]);
    }
  });

  it('an MCP request raises only MCP alerts: refusals for the MCP set never reach the leaderboard tracker', async () => {
    nextAlertWindow();
    const lbSent = lbAlerts.length;
    const mcpSent = mcpAlerts.length;
    // The same unknown leaderboard-shaped key, asked for the MCP set: counted for MCP.
    const unknown = remember(`ansari_lb_development_${'Y'.repeat(64)}`);
    for (let i = 0; i < limits.MCP_VERIFY_UNAUTHORIZED_ALERT.max; i++) expectRefused(await verify(unknown, MCP));
    expect(mcpAlerts.slice(mcpSent)).toEqual([
      { kind: 'unauthorized-volume', windowSeconds: limits.EXCHANGE_ALERT_WINDOW, threshold: limits.MCP_VERIFY_UNAUTHORIZED_ALERT.max },
    ]);
    expect(lbAlerts.slice(lbSent)).toEqual([]);
  });

  it('the trackers take their thresholds from the registry entry and their labels from VERIFY_ALERT_LABELS', () => {
    expect(VERIFY_ALERT_LABELS).toEqual({
      'ansari-mcp': { message: 'auth: MCP key verify alert', tagPrefix: 'mcp-verify' },
      leaderboard: { message: 'auth: leaderboard key verify alert', tagPrefix: 'leaderboard-verify' },
    });
    expect(LEADERBOARD_VERIFY_ALERT_MESSAGE).not.toBe(MCP_VERIFY_ALERT_MESSAGE);
    const usage = (requestCount: number) => ({
      id: '00000000-0000-4000-8000-0000000000aa',
      requestCount,
      rateLimitTimeWindow: 60_000,
      remaining: null,
      refillAmount: null,
      lastRefillAt: null,
      createdAt: new Date().toISOString(),
    });
    for (const [name, threshold] of [
      ['ansari-mcp', limits.MCP_VERIFY_KEY_ALERT],
      ['leaderboard', limits.LEADERBOARD_VERIFY_KEY_ALERT],
    ] as const) {
      const sent: VerifyAlert[] = [];
      const tracker = createVerifyAlerts(name, { send: (a) => sent.push(a) });
      tracker.keyVerified(usage(threshold - 1));
      expect(sent).toEqual([]);
      tracker.keyVerified(usage(threshold));
      expect(sent).toMatchObject([{ kind: 'key-window-volume', threshold }]);
    }
  });

  it('a leaderboard key over its alert in every 60 s key window alerts once per EXCHANGE_ALERT_WINDOW', () => {
    const sent: VerifyAlert[] = [];
    const fake = new Clock();
    const tracker = createVerifyAlerts('leaderboard', { send: (a) => sent.push(a), now: fake.now });
    const keyWindowMs = limits.LEADERBOARD_KEY_INITIAL.rateLimitTimeWindow;
    const usage = {
      id: '00000000-0000-4000-8000-0000000000bb',
      requestCount: limits.LEADERBOARD_VERIFY_KEY_ALERT,
      rateLimitTimeWindow: keyWindowMs,
      remaining: null,
      refillAmount: null,
      lastRefillAt: null,
      createdAt: new Date(fake.at).toISOString(),
    };
    const alertWindowMs = limits.EXCHANGE_ALERT_WINDOW * 1000;
    for (let t = 0; t < alertWindowMs; t += keyWindowMs) {
      tracker.keyVerified(usage);
      fake.advance(keyWindowMs);
    }
    expect(sent.filter((a) => a.kind === 'key-window-volume')).toHaveLength(1);
    tracker.keyVerified(usage);
    expect(sent.filter((a) => a.kind === 'key-window-volume')).toHaveLength(2);
  });

  it('every leaderboard alert carries numbers, its kind, a refusal code or a key id, and nothing else', () => {
    expect(new Set(lbAlerts.map((a) => a.kind))).toEqual(
      new Set(['key-window-volume', 'key-daily-volume', 'key-refused', 'unauthorized-volume', 'service-user-unresolvable', 'client-id-invalid'])
    );
    for (const alert of lbAlerts) {
      for (const [field, value] of Object.entries(alert)) {
        if (field === 'kind') continue;
        if (field === 'keyId') expect(value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        else if (field === 'code') expect(['USAGE_EXCEEDED', 'RATE_LIMITED']).toContain(value);
        else expect(typeof value, field).toBe('number');
      }
    }
  });
});

describe('key material at rest and in logs (scenario 13)', () => {
  it("the apikey rows hold no window of any key's random part outside the hash", async () => {
    const { rows } = await service.client.query<{ row: Record<string, unknown> }>('select row_to_json(t) as row from auth.apikey t');
    expect(rows.length).toBeGreaterThan(10);
    const text = JSON.stringify(rows.map(({ row }) => ({ ...row, key: undefined })));
    expect(text).toContain('ansari_lb_'); // the public prefix is stored, and exempt
    expect(leakedWindows(text, rawKeys)).toEqual([]);
  });

  it('the scan would catch a leaked window of a leaderboard key (a verification pattern is code)', () => {
    const [sample] = [...rawKeys].filter((k) => k.startsWith('ansari_lb_'));
    if (!sample) throw new Error('no leaderboard key was made');
    expect(leakedWindows(`upstream said ${sample.slice(-20, -4)}`, rawKeys)).toEqual([sample.slice(-20, -4)]);
    expect(leakedWindows('prefix only: ansari_lb_development_', rawKeys)).toEqual([]);
  });

  it('the console carries no window of any key, no key hash and no driver error object', async () => {
    expect(logged.length).toBeGreaterThan(0);
    const text = logged.map((args) => args.map((a) => inspect(a, { depth: 8 })).join(' ')).join('\n');
    expect(text).toContain('leaderboard key verify failed:');
    expect(leakedWindows(text, rawKeys)).toEqual([]);
    const { rows } = await service.client.query<{ key: string }>('select key from auth.apikey');
    for (const { key: hash } of rows) expect(text).not.toContain(hash);
    for (const args of logged) for (const arg of args) expect(arg).not.toBeInstanceOf(Error);
  });
});
