import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { PGlite } from '@electric-sql/pglite';

/**
 * /v1/chat/completions against the REAL apps/auth in process (#441, spec
 * scenario 14): apps/auth's one listener over its own pglite, the real api-key
 * plugin and `auth.apikey`, and apps/api's real route, verify client, limiter,
 * rate-limit memory and system-user helper over the app database built from
 * its journal. Only the app `db` handle, the facilitator and Sentry are mocked.
 *
 * Keys are made with the plugin, with the body the service-keys script sends
 * (the registry's prefix and permission set, a client id in the metadata, a
 * rate limit and a daily refill). The stubbed suite
 * (chat-completions-key.test.ts) proves what the route does with each answer;
 * this one proves which answer a real key gets, where a stub would only prove
 * the stub: another service's key, a revoked key, a real window.
 */

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

const mockRunFacilitator = vi.fn();
vi.mock('@/lib/facilitator/agent', () => ({
  runFacilitator: (...args: unknown[]) => mockRunFacilitator(...args),
}));

vi.mock('@sentry/nextjs', () => ({
  setTag: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

import * as Sentry from '@sentry/nextjs';
import { resetLimitedKeys } from '@/lib/auth-service/limited-keys';
import { resetMismatchWarnings } from '@/lib/auth-service/mismatch-warnings';
import { resetRateLimitStore } from '@/lib/rate-limit';
import { clientOwnerId, resetClientOwners } from '@/lib/db/client-owners';
import * as usersDb from '@/lib/db/users';
import { clientSystemAccount } from '@/lib/auth/system-accounts';
import { POST } from '../../src/app/api/v1/chat/completions/route';
import { POST as mcpPost } from '../../src/app/api/v2/mcp-complete/route';
import { limits, serviceUsers } from '../../../../packages/auth/src';
import { appDrizzle, deadUrl, migrateAppDb, setApiEnv, startAuth, type AuthService } from '../auth/helpers';

type ServiceName = serviceUsers.ServiceName;
/** The deployment label startAuth gives both services. */
const ENVIRONMENT = 'development';
const LEAK_WINDOW = 16;

let service: AuthService;
let app: PGlite;
const serviceUserIds = new Map<ServiceName, string>();
/** Every raw key this file made, every response body and every console line, for the leak scan. */
const rawKeys: string[] = [];
const responseBodies: string[] = [];
const logged: unknown[][] = [];
/** Every test's Sentry calls, kept before the next test clears the mocks. */
const sentryCalls: unknown[] = [];

const CLIENT_IDS: Record<ServiceName, string | undefined> = {
  api: 'leaderboard-islamicmmlu',
  'ansari-mcp': 'ansari-mcp-production',
  whatsapp: undefined,
};

async function serviceUserId(name: ServiceName): Promise<string> {
  const known = serviceUserIds.get(name);
  if (known) return known;
  const { id } = await serviceUsers.createServiceUser(service.db, name);
  serviceUserIds.set(name, id);
  return id;
}

/** A key as the service-keys script's create-key makes it, for `name`, with these limits. */
async function createKey(
  name: ServiceName,
  keyLimits: limits.KeyLimits = limits.API_KEY_INITIAL,
  clientId: string | undefined = CLIENT_IDS[name]
) {
  const created = await service.auth.api.createApiKey({
    body: {
      userId: await serviceUserId(name),
      prefix: serviceUsers.keyPrefix(name, ENVIRONMENT),
      name: `contract ${name}`,
      permissions: Object.fromEntries(
        Object.entries(serviceUsers.SERVICES[name].permissions).map(([resource, actions]) => [resource, [...actions]])
      ),
      ...(clientId ? { metadata: { clientId } } : {}),
      rateLimitEnabled: true,
      rateLimitTimeWindow: keyLimits.rateLimitTimeWindow,
      rateLimitMax: keyLimits.rateLimitMax,
      remaining: keyLimits.refillAmount,
      refillAmount: keyLimits.refillAmount,
      refillInterval: keyLimits.refillInterval,
    },
  });
  rawKeys.push(created.key);
  return { key: created.key, id: created.id, userId: await serviceUserId(name) };
}

type KeyRow = { remaining: number | null; request_count: number; last_request: string | null; enabled: boolean };

async function keyRow(id: string): Promise<KeyRow> {
  const { rows } = await service.client.query<KeyRow>(
    'select remaining, request_count, last_request, enabled from auth.apikey where id = $1',
    [id]
  );
  return rows[0]!;
}

async function* facilitatorAnswers(text: string) {
  yield { type: 'text' as const, data: text };
  yield { type: 'done' as const, data: '', usage: undefined };
}

async function ask(bearer: string | null, headers: Record<string, string> = {}) {
  const all: Record<string, string> = { 'Content-Type': 'application/json', ...headers };
  if (bearer !== null) all.authorization = `Bearer ${bearer}`;
  const response = await POST(
    new NextRequest('http://localhost/api/v1/chat/completions', {
      method: 'POST',
      headers: all,
      body: JSON.stringify({ model: 'ansari-facilitator', messages: [{ role: 'user', content: 'What is sabr?' }] }),
    })
  );
  const text = await response.text();
  responseBodies.push(text);
  return { status: response.status, json: JSON.parse(text) as unknown, retryAfter: response.headers.get('Retry-After') };
}

async function threads() {
  const { rows } = await app.query<{ user_id: string; source: string; client: string | null }>(
    'select user_id, source, client from threads'
  );
  return rows;
}

async function expectNothingPersisted() {
  expect(await threads()).toEqual([]);
  const { rows } = await app.query<{ n: number }>('select count(*)::int as n from messages');
  expect(rows[0].n).toBe(0);
  expect(mockRunFacilitator).not.toHaveBeenCalled();
}

/** Requests that reached apps/auth's verify route since the spy was installed. */
function verifyCalls(spy: ReturnType<typeof vi.spyOn>): number {
  return spy.mock.calls.filter(([url]) => String(url).startsWith(`${service.publicUrl}/api/service/verify-key`)).length;
}

const INVALID_KEY = {
  error: { message: 'Invalid or missing API key.', type: 'invalid_request_error', code: 'invalid_api_key' },
};

beforeAll(async () => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
  }
  service = await startAuth();
  app = await migrateAppDb();
  h.db = appDrizzle(app);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await service.close();
  await app.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  setApiEnv(service.publicUrl);
  resetRateLimitStore();
  resetLimitedKeys();
  resetMismatchWarnings();
  resetClientOwners();
  mockRunFacilitator.mockImplementation(() => facilitatorAnswers('A fine answer.'));
  await app.exec('delete from threads');
});

afterEach(() => {
  sentryCalls.push(
    vi.mocked(Sentry.setTag).mock.calls,
    vi.mocked(Sentry.captureMessage).mock.calls,
    vi.mocked(Sentry.captureException).mock.calls.map(([error]) =>
      error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
    )
  );
  vi.useRealTimers();
});

describe('an api key at the real apps/auth', () => {
  it("is served: the thread's source and client are the key's client id, its owner that client's own system user; one unit of budget is spent", async () => {
    const lb = await createKey('api');
    const res = await ask(lb.key);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      object: 'chat.completion',
      choices: [{ message: { role: 'assistant', content: 'A fine answer.' } }],
    });

    const { rows: systemUsers } = await app.query<{ id: string; email: string; source: string }>(
      "select id, email, source from users where system_key = 'client:leaderboard-islamicmmlu'"
    );
    expect(systemUsers).toHaveLength(1);
    expect(systemUsers[0]).toMatchObject({ email: 'client-leaderboard-islamicmmlu@system.ansari.chat', source: 'leaderboard-islamicmmlu' });
    expect(await threads()).toEqual([
      { user_id: systemUsers[0].id, source: 'leaderboard-islamicmmlu', client: 'leaderboard-islamicmmlu' },
    ]);
    const { rows: messages } = await app.query('select role, source, client from messages order by created_at');
    expect(messages).toEqual([
      { role: 'user', source: 'leaderboard-islamicmmlu', client: 'leaderboard-islamicmmlu' },
      { role: 'assistant', source: 'leaderboard-islamicmmlu', client: 'leaderboard-islamicmmlu' },
    ]);
    // The app database's system user and the auth database's service user are different rows.
    expect(systemUsers[0].id).not.toBe(lb.userId);

    expect((await keyRow(lb.id)).remaining).toBe(limits.API_KEY_INITIAL.refillAmount - 1);
    expect(vi.mocked(Sentry.setTag)).toHaveBeenCalledWith('api_key_verdict', 'valid');
    expect(logged).toContainEqual(['[api-key] chat-completions key verdict', { verdict: 'valid', keyId: lb.id }]);
  });

  it('the leaderboard client is derived like any other: a row of its own, and the pre-#441 leaderboard account is left alone', async () => {
    // The row production already has (migration 0003 marked it; the old route wrote under it).
    const { rows: old } = await app.query<{ id: string }>(
      "insert into users (email, first_name, last_name, source, system_key) values ('leaderboard@system.ansari.chat', 'Leaderboard', 'System User', 'leaderboard', 'leaderboard') returning id"
    );
    const lb = await createKey('api', limits.API_KEY_INITIAL, 'leaderboard');
    for (let i = 0; i < 2; i += 1) expect((await ask(lb.key)).status).toBe(200);
    const { rows: derived } = await app.query<{ id: string; email: string }>(
      "select id, email from users where system_key = 'client:leaderboard'"
    );
    expect(derived).toHaveLength(1);
    expect(derived[0].email).toBe('client-leaderboard@system.ansari.chat');
    expect(derived[0].id).not.toBe(old[0].id);
    // New threads belong to the derived account; the source is still the client id.
    expect(await threads()).toEqual([
      { user_id: derived[0].id, source: 'leaderboard', client: 'leaderboard' },
      { user_id: derived[0].id, source: 'leaderboard', client: 'leaderboard' },
    ]);
    // The old account is untouched: still one row, still its own key.
    const { rows } = await app.query<{ n: number }>("select count(*)::int as n from users where system_key = 'leaderboard'");
    expect(rows[0].n).toBe(1);
  });

  it('20 concurrent first requests of a new client make one system user, and every thread is owned by it; a second new client makes a second', async () => {
    const first = await createKey('api', limits.API_KEY_INITIAL, 'race-client-one');
    const second = await createKey('api', limits.API_KEY_INITIAL, 'race-client-two');
    const results = await Promise.all([
      ...Array.from({ length: 20 }, () => ask(first.key)),
      ...Array.from({ length: 5 }, () => ask(second.key)),
    ]);
    expect(results.map((r) => r.status)).toEqual(Array(25).fill(200));

    const { rows: owners } = await app.query<{ id: string; system_key: string }>(
      "select id, system_key from users where system_key like 'client:race-client-%' order by system_key"
    );
    expect(owners.map((o) => o.system_key)).toEqual(['client:race-client-one', 'client:race-client-two']);
    const written = await threads();
    expect(written).toHaveLength(25);
    expect(written.filter((t) => t.source === 'race-client-one')).toHaveLength(20);
    for (const thread of written) {
      expect(thread.user_id).toBe(thread.source === 'race-client-one' ? owners[0].id : owners[1].id);
      expect(thread.client).toBe(thread.source);
    }
  });

  // The request-level test above cannot force the race: each request's verify is serialised at
  // apps/auth (it updates the one key row), so the first insert lands before the next lookup. This
  // one calls the provisioning itself 20 times at once: every lookup runs before any insert, so 19
  // inserts lose on the unique `system_key` and must re-read the winner's row (removing that
  // re-read fails this test: the review's mutation table).
  it('the first-use insert itself is race-safe: 20 concurrent provisionings of one new client resolve to one row', async () => {
    const account = clientSystemAccount('race-direct');
    const users = await Promise.all(Array.from({ length: 20 }, () => usersDb.getOrCreateSystemUser(account)));
    expect(new Set(users.map((u) => u.id)).size).toBe(1);
    const { rows } = await app.query<{ n: number }>("select count(*)::int as n from users where system_key = 'client:race-direct'");
    expect(rows[0].n).toBe(1);
    // And through the cached path the route uses, concurrently for a second new client.
    const ids = await Promise.all(Array.from({ length: 20 }, () => clientOwnerId('race-direct-two')));
    expect(new Set(ids).size).toBe(1);
    const second = await app.query<{ n: number }>("select count(*)::int as n from users where system_key = 'client:race-direct-two'");
    expect(second.rows[0].n).toBe(1);
  });

  it('a derived address already held by a row with no system_key: the request is answered, nothing is written under that row, and it is loud', async () => {
    const { rows: squatter } = await app.query<{ id: string }>(
      "insert into users (email) values ('client-squatted@system.ansari.chat') returning id"
    );
    const made = await createKey('api', limits.API_KEY_INITIAL, 'squatted');
    const res = await ask(made.key);
    expect(res.status).toBe(200);
    expect(await threads()).toEqual([]);
    const { rows } = await app.query<{ id: string; system_key: string | null }>(
      "select id, system_key from users where email = 'client-squatted@system.ansari.chat'"
    );
    expect(rows).toEqual([{ id: squatter[0].id, system_key: null }]);
    expect(vi.mocked(Sentry.captureException)).toHaveBeenCalledTimes(1);
  });

  it('a missing key, an unknown key and the old static secret each get the same 401, with no thread and no model call', async () => {
    const unknown = `${serviceUsers.keyPrefix('api', ENVIRONMENT)}${'x'.repeat(64)}`;
    for (const bearer of [null, unknown, 'the-old-static-leaderboard-secret-0123456789abcdef']) {
      const res = await ask(bearer);
      expect(res.status, String(bearer)).toBe(401);
      expect(res.json).toStrictEqual(INVALID_KEY);
    }
    await expectNothingPersisted();
  });

  it('a revoked key gets 401 on the next request: no verdict is remembered', async () => {
    const lb = await createKey('api');
    expect((await ask(lb.key)).status).toBe(200);
    await app.exec('delete from threads');
    mockRunFacilitator.mockClear();

    // As the script's `revoke` does: enabled = false, the row kept.
    await service.auth.api.updateApiKey({ body: { keyId: lb.id, userId: lb.userId, enabled: false } });
    const res = await ask(lb.key);
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(INVALID_KEY);
    await expectNothingPersisted();
    expect((await keyRow(lb.id)).enabled).toBe(false);
  });

  it.each(['whatsapp', 'ansari-mcp'] as const)(
    'a %s key gets the same 401, and none of its budget or window is spent',
    async (name) => {
      const other = await createKey(name, limits.MCP_KEY_INITIAL);
      const before = await keyRow(other.id);
      const res = await ask(other.key);
      expect(res.status).toBe(401);
      expect(res.json).toStrictEqual(INVALID_KEY);
      await expectNothingPersisted();
      expect(await keyRow(other.id)).toEqual(before);
      expect(before.remaining).toBe(limits.MCP_KEY_INITIAL.refillAmount);
    }
  );

  it('an api key at /api/v2/mcp-complete (enforce) gets 401, unspent', async () => {
    const lb = await createKey('api');
    const before = await keyRow(lb.id);
    const response = await mcpPost(
      new NextRequest('http://localhost/api/v2/mcp-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${lb.key}` },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'What is sabr?' }] }),
      })
    );
    const text = await response.text();
    responseBodies.push(text);
    expect(response.status).toBe(401);
    expect(JSON.parse(text)).toStrictEqual({ error: 'Unauthorized' });
    await expectNothingPersisted();
    expect(await keyRow(lb.id)).toEqual(before);
  });
});

