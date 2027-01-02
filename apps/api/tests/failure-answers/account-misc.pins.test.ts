// Failure-answer pins (spec 479, phase 1): preferences, the terms
// acceptance, feedback, the app check, admin statistics and the two password-reset routes.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

const requireUser = vi.fn();
vi.mock('@/lib/auth/require-user', () => ({ requireUser: (...args: unknown[]) => requireUser(...args) }));
vi.mock('@/lib/auth/require-admin', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ user: { id: 'admin-1' } }),
}));

const getSummaryStats = vi.fn();
vi.mock('@/lib/db/stats', () => ({
  getSummaryStats: (...args: unknown[]) => getSummaryStats(...args),
  getUsersPerDay: vi.fn().mockResolvedValue([]),
  getThreadsPerDay: vi.fn().mockResolvedValue([]),
  getMessagesPerDay: vi.fn().mockResolvedValue([]),
  getRecentMessages: vi.fn().mockResolvedValue([]),
  getFeedbackSummary: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/lib/db/preferences', () => ({ getPreferences: vi.fn(), setPreferences: vi.fn() }));
vi.mock('@/lib/db/terms-acceptances', () => ({ getAcceptance: vi.fn(), recordAcceptance: vi.fn() }));
vi.mock('@/lib/db/feedback', () => ({ upsertFeedback: vi.fn() }));
vi.mock('@/lib/db/threads', () => ({ findMessageInOwnedThread: vi.fn() }));

const legacy = { requestPasswordReset: vi.fn(), resetPassword: vi.fn() };
vi.mock('@/lib/auth-service/legacy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-service/legacy')>()),
  requestPasswordReset: (...args: unknown[]) => legacy.requestPasswordReset(...args),
  resetPassword: (...args: unknown[]) => legacy.resetPassword(...args),
}));
vi.mock('@/lib/auth-service/limits', () => ({ limitLegacyRoute: () => null }));

import { NextRequest } from 'next/server';
import { AuthServiceUnavailableError } from '@/lib/auth-service/client';
import { GET as adminStats } from '../../src/app/api/v2/admin/stats/route';
import { POST as appCheck } from '../../src/app/api/v2/app-check/route';
import { POST as feedback } from '../../src/app/api/v2/feedback/route';
import { GET as getPreferences, PUT as putPreferences } from '../../src/app/api/v2/preferences/route';
import { POST as requestReset } from '../../src/app/api/v2/request_password_reset/route';
import { POST as reset } from '../../src/app/api/v2/reset_password/route';
import { GET as getTermsAcceptance, POST as postTermsAcceptance } from '../../src/app/api/v2/terms/acceptance/route';
import { jsonRequest, pinGroup, plantedFailure } from './harness';

const unavailable = () => new AuthServiceUnavailableError(503);
const RESET = { reset_token: 'token', new_password: 'Str0ng-Passw0rd!' };

beforeEach(() => {
  vi.clearAllMocks();
  requireUser.mockRejectedValue(plantedFailure());
});

pinGroup('account-misc', {
  'preferences-get-500': () => getPreferences(jsonRequest('/api/v2/preferences', 'GET')),
  'preferences-put-500': () => putPreferences(jsonRequest('/api/v2/preferences', 'PUT', { language: 'en' })),
  'terms-acceptance-get-500': () => getTermsAcceptance(jsonRequest('/api/v2/terms/acceptance', 'GET')),
  'terms-acceptance-post-500': () =>
    postTermsAcceptance(jsonRequest('/api/v2/terms/acceptance', 'POST', { version: '2026-10-06' })),
  'feedback-500': () => feedback(jsonRequest('/api/v2/feedback', 'POST', {})),
  // The body cannot be read at all: one that is not JSON is the caller's fault and answers 400 (#648).
  'app-check-500': () => {
    const body = new ReadableStream({ pull: (controller) => controller.error(plantedFailure()) });
    const init = { method: 'POST', body, duplex: 'half' } as ConstructorParameters<typeof NextRequest>[1];
    return appCheck(new NextRequest('http://localhost/api/v2/app-check', init));
  },
  'admin-stats-500': () => {
    getSummaryStats.mockRejectedValue(plantedFailure());
    return adminStats(jsonRequest('/api/v2/admin/stats', 'GET'));
  },
  'request-reset-503': () => {
    legacy.requestPasswordReset.mockRejectedValue(unavailable());
    return requestReset(jsonRequest('/api/v2/request_password_reset', 'POST', { email: 'someone@example.com' }));
  },
  'reset-500': () => {
    legacy.resetPassword.mockRejectedValue(plantedFailure());
    return reset(jsonRequest('/api/v2/reset_password', 'POST', RESET));
  },
  'reset-503': () => {
    legacy.resetPassword.mockRejectedValue(unavailable());
    return reset(jsonRequest('/api/v2/reset_password', 'POST', RESET));
  },
});
