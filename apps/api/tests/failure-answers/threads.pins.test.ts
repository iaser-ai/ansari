// Failure-answer pins (spec 479, phase 1): the thread routes that answer in JSON.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

const requireUser = vi.fn();
vi.mock('@/lib/auth/require-user', () => ({ requireUser: (...args: unknown[]) => requireUser(...args) }));
vi.mock('@/lib/db/threads', () => ({
  findThreadsByUser: vi.fn(),
  findThreadsPageByUser: vi.fn(),
  createThread: vi.fn(),
  getThreadWithMessages: vi.fn(),
  updateThread: vi.fn(),
  deleteThread: vi.fn(),
  findThreadById: vi.fn(),
  createMessage: vi.fn(),
  findMessagesByThread: vi.fn(),
  persistOrphanToolCalls: vi.fn(),
}));
vi.mock('@/lib/db/shares', () => ({ createThreadSnapshot: vi.fn() }));
vi.mock('@/lib/db/citable-documents', () => ({ findCitableDocumentsByThread: vi.fn() }));
vi.mock('@/lib/facilitator/agent', () => ({ runFacilitator: vi.fn() }));
vi.mock('@/lib/ai/thread-naming', () => ({ maybeGenerateThreadName: vi.fn() }));

import { GET as listThreads, POST as createThread } from '../../src/app/api/v2/threads/route';
import { DELETE as deleteThread, GET as getThread, PATCH as patchThread } from '../../src/app/api/v2/threads/[id]/route';
import { GET as threadDocuments } from '../../src/app/api/v2/threads/[id]/documents/route';
import { POST as nameThread } from '../../src/app/api/v2/threads/[id]/name/route';
import { POST as shareThread } from '../../src/app/api/v2/threads/[id]/share/route';
import { jsonRequest, pinGroup, plantedFailure, routeContext } from './harness';

const ID = 'thread-1';

beforeEach(() => {
  vi.clearAllMocks();
  requireUser.mockRejectedValue(plantedFailure());
});

pinGroup('threads', {
  'threads-list-500': () => listThreads(jsonRequest('/api/v2/threads', 'GET')),
  'threads-create-500': () => createThread(jsonRequest('/api/v2/threads', 'POST', {})),
  'thread-get-500': () => getThread(jsonRequest(`/api/v2/threads/${ID}`, 'GET'), routeContext(ID)),
  'thread-patch-500': () => patchThread(jsonRequest(`/api/v2/threads/${ID}`, 'PATCH', { name: 'n' }), routeContext(ID)),
  'thread-delete-500': () => deleteThread(jsonRequest(`/api/v2/threads/${ID}`, 'DELETE'), routeContext(ID)),
  'thread-name-500': () =>
    nameThread(jsonRequest(`/api/v2/threads/${ID}/name`, 'POST', { name: 'n' }), routeContext(ID)),
  'thread-documents-500': () =>
    threadDocuments(jsonRequest(`/api/v2/threads/${ID}/documents`, 'GET'), routeContext(ID)),
  'thread-share-500': () => shareThread(jsonRequest(`/api/v2/threads/${ID}/share`, 'POST'), routeContext(ID)),
});
