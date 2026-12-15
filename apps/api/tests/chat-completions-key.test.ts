import { randomInt } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * The /v1/chat/completions key gate (#441, spec §2, §4 and §5; scenarios 15 to
 * 21), through the ACTUAL route against pglite. apps/auth's verify route is a
 * stubbed global fetch speaking the contract on the wire, so the real
 * `verifyServiceKey`, `authServiceFetch`, per-IP limiter, rate-limit memory
 * and mismatch-warning map all run (none is mocked). The facilitator is a spy
 * ("no model call"), Sentry and the console are captured, and every capture is
 * scanned for key material.
 *
 * Scenario 14 (the real apps/auth, cross-service keys, revocation, a real
 * window) is contract/api-key.test.ts. Scenario 22 (the variable is
 * gone from the config) is config.test.ts and boot-check.test.ts.
 */

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));

const SYSTEM_USER_ID = '55555555-5555-4555-8555-555555555555';
const mockGetOrCreateSystemUser = vi.fn();
vi.mock('@/lib/db/users', () => ({
  getOrCreateSystemUser: (...args: unknown[]) => mockGetOrCreateSystemUser(...args),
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
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '@/db/schema';
import { AUTH_SERVICE_TIMEOUT_MS, SERVICE_VERIFY_PATH } from '@/lib/auth-service/client';
import { limitedKeyHashes, resetLimitedKeys } from '@/lib/auth-service/limited-keys';
import { MISMATCH_WARNING_INTERVAL_MS, resetMismatchWarnings } from '@/lib/auth-service/mismatch-warnings';
import { resetEnvCache } from '@/lib/config';
import { resetRateLimitStore } from '@/lib/rate-limit';
import { resetReportFloor } from '@/lib/report';
import { resetClientOwners } from '@/lib/db/client-owners';
import { GET, POST } from '../src/app/api/v1/chat/completions/route';
import { POST as mcpPost } from '../src/app/api/v2/mcp-complete/route';

const AUTH_URL = 'https://auth.lb-gate-test.example';
const VERIFY_URL = `${AUTH_URL}${SERVICE_VERIFY_PATH}`;
const KEY_CLIENT = 'leaderboard-islamicmmlu';
const KEY_ID = '1c9e4b7a-2d3f-4a5b-8c6d-7e8f9a0b1c2d';
const OTHER_KEY_ID = '9f8e7d6c-5b4a-4c3d-9e2f-1a0b9c8d7e6f';
const PREFIX = 'ansari_api_staging_'; // keyPrefix('api', 'staging'): a shape the script can issue
const MCP_PREFIX = 'ansari_mcp_staging_';
const LEAK_WINDOW = 16;
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** A key in the issued shape: the public prefix and 64 random letters, fresh per run. */
function newKey(prefix = PREFIX): string {
  return prefix + Array.from({ length: 64 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
}
const KEY = newKey();
const OTHER_KEY = newKey();
const MCP_KEY = newKey(MCP_PREFIX);
const ALL_KEYS = [KEY, OTHER_KEY, MCP_KEY];

/** Every 16-character window of a key's random part; the public prefix is exempt. */
function keyWindows(key: string): string[] {
  const random = key.slice(key.lastIndexOf('_') + 1);
  return Array.from({ length: random.length - LEAK_WINDOW + 1 }, (_, i) => random.slice(i, i + LEAK_WINDOW));
}

function leakedWindows(text: string, keys: string[] = ALL_KEYS): string[] {
  return keys.flatMap(keyWindows).filter((window) => text.includes(window));
}

let client: PGlite;
let fetchMock: ReturnType<typeof vi.fn>;
/** Every response body the route sent, and every test's console and Sentry calls, for the leak scan. */
const responseBodies: string[] = [];
const captures: string[] = [];
let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;

const setTag = vi.mocked(Sentry.setTag);
const captureMessage = vi.mocked(Sentry.captureMessage);
const captureException = vi.mocked(Sentry.captureException);

async function* facilitatorAnswers(text: string) {
  yield { type: 'text' as const, data: text };
  yield { type: 'done' as const, data: '', usage: undefined };
}

function setEnv(options: { auth?: boolean } = {}): void {
  vi.stubEnv('DATABASE_URL', 'postgres://test:test@localhost:5432/test');
  vi.stubEnv('KALEMAT_API_KEY', 'placeholder');
  vi.stubEnv('USUL_API_TOKEN', 'placeholder');
  vi.stubEnv('ENVIRONMENT', 'development');
  const auth = options.auth !== false;
  vi.stubEnv('AUTH_URL', auth ? AUTH_URL : undefined);
  vi.stubEnv('AUTH_JWT_ISSUER', auth ? AUTH_URL : undefined);
  vi.stubEnv('AUTH_JWT_AUDIENCE', auth ? 'ansari-api-lb-gate-test' : undefined);
  vi.stubEnv('AUTH_LAYER_ORIGIN', auth ? 'https://api.lb-gate-test.example' : undefined);
  vi.stubEnv('MCP_COMPLETE_KEY_MODE', undefined);
  resetEnvCache();
}

/** apps/auth's verify route answers `body` with `status`. */
function authAnswers(status: number, body: unknown): void {
  fetchMock.mockImplementation(async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  );
}

const VALID = { valid: true, client_id: KEY_CLIENT, key_id: KEY_ID };
const rateLimited = (retryAfterMs: number) => ({ valid: false, limited: 'rate', retry_after_ms: retryAfterMs });
const BUDGET_SPENT = { valid: false, limited: 'budget' };

beforeAll(async () => {
  client = new PGlite();
  h.db = drizzle(client, { schema });
  await client.exec(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text UNIQUE NOT NULL,
      password_hash text,
      created_at timestamp with time zone DEFAULT now(),
      updated_at timestamp with time zone DEFAULT now()
    );
    CREATE TABLE threads (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name text,
      source text DEFAULT 'web',
      client text,
      created_at timestamp with time zone DEFAULT now(),
      updated_at timestamp with time zone DEFAULT now()
    );
    CREATE TABLE messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      role text NOT NULL,
      content jsonb NOT NULL,
      agent_name text,
      source text DEFAULT 'web',
      client text,
      input_tokens integer,
      output_tokens integer,
      thinking_tokens integer,
      total_tokens integer,
      raw_payload jsonb,
      tool_calls jsonb,
      model_provider text,
      model_id text,
      created_at timestamp with time zone DEFAULT now()
    );
    CREATE TABLE tool_call_orphans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      reason text NOT NULL,
      source text,
      client text,
      tool_calls jsonb NOT NULL,
      model_provider text,
      model_id text,
      created_at timestamp with time zone DEFAULT now()
    );
  `);
  await client.query(`INSERT INTO users (id, email) VALUES ($1, $2)`, [
    SYSTEM_USER_ID,
    'leaderboard@system.ansari.chat',
  ]);
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  setEnv();
  resetRateLimitStore();
  resetLimitedKeys();
  resetClientOwners();
  resetMismatchWarnings();
  // Every test starts with the reporter's windows closed, so an event count is this test's own.
  resetReportFloor();
  mockGetOrCreateSystemUser.mockResolvedValue({ id: SYSTEM_USER_ID, email: 'leaderboard@system.ansari.chat' });
  mockRunFacilitator.mockImplementation(() => facilitatorAnswers('A fine answer.'));
  fetchMock = vi.fn(async () => {
    throw new Error('no apps/auth answer was scripted for this test');
  });
  vi.stubGlobal('fetch', fetchMock);
  consoleSpies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {})
  );
  await client.exec('DELETE FROM threads');
});

afterEach(() => {
  // Kept for the leak scan (scenario 21), before the spies are restored.
  captures.push(
    JSON.stringify([
      ...consoleSpies.map((spy) => spy.mock.calls),
      setTag.mock.calls,
      captureMessage.mock.calls,
      captureException.mock.calls.map(([error]) =>
        error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
      ),
      limitedKeyHashes(),
    ])
  );
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetEnvCache();
});

// ---------------------------------------------------------------------------
// Requests and observations

interface RequestOptions {
  authorization?: string | null;
  clientHeader?: string;
  src?: string;
  /** X-Real-IP, as Railway's edge stamps it. */
  ip?: string;
  /** Sent as written when a string, JSON-encoded otherwise. */
  body?: unknown;
}

const QUESTION = { model: 'ansari-facilitator', messages: [{ role: 'user', content: 'What is sabr?' }] };

function postRequest(options: RequestOptions = {}): NextRequest {
  const url = new URL('http://localhost/api/v1/chat/completions');
  if (options.src !== undefined) url.searchParams.set('src', options.src);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const authorization = options.authorization === undefined ? `Bearer ${KEY}` : options.authorization;
  if (authorization !== null) headers.authorization = authorization;
  if (options.clientHeader !== undefined) headers['X-Ansari-Client'] = options.clientHeader;
  if (options.ip !== undefined) headers['x-real-ip'] = options.ip;
  const body = options.body ?? QUESTION;
  return new NextRequest(url, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** The OpenAI error shape: exactly `{ error: { message, type, code } }`, all strings (scenario 21). */
function expectOpenAIError(json: unknown): void {
  expect(Object.keys(json as object)).toEqual(['error']);
  const { error } = json as { error: Record<string, unknown> };
  expect(Object.keys(error).sort()).toEqual(['code', 'message', 'type']);
  for (const value of Object.values(error)) expect(typeof value).toBe('string');
}

async function call(options: RequestOptions = {}) {
  const response = await POST(postRequest(options));
  const text = await response.text();
  responseBodies.push(text);
  const json = JSON.parse(text) as unknown;
  if (response.status !== 200) expectOpenAIError(json);
  return { status: response.status, text, json, retryAfter: response.headers.get('Retry-After') };
}

async function rowCounts() {
  const count = async (table: string) =>
    (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  return { threads: await count('threads'), messages: await count('messages') };
}

async function expectNothingPersisted() {
  expect(await rowCounts()).toEqual({ threads: 0, messages: 0 });
  expect(mockRunFacilitator).not.toHaveBeenCalled();
}

function verdictsRecorded(): string[] {
  return setTag.mock.calls.filter(([name]) => name === 'api_key_verdict').map(([, value]) => String(value));
}

function verdictLines(): unknown[] {
  return consoleSpies[0].mock.calls
    .filter(([line]) => line === '[api-key] chat-completions key verdict')
    .map(([, fields]) => fields);
}

function mismatchWarnings() {
  return captureMessage.mock.calls.filter(([message]) => message === 'chat-completions client mismatch');
}

const INVALID_KEY = {
  error: { message: 'Invalid or missing API key.', type: 'invalid_request_error', code: 'invalid_api_key' },
};
const KEY_RATE_LIMITED = {
  error: {
    message: 'Rate limit reached for this API key. Retry after the time in the Retry-After header.',
    type: 'rate_limit_error',
    code: 'rate_limit_exceeded',
  },
};
const BUDGET = {
  error: {
    message: 'The daily request budget of this API key is spent. It refills once a day.',
    type: 'insufficient_quota',
    code: 'insufficient_quota',
  },
};
const UNAVAILABLE = {
  error: { message: 'Authentication service unavailable.', type: 'server_error', code: 'auth_unavailable' },
};

// ---------------------------------------------------------------------------

describe('a missing or malformed bearer (scenario 17)', () => {
  it('no Authorization → 401, no fetch, no thread, no model call', async () => {
    const res = await call({ authorization: null });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(INVALID_KEY);
    expect(fetchMock).not.toHaveBeenCalled();
    await expectNothingPersisted();
    expect(verdictsRecorded()).toEqual(['missing']);
    expect(verdictLines()).toEqual([{ verdict: 'missing' }]);
  });

  it.each([
    ['Basic credentials', `Basic ${Buffer.from('user:pass').toString('base64')}`],
    ['Bearer with an empty token', 'Bearer '],
    ['the bare scheme', 'Bearer'],
    ['a token followed by more', `Bearer ${KEY} extra`],
    ['two spaces before the token', `Bearer  ${KEY}`],
    ['the key with no scheme', KEY],
    ['a token longer than 256 characters', `Bearer ${'a'.repeat(257)}`],
    ['a token with a non-ASCII character', `Bearer ansari_api_é${'a'.repeat(10)}`],
    ['a token with DEL (0x7F)', `Bearer ansari_api_\x7f${'a'.repeat(10)}`],
  ])('%s → 401, no fetch', async (_label, authorization) => {
    const res = await call({ authorization });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(INVALID_KEY);
    expect(fetchMock).not.toHaveBeenCalled();
    await expectNothingPersisted();
    expect(verdictsRecorded()).toEqual(['missing']);
  });

  it('a 256-character printable token is at the bound: it is sent to apps/auth', async () => {
    authAnswers(200, { valid: false });
    const res = await call({ authorization: `Bearer ${'a'.repeat(256)}` });
    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(verdictsRecorded()).toEqual(['refused']);
  });
});

describe('the verdicts apps/auth gives', () => {
  it('{ valid: false } (unknown, revoked, another service\'s key, the old static secret) → the same 401', async () => {
    authAnswers(200, { valid: false });
    for (const authorization of [`Bearer ${KEY}`, 'Bearer old-static-leaderboard-secret-of-at-least-32-chars']) {
      const res = await call({ authorization });
      expect(res.status).toBe(401);
      expect(res.json).toStrictEqual(INVALID_KEY);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expectNothingPersisted();
    expect(verdictsRecorded()).toEqual(['refused', 'refused']);
    expect(verdictLines()).toEqual([{ verdict: 'refused' }, { verdict: 'refused' }]);
  });

  it("a valid key → 200 chat.completion, everything attributed to the key's client under that client's own system user", async () => {
    authAnswers(200, VALID);
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      object: 'chat.completion',
      model: 'ansari-facilitator',
      choices: [{ index: 0, message: { role: 'assistant', content: 'A fine answer.' }, finish_reason: 'stop' }],
    });
    expect(mockRunFacilitator).toHaveBeenCalledTimes(1);
    // The owner is the client's own system account, derived from the key's client id.
    expect(mockGetOrCreateSystemUser).toHaveBeenCalledWith({
      systemKey: `client:${KEY_CLIENT}`,
      email: `client-${KEY_CLIENT}@system.ansari.chat`,
      firstName: 'API Client',
      lastName: KEY_CLIENT,
      source: KEY_CLIENT,
    });

    // The real verifyServiceKey asked apps/auth about this key, for api: complete.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(VERIFY_URL);
    expect(JSON.parse(init.body as string)).toStrictEqual({ key: KEY, permissions: { api: ['complete'] } });

    const threads = await client.query('SELECT user_id, source, client FROM threads');
    // `source` and `client` are both the key's client id.
    expect(threads.rows).toEqual([{ user_id: SYSTEM_USER_ID, source: KEY_CLIENT, client: KEY_CLIENT }]);
    const messages = await client.query('SELECT source, client FROM messages');
    expect(messages.rows).toHaveLength(2);
    for (const row of messages.rows) expect(row).toEqual({ source: KEY_CLIENT, client: KEY_CLIENT });

    expect(verdictsRecorded()).toEqual(['valid']);
    expect(verdictLines()).toEqual([{ verdict: 'valid', keyId: KEY_ID }]);
    expect(setTag).toHaveBeenCalledWith('client', KEY_CLIENT);
    expect(captureMessage).not.toHaveBeenCalled();
    // A served verdict is never remembered: the next request is verified again.
    await call();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(limitedKeyHashes()).toEqual([]);
  });

  it('the scheme is case-insensitive: a lower-case bearer is verified', async () => {
    authAnswers(200, VALID);
    const res = await call({ authorization: `bearer ${KEY}` });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('apps/auth gives no usable answer (scenario 15)', () => {
  it.each([
    ['a 500', 500, { message: 'Internal error' }],
    ['a 429', 429, { message: 'Too many requests' }],
    ['a 400 (an apps/auth that does not serve the api service yet)', 400, { message: 'Bad request' }],
    ['a 200 that is not JSON', 200, '<html>proxy error</html>'],
    ['a 200 of the wrong shape', 200, { ok: true }],
    ['valid: true missing key_id', 200, { valid: true, client_id: KEY_CLIENT }],
    ['valid: true missing client_id', 200, { valid: true, key_id: KEY_ID }],
    ['valid: true with an ansari-mcp client id', 200, { valid: true, client_id: 'ansari-mcp-production', key_id: KEY_ID }],
    ['valid: true with an extra field', 200, { ...VALID, owner: 'x' }],
    ['a refusal carrying an extra field', 200, { valid: false, reason: 'revoked' }],
    ['limited: rate without a time', 200, { valid: false, limited: 'rate' }],
    ['an unknown limit', 200, { valid: false, limited: 'window' }],
  ])('%s → 503 auth_unavailable, no thread, no model call', async (_label, status, body) => {
    authAnswers(status, body);
    const res = await call();
    expect(res.status).toBe(503);
    expect(res.json).toStrictEqual(UNAVAILABLE);
    expect(res.retryAfter).toBeNull();
    await expectNothingPersisted();
    expect(verdictsRecorded()).toEqual(['unverified']);
    expect(verdictLines()).toEqual([{ verdict: 'unverified' }]);
    // The 503 is reported at the key-verify place, as a named condition: one
    // line, with apps/auth's status, and every event sent for it carries that
    // place and nothing of the request. The gate writes no line of its own.
    expect(consoleSpies[1]).not.toHaveBeenCalled();
    expect(consoleSpies[2].mock.calls).toEqual([
      ['[api-key] chat-completions key verify unavailable', { name: 'KeyVerifyUnavailable' }, { status }],
    ]);
    expect(captureException).toHaveBeenCalledTimes(1);
    const [error, hint] = captureException.mock.calls[0];
    expect((error as Error).name).toBe('KeyVerifyUnavailable');
    expect((error as Error).message).toBe('service-key verify');
    expect(hint).toStrictEqual({ level: 'error', tags: { 'server-error': 'service-key verify' }, extra: { suppressed: 0 } });
    // Nothing that is not a rate answer is remembered.
    expect(limitedKeyHashes()).toEqual([]);
  });

  it('a second outage inside the window sends no event and is still logged; the next window\'s event counts it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-12-01T10:00:00.000Z');
    vi.setSystemTime(start);
    authAnswers(500, { message: 'Internal error' });

    expect((await call()).status).toBe(503);
    expect(captureException).toHaveBeenCalledTimes(1);

    vi.setSystemTime(start.getTime() + 59_999);
    expect((await call()).status).toBe(503);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(consoleSpies[2].mock.calls).toEqual([
      ['[api-key] chat-completions key verify unavailable', { name: 'KeyVerifyUnavailable' }, { status: 500 }],
      ['[api-key] chat-completions key verify unavailable', { name: 'KeyVerifyUnavailable' }, { status: 500 }],
    ]);

    vi.setSystemTime(start.getTime() + 60_000);
    expect((await call()).status).toBe(503);
    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException.mock.calls[1][1]).toStrictEqual({
      level: 'error',
      tags: { 'server-error': 'service-key verify' },
      extra: { suppressed: 1 },
    });
  });

  it('a network error → 503, the status null on the line', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const res = await call();
    expect(res.status).toBe(503);
    expect(res.json).toStrictEqual(UNAVAILABLE);
    await expectNothingPersisted();
    expect(consoleSpies[2].mock.calls).toEqual([
      ['[api-key] chat-completions key verify unavailable', { name: 'KeyVerifyUnavailable' }, { status: null }],
    ]);
  });

  it(`apps/auth slower than ${AUTH_SERVICE_TIMEOUT_MS} ms → 503 at the timeout, not before`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Node's AbortSignal.timeout runs on an internal timer fake timers cannot
    // drive, so stand in one built on setTimeout and check the delay it is given.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
    fetchMock.mockImplementation(
      (_url: URL, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        })
    );

    let settled = false;
    const pending = call().finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(AUTH_SERVICE_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const res = await pending;
    vi.useRealTimers();

    expect(res.status).toBe(503);
    expect(res.json).toStrictEqual(UNAVAILABLE);
    expect(timeout).toHaveBeenCalledWith(AUTH_SERVICE_TIMEOUT_MS);
    await expectNothingPersisted();
  });

  it('any other failure of the check → the same 503 (never a bare 500), the error name on the log, one Sentry exception', async () => {
    // A response whose status cannot be read: a throw that is not AuthServiceUnavailableError.
    fetchMock.mockImplementation(async () => ({
      get status(): number {
        throw new RangeError('an unexpected failure inside the check');
      },
    }));
    const res = await call();
    expect(res.status).toBe(503);
    expect(res.json).toStrictEqual(UNAVAILABLE);
    await expectNothingPersisted();
    expect(verdictsRecorded()).toEqual(['unverified']);
    expect(consoleSpies[2].mock.calls).toEqual([['[api-key] chat-completions key check failed', { name: 'RangeError' }]]);
    // One event: the gate hands its failure to the route, which reports it with the 503 at the key-verify place.
    expect(captureException).toHaveBeenCalledTimes(1);
    const [error, hint] = captureException.mock.calls[0];
    expect((error as Error).name).toBe('RangeError');
    expect((error as Error).message).toBe('service-key verify');
    expect(hint).toStrictEqual({ level: 'error', tags: { 'server-error': 'service-key verify' }, extra: { suppressed: 0 } });
  });

  it('a failure of the check that holds the key: the key is in no line, no event and no answer', async () => {
    // The error carries the caller's key in its message, its cause and a property of its own.
    fetchMock.mockImplementation(async () => ({
      get status(): number {
        throw Object.assign(new RangeError(`no status for ${KEY}`, { cause: new Error(KEY) }), { bearer: KEY });
      },
    }));
    const res = await call();
    expect(res.status).toBe(503);
    expect(res.json).toStrictEqual(UNAVAILABLE);
    expect(captureException).toHaveBeenCalledTimes(1);
    const [error, hint] = captureException.mock.calls[0];
    const sent = error as Error & Record<string, unknown>;
    expect(sent.cause).toBeUndefined();
    const everything = JSON.stringify([
      res.json,
      ...consoleSpies.map((spy) => spy.mock.calls),
      setTag.mock.calls,
      captureMessage.mock.calls,
      { name: sent.name, message: sent.message, stack: sent.stack, own: { ...sent } },
      hint,
    ]);
    expect(everything).toContain('service-key verify');
    expect(everything).not.toContain(KEY);
  });
});

describe('apps/auth is not configured on this server (AUTH_URL and its companions absent)', () => {
  beforeEach(() => {
    setEnv({ auth: false });
  });

  it('a well-formed bearer → 503 auth_unavailable in the OpenAI shape, the log names the missing configuration', async () => {
    const res = await call();
    expect(res.status).toBe(503);
    expect(res.json).toStrictEqual(UNAVAILABLE);
    expect(fetchMock).not.toHaveBeenCalled();
    await expectNothingPersisted();
    expect(verdictsRecorded()).toEqual(['unverified']);
    expect(consoleSpies[2].mock.calls).toEqual([
      [
        '[api-key] chat-completions key check failed: apps/auth is not configured (AUTH_URL and its companions)',
        { name: 'Error' },
      ],
    ]);
    // One event, at the key-verify place; the line above says what is missing.
    expect(captureException).toHaveBeenCalledTimes(1);
    const [error, hint] = captureException.mock.calls[0];
    expect((error as Error).name).toBe('Error');
    expect((error as Error).message).toBe('service-key verify');
    expect(hint).toStrictEqual({ level: 'error', tags: { 'server-error': 'service-key verify' }, extra: { suppressed: 0 } });
  });

  it('no bearer → 401, as on a configured server', async () => {
    const res = await call({ authorization: null });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(INVALID_KEY);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('GET is still 200', async () => {
    expect((await GET()).status).toBe(200);
  });
});

describe('a key at a limit (scenario 16)', () => {
  it.each([
    [1500, '2'],
    [1000, '1'],
    [1, '1'],
    [0, '1'],
    [59_001, '60'],
  ])('rate, %i ms left → 429 rate_limit_exceeded with Retry-After %s', async (ms, seconds) => {
    authAnswers(200, rateLimited(ms));
    const res = await call();
    expect(res.status).toBe(429);
    expect(res.json).toStrictEqual(KEY_RATE_LIMITED);
    expect(res.retryAfter).toBe(seconds);
    await expectNothingPersisted();
    expect(verdictsRecorded()).toEqual(['limited']);
    expect(verdictLines()).toEqual([{ verdict: 'limited' }]);
  });

  it('budget → 429 insufficient_quota with no Retry-After, and it is not remembered', async () => {
    authAnswers(200, BUDGET_SPENT);
    const first = await call();
    expect(first.status).toBe(429);
    expect(first.json).toStrictEqual(BUDGET);
    expect(first.retryAfter).toBeNull();
    await expectNothingPersisted();
    expect(limitedKeyHashes()).toEqual([]);

    // The next request with that key asks apps/auth again.
    const second = await call();
    expect(second.json).toStrictEqual(BUDGET);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(verdictsRecorded()).toEqual(['limited', 'limited']);
  });

  it('after a rate answer the key is refused with no fetch until the stated time, then verified again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-12-01T10:00:00.000Z');
    vi.setSystemTime(start);
    authAnswers(200, rateLimited(30_000));

    const first = await call();
    expect(first.status).toBe(429);
    expect(first.retryAfter).toBe('30');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(limitedKeyHashes()).toHaveLength(1);

    // Inside the window: the same answer with the time left, and apps/auth is never asked.
    vi.setSystemTime(start.getTime() + 10_500);
    for (let i = 0; i < 25; i += 1) {
      const res = await call();
      expect(res.status).toBe(429);
      expect(res.json).toStrictEqual(KEY_RATE_LIMITED);
      expect(res.retryAfter).toBe('20');
    }
    vi.setSystemTime(start.getTime() + 29_999);
    expect((await call()).retryAfter).toBe('1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expectNothingPersisted();

    // A different key is verified at once.
    await call({ authorization: `Bearer ${OTHER_KEY}` });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, init] = fetchMock.mock.calls[1] as [URL, RequestInit];
    expect(JSON.parse(init.body as string).key).toBe(OTHER_KEY);

    // The first request at the stated time is verified again, and served.
    resetLimitedKeys();
  resetClientOwners();
    authAnswers(200, rateLimited(30_000));
    vi.setSystemTime(start);
    await call();
    authAnswers(200, VALID);
    vi.setSystemTime(start.getTime() + 30_000);
    const after = await call();
    expect(after.status).toBe(200);
    expect(limitedKeyHashes()).toEqual([]);
  });

  it('a zero-millisecond answer is still held for one second: no immediate second verify', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
    authAnswers(200, rateLimited(0));
    await call();
    const again = await call();
    expect(again.status).toBe(429);
    expect(again.retryAfter).toBe('1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('the memory is checked before the body: a remembered key with an invalid body is still 429', async () => {
    authAnswers(200, rateLimited(30_000));
    await call();
    const res = await call({ body: '{not json' });
    expect(res.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('on the MCP path a limited answer is outside the contract: 503 there, and nothing is remembered', async () => {
    authAnswers(200, rateLimited(30_000));
    const response = await mcpPost(
      new NextRequest('http://localhost/api/v2/mcp-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${MCP_KEY}` },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'What is sabr?' }] }),
      })
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toStrictEqual({ error: 'Authentication service unavailable' });
    expect(limitedKeyHashes()).toEqual([]);
  });
});

