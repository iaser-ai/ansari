// Failure-answer pins (spec 479, phase 1): the share routes.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

const requireUser = vi.fn();
vi.mock('@/lib/auth/require-user', () => ({ requireUser: (...args: unknown[]) => requireUser(...args) }));

const findShareById = vi.fn();
vi.mock('@/lib/db/shares', () => ({
  findShareById: (...args: unknown[]) => findShareById(...args),
  createThreadSnapshot: vi.fn(),
}));

import { GET as getShare, POST as createShare } from '../../src/app/api/v2/share/[id]/route';
import { GET as shareDocuments } from '../../src/app/api/v2/share/[id]/documents/route';
import { jsonRequest, pinGroup, plantedFailure, routeContext } from './harness';

const ID = '00000000-0000-4000-8000-000000000001';

beforeEach(() => {
  vi.clearAllMocks();
  requireUser.mockRejectedValue(plantedFailure());
  findShareById.mockRejectedValue(plantedFailure());
});

pinGroup('share', {
  'share-get-500': () => getShare(jsonRequest(`/api/v2/share/${ID}`, 'GET'), routeContext(ID)),
  'share-post-500': () => createShare(jsonRequest(`/api/v2/share/${ID}`, 'POST'), routeContext(ID)),
  'share-documents-500': () => shareDocuments(jsonRequest(`/api/v2/share/${ID}/documents`, 'GET'), routeContext(ID)),
});
