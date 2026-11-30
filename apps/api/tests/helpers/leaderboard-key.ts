import { vi } from 'vitest';

/**
 * The shared key stub for suites that call `/api/v1/chat/completions` (#441).
 *
 * The route asks apps/auth's verify route about the caller's key before it
 * reads the body. Suites that test something else about the route present a
 * key and stub that one call at the HTTP boundary with a valid answer, so the
 * real `verifyServiceKey` and `authServiceFetch` still run:
 *
 * - `installLeaderboardKeyStub()` stubs global `fetch` for
 *   `<AUTH_URL>/api/service/verify-key`, answers a request for the leaderboard's
 *   permission set, and passes everything else (other URLs, another service's
 *   set) to the fetch it replaced. So it can be installed after
 *   `installMcpKeyStub()` in a suite that calls both routes. It also sets, with
 *   `vi.stubEnv`, whichever of apps/api's required variables and the `AUTH_*`
 *   coordinates the suite has not set, so `config` resolves. A suite that mocks
 *   `@/lib/config` passes `env: false` and the `authUrl` its mock holds.
 * - `withLeaderboardKey(headers)` adds `Authorization: Bearer <LEADERBOARD_TEST_KEY>`.
 *
 * The gate's own cases (refusals, limits, outages) are in
 * `chat-completions-key.test.ts`, which scripts the answers itself.
 *
 * Undo with `vi.unstubAllGlobals()` and `vi.unstubAllEnvs()` (and the config
 * module's `resetEnvCache()` when it is real).
 */

export const LEADERBOARD_TEST_AUTH_URL = 'https://auth.leaderboard-key-test.example';
export const LEADERBOARD_TEST_LAYER_ORIGIN = 'https://api.leaderboard-key-test.example';
export const LEADERBOARD_TEST_CLIENT_ID = 'leaderboard-test';
export const LEADERBOARD_TEST_KEY_ID = 'key-00000000-0000-4000-8000-000000000441';
// A shape the service-keys script can issue: keyPrefix('leaderboard', 'staging')
// in packages/auth/src/service-users.ts, and 64 random letters. A literal,
// since apps/api may not import @ansari/auth (source-scan 3).
export const LEADERBOARD_TEST_KEY = `ansari_lb_staging_${'hZ'.repeat(32)}`;

const VERIFY_PATH = '/api/service/verify-key';

const DEFAULT_ENV: Record<string, string> = {
  DATABASE_URL: 'postgres://test:test@localhost:5432/test',
  KALEMAT_API_KEY: 'placeholder',
  USUL_API_TOKEN: 'placeholder',
  ENVIRONMENT: 'development',
  AUTH_URL: LEADERBOARD_TEST_AUTH_URL,
  AUTH_JWT_ISSUER: LEADERBOARD_TEST_AUTH_URL,
  AUTH_JWT_AUDIENCE: 'ansari-api-leaderboard-key-test',
  AUTH_LAYER_ORIGIN: LEADERBOARD_TEST_LAYER_ORIGIN,
};

export interface LeaderboardKeyStub {
  /** Calls the stub answered (verify calls only). */
  verifyCalls: () => number;
}

export async function installLeaderboardKeyStub(
  options: { env?: boolean; authUrl?: string } = {}
): Promise<LeaderboardKeyStub> {
  let authUrl = options.authUrl ?? LEADERBOARD_TEST_AUTH_URL;
  if (options.env !== false) {
    for (const [name, value] of Object.entries(DEFAULT_ENV)) {
      if (!process.env[name]) vi.stubEnv(name, value);
    }
    authUrl = process.env.AUTH_URL as string;
    const { resetEnvCache } = await import('@/lib/config');
    resetEnvCache();
  }

  const verifyUrl = new URL(VERIFY_PATH, authUrl).href;
  const original = globalThis.fetch;
  let calls = 0;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== verifyUrl) return original(input, init);
    // Only the leaderboard's permission set gets the leaderboard's answer.
    const body = JSON.parse(String(init?.body ?? '{}')) as { permissions?: unknown };
    if (JSON.stringify(body.permissions) !== JSON.stringify({ leaderboard: ['complete'] })) {
      return original(input, init);
    }
    calls += 1;
    return Promise.resolve(
      Response.json({ valid: true, client_id: LEADERBOARD_TEST_CLIENT_ID, key_id: LEADERBOARD_TEST_KEY_ID })
    );
  });
  return { verifyCalls: () => calls };
}

export function withLeaderboardKey(headers: Record<string, string> = {}): Record<string, string> {
  return { ...headers, authorization: `Bearer ${LEADERBOARD_TEST_KEY}` };
}