describe('the per-IP cap is the middleware\'s, not this route\'s (Amendment A3)', () => {
  const IP = '203.0.113.7';

  it('the handler itself never answers 429 for volume: 700 keyless requests from one IP are 700 times 401', async () => {
    for (let i = 0; i < 700; i += 1) {
      const response = await POST(postRequest({ ip: IP, authorization: null }));
      expect(response.status).toBe(401);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  function mcpRequest(): NextRequest {
    return new NextRequest('http://localhost/api/v2/mcp-complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-real-ip': IP },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'What is sabr?' }] }),
    });
  }

  it("this route's requests do not move mcp-complete's counter for the same IP", async () => {
    for (let i = 0; i < 119; i += 1) expect((await mcpPost(mcpRequest())).status).toBe(401);
    for (let i = 0; i < 700; i += 1) {
      expect((await POST(postRequest({ ip: IP, authorization: null }))).status).toBe(401);
    }
    // mcp-complete still has exactly one left of its 120.
    expect((await mcpPost(mcpRequest())).status).toBe(401);
    expect((await mcpPost(mcpRequest())).status).toBe(429);
  });
});

describe('source and owner come from the key\'s client id alone (Amendment A2)', () => {
  const accountFor = (clientId: string) => mockGetOrCreateSystemUser.mock.calls.map(([account]) => account).filter((a) => a.source === clientId);

  it('two clients: each writes its own source and client, and asks for its own system account', async () => {
    for (const clientId of ['muslimpedia', 'leaderboard-second.harness']) {
      authAnswers(200, { ...VALID, client_id: clientId });
      expect((await call()).status).toBe(200);
      expect(accountFor(clientId)).toEqual([
        { systemKey: `client:${clientId}`, email: `client-${clientId}@system.ansari.chat`, firstName: 'API Client', lastName: clientId, source: clientId },
      ]);
    }
    const threads = await client.query('SELECT source, client FROM threads ORDER BY created_at');
    expect(threads.rows).toEqual([
      { source: 'muslimpedia', client: 'muslimpedia' },
      { source: 'leaderboard-second.harness', client: 'leaderboard-second.harness' },
    ]);
    const messages = await client.query('SELECT DISTINCT source, client FROM messages ORDER BY source');
    expect(messages.rows).toEqual([
      { source: 'leaderboard-second.harness', client: 'leaderboard-second.harness' },
      { source: 'muslimpedia', client: 'muslimpedia' },
    ]);
  });

  it('the client id `leaderboard` is derived like any other: its own client account, source leaderboard', async () => {
    authAnswers(200, { ...VALID, client_id: 'leaderboard' });
    expect((await call()).status).toBe(200);
    expect(accountFor('leaderboard')).toEqual([
      { systemKey: 'client:leaderboard', email: 'client-leaderboard@system.ansari.chat', firstName: 'API Client', lastName: 'leaderboard', source: 'leaderboard' },
    ]);
    expect((await client.query('SELECT source, client FROM threads')).rows).toEqual([{ source: 'leaderboard', client: 'leaderboard' }]);
  });

  it('nothing in the request picks the source or the owner: a header, ?src= and body fields naming ai-skill or another client change neither', async () => {
    authAnswers(200, VALID);
    const res = await call({
      clientHeader: 'ai-skill',
      src: 'web',
      body: { messages: [{ role: 'user', content: 'What is sabr?' }], source: 'ai-skill', client: 'web', user: 'ai-skill', system_key: 'ai-skill' },
    });
    expect(res.status).toBe(200);
    expect((await client.query('SELECT source, client FROM threads')).rows).toEqual([{ source: KEY_CLIENT, client: KEY_CLIENT }]);
    expect((await client.query('SELECT DISTINCT source, client FROM messages')).rows).toEqual([{ source: KEY_CLIENT, client: KEY_CLIENT }]);
    for (const [account] of mockGetOrCreateSystemUser.mock.calls) expect(account).toMatchObject({ systemKey: `client:${KEY_CLIENT}` });
  });

  it.each([['ai-skill'], ['web'], ['api'], ['askansari-web'], ['client:x'], ['Leaderboard']])(
    'an answer whose client id is %s is outside the contract: 503, nothing written, no account asked for',
    async (clientId) => {
      authAnswers(200, { ...VALID, client_id: clientId });
      const res = await call();
      expect(res.status).toBe(503);
      expect(mockGetOrCreateSystemUser).not.toHaveBeenCalled();
      await expectNothingPersisted();
    }
  );
});

