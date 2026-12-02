import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_SERVICE_TIMEOUT_MS,
  AuthServiceUnavailableError,
  SERVICE_VERIFY_CONTRACTS,
  SERVICE_VERIFY_PATH,
  verifyServiceKey,
  type VerifiableService,
} from '@/lib/auth-service/client';
import { serviceUsers } from '../../../../packages/auth/src';
import { setApiEnv, TEST_LAYER_ORIGIN } from './helpers';

/**
 * apps/api's client for apps/auth's service-key verify route (#314), against a
 * stubbed fetch. Only an exact `{ valid: false }` is a refusal; every other
 * answer apps/auth could give (or fail to give) throws
 * AuthServiceUnavailableError so the route fails closed (503), never open.
 */

const AUTH_URL = 'https://auth.verify-test.example';
const KEY = 'ansari_mcp_test_key_value_0123456789';
const LB_KEY = 'ansari_api_test_key_value_0123456789';

let fetchMock: ReturnType<typeof vi.fn>;

function answer(status: number, body: unknown, raw = false) {
  fetchMock.mockResolvedValue(
    new Response(raw ? (body as string) : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  );
}

async function unavailable(promise: Promise<unknown>) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(AuthServiceUnavailableError);
  return (err as AuthServiceUnavailableError).status;
}

