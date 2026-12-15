// Failure-answer pins (spec 479, phase 1): the two streamed chat routes, before
// the stream starts and inside it.
import { beforeEach, vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

const runFacilitator = vi.fn();
vi.mock('@/lib/facilitator/agent', () => ({ runFacilitator: (...args: unknown[]) => runFacilitator(...args) }));

const requireUser = vi.fn();
vi.mock('@/lib/auth/require-user', () => ({ requireUser: (...args: unknown[]) => requireUser(...args) }));

const threads = { findThreadById: vi.fn(), createMessage: vi.fn(), findMessagesByThread: vi.fn() };
vi.mock('@/lib/db/threads', () => ({
  persistOrphanToolCalls: vi.fn(),
  findThreadById: (...args: unknown[]) => threads.findThreadById(...args),
  createMessage: (...args: unknown[]) => threads.createMessage(...args),
  findMessagesByThread: (...args: unknown[]) => threads.findMessagesByThread(...args),
  updateThread: vi.fn(),
  deleteThread: vi.fn(),
  getThreadWithMessages: vi.fn(),
}));
vi.mock('@/lib/ai/thread-naming', () => ({ maybeGenerateThreadName: vi.fn().mockResolvedValue(undefined) }));

import { POST as threadPost } from '../../src/app/api/v2/threads/[id]/route';
import { POST as chatPost } from '../../src/app/api/v2/threads/[id]/chat/route';
import { jsonRequest, pinGroup, plantedFailure, routeContext } from './harness';

const USER = { id: 'user-1', email: 'someone@example.com' };
const ID = 'thread-1';
const THREAD = { id: ID, userId: USER.id, name: null, source: 'web' };

async function* engineError() {
  yield { type: 'error' as const, data: 'the engine said so', failure: { error: plantedFailure() } };
}
async function* emptyDone() {
  yield { type: 'done' as const, data: '' };
}
// eslint-disable-next-line require-yield
async function* throwing(): AsyncGenerator<never> {
  throw plantedFailure();
}

const post = (route: 'thread' | 'chat') =>
  route === 'thread'
    ? threadPost(jsonRequest(`/api/v2/threads/${ID}`, 'POST', { content: 'a question' }), routeContext(ID))
    : chatPost(jsonRequest(`/api/v2/threads/${ID}/chat`, 'POST', { message: 'a question' }), routeContext(ID));

beforeEach(() => {
  vi.clearAllMocks();
  requireUser.mockResolvedValue({ user: USER });
  threads.findThreadById.mockResolvedValue(THREAD);
  threads.createMessage.mockResolvedValue({ id: 'message-1' });
  threads.findMessagesByThread.mockResolvedValue([
    { role: 'user', content: [{ type: 'text', text: 'a question' }], rawPayload: null },
  ]);
});

function withFacilitator(stream: () => AsyncGenerator<unknown>, route: 'thread' | 'chat') {
  runFacilitator.mockImplementation(stream);
  return post(route);
}

pinGroup('chat-streams', {
  'thread-post-500': () => {
    requireUser.mockRejectedValue(plantedFailure());
    return post('thread');
  },
  'thread-post-stream-engine': () => withFacilitator(engineError, 'thread'),
  'thread-post-stream-empty': () => withFacilitator(emptyDone, 'thread'),
  'thread-post-stream-throw': () => withFacilitator(throwing, 'thread'),
  'chat-post-500': () => {
    requireUser.mockRejectedValue(plantedFailure());
    return post('chat');
  },
  'chat-post-stream-engine': () => withFacilitator(engineError, 'chat'),
  'chat-post-stream-empty': () => withFacilitator(emptyDone, 'chat'),
  'chat-post-stream-throw': () => withFacilitator(throwing, 'chat'),
});