describe('the key is checked before the body (scenario 19)', () => {
  it.each([
    ['an empty messages array', { messages: [] }, 'invalid_body'],
    ['a body that is not JSON', '{not json', 'invalid_json'],
  ])('a valid key with %s → 400', async (_label, body, code) => {
    authAnswers(200, VALID);
    const res = await call({ body });
    expect(res.status).toBe(400);
    expect((res.json as { error: { code: string } }).error.code).toBe(code);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expectNothingPersisted();
  });

  it('no key with an invalid body → 401 (the body is never read)', async () => {
    const request = postRequest({ authorization: null, body: { messages: [] } });
    const read = vi.spyOn(request, 'json');
    const response = await POST(request);
    expect(response.status).toBe(401);
    expect(await response.json()).toStrictEqual(INVALID_KEY);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', { valid: false }, 401],
    ['limited', BUDGET_SPENT, 429],
  ])('a %s key with an invalid body → %i, the body never read', async (_label, answer, status) => {
    authAnswers(200, answer);
    const request = postRequest({ body: { messages: [] } });
    const read = vi.spyOn(request, 'json');
    expect((await POST(request)).status).toBe(status);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('attribution (scenario 20)', () => {
  beforeEach(() => {
    authAnswers(200, VALID);
  });

  async function threadClients() {
    return (await client.query<{ client: string | null }>('SELECT client FROM threads')).rows;
  }

  it("a different X-Ansari-Client → the key's client, one warning with both ids", async () => {
    const res = await call({ clientHeader: 'muslimpedia' });
    expect(res.status).toBe(200);
    expect(await threadClients()).toEqual([{ client: KEY_CLIENT }]);
    const messages = await client.query('SELECT DISTINCT client FROM messages');
    expect(messages.rows).toEqual([{ client: KEY_CLIENT }]);
    // The whole event: its message, its level and exactly these two tags, no extra.
    expect(captureMessage.mock.calls).toStrictEqual([
      ['chat-completions client mismatch', { level: 'warning', tags: { client: KEY_CLIENT, header_client: 'muslimpedia' } }],
    ]);
    expect(setTag).not.toHaveBeenCalledWith('client', 'muslimpedia');
  });

  it('a malformed header → one warning tagged invalid, the raw value never sent, no invalid-header event', async () => {
    const res = await call({ clientHeader: '<script>RAWMARKER</script>' });
    expect(res.status).toBe(200);
    expect(captureMessage.mock.calls).toStrictEqual([
      ['chat-completions client mismatch', { level: 'warning', tags: { client: KEY_CLIENT, header_client: 'invalid' } }],
    ]);
    expect(JSON.stringify([captureMessage.mock.calls, setTag.mock.calls])).not.toContain('RAWMARKER');
    expect(await threadClients()).toEqual([{ client: KEY_CLIENT }]);
  });

  it('a matching header (any case) → no event', async () => {
    const res = await call({ clientHeader: ' Leaderboard-IslamicMMLU ' });
    expect(res.status).toBe(200);
    expect(captureMessage).not.toHaveBeenCalled();
    expect(await threadClients()).toEqual([{ client: KEY_CLIENT }]);
  });

  it("?src=evil → the key's client, no event", async () => {
    const res = await call({ src: 'evil' });
    expect(res.status).toBe(200);
    expect(await threadClients()).toEqual([{ client: KEY_CLIENT }]);
    expect(captureMessage).not.toHaveBeenCalled();
    expect(setTag).not.toHaveBeenCalledWith('client', 'evil');
  });

  it('2,000 mismatching requests with one key inside 5 minutes raise one warning; a second key raises its own; the next interval one more', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-12-01T10:00:00.000Z');
    vi.setSystemTime(start);
    // The gate (and so the warning) runs before the body: an unreadable body keeps each request cheap.
    const mismatching = (i: number) =>
      POST(postRequest({ clientHeader: 'stale-harness-name', body: '{not json', ip: `198.51.${i >> 8}.${i & 255}` }));

    for (let i = 0; i < 2000; i += 1) {
      vi.setSystemTime(start.getTime() + Math.floor((i * (MISMATCH_WARNING_INTERVAL_MS - 1)) / 1999));
      expect((await mismatching(i)).status).toBe(400);
    }
    expect(mismatchWarnings()).toHaveLength(1);

    // Another key, with its own id, inside the same interval.
    authAnswers(200, { ...VALID, key_id: OTHER_KEY_ID });
    for (let i = 0; i < 3; i += 1) await mismatching(i);
    expect(mismatchWarnings()).toHaveLength(2);

    // The first key again, once its 5 minutes have passed.
    authAnswers(200, VALID);
    vi.setSystemTime(start.getTime() + MISMATCH_WARNING_INTERVAL_MS);
    for (let i = 0; i < 3; i += 1) await mismatching(i);
    expect(mismatchWarnings()).toHaveLength(3);
    for (const [, context] of mismatchWarnings()) {
      expect(context).toEqual({ level: 'warning', tags: { client: KEY_CLIENT, header_client: 'stale-harness-name' } });
    }
  });
});

describe('GET (health check)', () => {
  it('is 200 without a key and makes no call to apps/auth', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ healthy: true, name: 'ansari-facilitator' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Scenario 21: no key material anywhere. Runs last, over every capture above.

describe('scenario 21: the leak scan', () => {
  it('negative control: the scan finds a window of the key in a known-bad line', () => {
    const badLine = `verify failed for ${KEY.slice(0, PREFIX.length + 20)}`;
    expect(leakedWindows(badLine).length).toBeGreaterThan(0);
    expect(leakedWindows(KEY, [KEY])).toHaveLength(64 - LEAK_WINDOW + 1);
  });

  it('near miss: the bare public prefix, and a 15-character fragment, are not a leak', () => {
    expect(leakedWindows(`${PREFIX}… key prefix`)).toEqual([]);
    expect(leakedWindows(KEY.slice(PREFIX.length, PREFIX.length + LEAK_WINDOW - 1))).toEqual([]);
  });

  it('every verdict, with a mismatching header, captures no key material', async () => {
    const scripts: Array<() => void> = [
      () => authAnswers(200, VALID),
      () => authAnswers(200, { valid: false }),
      () => authAnswers(200, BUDGET_SPENT),
      () => authAnswers(500, { message: 'Internal error' }),
      () => fetchMock.mockRejectedValue(new TypeError('fetch failed')),
      () => authAnswers(200, rateLimited(30_000)),
    ];
    for (const script of scripts) {
      script();
      await call({ clientHeader: 'muslimpedia' });
    }
    // The key reached apps/auth (so it was in play) on every run; then once from the memory.
    expect(fetchMock).toHaveBeenCalledTimes(scripts.length);
    await call({ clientHeader: 'muslimpedia' });
    expect(fetchMock).toHaveBeenCalledTimes(scripts.length);
  });

  it('the scan over every console line, Sentry call, memory key and response body in this file finds nothing', () => {
    const text = [...captures, ...responseBodies].join('\n');
    expect(captures.length).toBeGreaterThan(50);
    expect(responseBodies.length).toBeGreaterThan(80);
    expect(leakedWindows(text)).toEqual([]);
  });
});