beforeEach(() => {
  setApiEnv(AUTH_URL);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('verifyServiceKey: the request', () => {
  it('POSTs exactly { key, permissions: { mcp: [complete] } } to the verify path, with no Authorization', async () => {
    answer(200, { valid: false });
    await verifyServiceKey('ansari-mcp', KEY);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(`${AUTH_URL}${SERVICE_VERIFY_PATH}`);
    expect(SERVICE_VERIFY_PATH).toBe('/api/service/verify-key');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toStrictEqual({
      key: KEY,
      permissions: { mcp: ['complete'] },
    });
    const headers = init.headers as Record<string, string>;
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    expect(headers['content-type']).toBe('application/json');
    expect(headers.origin).toBe(TEST_LAYER_ORIGIN);
  });
});

describe('verifyServiceKey: the verdicts', () => {
  it('a 200 valid answer maps to { valid, clientId, keyId }', async () => {
    answer(200, { valid: true, client_id: 'ansari-mcp', key_id: 'key-1' });
    await expect(verifyServiceKey('ansari-mcp', KEY)).resolves.toStrictEqual({
      valid: true,
      clientId: 'ansari-mcp',
      keyId: 'key-1',
    });
  });

  it('a suffixed ansari-mcp client id is accepted', async () => {
    answer(200, { valid: true, client_id: 'ansari-mcp-partner.v2', key_id: 'key-2' });
    await expect(verifyServiceKey('ansari-mcp', KEY)).resolves.toMatchObject({ clientId: 'ansari-mcp-partner.v2' });
  });

  it('a 200 { valid: false } maps to { valid: false }', async () => {
    answer(200, { valid: false });
    await expect(verifyServiceKey('ansari-mcp', KEY)).resolves.toStrictEqual({ valid: false });
  });
});

describe('verifyServiceKey: everything else fails closed', () => {
  it('a network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    expect(await unavailable(verifyServiceKey('ansari-mcp', KEY))).toBeNull();
  });

  it(`an answer slower than ${AUTH_SERVICE_TIMEOUT_MS} ms aborts`, async () => {
    vi.useFakeTimers();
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
    const result = unavailable(verifyServiceKey('ansari-mcp', KEY)).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(AUTH_SERVICE_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeNull();
    expect(timeout).toHaveBeenCalledWith(3_000);
  });

  it.each([500, 429, 404, 401, 400, 204, 302])('a %i', async (status) => {
    fetchMock.mockResolvedValue(
      new Response(status === 204 ? null : JSON.stringify({ valid: false }), { status })
    );
    expect(await unavailable(verifyServiceKey('ansari-mcp', KEY))).toBe(status);
  });

  it('a 200 that is not JSON', async () => {
    answer(200, '<html>not json</html>', true);
    expect(await unavailable(verifyServiceKey('ansari-mcp', KEY))).toBe(200);
  });

  it.each([
    ['valid: true without key_id', { valid: true, client_id: 'ansari-mcp' }],
    ['valid: true without client_id', { valid: true, key_id: 'key-1' }],
    ['valid: true with an empty key_id', { valid: true, client_id: 'ansari-mcp', key_id: '' }],
    ['a client_id of claude-skill', { valid: true, client_id: 'claude-skill', key_id: 'key-1' }],
    ['a client_id of askansari-whatsapp', { valid: true, client_id: 'askansari-whatsapp', key_id: 'key-1' }],
    ['an upper-case client_id', { valid: true, client_id: 'ANSARI-MCP', key_id: 'key-1' }],
    ['a client_id over 64 characters', { valid: true, client_id: `ansari-mcp-${'a'.repeat(54)}`, key_id: 'k' }],
    ['valid: "true"', { valid: 'true', client_id: 'ansari-mcp', key_id: 'key-1' }],
    ['valid: "false"', { valid: 'false' }],
    ['valid: false with extra detail', { valid: false, reason: 'expired' }],
    ['no valid field', { client_id: 'ansari-mcp', key_id: 'key-1' }],
    ['null', null],
    ['an array', [{ valid: false }]],
  ])('a 200 with %s', async (_label, body) => {
    answer(200, body);
    expect(await unavailable(verifyServiceKey('ansari-mcp', KEY))).toBe(200);
  });
});

/**
 * The api service (#441): its own permission set and client-id rule,
 * and the two "limited" answers, which are inside its contract only.
 */

describe('verifyServiceKey: the per-service contracts match the registry', () => {
  const served = Object.entries(serviceUsers.SERVICES).filter(([, entry]) => entry.verify !== null);

  it('apps/api verifies exactly the services apps/auth\'s verify route serves', () => {
    expect(served.length).toBeGreaterThan(0);
    expect(Object.keys(SERVICE_VERIFY_CONTRACTS).sort()).toStrictEqual(served.map(([name]) => name).sort());
  });

  it.each(Object.keys(SERVICE_VERIFY_CONTRACTS) as VerifiableService[])(
    '%s: the permission set, the limited flag and the client-id rule are the registry\'s',
    (service) => {
      const contract = SERVICE_VERIFY_CONTRACTS[service];
      const entry = serviceUsers.SERVICES[service];
      expect(contract.permissions).toStrictEqual(entry.permissions);
      // apps/auth matches the set entry by entry, in order; toStrictEqual does not compare key order.
      expect(JSON.stringify(contract.permissions)).toBe(JSON.stringify(entry.permissions));
      expect(contract.limited).toBe(entry.verify.discloseLimits);
      const samples = [
        'ansari-mcp',
        'ansari-mcp-partner.v2',
        'api',
        'leaderboard',
        'leaderboard-islamicmmlu',
        'muslimpedia',
        'web',
        'legacy',
        'ai-skill',
        'whatsapp',
        'invalid',
        'askansari-web',
        'client:leaderboard',
        'ansari-mcpx',
        'askansari-whatsapp',
        'LEADERBOARD',
        `leaderboard-${'a'.repeat(53)}`,
        `ansari-mcp-${'a'.repeat(54)}`,
        '',
      ];
      for (const sample of samples) {
        expect([sample, contract.isClientId(sample)]).toStrictEqual([sample, entry.clientId.accepts(sample)]);
      }
      expect(samples.some((sample) => contract.isClientId(sample))).toBe(true);
    }
  );
});

describe('verifyServiceKey: the api request', () => {
  it('POSTs exactly { key, permissions: { api: [complete] } }', async () => {
    answer(200, { valid: false });
    await verifyServiceKey('api', LB_KEY);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(`${AUTH_URL}${SERVICE_VERIFY_PATH}`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toStrictEqual({
      key: LB_KEY,
      permissions: { api: ['complete'] },
    });
    const headers = init.headers as Record<string, string>;
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('authorization');
  });
});

describe('verifyServiceKey: the api verdicts', () => {
  it.each(['leaderboard', 'leaderboard-islamicmmlu'])('a valid answer for client id %s', async (clientId) => {
    answer(200, { valid: true, client_id: clientId, key_id: 'key-lb-1' });
    await expect(verifyServiceKey('api', LB_KEY)).resolves.toStrictEqual({
      valid: true,
      clientId,
      keyId: 'key-lb-1',
    });
  });

  it('a 200 { valid: false } maps to { valid: false }', async () => {
    answer(200, { valid: false });
    await expect(verifyServiceKey('api', LB_KEY)).resolves.toStrictEqual({ valid: false });
  });

  it.each([0, 1, 59_999, 86_400_000])('limited: rate with retry_after_ms %i is a limited verdict', async (ms) => {
    answer(200, { valid: false, limited: 'rate', retry_after_ms: ms });
    await expect(verifyServiceKey('api', LB_KEY)).resolves.toStrictEqual({
      valid: false,
      limited: 'rate',
      retryAfterMs: ms,
    });
  });

  it('limited: budget is a limited verdict with no time', async () => {
    answer(200, { valid: false, limited: 'budget' });
    await expect(verifyServiceKey('api', LB_KEY)).resolves.toStrictEqual({
      valid: false,
      limited: 'budget',
    });
  });
});

describe('verifyServiceKey: the api path fails closed on everything else', () => {
  it('a network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    expect(await unavailable(verifyServiceKey('api', LB_KEY))).toBeNull();
  });

  it.each([500, 429, 404, 401, 400, 204, 302])('a %i', async (status) => {
    fetchMock.mockResolvedValue(
      new Response(status === 204 ? null : JSON.stringify({ valid: false, limited: 'budget' }), { status })
    );
    expect(await unavailable(verifyServiceKey('api', LB_KEY))).toBe(status);
  });

  it.each([
    ['an ansari-mcp client_id', { valid: true, client_id: 'ansari-mcp', key_id: 'key-1' }],
    ['a suffixed ansari-mcp client_id', { valid: true, client_id: 'ansari-mcp-partner', key_id: 'key-1' }],
    ['a client_id of askansari-whatsapp', { valid: true, client_id: 'askansari-whatsapp', key_id: 'key-1' }],
    ['a client_id of web (another writer\'s source)', { valid: true, client_id: 'web', key_id: 'key-1' }],
    ['a client_id of ai-skill (a system account)', { valid: true, client_id: 'ai-skill', key_id: 'key-1' }],
    ['a client_id of api', { valid: true, client_id: 'api', key_id: 'key-1' }],
    ['a client_id of invalid', { valid: true, client_id: 'invalid', key_id: 'key-1' }],
    ['a client_id inside the system-key namespace', { valid: true, client_id: 'client:leaderboard', key_id: 'key-1' }],
    ['an upper-case client_id', { valid: true, client_id: 'Leaderboard', key_id: 'key-1' }],
    ['valid: true with an empty key_id', { valid: true, client_id: 'leaderboard', key_id: '' }],
    ['a negative retry_after_ms', { valid: false, limited: 'rate', retry_after_ms: -1 }],
    ['a fractional retry_after_ms', { valid: false, limited: 'rate', retry_after_ms: 1.5 }],
    ['a string retry_after_ms', { valid: false, limited: 'rate', retry_after_ms: '1000' }],
    ['a null retry_after_ms', { valid: false, limited: 'rate', retry_after_ms: null }],
    ['limited: rate without retry_after_ms', { valid: false, limited: 'rate' }],
    ['limited: budget with retry_after_ms', { valid: false, limited: 'budget', retry_after_ms: 1000 }],
    ['an unknown limited value', { valid: false, limited: 'window' }],
    ['limited: true', { valid: false, limited: true }],
    ['limited: rate with an extra field', { valid: false, limited: 'rate', retry_after_ms: 1000, code: 'RATE_LIMITED' }],
    ['limited: budget with an extra field', { valid: false, limited: 'budget', remaining: 0 }],
    ['a valid answer that also says limited', { valid: true, client_id: 'leaderboard', key_id: 'key-1', limited: 'rate', retry_after_ms: 1000 }],
    ['a valid answer with an extra field', { valid: true, client_id: 'leaderboard', key_id: 'key-1', owner: 'x' }],
    ['valid: true with a limited body', { valid: true, limited: 'rate', retry_after_ms: 1000 }],
    ['valid: false with extra detail', { valid: false, reason: 'expired' }],
    ['null', null],
  ])('a 200 with %s', async (_label, body) => {
    answer(200, body);
    expect(await unavailable(verifyServiceKey('api', LB_KEY))).toBe(200);
  });
});

describe('verifyServiceKey: the MCP path stays closed to the leaderboard\'s answers', () => {
  it.each([
    ['limited: rate', { valid: false, limited: 'rate', retry_after_ms: 1000 }],
    ['limited: rate at zero', { valid: false, limited: 'rate', retry_after_ms: 0 }],
    ['limited: budget', { valid: false, limited: 'budget' }],
    ['a leaderboard client_id', { valid: true, client_id: 'leaderboard', key_id: 'key-1' }],
    ['a suffixed leaderboard client_id', { valid: true, client_id: 'leaderboard-islamicmmlu', key_id: 'key-1' }],
    ['a valid answer that also says limited', { valid: true, client_id: 'ansari-mcp', key_id: 'key-1', limited: 'budget' }],
    ['a valid answer with an extra field', { valid: true, client_id: 'ansari-mcp', key_id: 'key-1', owner: 'x' }],
  ])('a 200 with %s', async (_label, body) => {
    answer(200, body);
    expect(await unavailable(verifyServiceKey('ansari-mcp', KEY))).toBe(200);
  });
});