describe('a key with a small window, at the real apps/auth', () => {
  const WINDOW_MS = 60_000;
  const SMALL: limits.KeyLimits = { ...limits.API_KEY_INITIAL, rateLimitMax: 2, rateLimitTimeWindow: WINDOW_MS, refillAmount: 100 };

  it('the first refused request is 429 with Retry-After; the next ones never reach apps/auth and spend nothing; after the window the key is served', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const lb = await createKey('api', SMALL);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect((await ask(lb.key)).status).toBe(200);
    vi.setSystemTime(start + 1_000);
    expect((await ask(lb.key)).status).toBe(200);
    expect((await keyRow(lb.id)).remaining).toBe(98);
    await app.exec('delete from threads');
    mockRunFacilitator.mockClear();

    // The third inside the window: refused by apps/auth, which says for how long.
    vi.setSystemTime(start + 2_000);
    const refused = await ask(lb.key);
    expect(refused.status).toBe(429);
    expect(refused.json).toStrictEqual({
      error: {
        message: 'Rate limit reached for this API key. Retry after the time in the Retry-After header.',
        type: 'rate_limit_error',
        code: 'rate_limit_exceeded',
      },
    });
    const retryAfter = Number(refused.retryAfter);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(WINDOW_MS / 1000);
    expect(verifyCalls(fetchSpy)).toBe(3);
    // The pinned plugin fact (spec, Current State): the refused verify spent one unit.
    const afterRefusal = await keyRow(lb.id);
    expect(afterRefusal.remaining).toBe(97);

    // A harness retrying against its window: 429 from the memory, nothing reaches apps/auth, nothing is spent.
    for (let i = 0; i < 20; i += 1) {
      vi.setSystemTime(start + 3_000 + i * 1_000);
      const again = await ask(lb.key);
      expect(again.status).toBe(429);
      expect(Number(again.retryAfter)).toBeGreaterThanOrEqual(1);
    }
    expect(verifyCalls(fetchSpy)).toBe(3);
    expect(await keyRow(lb.id)).toEqual(afterRefusal);
    await expectNothingPersisted();

    // At exactly the stated time the plugin still refuses, with zero milliseconds left (its window
    // frees strictly after it). Reachable only to the millisecond; the answer is one more second,
    // never a zero that would invite an immediate retry, and it costs one unit.
    const edge = start + 2_000 + retryAfter * 1_000;
    vi.setSystemTime(edge);
    const atTheEdge = await ask(lb.key);
    expect(atTheEdge.status).toBe(429);
    expect(atTheEdge.retryAfter).toBe('1');
    expect(verifyCalls(fetchSpy)).toBe(4);
    expect((await keyRow(lb.id)).remaining).toBe(96);
    await expectNothingPersisted();

    // Past it the key is verified again, and served.
    vi.setSystemTime(edge + 1_000);
    const served = await ask(lb.key);
    expect(served.status).toBe(200);
    expect(verifyCalls(fetchSpy)).toBe(5);
    expect(await keyRow(lb.id)).toMatchObject({ remaining: 95, enabled: true });
    fetchSpy.mockRestore();
  });

  it('a key at its daily budget is 429 insufficient_quota, its row kept', async () => {
    const lb = await createKey('api', { ...SMALL, rateLimitMax: 100, refillAmount: 1 });
    expect((await ask(lb.key)).status).toBe(200);
    await app.exec('delete from threads');
    mockRunFacilitator.mockClear();

    const res = await ask(lb.key);
    expect(res.status).toBe(429);
    expect(res.retryAfter).toBeNull();
    expect((res.json as { error: { code: string } }).error.code).toBe('insufficient_quota');
    await expectNothingPersisted();
    expect(await keyRow(lb.id)).toMatchObject({ remaining: 0, enabled: true });
  });
});

