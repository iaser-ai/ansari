// Failure-answer pins (spec 479, phase 1): the legacy `/v2/users` routes.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

const legacy = {
  signIn: vi.fn(),
  signUp: vi.fn(),
  mintJwt: vi.fn(),
  revokeSessions: vi.fn(),
};
vi.mock('@/lib/auth-service/legacy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-service/legacy')>()),
  signIn: (...args: unknown[]) => legacy.signIn(...args),
  signUp: (...args: unknown[]) => legacy.signUp(...args),
  mintJwt: (...args: unknown[]) => legacy.mintJwt(...args),
  revokeSessions: (...args: unknown[]) => legacy.revokeSessions(...args),
}));
vi.mock('@/lib/auth-service/limits', () => ({ limitLegacyRoute: () => null }));

const resolveUser = vi.fn();
vi.mock('@/lib/auth/resolve-user', () => ({ resolveUser: (...args: unknown[]) => resolveUser(...args) }));

const requireUser = vi.fn();
vi.mock('@/lib/auth/require-user', () => ({
  requireUser: (...args: unknown[]) => requireUser(...args),
  bearerToken: () => 'jwt',
}));

const addressLookup = vi.fn();
vi.mock('@/lib/db/index', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: () => addressLookup() }) }) }),
    transaction: vi.fn(),
  },
}));
vi.mock('@/lib/db/users', () => ({ insertAppUserRow: vi.fn() }));

import { AuthServiceUnavailableError } from '@/lib/auth-service/client';
import { POST as login } from '../../src/app/api/v2/users/login/route';
import { POST as logout } from '../../src/app/api/v2/users/logout/route';
import { DELETE as deleteMe, GET as getMe } from '../../src/app/api/v2/users/me/route';
import { POST as refresh } from '../../src/app/api/v2/users/refresh_token/route';
import { POST as register } from '../../src/app/api/v2/users/register/route';
import { jsonRequest, pinGroup, plantedFailure } from './harness';

const unavailable = () => new AuthServiceUnavailableError(503);
const CREDENTIALS = { email: 'someone@example.com', password: 'Str0ng-Passw0rd!' };
const REGISTRATION = { ...CREDENTIALS, first_name: 'Some', last_name: 'One' };
const USER = { id: 'user-1', email: CREDENTIALS.email };

beforeEach(() => {
  vi.clearAllMocks();
  addressLookup.mockResolvedValue([]);
  requireUser.mockResolvedValue({ user: USER });
});

pinGroup('users', {
  'login-500': () => {
    legacy.signIn.mockRejectedValue(plantedFailure());
    return login(jsonRequest('/api/v2/users/login', 'POST', CREDENTIALS));
  },
  'login-503': () => {
    legacy.signIn.mockRejectedValue(unavailable());
    return login(jsonRequest('/api/v2/users/login', 'POST', CREDENTIALS));
  },
  'login-503-profile': () => {
    legacy.signIn.mockResolvedValue({ kind: 'ok', userId: USER.id, sessionToken: 'session' });
    legacy.mintJwt.mockResolvedValue('jwt');
    resolveUser.mockResolvedValue({ kind: 'unavailable', error: unavailable() });
    return login(jsonRequest('/api/v2/users/login', 'POST', CREDENTIALS));
  },
  'register-500': () => {
    addressLookup.mockRejectedValue(plantedFailure());
    return register(jsonRequest('/api/v2/users/register', 'POST', REGISTRATION));
  },
  'register-503': () => {
    legacy.signUp.mockRejectedValue(unavailable());
    return register(jsonRequest('/api/v2/users/register', 'POST', REGISTRATION));
  },
  'refresh-500': () => {
    legacy.mintJwt.mockRejectedValue(plantedFailure());
    return refresh(jsonRequest('/api/v2/users/refresh_token', 'POST', { refresh_token: 'session' }));
  },
  'refresh-503': () => {
    legacy.mintJwt.mockRejectedValue(unavailable());
    return refresh(jsonRequest('/api/v2/users/refresh_token', 'POST', { refresh_token: 'session' }));
  },
  'logout-500': () => {
    requireUser.mockRejectedValue(plantedFailure());
    return logout(jsonRequest('/api/v2/users/logout', 'POST'));
  },
  'logout-503': () => {
    legacy.revokeSessions.mockRejectedValue(unavailable());
    return logout(jsonRequest('/api/v2/users/logout', 'POST'));
  },
  'me-get-500': () => {
    requireUser.mockRejectedValue(plantedFailure());
    return getMe(jsonRequest('/api/v2/users/me', 'GET'));
  },
  'me-delete-500': () => {
    requireUser.mockRejectedValue(plantedFailure());
    return deleteMe(jsonRequest('/api/v2/users/me', 'DELETE'));
  },
});
