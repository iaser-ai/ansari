// Failure-answer pins (spec 479, phase 1): the helpers that answer a failure
// for many routes.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

vi.mock('@/lib/auth/verify-jwt', () => ({
  verifyAccessToken: vi.fn().mockResolvedValue({ sub: 'user-1', sid: 'session-1' }),
}));

const resolveUser = vi.fn();
vi.mock('@/lib/auth/resolve-user', () => ({ resolveUser: (...args: unknown[]) => resolveUser(...args) }));

const getAuthAccount = vi.fn();
vi.mock('@/lib/auth-service/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-service/client')>()),
  getAuthAccount: (...args: unknown[]) => getAuthAccount(...args),
}));

import { AuthServiceUnavailableError } from '@/lib/auth-service/client';
import { unavailableResponse } from '@/lib/auth-service/legacy';
import { requireAdmin } from '@/lib/auth/require-admin';
import { requireUser } from '@/lib/auth/require-user';
import { jsonRequest, pinGroup } from './harness';

const signedIn = () => jsonRequest('/api/v2/anything', 'GET', undefined, { authorization: 'Bearer pin-jwt' });

async function errorOf(result: Promise<{ user: unknown } | { error: Response }>): Promise<Response> {
  const settled = await result;
  if (!('error' in settled)) throw new Error('the helper let the request through');
  return settled.error;
}

beforeEach(() => {
  vi.clearAllMocks();
});

pinGroup('shared-helpers', {
  'require-user-503': () => {
    resolveUser.mockResolvedValue({ kind: 'unavailable', error: new AuthServiceUnavailableError(503) });
    return errorOf(requireUser(signedIn()));
  },
  'require-admin-503': () => {
    resolveUser.mockResolvedValue({ kind: 'ok', user: { id: 'user-1' } });
    getAuthAccount.mockRejectedValue(new AuthServiceUnavailableError(503));
    return errorOf(requireAdmin(signedIn()));
  },
  'legacy-unavailable-503': async () => unavailableResponse({ error: new AuthServiceUnavailableError(503) }),
});