describe('apps/auth stopped', () => {
  it('→ 503 auth_unavailable, nothing persisted, no model call', async () => {
    const lb = await createKey('api');
    setApiEnv(await deadUrl());
    const res = await ask(lb.key);
    expect(res.status).toBe(503);
    expect(res.json).toStrictEqual({
      error: { message: 'Authentication service unavailable.', type: 'server_error', code: 'auth_unavailable' },
    });
    await expectNothingPersisted();
    expect((await keyRow(lb.id)).remaining).toBe(limits.API_KEY_INITIAL.refillAmount);
  });
});

describe('no key material', () => {
  const windowsOf = (key: string) => {
    const random = key.slice(key.lastIndexOf('_') + 1);
    return Array.from({ length: random.length - LEAK_WINDOW + 1 }, (_, i) => random.slice(i, i + LEAK_WINDOW));
  };
  const leaked = (text: string) => rawKeys.flatMap(windowsOf).filter((window) => text.includes(window));

  it('negative control and near miss', () => {
    const key = rawKeys[0];
    const random = key.slice(key.lastIndexOf('_') + 1);
    expect(random.length).toBeGreaterThanOrEqual(32);
    expect(leaked(`refused ${random.slice(3, 3 + LEAK_WINDOW)}`)).toHaveLength(1);
    expect(leaked(`${key.slice(0, key.lastIndexOf('_') + 1)} and ${random.slice(0, LEAK_WINDOW - 1)}`)).toEqual([]);
  });

  it('no response body, console line or Sentry call in this file holds a key or a 16-character window of one', () => {
    expect(rawKeys.length).toBeGreaterThanOrEqual(8);
    expect(responseBodies.length).toBeGreaterThanOrEqual(30);
    // Three entries per test (tags, messages, exceptions), from every test above.
    expect(sentryCalls.length).toBeGreaterThanOrEqual(30);
    expect(JSON.stringify(sentryCalls)).toContain('api_key_verdict');
    expect(leaked(JSON.stringify([responseBodies, logged, sentryCalls]))).toEqual([]);
  });
});
